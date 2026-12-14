'use strict';

const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 8000;
const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_TEXT_BYTES = 512 * 1024; // 512 KB for robots.txt / sitemap.xml

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.arpa',
  '.home',
  '.lan',
  '.corp',
  '.intranet',
  '.invalid',
  '.test',
];

const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and',
  'any', 'are', 'aren', 'as', 'at', 'be', 'because', 'been', 'before', 'being',
  'below', 'between', 'both', 'but', 'by', 'can', 'cannot', 'could', 'did',
  'didn', 'do', 'does', 'doesn', 'doing', 'don', 'down', 'during', 'each',
  'few', 'for', 'from', 'further', 'get', 'got', 'had', 'has', 'have', 'having',
  'he', 'her', 'here', 'hers', 'herself', 'him', 'himself', 'his', 'how', 'i',
  'if', 'in', 'into', 'is', 'isn', 'it', 'its', 'itself', 'just', 'let', 'like',
  'll', 'make', 'may', 'me', 'more', 'most', 'must', 'my', 'myself', 'need',
  'new', 'no', 'nor', 'not', 'now', 'of', 'off', 'on', 'once', 'one', 'only',
  'or', 'other', 'our', 'ours', 'ourselves', 'out', 'over', 'own', 'page',
  're', 'really', 'right', 's', 'same', 'see', 'she', 'should', 'so', 'some',
  'such', 't', 'take', 'than', 'that', 'the', 'their', 'theirs', 'them',
  'themselves', 'then', 'there', 'these', 'they', 'this', 'those', 'through',
  'to', 'too', 'under', 'until', 'up', 'us', 'use', 'used', 'using', 've',
  'very', 'want', 'was', 'way', 'we', 'well', 'were', 'what', 'when', 'where',
  'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'won', 'work',
  'would', 'you', 'your', 'yours', 'yourself', 'yourselves', 'com', 'www',
  'http', 'https', 'org', 'net', 'home', 'menu', 'skip', 'content', 'click',
  'learn', 'read', 'sign', 'log', 'login', 'privacy', 'terms', 'cookie',
  'cookies', 'copyright', 'reserved', 'rights', 'all', 'next', 'previous',
]);

/**
 * Validate and normalize user input into a public domain name.
 * Returns { ok: true, host, rootDomain } or { ok: false, error }.
 */
function normalizePublicDomain(rawInput) {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'Please enter a website link or domain name.' };
  }
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\x00-\x1f]/.test(trimmed)) {
    return { ok: false, error: 'Please enter a valid domain name (for example, example.com).' };
  }

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'That link does not look like a valid website address.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http and https website links are supported.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Links with usernames or passwords are not allowed.' };
  }

  const host = parsed.hostname.replace(/\.+$/, '').toLowerCase();
  if (!isValidPublicHostname(host)) {
    return {
      ok: false,
      error: 'Please enter a valid public domain name. Localhost, IP addresses, and internal domains are blocked.',
    };
  }

  const rootDomain = host.startsWith('www.') && host.split('.').length > 2
    ? host.slice(4)
    : host;

  return { ok: true, host, rootDomain };
}

/**
 * Check syntactic validity of a public domain hostname (rejects IPs, localhost, internal suffixes).
 */
function isValidPublicHostname(host) {
  if (!host || host.length > 253) return false;
  const bare = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) !== 0) return false;
  if (host === 'localhost') return false;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;

  const labels = host.split('.');
  if (labels.length < 2) return false;

  const labelRe = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  for (const label of labels) {
    if (!labelRe.test(label)) return false;
  }

  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /^\d+$/.test(tld)) return false;
  return true;
}

/**
 * Convert an IPv4 string to a 32-bit unsigned integer, or null if invalid.
 */
function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function isPublicIPv4(ip) {
  const n = ipv4ToInt(ip);
  if (n === null) return false;

  const inRange = (cidrBase, prefix) => {
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (n & mask) === (ipv4ToInt(cidrBase) & mask);
  };

  if (inRange('0.0.0.0', 8)) return false;       // "This" network
  if (inRange('10.0.0.0', 8)) return false;      // Private RFC1918
  if (inRange('100.64.0.0', 10)) return false;   // Carrier-grade NAT
  if (inRange('127.0.0.0', 8)) return false;     // Loopback
  if (inRange('169.254.0.0', 16)) return false;  // Link-local / cloud metadata
  if (inRange('172.16.0.0', 12)) return false;   // Private RFC1918
  if (inRange('192.0.0.0', 24)) return false;    // IETF protocol assignments
  if (inRange('192.0.2.0', 24)) return false;    // TEST-NET-1
  if (inRange('192.88.99.0', 24)) return false;  // 6to4 relay anycast
  if (inRange('192.168.0.0', 16)) return false;  // Private RFC1918
  if (inRange('198.18.0.0', 15)) return false;   // Benchmarking
  if (inRange('198.51.100.0', 24)) return false; // TEST-NET-2
  if (inRange('203.0.113.0', 24)) return false;  // TEST-NET-3
  if (inRange('224.0.0.0', 4)) return false;     // Multicast
  if (inRange('240.0.0.0', 4)) return false;     // Reserved & broadcast
  return true;
}

/**
 * Expand an IPv6 string into eight 16-bit integer groups.
 */
function parseIPv6Groups(rawIp) {
  const ip = rawIp.split('%')[0].toLowerCase();
  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side) => {
    if (!side) return [];
    const tokens = side.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = ipv4ToInt(tok);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSide(halves[0]);
  if (!left) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSide(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function isPublicIPv6(ip) {
  const g = parseIPv6Groups(ip);
  if (!g) return false;

  const isAllZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // Unspecified (::) and Loopback (::1)
  if (isAllZeroPrefix && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) {
    return false;
  }
  // IPv4-mapped (::ffff:0:0/96) or IPv4-compatible (::/96)
  if (isAllZeroPrefix && (g[5] === 0xffff || g[5] === 0)) {
    const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isPublicIPv4(v4);
  }
  // NAT64 (64:ff9b::/96 and 64:ff9b:1::/48)
  if (g[0] === 0x0064 && g[1] === 0xff9b && (g[2] === 0 || g[2] === 0x0001)) return false;
  // Discard (100::/64)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false;
  // Teredo / Documentation / Benchmarking / ORCHID
  if (g[0] === 0x2001) {
    if (g[1] === 0x0000 || g[1] === 0x0002 || g[1] === 0x0db8) return false;
    if ((g[1] & 0xfff0) === 0x0010) return false;
  }
  // 6to4 (2002::/16)
  if (g[0] === 0x2002) return false;
  // Unique Local Address (fc00::/7)
  if ((g[0] & 0xfe00) === 0xfc00) return false;
  // Link-local (fe80::/10)
  if ((g[0] & 0xffc0) === 0xfe80) return false;
  // Multicast (ff00::/8)
  if ((g[0] & 0xff00) === 0xff00) return false;

  return true;
}

function isPublicIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isPublicIPv4(ip);
  if (family === 6) return isPublicIPv6(ip);
  return false;
}

/**
 * Resolve DNS and ensure EVERY returned IP is public.
 * Compatible with Node's http.request custom `lookup` signature (both single and `all: true`).
 */
function safeLookup(hostname, options, callback) {
  const opts = typeof options === 'function' ? {} : (options || {});
  const cb = typeof options === 'function' ? options : callback;

  if (!isValidPublicHostname(hostname.replace(/\.+$/, '').toLowerCase())) {
    cb(new Error('Blocked non-public hostname'));
    return;
  }

  dns.lookup(hostname, { all: true, verbatim: true })
    .then((records) => {
      if (!records || records.length === 0) {
        cb(new Error(`Could not resolve domain ${hostname}`));
        return;
      }
      for (const rec of records) {
        if (!isPublicIp(rec.address)) {
          cb(new Error('Blocked private or internal IP address'));
          return;
        }
      }
      if (opts.all) {
        cb(null, records);
      } else {
        cb(null, records[0].address, records[0].family);
      }
    })
    .catch((err) => cb(err));
}

/**
 * Perform a single HTTP/HTTPS request with custom DNS lookup, size limit, and timeout.
 */
function singleSafeGet(targetUrl, { timeoutMs, maxBytes, acceptHeader, method = 'GET' }) {
  return new Promise((resolve, reject) => {
    const mod = targetUrl.protocol === 'https:' ? https : http;
    let settled = false;

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = mod.request(
      targetUrl,
      {
        method,
        lookup: safeLookup,
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'WebsiteViewBot/1.0 (+https://github.com/website-view)',
          'Accept': acceptHeader || 'text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'identity',
        },
      },
      (res) => {
        const status = res.statusCode || 0;

        // Handle redirects manually so we validate every hop before connecting
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (!settled) {
            settled = true;
            resolve({ redirect: res.headers.location, statusCode: status, headers: res.headers });
          }
          return;
        }

        if (method === 'HEAD') {
          res.resume();
          if (!settled) {
            settled = true;
            resolve({
              statusCode: status,
              headers: res.headers,
              body: '',
              byteLength: 0,
              finalUrl: targetUrl.toString(),
            });
          }
          return;
        }

        const contentLen = Number(res.headers['content-length'] || 0);
        if (contentLen > maxBytes) {
          res.destroy();
          finishErr(new Error(`Page is larger than ${Math.round(maxBytes / 1024)} KB limit`));
          return;
        }

        const chunks = [];
        let total = 0;

        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            finishErr(new Error(`Response exceeded ${Math.round(maxBytes / 1024)} KB size limit`));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            statusCode: status,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            byteLength: total,
            finalUrl: targetUrl.toString(),
          });
        });

        res.on('error', finishErr);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });

    req.on('error', finishErr);
    req.end();
  });
}

/**
 * Fetch a URL safely, validating redirects against SSRF rules and recording redirectChain.
 */
async function safeFetch(startUrl, options = {}) {
  const maxBytes = options.maxBytes || MAX_HTML_BYTES;
  const timeoutMs = options.timeoutMs || FETCH_TIMEOUT_MS;
  const method = options.method || 'GET';
  const deadline = Date.now() + timeoutMs;
  const redirectChain = [];

  let current = new URL(startUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') {
      throw new Error('Blocked unsupported redirect protocol');
    }
    const cleanHost = current.hostname.replace(/\.+$/, '').toLowerCase();
    if (!isValidPublicHostname(cleanHost)) {
      throw new Error('Blocked redirect to non-public domain or IP address');
    }

    const remaining = Math.max(1000, deadline - Date.now());
    if (Date.now() >= deadline) {
      throw new Error('Request timed out');
    }

    const res = await singleSafeGet(current, {
      timeoutMs: remaining,
      maxBytes,
      acceptHeader: options.acceptHeader,
      method,
    });

    if (res.redirect) {
      if (hop === MAX_REDIRECTS) {
        throw new Error('Too many redirects');
      }
      const nextUrl = new URL(res.redirect, current);
      redirectChain.push({
        statusCode: res.statusCode,
        from: current.toString(),
        to: nextUrl.toString(),
      });
      current = nextUrl;
      continue;
    }

    return {
      ...res,
      redirectChain,
    };
  }

  throw new Error('Too many redirects');
}

// --- HTML parsing helpers ---

function decodeHtmlEntities(str) {
  if (!str) return '';
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    '#39': "'",
    nbsp: ' ',
    ndash: '-',
    mdash: '-',
    rsquo: "'",
    lsquo: "'",
    rdquo: '"',
    ldquo: '"',
    hellip: '...',
    copy: '(c)',
    reg: '(R)',
    trade: 'TM',
  };
  return str.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z0-9]+);/g, (full, code) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const cp = parseInt(code.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    }
    if (code.startsWith('#')) {
      const cp = parseInt(code.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    }
    const lower = code.toLowerCase();
    return Object.prototype.hasOwnProperty.call(named, lower) ? named[lower] : full;
  });
}

function parseAttributes(attrString) {
  const attrs = {};
  const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrString)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeHtmlEntities(val).trim();
  }
  return attrs;
}

function stripTagsToText(html) {
  if (!html) return '';
  return decodeHtmlEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/?(?:div|p|br|hr|li|ul|ol|h[1-6]|section|article|header|footer|nav|aside|main|tr|td|th|blockquote|pre)\b[^>]*>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTags(html, tagName) {
  const re = new RegExp(`<${tagName}\\b([^>]*)>`, 'gi');
  const results = [];
  let match;
  while ((match = re.exec(html)) !== null) {
    results.push(parseAttributes(match[1] || ''));
  }
  return results;
}

function extractTagBodies(html, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const results = [];
  let match;
  while ((match = re.exec(html)) !== null) {
    results.push(stripTagsToText(match[1]));
  }
  return results;
}

/**
 * Extract 1-, 2-, 3-, and 4-word keywords and phrases from visible page text, title, and headings.
 */
function extractKeywordGroups(visibleText, title, headings) {
  const segments = [title, ...(headings || []), ...(String(visibleText || '').split(/[.!?;|\r\n•·]+/))].filter(Boolean);
  const isCleanWord = (w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP_WORDS.has(w);
  const isConnector = (w) => ['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with'].includes(w);

  const maps = {
    1: new Map(),
    2: new Map(),
    3: new Map(),
    4: new Map(),
  };

  for (const seg of segments) {
    const tokens = seg
      .toLowerCase()
      .replace(/['’]s\b/g, '')
      .split(/[^a-z0-9]+/i)
      .filter((t) => t.length >= 1);

    for (let i = 0; i < tokens.length; i++) {
      const w1 = tokens[i];
      if (!isCleanWord(w1)) continue;

      // 1-word
      maps[1].set(w1, (maps[1].get(w1) || 0) + 1);

      // 2-word
      if (i + 1 < tokens.length && isCleanWord(tokens[i + 1])) {
        const bi = `${w1} ${tokens[i + 1]}`;
        maps[2].set(bi, (maps[2].get(bi) || 0) + 1);
      }

      // 3-word
      if (i + 2 < tokens.length) {
        const w2 = tokens[i + 1];
        const w3 = tokens[i + 2];
        if (isCleanWord(w3) && (isCleanWord(w2) || isConnector(w2))) {
          const tri = `${w1} ${w2} ${w3}`;
          maps[3].set(tri, (maps[3].get(tri) || 0) + 1);
        }
      }

      // 4-word
      if (i + 3 < tokens.length) {
        const w2 = tokens[i + 1];
        const w3 = tokens[i + 2];
        const w4 = tokens[i + 3];
        const middleClean = (isCleanWord(w2) ? 1 : 0) + (isCleanWord(w3) ? 1 : 0);
        if (
          isCleanWord(w4) &&
          (isCleanWord(w2) || isConnector(w2)) &&
          (isCleanWord(w3) || isConnector(w3)) &&
          middleClean >= 1
        ) {
          const quad = `${w1} ${w2} ${w3} ${w4}`;
          maps[4].set(quad, (maps[4].get(quad) || 0) + 1);
        }
      }
    }
  }

  const pickTop = (map, wordCount, limit = 10) => {
    const all = Array.from(map.entries())
      .map(([term, count]) => ({ term, count, words: wordCount, type: wordCount > 1 ? 'phrase' : 'keyword' }))
      .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
    const repeated = all.filter((x) => x.count >= 2);
    const chosen = repeated.length >= Math.min(4, limit) ? repeated : all;
    return chosen.slice(0, limit);
  };

  return {
    oneWord: pickTop(maps[1], 1, 10),
    twoWord: pickTop(maps[2], 2, 10),
    threeWord: pickTop(maps[3], 3, 10),
    fourWord: pickTop(maps[4], 4, 10),
  };
}

function extractTopKeywords(visibleText, title, headings) {
  const groups = extractKeywordGroups(visibleText, title, headings);
  const combined = [
    ...groups.twoWord.slice(0, 3),
    ...groups.threeWord.slice(0, 3),
    ...groups.fourWord.slice(0, 2),
    ...groups.oneWord.slice(0, 4),
  ];

  const picked = [];
  const seen = new Set();
  for (const item of combined) {
    if (seen.has(item.term)) continue;
    seen.add(item.term);
    picked.push({ term: item.term, count: item.count, words: item.words, type: item.type });
    if (picked.length >= 10) break;
  }
  return picked;
}

/**
 * Generate plain-English content ideas from extracted keywords (explicitly without search volume).
 */
function buildContentIdeas(keywords) {
  if (!keywords || keywords.length === 0) return [];

  const templates = [
    (term) => ({
      title: `Beginner's guide to ${term}`,
      angle: `Explain what ${term} is, who it helps, and how to get started step by step.`,
    }),
    (term) => ({
      title: `Common mistakes with ${term} (and how to fix them)`,
      angle: `Answer the questions new visitors have when comparing options around ${term}.`,
    }),
    (term) => ({
      title: `How to choose the right ${term} for your needs`,
      angle: `Provide a clear comparison checklist covering pricing, setup, and trade-offs.`,
    }),
    (term) => ({
      title: `${term} FAQ: top questions answered simply`,
      angle: `Turn customer support and sales questions about ${term} into a clear FAQ page.`,
    }),
    (term) => ({
      title: `Real examples and use cases for ${term}`,
      angle: `Show concrete before-and-after results or practical workflows using ${term}.`,
    }),
    (term) => ({
      title: `${term} checklist: what to review before you start`,
      angle: `Give readers a quick, scannable list they can bookmark or share.`,
    }),
  ];

  const ideas = [];
  const limit = Math.min(keywords.length, 6);
  for (let i = 0; i < limit; i++) {
    const kw = keywords[i].term;
    const built = templates[i % templates.length](kw);
    ideas.push({
      keyword: kw,
      title: built.title,
      angle: built.angle,
      hasSearchVolume: false,
    });
  }
  return ideas;
}

/**
 * Run all 12 homepage SEO checks, extract top keywords, and build content ideas.
 */
async function analyzeSiteSeo(host) {
  let usedHttps = true;
  let homeRes = null;
  let fetchError = null;

  try {
    homeRes = await safeFetch(`https://${host}/`, { maxBytes: MAX_HTML_BYTES });
  } catch (httpsErr) {
    // Fallback to HTTP to check whether the site works without HTTPS
    try {
      homeRes = await safeFetch(`http://${host}/`, { maxBytes: MAX_HTML_BYTES });
      usedHttps = false;
    } catch (httpErr) {
      fetchError = httpsErr.message || httpErr.message || 'Could not load home page';
    }
  }

  if (!homeRes) {
    return {
      available: false,
      error: fetchError || 'Could not load home page',
      checks: [],
      keywords: [],
      contentIdeas: [],
      contentIdeasNote: 'Not available because the home page could not be loaded.',
    };
  }

  const finalUrl = homeRes.finalUrl || (usedHttps ? `https://${host}/` : `http://${host}/`);
  const finalIsHttps = finalUrl.startsWith('https://');
  const html = homeRes.body || '';
  const contentType = String(homeRes.headers['content-type'] || '').toLowerCase();

  if (contentType && !contentType.includes('html') && !contentType.includes('xml') && !contentType.includes('text')) {
    return {
      available: false,
      error: `Home page returned unsupported content type (${contentType})`,
      checks: [],
      keywords: [],
      contentIdeas: [],
      contentIdeasNote: 'Not available because the home page did not return HTML.',
    };
  }

  // Parse core elements
  const titles = extractTagBodies(html, 'title');
  const title = titles[0] || '';
  const metas = extractTags(html, 'meta');
  const links = extractTags(html, 'link');
  const h1s = extractTagBodies(html, 'h1').filter((t) => t.length > 0);
  const h2s = extractTagBodies(html, 'h2').filter((t) => t.length > 0);
  const imgs = extractTags(html, 'img');

  const metaByName = (name) => {
    const found = metas.find((m) => (m.name || '').toLowerCase() === name);
    return found ? (found.content || '') : null;
  };
  const metaByProp = (prop) => {
    const found = metas.find((m) => (m.property || '').toLowerCase() === prop);
    return found ? (found.content || '') : null;
  };

  const description = metaByName('description');
  const viewport = metaByName('viewport');
  const robotsMeta = (metaByName('robots') || '').toLowerCase();
  const googlebotMeta = (metaByName('googlebot') || '').toLowerCase();
  const xRobotsTag = String(homeRes.headers['x-robots-tag'] || '').toLowerCase();

  const canonicalLink = links.find((l) => {
    const rel = (l.rel || '').toLowerCase().split(/\s+/);
    return rel.includes('canonical') && l.href;
  });

  const ogTitle = metaByProp('og:title');
  const ogDesc = metaByProp('og:description');
  const ogImage = metaByProp('og:image');
  const ogSiteName = metaByProp('og:site_name');
  const twitterCard = metaByName('twitter:card');
  const twitterTitle = metaByName('twitter:title');
  const twitterDesc = metaByName('twitter:description');
  const twitterImage = metaByName('twitter:image');

  const totalImages = imgs.length;
  const imagesWithoutAlt = imgs.filter((img) => !Object.prototype.hasOwnProperty.call(img, 'alt') || img.alt === '').length;

  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const visibleText = stripTagsToText(bodyMatch ? bodyMatch[1] : html);
  const words = visibleText ? visibleText.split(/\s+/).filter((w) => /[a-zA-Z0-9]/.test(w)) : [];
  const wordCount = words.length;

  // Fetch robots.txt and sitemap.xml in parallel from the resolved origin
  const origin = new URL(finalUrl).origin;
  const [robotsResult, defaultSitemapResult] = await Promise.allSettled([
    safeFetch(`${origin}/robots.txt`, { maxBytes: MAX_TEXT_BYTES, timeoutMs: 5000, acceptHeader: 'text/plain,*/*' }),
    safeFetch(`${origin}/sitemap.xml`, { maxBytes: MAX_TEXT_BYTES, timeoutMs: 5000, acceptHeader: 'application/xml,text/xml,*/*' }),
  ]);

  let robotsOk = false;
  let robotsDetail = 'robots.txt not found (HTTP 404 or unreachable)';
  let robotsBlocksAll = false;
  let sitemapHintFromRobots = null;

  if (robotsResult.status === 'fulfilled' && robotsResult.value.statusCode >= 200 && robotsResult.value.statusCode < 300) {
    const rText = robotsResult.value.body || '';
    if (!/^\s*<!doctype\s+html|<html\b/i.test(rText)) {
      robotsOk = true;
      robotsDetail = `Found robots.txt (${rText.split(/\r?\n/).length} lines)`;
      if (/user-agent:\s*\*[\s\S]*?disallow:\s*\/\s*($|\r?\n)/i.test(rText)) {
        robotsBlocksAll = true;
        robotsDetail = 'robots.txt exists, but "Disallow: /" blocks search engines from the entire site.';
      }
      const smMatch = rText.match(/^\s*sitemap:\s*(https?:\/\/\S+)/im);
      if (smMatch) sitemapHintFromRobots = smMatch[1].trim();
    }
  }

  let sitemapRes = defaultSitemapResult.status === 'fulfilled' ? defaultSitemapResult.value : null;
  let sitemapUrlChecked = `${origin}/sitemap.xml`;
  if (
    (!sitemapRes || sitemapRes.statusCode < 200 || sitemapRes.statusCode >= 300) &&
    sitemapHintFromRobots
  ) {
    try {
      const hintParsed = new URL(sitemapHintFromRobots);
      if (isValidPublicHostname(hintParsed.hostname.replace(/\.+$/, '').toLowerCase())) {
        sitemapRes = await safeFetch(sitemapHintFromRobots, {
          maxBytes: MAX_TEXT_BYTES,
          timeoutMs: 5000,
          acceptHeader: 'application/xml,text/xml,*/*',
        });
        sitemapUrlChecked = sitemapHintFromRobots;
      }
    } catch {
      // Ignore invalid or unreachable sitemap hint
    }
  }

  let sitemapOk = false;
  let sitemapDetail = 'No sitemap.xml found at /sitemap.xml';
  if (sitemapRes && sitemapRes.statusCode >= 200 && sitemapRes.statusCode < 300) {
    const sText = sitemapRes.body || '';
    if (/<(?:urlset|sitemapindex)\b/i.test(sText)) {
      sitemapOk = true;
      sitemapDetail = `Valid XML sitemap found (${new URL(sitemapUrlChecked).pathname})`;
    } else {
      sitemapDetail = 'Responded with HTTP 200, but content does not look like a standard XML sitemap.';
    }
  }

  // Build all 12 checks with clear status + actionable tips
  const checks = [];

  // 1. HTTPS
  checks.push({
    id: 'https',
    label: 'HTTPS encryption',
    status: finalIsHttps ? 'pass' : 'fail',
    value: finalIsHttps ? 'Enabled' : 'Not using HTTPS',
    tip: finalIsHttps
      ? 'Your home page loads securely over HTTPS.'
      : 'Turn on HTTPS with an SSL certificate (for example, Let\'s Encrypt or Cloudflare) and redirect HTTP to HTTPS.',
  });

  // 2. Title length
  const titleLen = title.length;
  let titleStatus = 'pass';
  let titleTip = 'Good length. Keep your most important keyword near the start.';
  if (!titleLen) {
    titleStatus = 'fail';
    titleTip = 'Add a clear <title> tag (around 30 to 60 characters) describing what your site does.';
  } else if (titleLen < 30) {
    titleStatus = 'warn';
    titleTip = `Your title is short (${titleLen} characters). Aim for 30 to 60 characters so search results show more context.`;
  } else if (titleLen > 60) {
    titleStatus = 'warn';
    titleTip = `Your title is ${titleLen} characters and may get cut off in Google results. Trim it to about 50–60 characters.`;
  }
  checks.push({
    id: 'title',
    label: 'Page title length',
    status: titleStatus,
    value: titleLen ? `${titleLen} chars: "${title.slice(0, 90)}${title.length > 90 ? '...' : ''}"` : 'Missing',
    tip: titleTip,
  });

  // 3. Meta description
  const descLen = description ? description.length : 0;
  let descStatus = 'pass';
  let descTip = 'Good meta description length.';
  if (description === null || descLen === 0) {
    descStatus = 'fail';
    descTip = 'Add a <meta name="description"> tag (70 to 160 characters) to encourage people to click from search results.';
  } else if (descLen < 70) {
    descStatus = 'warn';
    descTip = `Meta description is short (${descLen} characters). Expand it to 70–160 characters with a clear summary.`;
  } else if (descLen > 160) {
    descStatus = 'warn';
    descTip = `Meta description is ${descLen} characters and may be cut off. Keep the key message inside the first 155 characters.`;
  }
  checks.push({
    id: 'description',
    label: 'Meta description',
    status: descStatus,
    value: descLen ? `${descLen} chars` : 'Missing',
    tip: descTip,
  });

  // 4. One H1
  let h1Status = 'pass';
  let h1Tip = 'Exactly one H1 heading is present.';
  if (h1s.length === 0) {
    h1Status = 'fail';
    h1Tip = 'Add one main <h1> heading near the top of the page so visitors and search engines know the page topic.';
  } else if (h1s.length > 1) {
    h1Status = 'warn';
    h1Tip = `Found ${h1s.length} H1 headings. Use one main <h1> for the page title and <h2>/<h3> for sub-sections.`;
  }
  checks.push({
    id: 'h1',
    label: 'One H1 heading',
    status: h1Status,
    value: h1s.length === 1 ? `1 H1: "${h1s[0].slice(0, 70)}${h1s[0].length > 70 ? '...' : ''}"` : `${h1s.length} found`,
    tip: h1Tip,
  });

  // 5. Viewport tag
  const hasViewport = Boolean(viewport && /width\s*=\s*device-width/i.test(viewport));
  checks.push({
    id: 'viewport',
    label: 'Mobile viewport tag',
    status: hasViewport ? 'pass' : (viewport ? 'warn' : 'fail'),
    value: viewport || 'Missing',
    tip: hasViewport
      ? 'Mobile viewport meta tag is set properly.'
      : 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> so the page scales well on phones.',
  });

  // 6. Noindex
  const hasNoindex =
    /\bnoindex\b/i.test(robotsMeta) ||
    /\bnoindex\b/i.test(googlebotMeta) ||
    /\bnoindex\b/i.test(xRobotsTag);
  checks.push({
    id: 'noindex',
    label: 'Search indexing allowed',
    status: hasNoindex ? 'fail' : 'pass',
    value: hasNoindex ? 'noindex detected' : 'Indexable (no noindex tag)',
    tip: hasNoindex
      ? 'Remove "noindex" from your meta robots tag or X-Robots-Tag header if you want Google to show this page.'
      : 'No noindex tag is blocking search engines from indexing your home page.',
  });

  // 7. Canonical link
  checks.push({
    id: 'canonical',
    label: 'Canonical link',
    status: canonicalLink ? 'pass' : 'warn',
    value: canonicalLink ? canonicalLink.href : 'Missing',
    tip: canonicalLink
      ? 'Canonical URL is defined to prevent duplicate URL issues.'
      : 'Add <link rel="canonical" href="..."> pointing to your preferred home page URL.',
  });

  // 8. Image alt text
  let altStatus = 'pass';
  let altTip = 'All images on the home page have alt text.';
  if (totalImages === 0) {
    altTip = 'No <img> tags found on the home page.';
  } else if (imagesWithoutAlt > 0) {
    altStatus = 'warn';
    altTip = `${imagesWithoutAlt} of ${totalImages} images are missing descriptive alt text. Add alt="..." to describe important images for screen readers and image search.`;
  }
  checks.push({
    id: 'imageAlt',
    label: 'Image alt text',
    status: altStatus,
    value: totalImages === 0 ? '0 images' : `${totalImages - imagesWithoutAlt}/${totalImages} have alt text`,
    tip: altTip,
  });

  // 9. Open Graph tags
  const ogPresent = [ogTitle && 'og:title', ogDesc && 'og:description', ogImage && 'og:image'].filter(Boolean);
  let ogStatus = 'pass';
  let ogTip = 'Core Open Graph tags are present for social link previews.';
  if (ogPresent.length === 0) {
    ogStatus = 'warn';
    ogTip = 'Add og:title, og:description, and og:image meta tags so shared links look clean on social apps.';
  } else if (ogPresent.length < 3) {
    ogStatus = 'warn';
    const missing = ['og:title', 'og:description', 'og:image'].filter((k) => !ogPresent.includes(k));
    ogTip = `Add missing Open Graph tag(s): ${missing.join(', ')} for complete social previews.`;
  }
  checks.push({
    id: 'openGraph',
    label: 'Open Graph tags',
    status: ogStatus,
    value: ogPresent.length ? `${ogPresent.length}/3 core tags (${ogPresent.join(', ')})` : 'Missing',
    tip: ogTip,
  });

  // 10. Word count
  let wordStatus = 'pass';
  let wordTip = 'Your home page has enough readable text for search engines to understand the topic.';
  if (wordCount < 100) {
    wordStatus = 'warn';
    wordTip = `Only ${wordCount} words found in HTML. If your site uses JavaScript to render content, make sure key text is server-rendered, or add clearer explanatory copy.`;
  } else if (wordCount < 300) {
    wordStatus = 'warn';
    wordTip = `Found ${wordCount} words. Adding more helpful details (300+ words) can help visitors and search engines understand what you offer.`;
  }
  checks.push({
    id: 'wordCount',
    label: 'Home page word count',
    status: wordStatus,
    value: `${wordCount} words`,
    tip: wordTip,
  });

  // 11. robots.txt
  checks.push({
    id: 'robotsTxt',
    label: 'robots.txt file',
    status: robotsOk && !robotsBlocksAll ? 'pass' : (robotsBlocksAll ? 'fail' : 'warn'),
    value: robotsDetail,
    tip: robotsBlocksAll
      ? 'Your robots.txt blocks all search crawlers with "Disallow: /". Remove that rule unless the site is private.'
      : (robotsOk
        ? 'robots.txt is reachable and allows crawling.'
        : 'Add a simple /robots.txt file pointing crawlers to your sitemap.'),
  });

  // 12. sitemap.xml
  checks.push({
    id: 'sitemapXml',
    label: 'sitemap.xml file',
    status: sitemapOk ? 'pass' : 'warn',
    value: sitemapDetail,
    tip: sitemapOk
      ? 'XML sitemap is present and valid.'
      : 'Publish an XML sitemap at /sitemap.xml and submit it in Google Search Console.',
  });

  const keywordGroups = extractKeywordGroups(visibleText, title, [...h1s, ...h2s]);
  const keywords = extractTopKeywords(visibleText, title, [...h1s, ...h2s]);
  const contentIdeas = buildContentIdeas(keywords);

  return {
    available: true,
    finalUrl,
    statusCode: homeRes.statusCode,
    meta: {
      title,
      description: description || '',
      canonical: canonicalLink ? canonicalLink.href : '',
      ogTitle: ogTitle || '',
      ogDescription: ogDesc || '',
      ogImage: ogImage || '',
      ogSiteName: ogSiteName || '',
      twitterCard: twitterCard || '',
      twitterTitle: twitterTitle || '',
      twitterDescription: twitterDesc || '',
      twitterImage: twitterImage || '',
    },
    checks,
    keywords,
    keywordGroups,
    contentIdeas,
    contentIdeasNote: 'Ideas generated from words found on your home page — no search volume data.',
  };
}

module.exports = {
  normalizePublicDomain,
  isValidPublicHostname,
  isPublicIp,
  safeFetch,
  analyzeSiteSeo,
  extractTopKeywords,
  extractKeywordGroups,
  buildContentIdeas,
  decodeHtmlEntities,
  parseAttributes,
  stripTagsToText,
  extractTags,
  extractTagBodies,
  STOP_WORDS,
};
