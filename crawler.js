'use strict';

const {
  safeFetch,
  isValidPublicHostname,
  stripTagsToText,
  extractTags,
  extractTagBodies,
  STOP_WORDS,
} = require('./seo');

const DEFAULT_MAX_PAGES = 25;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;
const DEFAULT_DELAY_MS = 350;
const CRAWL_BUDGET_MS = 45000;

const SKIP_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp', '.avif',
  '.css', '.js', '.mjs', '.json', '.xml', '.pdf', '.zip', '.tar', '.gz',
  '.mp4', '.mp3', '.wav', '.webm', '.woff', '.woff2', '.ttf', '.eot', '.otf',
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Parse robots.txt for WebsiteViewBot or * rules, Crawl-delay, and Sitemap directives.
 */
function parseRobotsTxt(rawText) {
  const sitemaps = [];
  const groups = [];
  let currentAgents = [];
  let currentRules = [];
  let currentDelay = null;

  const flushGroup = () => {
    if (currentAgents.length > 0) {
      groups.push({
        agents: currentAgents,
        rules: currentRules,
        crawlDelaySec: currentDelay,
      });
    }
    currentAgents = [];
    currentRules = [];
    currentDelay = null;
  };

  for (const rawLine of String(rawText || '').split(/\r?\n/)) {
    const noComment = rawLine.replace(/#.*$/, '').trim();
    if (!noComment) continue;
    const colon = noComment.indexOf(':');
    if (colon === -1) continue;

    const field = noComment.slice(0, colon).trim().toLowerCase();
    const value = noComment.slice(colon + 1).trim();

    if (field === 'sitemap' && value) {
      sitemaps.push(value);
      continue;
    }

    if (field === 'user-agent') {
      if (currentRules.length > 0 || currentDelay !== null) {
        flushGroup();
      }
      currentAgents.push(value.toLowerCase());
    } else if (field === 'disallow' || field === 'allow') {
      if (currentAgents.length === 0) continue;
      if (field === 'disallow' && value === '') continue; // Empty Disallow means allow all
      currentRules.push({ type: field, pattern: value });
    } else if (field === 'crawl-delay') {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) {
        currentDelay = parsed;
      }
    }
  }
  flushGroup();

  const botGroup = groups.find((g) => g.agents.some((a) => a.includes('websiteviewbot')));
  const wildcardGroups = groups.filter((g) => g.agents.includes('*'));

  const selectedRules = botGroup
    ? botGroup.rules
    : wildcardGroups.flatMap((g) => g.rules);
  const selectedDelay = botGroup?.crawlDelaySec ?? wildcardGroups.find((g) => g.crawlDelaySec !== null)?.crawlDelaySec ?? null;

  return {
    rules: selectedRules,
    crawlDelaySec: selectedDelay,
    sitemaps: Array.from(new Set(sitemaps)),
  };
}

function robotsPatternMatches(pattern, pathWithQuery) {
  if (!pattern) return false;
  const endsAnchor = pattern.endsWith('$');
  const body = endsAnchor ? pattern.slice(0, -1) : pattern;
  const escaped = body.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const re = new RegExp(`^${escaped}${endsAnchor ? '$' : ''}`);
  return re.test(pathWithQuery);
}

/**
 * Evaluate longest-match Allow/Disallow precedence for a URL path + search.
 */
function isPathAllowed(robotsRules, pathWithQuery) {
  if (!robotsRules || robotsRules.length === 0) return true;
  let bestLen = -1;
  let allowed = true;

  for (const rule of robotsRules) {
    if (robotsPatternMatches(rule.pattern, pathWithQuery)) {
      if (rule.pattern.length > bestLen) {
        bestLen = rule.pattern.length;
        allowed = rule.type === 'allow';
      } else if (rule.pattern.length === bestLen && rule.type === 'allow') {
        allowed = true;
      }
    }
  }
  return allowed;
}

function normalizeCrawlUrl(rawHref, baseUrl) {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  if (/^(mailto:|tel:|javascript:|data:)/i.test(trimmed)) return null;

  let parsed;
  try {
    parsed = new URL(trimmed, baseUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  parsed.hash = '';

  const lowerPath = parsed.pathname.toLowerCase();
  const dotIdx = lowerPath.lastIndexOf('.');
  if (dotIdx !== -1 && SKIP_EXTENSIONS.has(lowerPath.slice(dotIdx))) {
    return null;
  }

  // Strip default trailing slash only for non-root paths to reduce duplicates
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }

  return parsed;
}

function isSameSiteOrigin(urlObj, siteOriginUrl) {
  const hostA = urlObj.hostname.toLowerCase().replace(/^www\./, '');
  const hostB = siteOriginUrl.hostname.toLowerCase().replace(/^www\./, '');
  return hostA === hostB;
}

function parseSitemapUrls(xmlText, siteOriginUrl) {
  const locs = [];
  const re = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
  let match;
  while ((match = re.exec(xmlText)) !== null) {
    const normalized = normalizeCrawlUrl(match[1], siteOriginUrl);
    if (normalized && isSameSiteOrigin(normalized, siteOriginUrl)) {
      locs.push(normalized.toString());
    }
    if (locs.length >= 60) break;
  }
  return locs;
}

function extractSchemaTypes(html) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const types = new Set();
  const invalidBlocks = [];
  let blockCount = 0;
  let match;

  while ((match = re.exec(html)) !== null) {
    const attrs = (match[1] || '').toLowerCase();
    if (!/type\s*=\s*["']?application\/ld\+json/i.test(attrs)) continue;
    blockCount += 1;
    const rawJson = (match[2] || '').trim();
    if (!rawJson) continue;

    try {
      const parsed = JSON.parse(rawJson);
      const collect = (node) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          node.forEach(collect);
          return;
        }
        if (typeof node['@type'] === 'string') {
          types.add(node['@type']);
        } else if (Array.isArray(node['@type'])) {
          node['@type'].forEach((t) => typeof t === 'string' && types.add(t));
        }
        if (Array.isArray(node['@graph'])) {
          node['@graph'].forEach(collect);
        }
      };
      collect(parsed);
    } catch {
      invalidBlocks.push(`JSON-LD block #${blockCount}`);
    }
  }

  return {
    blockCount,
    types: Array.from(types),
    invalidBlocks,
  };
}

function analyzeUrlStructure(urlStr) {
  const u = new URL(urlStr);
  const issues = [];
  const segments = u.pathname.split('/').filter(Boolean);

  if (/[A-Z]/.test(u.pathname)) {
    issues.push('Contains uppercase letters in path');
  }
  if (u.pathname.includes('_')) {
    issues.push('Uses underscores (_) instead of hyphens (-)');
  }
  if (segments.length > 4) {
    issues.push(`Deep folder depth (${segments.length} levels)`);
  }
  if (urlStr.length > 100) {
    issues.push(`Long URL (${urlStr.length} characters)`);
  }
  if (u.search) {
    issues.push('Contains query parameters (?)');
  }
  return issues;
}

function estimateContentQuality(wordCount, h2PlusCount, textToHtmlRatio) {
  if (wordCount < 150) {
    return {
      label: 'Thin',
      reason: `Estimate: ${wordCount} words in HTML (low readable depth)`,
      isEstimate: true,
    };
  }
  if (wordCount >= 450 && h2PlusCount >= 2 && textToHtmlRatio >= 0.08) {
    return {
      label: 'Good',
      reason: `Estimate: ${wordCount} words with ${h2PlusCount} subheadings`,
      isEstimate: true,
    };
  }
  return {
    label: 'Fair',
    reason: `Estimate: ${wordCount} words and ${h2PlusCount} subheadings`,
    isEstimate: true,
  };
}

function estimateSearchIntent(urlStr, title, h1Text, visibleText) {
  const u = new URL(urlStr);
  const pathLower = u.pathname.toLowerCase();
  const sample = `${pathLower} ${title} ${h1Text} ${visibleText.slice(0, 600)}`.toLowerCase();

  if (pathLower === '/' || /\b(about|contact|login|sign in|privacy|terms|careers)\b/.test(pathLower)) {
    return {
      intent: 'Navigational',
      reason: 'Estimate: Homepage or brand/utility URL pattern',
      isEstimate: true,
    };
  }
  if (/\b(pricing|buy|checkout|cart|order|subscribe|book a demo|start free trial|plans)\b/.test(sample)) {
    return {
      intent: 'Transactional',
      reason: 'Estimate: Action/pricing terms detected',
      isEstimate: true,
    };
  }
  if (/\b(best|top|vs|compare|comparison|review|reviews|alternative|alternatives|features|solutions)\b/.test(sample)) {
    return {
      intent: 'Commercial',
      reason: 'Estimate: Comparison or evaluation terms detected',
      isEstimate: true,
    };
  }
  return {
    intent: 'Informational',
    reason: 'Estimate: Explanatory/topic content signals',
    isEstimate: true,
  };
}

function computeKeywordDensity(visibleText, title) {
  const text = `${title || ''} ${visibleText || ''}`.toLowerCase();
  const tokens = text
    .replace(/['’]s\b/g, '')
    .split(/[^a-z0-9]+/i)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP_WORDS.has(w));

  const totalCleanWords = tokens.length;
  if (totalCleanWords === 0) return [];

  const counts = new Map();
  for (const tok of tokens) {
    counts.set(tok, (counts.get(tok) || 0) + 1);
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([word, count]) => ({
      word,
      count,
      densityPct: Math.round((count / totalCleanWords) * 1000) / 10,
    }));
}

function analyzeHtmlPage(res, siteOriginUrl) {
  const html = res.body || '';
  const finalUrl = res.finalUrl;
  const isHttps = finalUrl.startsWith('https://');

  const titles = extractTagBodies(html, 'title');
  const title = titles[0] || '';
  const metas = extractTags(html, 'meta');
  const links = extractTags(html, 'link');
  const anchors = extractTags(html, 'a');
  const imgs = extractTags(html, 'img');
  const scripts = extractTags(html, 'script');

  const metaByName = (name) => {
    const found = metas.find((m) => (m.name || '').toLowerCase() === name);
    return found ? (found.content || '') : '';
  };

  const description = metaByName('description');
  const viewport = metaByName('viewport');
  const robotsMeta = metaByName('robots').toLowerCase();
  const googlebotMeta = metaByName('googlebot').toLowerCase();
  const xRobotsTag = String(res.headers['x-robots-tag'] || '').toLowerCase();
  const hasNoindex = /\bnoindex\b/.test(robotsMeta) || /\bnoindex\b/.test(googlebotMeta) || /\bnoindex\b/.test(xRobotsTag);

  const canonicalTag = links.find((l) => {
    const rel = (l.rel || '').toLowerCase().split(/\s+/);
    return rel.includes('canonical') && l.href;
  });
  let canonicalHref = canonicalTag ? canonicalTag.href : null;
  let canonicalSelf = false;
  if (canonicalHref) {
    try {
      const resolvedCanon = new URL(canonicalHref, finalUrl);
      resolvedCanon.hash = '';
      const normFinal = new URL(finalUrl);
      normFinal.hash = '';
      canonicalSelf = resolvedCanon.toString().replace(/\/$/, '') === normFinal.toString().replace(/\/$/, '');
    } catch {
      canonicalSelf = false;
    }
  }

  // H1-H6 counts and hierarchy check
  const headingCounts = {};
  const headingOrder = [];
  for (let level = 1; level <= 6; level++) {
    const matches = extractTagBodies(html, `h${level}`).filter((t) => t.length > 0);
    headingCounts[`h${level}`] = matches.length;
    if (matches.length > 0) headingOrder.push(level);
  }
  const h1Texts = extractTagBodies(html, 'h1').filter((t) => t.length > 0);
  const skippedHeadings = [];
  for (let i = 1; i < headingOrder.length; i++) {
    if (headingOrder[i] - headingOrder[i - 1] > 1) {
      skippedHeadings.push(`H${headingOrder[i - 1]} -> H${headingOrder[i]}`);
    }
  }

  // Mobile friendliness checks
  const hasViewport = Boolean(viewport && /width\s*=\s*device-width/i.test(viewport));
  const disablesZoom = Boolean(viewport && (/user-scalable\s*=\s*(no|0)/i.test(viewport) || /maximum-scale\s*=\s*1(\.0)?\b/i.test(viewport)));
  const largeFixedElements = /<(?:table|iframe|div)\b[^>]*\bwidth\s*=\s*["']?([4-9]\d{2}|\d{4,})/i.test(html);

  // Mixed content on HTTPS pages
  let mixedContentCount = 0;
  if (isHttps) {
    for (const img of imgs) {
      if (img.src && /^http:\/\//i.test(img.src)) mixedContentCount += 1;
    }
    for (const sc of scripts) {
      if (sc.src && /^http:\/\//i.test(sc.src)) mixedContentCount += 1;
    }
    for (const lk of links) {
      if (lk.href && /^http:\/\//i.test(lk.href) && /(stylesheet|icon)/i.test(lk.rel || '')) {
        mixedContentCount += 1;
      }
    }
  }

  const schema = extractSchemaTypes(html);

  const missingAlt = imgs.filter((img) => !Object.prototype.hasOwnProperty.call(img, 'alt')).length;
  const emptyAlt = imgs.filter((img) => Object.prototype.hasOwnProperty.call(img, 'alt') && img.alt === '').length;

  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const visibleText = stripTagsToText(bodyMatch ? bodyMatch[1] : html);
  const words = visibleText ? visibleText.split(/\s+/).filter((w) => /[a-zA-Z0-9]/.test(w)) : [];
  const wordCount = words.length;
  const textToHtmlRatio = html.length > 0 ? visibleText.length / html.length : 0;

  const keywordDensity = computeKeywordDensity(visibleText, title);
  const internalLinks = [];
  const externalLinks = [];
  const seenInternal = new Set();
  const seenExternal = new Set();

  for (const a of anchors) {
    const normalized = normalizeCrawlUrl(a.href, finalUrl);
    if (!normalized) continue;
    const str = normalized.toString();
    if (isSameSiteOrigin(normalized, siteOriginUrl)) {
      if (!seenInternal.has(str)) {
        seenInternal.add(str);
        internalLinks.push(str);
      }
    } else if (!seenExternal.has(str)) {
      seenExternal.add(str);
      externalLinks.push(str);
    }
  }

  const h2PlusCount = (headingCounts.h2 || 0) + (headingCounts.h3 || 0);
  const urlIssues = analyzeUrlStructure(finalUrl);
  const contentQuality = estimateContentQuality(wordCount, h2PlusCount, textToHtmlRatio);
  const searchIntent = estimateSearchIntent(finalUrl, title, h1Texts[0] || '', visibleText);

  return {
    url: finalUrl,
    statusCode: res.statusCode,
    redirectChain: res.redirectChain || [],
    isHttps,
    mixedContentCount,
    title,
    titleLength: title.length,
    metaDescription: description,
    metaDescriptionLength: description.length,
    canonical: canonicalHref,
    canonicalSelf,
    hasNoindex,
    headings: headingCounts,
    h1Count: headingCounts.h1 || 0,
    skippedHeadings,
    viewport: {
      present: Boolean(viewport),
      hasDeviceWidth: hasViewport,
      disablesZoom,
      largeFixedElements,
    },
    schema,
    images: {
      total: imgs.length,
      missingAlt,
      emptyAlt,
    },
    wordCount,
    keywordDensity,
    internalLinksOut: internalLinks.length,
    externalLinksOut: externalLinks.length,
    discoveredInternalLinks: internalLinks,
    discoveredExternalLinks: externalLinks,
    urlIssues,
    contentQuality,
    searchIntent,
  };
}

/**
 * Crawl up to 25 same-site pages politely while obeying robots.txt and SSRF protection.
 */
async function crawlSite(host, options = {}) {
  const maxPages = Math.min(25, Math.max(1, Number(options.maxPages) || DEFAULT_MAX_PAGES));
  const startedAt = Date.now();
  const deadline = startedAt + CRAWL_BUDGET_MS;

  // 1. Fetch homepage first (prefer HTTPS, fall back to HTTP)
  let homeRes = null;
  try {
    homeRes = await safeFetch(`https://${host}/`, { maxBytes: MAX_HTML_BYTES });
  } catch (httpsErr) {
    try {
      homeRes = await safeFetch(`http://${host}/`, { maxBytes: MAX_HTML_BYTES });
    } catch (httpErr) {
      return {
        available: false,
        error: httpsErr.message || httpErr.message || 'Could not reach the site',
        pagesCrawled: 0,
        pages: [],
        problems: [],
        summary: { high: 0, medium: 0, low: 0, totalProblems: 0 },
      };
    }
  }

  // Check HTTP->HTTPS redirect and robots.txt in parallel (neither hammers a single path)
  const siteOriginUrl = new URL(homeRes.finalUrl);
  const siteOrigin = siteOriginUrl.origin;

  const [httpCheckRes, robotsFetchRes] = await Promise.allSettled([
    safeFetch(`http://${host}/`, { method: 'HEAD', maxBytes: 64 * 1024, timeoutMs: 3500 }),
    safeFetch(`${siteOrigin}/robots.txt`, {
      maxBytes: MAX_TEXT_BYTES,
      timeoutMs: 4000,
      acceptHeader: 'text/plain,*/*',
    }),
  ]);

  const httpRedirectCheck = httpCheckRes.status === 'fulfilled'
    ? {
      reachable: true,
      finalIsHttps: httpCheckRes.value.finalUrl.startsWith('https://'),
      redirectChain: httpCheckRes.value.redirectChain || [],
    }
    : { reachable: false, finalIsHttps: false, redirectChain: [] };

  let robotsFound = false;
  let robotsData = { rules: [], crawlDelaySec: null, sitemaps: [] };
  if (robotsFetchRes.status === 'fulfilled') {
    const rRes = robotsFetchRes.value;
    if (rRes.statusCode >= 200 && rRes.statusCode < 300 && !/^\s*<!doctype\s+html|<html\b/i.test(rRes.body || '')) {
      robotsFound = true;
      robotsData = parseRobotsTxt(rRes.body || '');
    }
  }

  // Respect robots.txt Crawl-delay politely
  const delayMs = robotsData.crawlDelaySec !== null
    ? Math.max(DEFAULT_DELAY_MS, Math.min(2000, Math.round(robotsData.crawlDelaySec * 1000)))
    : DEFAULT_DELAY_MS;

  // 3. Fetch and check XML sitemap
  const sitemapCandidates = [
    ...robotsData.sitemaps,
    `${siteOrigin}/sitemap.xml`,
  ];
  let sitemapFound = false;
  let sitemapUrl = null;
  let sitemapUrls = [];
  for (const smUrl of sitemapCandidates) {
    try {
      const parsedSm = new URL(smUrl);
      if (!isValidPublicHostname(parsedSm.hostname.toLowerCase())) continue;
      const smRes = await safeFetch(smUrl, {
        maxBytes: MAX_TEXT_BYTES,
        timeoutMs: 5000,
        acceptHeader: 'application/xml,text/xml,*/*',
      });
      if (smRes.statusCode >= 200 && smRes.statusCode < 300 && /<(?:urlset|sitemapindex)\b/i.test(smRes.body || '')) {
        sitemapFound = true;
        sitemapUrl = smRes.finalUrl;
        sitemapUrls = parseSitemapUrls(smRes.body || '', siteOriginUrl);
        break;
      }
    } catch {
      // Try next candidate
    }
  }

  // 4. BFS crawl up to maxPages obeying robots.txt
  const visited = new Set();
  const queued = new Set();
  const queue = [];
  const linkSources = new Map(); // targetUrl -> Set of source pages
  const externalLinkSources = new Map(); // externalUrl -> Set of source pages
  const skippedByRobots = [];
  const pages = [];
  const fetchFailures = [];

  const enqueue = (urlStr, sourcePage) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      return;
    }
    if (!isSameSiteOrigin(u, siteOriginUrl)) return;
    const norm = u.toString();
    if (sourcePage) {
      if (!linkSources.has(norm)) linkSources.set(norm, new Set());
      linkSources.get(norm).add(sourcePage);
    }
    if (visited.has(norm) || queued.has(norm)) return;

    const pathWithQuery = `${u.pathname}${u.search}`;
    if (!isPathAllowed(robotsData.rules, pathWithQuery)) {
      skippedByRobots.push(norm);
      return;
    }
    queued.add(norm);
    queue.push(norm);
  };

  // Start with the already-fetched homepage
  const homeNorm = normalizeCrawlUrl(homeRes.finalUrl, siteOrigin)?.toString() || `${siteOrigin}/`;
  visited.add(homeNorm);

  const homeAllowed = isPathAllowed(robotsData.rules, `${new URL(homeNorm).pathname}${new URL(homeNorm).search}`);
  if (!homeAllowed) {
    skippedByRobots.push(homeNorm);
  } else {
    const homePage = analyzeHtmlPage(homeRes, siteOriginUrl);
    pages.push(homePage);
    for (const lnk of homePage.discoveredInternalLinks) enqueue(lnk, homePage.url);
    for (const ext of homePage.discoveredExternalLinks) {
      if (!externalLinkSources.has(ext)) externalLinkSources.set(ext, new Set());
      externalLinkSources.get(ext).add(homePage.url);
    }
  }

  // Add sitemap URLs as backup seeds after homepage navigation links
  for (const smLink of sitemapUrls) {
    enqueue(smLink, null);
  }

  while (queue.length > 0 && pages.length < maxPages && Date.now() < deadline) {
    const nextUrl = queue.shift();
    if (visited.has(nextUrl)) continue;
    visited.add(nextUrl);

    await sleep(delayMs);
    if (Date.now() >= deadline) break;

    try {
      const res = await safeFetch(nextUrl, { maxBytes: MAX_HTML_BYTES, timeoutMs: 6500 });
      const ct = String(res.headers['content-type'] || '').toLowerCase();
      if (ct && !ct.includes('html') && !ct.includes('xhtml') && !ct.includes('text/plain')) {
        continue;
      }

      if (res.statusCode >= 400) {
        fetchFailures.push({
          url: nextUrl,
          statusCode: res.statusCode,
          sources: Array.from(linkSources.get(nextUrl) || []),
        });
        continue;
      }

      const pageAnalysis = analyzeHtmlPage(res, siteOriginUrl);
      pages.push(pageAnalysis);

      for (const lnk of pageAnalysis.discoveredInternalLinks) {
        enqueue(lnk, pageAnalysis.url);
      }
      for (const ext of pageAnalysis.discoveredExternalLinks) {
        if (!externalLinkSources.has(ext)) externalLinkSources.set(ext, new Set());
        externalLinkSources.get(ext).add(pageAnalysis.url);
      }
    } catch (err) {
      fetchFailures.push({
        url: nextUrl,
        statusCode: 0,
        error: err.message || 'Request failed',
        sources: Array.from(linkSources.get(nextUrl) || []),
      });
    }
  }

  // 5. Check up to 6 unique external links (distinct hosts) in parallel for broken links
  const brokenExternalLinks = [];
  const seenExtHosts = new Set();
  const externalCandidates = [];
  for (const extUrl of externalLinkSources.keys()) {
    try {
      const h = new URL(extUrl).hostname.toLowerCase();
      if (seenExtHosts.has(h)) continue;
      seenExtHosts.add(h);
      externalCandidates.push(extUrl);
      if (externalCandidates.length >= 6) break;
    } catch {
      // ignore invalid
    }
  }

  if (Date.now() < deadline && externalCandidates.length > 0) {
    const extResults = await Promise.allSettled(
      externalCandidates.map(async (extUrl) => {
        let extRes = await safeFetch(extUrl, { method: 'HEAD', timeoutMs: 3000, maxBytes: 64 * 1024 });
        if (extRes.statusCode === 405) {
          extRes = await safeFetch(extUrl, { method: 'GET', timeoutMs: 3000, maxBytes: 64 * 1024 });
        }
        return { extUrl, statusCode: extRes.statusCode };
      })
    );

    for (const item of extResults) {
      if (item.status !== 'fulfilled') continue;
      const { extUrl, statusCode } = item.value;
      if (statusCode >= 400 && statusCode !== 403 && statusCode !== 429) {
        brokenExternalLinks.push({
          url: extUrl,
          statusCode,
          sources: Array.from(externalLinkSources.get(extUrl) || []),
        });
      }
    }
  }

  // 6. Build categorized High / Medium / Low problems list
  const problems = [];
  const addProblem = (severity, category, page, title, detail, fix) => {
    problems.push({ severity, category, page, title, detail, fix });
  };

  // Site-wide technical checks
  if (!robotsFound) {
    addProblem(
      'Medium',
      'Technical',
      `${siteOrigin}/robots.txt`,
      'Missing robots.txt file',
      'No valid /robots.txt file was found.',
      'Publish a /robots.txt file allowing crawlers and listing your Sitemap URL.'
    );
  } else if (skippedByRobots.length > 0 && pages.length === 0) {
    addProblem(
      'High',
      'Technical',
      `${siteOrigin}/robots.txt`,
      'robots.txt blocks the entire site',
      'robots.txt disallows crawling the home page.',
      'Update Disallow rules in /robots.txt unless you intentionally want search engines blocked.'
    );
  }

  if (!sitemapFound) {
    addProblem(
      'Medium',
      'Technical',
      `${siteOrigin}/sitemap.xml`,
      'Missing or invalid XML sitemap',
      'Could not find a valid XML sitemap at /sitemap.xml or in robots.txt.',
      'Generate an XML sitemap listing your canonical pages and reference it in robots.txt.'
    );
  }

  if (!siteOrigin.startsWith('https://')) {
    addProblem(
      'High',
      'Technical',
      siteOrigin,
      'Site does not use HTTPS',
      'The site loaded over unencrypted HTTP instead of HTTPS.',
      'Install a free SSL certificate (Let\'s Encrypt or Cloudflare) and redirect all HTTP traffic to HTTPS.'
    );
  } else if (httpRedirectCheck && httpRedirectCheck.reachable && !httpRedirectCheck.finalIsHttps) {
    addProblem(
      'High',
      'Technical',
      `http://${host}/`,
      'HTTP does not redirect to HTTPS',
      'Visiting the plain HTTP version does not redirect visitors to HTTPS.',
      'Add a 301 permanent redirect from http:// to https:// on your web server.'
    );
  }

  // 404s & Broken links
  for (const fail of fetchFailures) {
    const srcText = fail.sources.length ? ` (linked from ${fail.sources.slice(0, 2).join(', ')})` : '';
    addProblem(
      fail.statusCode === 404 || fail.statusCode >= 500 ? 'High' : 'Medium',
      'Technical',
      fail.url,
      fail.statusCode ? `Broken internal page (HTTP ${fail.statusCode})` : 'Unreachable internal page',
      `Returning ${fail.statusCode || fail.error}${srcText}.`,
      'Fix the target page or update/remove the internal links pointing to this URL.'
    );
  }

  for (const extBroken of brokenExternalLinks) {
    addProblem(
      'Low',
      'Technical',
      extBroken.sources[0] || siteOrigin,
      `Broken outbound link (HTTP ${extBroken.statusCode})`,
      `Links to ${extBroken.url}, which returned HTTP ${extBroken.statusCode}.`,
      'Replace or remove the broken external link.'
    );
  }

  // Duplicate titles & descriptions across crawled pages
  const titleMap = new Map();
  const descMap = new Map();
  for (const p of pages) {
    if (p.title) {
      const k = p.title.toLowerCase().trim();
      if (!titleMap.has(k)) titleMap.set(k, []);
      titleMap.get(k).push(p.url);
    }
    if (p.metaDescription) {
      const k = p.metaDescription.toLowerCase().trim();
      if (!descMap.has(k)) descMap.set(k, []);
      descMap.get(k).push(p.url);
    }
  }

  const duplicateTitles = [];
  for (const [titleKey, urls] of titleMap.entries()) {
    if (urls.length > 1) {
      duplicateTitles.push({ title: pages.find((p) => p.title.toLowerCase().trim() === titleKey)?.title || titleKey, urls });
      addProblem(
        'Medium',
        'On-Page',
        urls.join(', '),
        `Duplicate title tag across ${urls.length} pages`,
        `Pages share the same <title>: "${urls.length} URLs".`,
        'Write a unique, descriptive <title> for each page so search engines can tell them apart.'
      );
    }
  }

  for (const [, urls] of descMap.entries()) {
    if (urls.length > 1) {
      addProblem(
        'Low',
        'On-Page',
        urls.join(', '),
        `Duplicate meta description across ${urls.length} pages`,
        `${urls.length} pages share the exact same meta description.`,
        'Give each important page its own summary in <meta name="description">.'
      );
    }
  }

  // Per-page Technical & On-Page checks
  for (const p of pages) {
    if (p.hasNoindex) {
      addProblem(
        'High',
        'Technical',
        p.url,
        'Page blocked by noindex',
        'Meta robots or X-Robots-Tag contains "noindex".',
        'Remove "noindex" if this page should appear in search results.'
      );
    }

    if (p.redirectChain.length >= 2) {
      addProblem(
        'Medium',
        'Technical',
        p.url,
        `Redirect chain (${p.redirectChain.length} hops)`,
        `Required ${p.redirectChain.length} redirects before loading final URL.`,
        'Update internal links to point directly to the final destination URL.'
      );
    }

    if (p.mixedContentCount > 0) {
      addProblem(
        'Medium',
        'Technical',
        p.url,
        `Mixed HTTP content on HTTPS page (${p.mixedContentCount} asset(s))`,
        'Found insecure http:// image, script, or stylesheet links on an HTTPS page.',
        'Change all asset URLs to https:// so browsers do not warn or block resources.'
      );
    }

    if (!p.canonical) {
      addProblem(
        'Low',
        'Technical',
        p.url,
        'Missing canonical tag',
        'No <link rel="canonical"> found on this page.',
        'Add <link rel="canonical" href="..."> pointing to the preferred URL.'
      );
    }

    if (!p.viewport.hasDeviceWidth) {
      addProblem(
        'High',
        'Technical',
        p.url,
        'Not mobile-friendly (missing viewport tag)',
        'Missing <meta name="viewport" content="width=device-width, initial-scale=1">.',
        'Add the standard responsive viewport meta tag inside <head>.'
      );
    } else if (p.viewport.disablesZoom || p.viewport.largeFixedElements) {
      addProblem(
        'Low',
        'Technical',
        p.url,
        'Mobile usability warning',
        p.viewport.disablesZoom
          ? 'Viewport disables pinch-zoom (user-scalable=no or maximum-scale=1).'
          : 'Detected wide fixed-width HTML attributes that can overflow mobile screens.',
        'Allow normal user zooming and use responsive CSS widths (max-width: 100%).'
      );
    }

    if (p.schema.invalidBlocks.length > 0) {
      addProblem(
        'Medium',
        'Technical',
        p.url,
        'Invalid JSON-LD schema markup',
        `Could not parse ${p.schema.invalidBlocks.join(', ')}.`,
        'Fix JSON syntax errors inside <script type="application/ld+json">.'
      );
    } else if (p.schema.blockCount === 0 && p.url === pages[0]?.url) {
      addProblem(
        'Low',
        'Technical',
        p.url,
        'No structured data (Schema markup) found',
        'No JSON-LD schema markup detected on the home page.',
        'Add Organization or WebSite JSON-LD schema markup to help search engines understand your brand.'
      );
    }

    // On-Page checks
    if (p.titleLength === 0) {
      addProblem(
        'High',
        'On-Page',
        p.url,
        'Missing page title',
        'The <title> tag is missing or empty.',
        'Add a unique <title> tag (30–60 characters) describing the page.'
      );
    } else if (p.titleLength < 30 || p.titleLength > 60) {
      addProblem(
        'Low',
        'On-Page',
        p.url,
        `Title length needs tuning (${p.titleLength} chars)`,
        p.titleLength < 30 ? 'Title is under 30 characters.' : 'Title exceeds 60 characters and may truncate in Google.',
        'Aim for 30 to 60 characters with your main topic near the front.'
      );
    }

    if (p.metaDescriptionLength === 0) {
      addProblem(
        'Medium',
        'On-Page',
        p.url,
        'Missing meta description',
        'No <meta name="description"> tag found.',
        'Add a 70–160 character meta description summarizing the page value.'
      );
    } else if (p.metaDescriptionLength < 70 || p.metaDescriptionLength > 160) {
      addProblem(
        'Low',
        'On-Page',
        p.url,
        `Meta description length (${p.metaDescriptionLength} chars)`,
        p.metaDescriptionLength < 70 ? 'Meta description is short (< 70 chars).' : 'Meta description is long (> 160 chars).',
        'Keep the key summary between 70 and 160 characters.'
      );
    }

    if (p.h1Count === 0) {
      addProblem(
        'High',
        'On-Page',
        p.url,
        'Missing H1 heading',
        'No <h1> tag found on this page.',
        'Add one clear <h1> heading describing the main topic of the page.'
      );
    } else if (p.h1Count > 1) {
      addProblem(
        'Medium',
        'On-Page',
        p.url,
        `Multiple H1 headings (${p.h1Count})`,
        `Found ${p.h1Count} <h1> tags.`,
        'Use one primary <h1> per page and <h2>–<h6> for sub-sections.'
      );
    }

    if (p.skippedHeadings.length > 0) {
      addProblem(
        'Low',
        'On-Page',
        p.url,
        'Skipped heading hierarchy',
        `Heading order skips levels (${p.skippedHeadings.join(', ')}).`,
        'Nest headings sequentially (H1 → H2 → H3) without skipping levels.'
      );
    }

    if (p.images.missingAlt > 0 || p.images.emptyAlt > 0) {
      const badCount = p.images.missingAlt + p.images.emptyAlt;
      addProblem(
        'Medium',
        'On-Page',
        p.url,
        `${badCount} image(s) missing alt text`,
        `${badCount} of ${p.images.total} images lack descriptive alt text.`,
        'Add concise alt="..." descriptions to meaningful images for accessibility and image SEO.'
      );
    }

    const overStuffed = p.keywordDensity.find((k) => k.densityPct > 4.5 && p.wordCount >= 80);
    if (overStuffed) {
      addProblem(
        'Medium',
        'On-Page',
        p.url,
        `High keyword density ("${overStuffed.word}" at ${overStuffed.densityPct}%)`,
        `The word "${overStuffed.word}" repeats ${overStuffed.count} times (${overStuffed.densityPct}%).`,
        'Use natural phrasing and synonyms instead of repeating the same word too often.'
      );
    }

    if (p.internalLinksOut === 0) {
      addProblem(
        'Medium',
        'On-Page',
        p.url,
        'No outgoing internal links',
        'This page has 0 links to other pages on your site.',
        'Add helpful internal links to related pages or guides so visitors and crawlers can navigate.'
      );
    }

    if (p.urlIssues.length > 0) {
      addProblem(
        'Low',
        'On-Page',
        p.url,
        'URL structure could be cleaner',
        p.urlIssues.join('; ') + '.',
        'Prefer short, lowercase, hyphen-separated URLs without extra query parameters.'
      );
    }

    if (p.contentQuality.label === 'Thin') {
      addProblem(
        'Medium',
        'On-Page',
        p.url,
        'Thin content (Estimate)',
        p.contentQuality.reason,
        'Add more helpful, detailed text (300+ words) or ensure content is not hidden behind client-only JavaScript.'
      );
    }
  }

  const sevRank = { High: 0, Medium: 1, Low: 2 };
  problems.sort((a, b) => (sevRank[a.severity] ?? 3) - (sevRank[b.severity] ?? 3));

  const summary = {
    high: problems.filter((x) => x.severity === 'High').length,
    medium: problems.filter((x) => x.severity === 'Medium').length,
    low: problems.filter((x) => x.severity === 'Low').length,
    totalProblems: problems.length,
  };

  return {
    available: true,
    siteOrigin,
    pagesCrawled: pages.length,
    maxPages,
    elapsedMs: Date.now() - startedAt,
    robots: {
      found: robotsFound,
      crawlDelaySec: robotsData.crawlDelaySec,
      skippedCount: skippedByRobots.length,
      sitemapsDeclared: robotsData.sitemaps,
    },
    sitemap: {
      found: sitemapFound,
      url: sitemapUrl,
      urlsFound: sitemapUrls.length,
    },
    https: {
      enabled: siteOrigin.startsWith('https://'),
      httpRedirectsToHttps: httpRedirectCheck?.finalIsHttps ?? null,
    },
    duplicateTitles,
    brokenLinksCount: fetchFailures.length + brokenExternalLinks.length,
    summary,
    problems,
    pages: pages.map((p) => ({
      url: p.url,
      statusCode: p.statusCode,
      redirectHops: p.redirectChain.length,
      title: p.title,
      titleLength: p.titleLength,
      metaDescriptionLength: p.metaDescriptionLength,
      h1Count: p.h1Count,
      headings: p.headings,
      wordCount: p.wordCount,
      topKeyword: p.keywordDensity[0] || null,
      keywordDensity: p.keywordDensity.slice(0, 3),
      imagesMissingAlt: p.images.missingAlt + p.images.emptyAlt,
      imagesTotal: p.images.total,
      internalLinksOut: p.internalLinksOut,
      schemaTypes: p.schema.types,
      mobileFriendly: p.viewport.hasDeviceWidth && !p.viewport.disablesZoom && !p.viewport.largeFixedElements,
      canonical: p.canonical,
      contentQuality: p.contentQuality,
      searchIntent: p.searchIntent,
    })),
  };
}

module.exports = {
  crawlSite,
  parseRobotsTxt,
  isPathAllowed,
  analyzeHtmlPage,
};
