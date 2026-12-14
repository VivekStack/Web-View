'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { normalizePublicDomain, analyzeSiteSeo } = require('./seo');
const { crawlSite } = require('./crawler');

// Load .env without overriding existing environment variables
function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT) || 3000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CACHE_ITEMS = 500;
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 10;
const TRANCO_MIN_INTERVAL_MS = 1200; // Strict <= 1 request/second between Tranco responses and next request

// Simple bounded 24-hour TTL cache
class TtlCache {
  constructor(ttlMs, maxEntries) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.store = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    // Refresh insertion order for LRU behavior
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs,
    });
  }
}

const reportCache = new TtlCache(CACHE_TTL_MS, MAX_CACHE_ITEMS);
const pagespeedCache = new TtlCache(CACHE_TTL_MS, MAX_CACHE_ITEMS);
const crawlCache = new TtlCache(CACHE_TTL_MS, MAX_CACHE_ITEMS);
const rankCache = new TtlCache(CACHE_TTL_MS, MAX_CACHE_ITEMS);
const cfTopCache = new TtlCache(CACHE_TTL_MS, 50);

const ALLOWED_RANK_COUNTRIES = new Set([
  'GLOBAL', 'US', 'IN', 'GB', 'CA', 'AU', 'DE', 'FR', 'JP', 'BR', 'SG',
]);

// Sliding-window rate limiter (10 requests/minute per visitor IP)
const visitorHits = new Map();

function getClientIp(req) {
  if (process.env.TRUST_PROXY === 'true') {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
  }
  return req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (visitorHits.get(ip) || []).filter((ts) => ts > cutoff);

  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    const retryAfterSec = Math.max(1, Math.ceil((recent[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
    visitorHits.set(ip, recent);
    return { allowed: false, retryAfterSec, remaining: 0 };
  }

  recent.push(now);
  visitorHits.set(ip, recent);
  return { allowed: true, retryAfterSec: 0, remaining: RATE_LIMIT_MAX_REQUESTS - recent.length };
}

// Periodically prune stale IP entries so the map stays small
setInterval(() => {
  const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS;
  for (const [ip, hits] of visitorHits.entries()) {
    const active = hits.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      visitorHits.delete(ip);
    } else {
      visitorHits.set(ip, active);
    }
  }
}, RATE_LIMIT_WINDOW_MS).unref();

// Helper for external API JSON fetches with timeout
async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        'User-Agent': 'WebsiteView/1.0',
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json, rawText: text };
  } finally {
    clearTimeout(timer);
  }
}

// Strict 1 req/sec serialized queue for Tranco
let trancoQueue = Promise.resolve();
let lastTrancoCompletedAt = 0;

function scheduleTrancoRequest(fn) {
  const run = trancoQueue.then(async () => {
    const waitMs = Math.max(0, TRANCO_MIN_INTERVAL_MS - (Date.now() - lastTrancoCompletedAt));
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    try {
      return await fn();
    } finally {
      lastTrancoCompletedAt = Date.now();
    }
  });
  trancoQueue = run.catch(() => { });
  return run;
}

// 1. Domain Rating (Ahrefs free API)
async function getAhrefsDomainRating(rootDomain) {
  const key = (process.env.AHREFS_KEY || '').trim();
  const base = {
    available: false,
    value: null,
    attribution: 'Domain Rating by Ahrefs',
    attributionUrl: 'https://ahrefs.com/',
  };

  if (!key) {
    return { ...base, reason: 'AHREFS_KEY is not set in .env' };
  }

  try {
    const url = `https://api.ahrefs.com/v3/public/domain-rating-free?target=${encodeURIComponent(rootDomain)}`;
    const res = await fetchJsonWithTimeout(
      url,
      {
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
        },
      },
      8000
    );

    if (!res.ok || !res.json) {
      return { ...base, reason: `Ahrefs API returned HTTP ${res.status}` };
    }

    const rawDr =
      res.json?.domain_rating?.domain_rating ??
      res.json?.domain_rating ??
      res.json?.dr ??
      null;

    if (typeof rawDr !== 'number' || !Number.isFinite(rawDr)) {
      return { ...base, reason: 'No Domain Rating returned for this domain' };
    }

    return {
      ...base,
      available: true,
      value: Math.round(rawDr * 10) / 10,
      ahrefsRank: typeof res.json?.domain_rating?.ahrefs_rank === 'number'
        ? res.json.domain_rating.ahrefs_rank
        : null,
    };
  } catch (err) {
    return { ...base, reason: err.name === 'AbortError' ? 'Ahrefs request timed out' : 'Ahrefs request failed' };
  }
}

// 2. Authority score 0-10 (Open PageRank — NOT Moz DA or PA)
async function getOpenPageRank(rootDomain) {
  const key = (process.env.OPR_KEY || '').trim();
  const base = {
    available: false,
    value: null,
    scaleMax: 10,
    note: 'Open PageRank (0–10). This is NOT Moz DA or PA.',
  };

  if (!key) {
    return { ...base, reason: 'OPR_KEY is not set in .env' };
  }

  try {
    const url = `https://openpagerank.keywordseverywhere.com/api/v1.0/getPageRank?domains[]=${encodeURIComponent(rootDomain)}`;
    const res = await fetchJsonWithTimeout(
      url,
      {
        headers: {
          'API-OPR': key,
          Accept: 'application/json',
        },
      },
      8000
    );

    const item = res.json?.response?.[0];
    if (!res.ok || !item || item.status_code !== 200) {
      return { ...base, reason: `Open PageRank returned status ${item?.status_code || res.status}` };
    }

    const score = typeof item.page_rank_decimal === 'number'
      ? item.page_rank_decimal
      : (typeof item.page_rank_integer === 'number' ? item.page_rank_integer : null);

    const parsedRank = Number(String(item.rank || '').replace(/,/g, ''));
    const globalRank = Number.isFinite(parsedRank) && parsedRank > 0 ? Math.round(parsedRank) : null;

    if (score === null || !Number.isFinite(score)) {
      return { ...base, globalRank, reason: 'No Open PageRank score available for this domain' };
    }

    return {
      ...base,
      available: true,
      value: Math.round(score * 100) / 100,
      globalRank,
    };
  } catch (err) {
    return { ...base, reason: err.name === 'AbortError' ? 'Open PageRank timed out' : 'Open PageRank request failed' };
  }
}

// 3b. Cloudflare Radar global / country top-100 popularity rank (free token)
async function getCloudflareRank(rootDomain, country = 'GLOBAL') {
  const loc = ALLOWED_RANK_COUNTRIES.has(String(country).toUpperCase())
    ? String(country).toUpperCase()
    : 'GLOBAL';
  const token = (process.env.CLOUDFLARE_RADAR_TOKEN || '').trim();
  const base = {
    available: false,
    country: loc,
    rank: null,
    displayRank: null,
    source: 'Cloudflare Radar',
  };

  if (!token) {
    return {
      ...base,
      reason: loc === 'GLOBAL'
        ? 'CLOUDFLARE_RADAR_TOKEN is not set in .env'
        : 'Country rank requires free CLOUDFLARE_RADAR_TOKEN in .env',
    };
  }

  try {
    if (loc === 'GLOBAL') {
      const url = `https://api.cloudflare.com/client/v4/radar/ranking/domain/${encodeURIComponent(rootDomain)}`;
      const res = await fetchJsonWithTimeout(
        url,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
        8000
      );
      if (!res.ok || !res.json?.success) {
        return { ...base, reason: `Cloudflare Radar returned HTTP ${res.status}` };
      }
      const details = res.json?.result?.details_0;
      if (typeof details?.rank === 'number' && Number.isFinite(details.rank)) {
        return {
          ...base,
          available: true,
          rank: details.rank,
          displayRank: `#${details.rank.toLocaleString()}`,
        };
      }
      if (details?.bucket) {
        return {
          ...base,
          available: true,
          rank: null,
          displayRank: `Top ${String(details.bucket).replace(/^top_?/i, '')}`,
        };
      }
      return { ...base, reason: 'Not ranked in Cloudflare Radar global dataset' };
    }

    let topDomains = cfTopCache.get(loc);
    if (!topDomains) {
      const url = `https://api.cloudflare.com/client/v4/radar/ranking/top?location=${encodeURIComponent(loc)}&limit=100`;
      const res = await fetchJsonWithTimeout(
        url,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
        8000
      );
      if (!res.ok || !res.json?.success || !Array.isArray(res.json?.result?.top_0)) {
        return { ...base, reason: `Cloudflare Radar returned HTTP ${res.status}` };
      }
      topDomains = res.json.result.top_0;
      cfTopCache.set(loc, topDomains);
    }

    const found = topDomains.find((item) => String(item.domain || '').toLowerCase() === rootDomain);
    if (!found || typeof found.rank !== 'number') {
      return { ...base, reason: `Not in Cloudflare Radar top 100 for ${loc}` };
    }

    return {
      ...base,
      available: true,
      rank: found.rank,
      displayRank: `#${found.rank.toLocaleString()} (${loc})`,
    };
  } catch (err) {
    return {
      ...base,
      reason: err.name === 'AbortError' ? 'Cloudflare Radar timed out' : 'Cloudflare Radar request failed',
    };
  }
}

function buildGlobalPopularityRank(tranco, opr, cfGlobal) {
  if (tranco && tranco.available && tranco.latestRank !== null) {
    return {
      available: true,
      country: 'GLOBAL',
      latestRank: tranco.latestRank,
      displayRank: `#${tranco.latestRank.toLocaleString()}`,
      latestDate: tranco.latestDate,
      source: 'Tranco',
      history: tranco.history || [],
      note: 'Global popularity rank (lower = more popular). This is a rank, NOT a visitor count.',
    };
  }

  if (opr && opr.globalRank) {
    return {
      available: true,
      country: 'GLOBAL',
      latestRank: opr.globalRank,
      displayRank: `#${opr.globalRank.toLocaleString()}`,
      latestDate: null,
      source: 'Open PageRank',
      history: [],
      note: 'Global rank across all indexed domains. This is a rank, NOT a visitor count.',
    };
  }

  if (cfGlobal && cfGlobal.available) {
    return {
      available: true,
      country: 'GLOBAL',
      latestRank: cfGlobal.rank,
      displayRank: cfGlobal.displayRank,
      latestDate: null,
      source: 'Cloudflare Radar',
      history: [],
      note: 'Global popularity rank. This is a rank, NOT a visitor count.',
    };
  }

  return {
    available: false,
    country: 'GLOBAL',
    latestRank: null,
    displayRank: null,
    latestDate: null,
    source: null,
    history: [],
    note: 'Global popularity rank — NOT a visitor count.',
    reason: 'Not ranked in Tranco global list (add valid OPR_KEY or CLOUDFLARE_RADAR_TOKEN for broader ranking)',
  };
}

// 3. Popularity rank and recent history (Tranco, max 1 req/sec)
async function getTrancoRank(rootDomain) {
  const base = {
    available: false,
    latestRank: null,
    latestDate: null,
    history: [],
    note: 'Popularity rank (lower = more popular). This is a rank, NOT a visitor count.',
  };

  try {
    let res = await scheduleTrancoRequest(() =>
      fetchJsonWithTimeout(
        `https://tranco-list.eu/api/ranks/domain/${encodeURIComponent(rootDomain)}`,
        { headers: { Accept: 'application/json' } },
        12000
      )
    );

    if (res.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      res = await scheduleTrancoRequest(() =>
        fetchJsonWithTimeout(
          `https://tranco-list.eu/api/ranks/domain/${encodeURIComponent(rootDomain)}`,
          { headers: { Accept: 'application/json' } },
          10000
        )
      );
    }

    if (!res.ok) {
      return {
        ...base,
        reason: res.status === 404
          ? 'Domain is not ranked in the recent Tranco top list'
          : `Tranco returned HTTP ${res.status}`,
      };
    }

    if (!res.json || !Array.isArray(res.json.ranks) || res.json.ranks.length === 0) {
      return { ...base, reason: 'Domain is not ranked in the recent Tranco top list' };
    }

    const cleaned = res.json.ranks
      .filter((r) => r && typeof r.date === 'string' && typeof r.rank === 'number' && Number.isFinite(r.rank))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (cleaned.length === 0) {
      return { ...base, reason: 'No valid rank history returned' };
    }

    const latest = cleaned[cleaned.length - 1];
    return {
      ...base,
      available: true,
      latestRank: latest.rank,
      latestDate: latest.date,
      history: cleaned,
    };
  } catch (err) {
    return { ...base, reason: err.name === 'AbortError' ? 'Tranco request timed out' : 'Tranco request failed' };
  }
}

// Compute human-readable domain age from registration date
function formatDomainAge(isoDateStr) {
  const reg = new Date(isoDateStr);
  if (Number.isNaN(reg.getTime())) return null;
  const now = new Date();
  if (reg > now) return null;

  let years = now.getUTCFullYear() - reg.getUTCFullYear();
  let months = now.getUTCMonth() - reg.getUTCMonth();
  let days = now.getUTCDate() - reg.getUTCDate();

  if (days < 0) {
    months -= 1;
    const prevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
    days += prevMonth.getUTCDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  const parts = [];
  if (years > 0) parts.push(`${years} ${years === 1 ? 'year' : 'years'}`);
  if (months > 0) parts.push(`${months} ${months === 1 ? 'month' : 'months'}`);
  if (years === 0 && months === 0) parts.push(`${days} ${days === 1 ? 'day' : 'days'}`);
  return parts.join(', ');
}

// 4. Domain registration date and age (RDAP)
async function getRdapInfo(rootDomain) {
  const base = {
    available: false,
    registeredAt: null,
    age: null,
    queriedDomain: rootDomain,
  };

  const labels = rootDomain.split('.');
  const candidates = [rootDomain];
  // If user entered a subdomain like docs.stripe.com, fall back to parent domain for RDAP
  if (labels.length > 2) {
    candidates.push(labels.slice(1).join('.'));
  }

  for (const candidate of candidates) {
    if (candidate.split('.').length < 2) continue;
    try {
      const res = await fetchJsonWithTimeout(
        `https://rdap.org/domain/${encodeURIComponent(candidate)}`,
        { headers: { Accept: 'application/rdap+json, application/json' } },
        10000
      );

      if (!res.ok || !res.json) continue;

      const events = Array.isArray(res.json.events) ? res.json.events : [];
      const regEvent = events.find(
        (ev) => typeof ev?.eventAction === 'string' && ev.eventAction.toLowerCase() === 'registration'
      );

      if (regEvent && typeof regEvent.eventDate === 'string') {
        const parsed = new Date(regEvent.eventDate);
        if (!Number.isNaN(parsed.getTime())) {
          return {
            available: true,
            registeredAt: parsed.toISOString().slice(0, 10),
            age: formatDomainAge(regEvent.eventDate),
            queriedDomain: candidate,
          };
        }
      }

      return { ...base, queriedDomain: candidate, reason: 'Registration date not disclosed by registry' };
    } catch {
      // Try next candidate or fall through
    }
  }

  return { ...base, reason: 'RDAP lookup failed or unavailable for this domain' };
}

const MOZ_USAGE_PATH = path.join(__dirname, '.moz-usage.json');
const MOZ_MONTHLY_LIMIT = 50;

function readMozUsage() {
  const currentMonth = new Date().toISOString().slice(0, 7);
  try {
    if (fs.existsSync(MOZ_USAGE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(MOZ_USAGE_PATH, 'utf8'));
      if (parsed && parsed.month === currentMonth && Number.isFinite(parsed.count)) {
        return { month: currentMonth, count: Math.max(0, parsed.count) };
      }
    }
  } catch {
    // Ignore corrupt file and reset for current month
  }
  return { month: currentMonth, count: 0 };
}

function incrementMozUsage() {
  const usage = readMozUsage();
  usage.count += 1;
  try {
    fs.writeFileSync(MOZ_USAGE_PATH, JSON.stringify(usage, null, 2), 'utf8');
  } catch {
    // Non-fatal if filesystem is read-only
  }
  return usage;
}

// 4b. Moz DA & PA (free tier: 50 checks per month)
async function getMozMetrics(rootDomain) {
  const key = (process.env.MOZ_KEY || '').trim();
  const usage = readMozUsage();
  const base = {
    available: false,
    da: null,
    pa: null,
    monthlyUsed: usage.count,
    monthlyLimit: MOZ_MONTHLY_LIMIT,
  };

  if (!key) {
    return { ...base, reason: 'MOZ_KEY is not set in .env' };
  }

  if (usage.count >= MOZ_MONTHLY_LIMIT) {
    return { ...base, reason: `Monthly free Moz limit reached (${MOZ_MONTHLY_LIMIT}/${MOZ_MONTHLY_LIMIT} checks used)` };
  }

  try {
    const res = await fetchJsonWithTimeout(
      'https://api.moz.com/jsonrpc',
      {
        method: 'POST',
        headers: {
          'x-moz-token': key,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `webview-${Date.now()}`,
          method: 'data.site.metrics.fetch',
          params: {
            data: {
              site_query: {
                query: rootDomain,
                scope: 'domain',
              },
            },
          },
        }),
      },
      9000
    );

    if (!res.ok || !res.json || res.json.error) {
      const msg = res.json?.error?.message || `Moz API returned HTTP ${res.status}`;
      return { ...base, reason: msg };
    }

    const updatedUsage = incrementMozUsage();
    const metrics =
      res.json?.result?.site_metrics ??
      res.json?.result?.results_by_site?.[0]?.site_metrics ??
      res.json?.result ??
      null;

    const da = typeof metrics?.domain_authority === 'number' ? Math.round(metrics.domain_authority) : null;
    const pa = typeof metrics?.page_authority === 'number' ? Math.round(metrics.page_authority) : null;

    if (da === null && pa === null) {
      return {
        ...base,
        monthlyUsed: updatedUsage.count,
        reason: 'Moz returned no DA/PA scores for this domain',
      };
    }

    return {
      available: true,
      da,
      pa,
      monthlyUsed: updatedUsage.count,
      monthlyLimit: MOZ_MONTHLY_LIMIT,
    };
  } catch (err) {
    return {
      ...base,
      reason: err.name === 'AbortError' ? 'Moz request timed out' : 'Moz request failed',
    };
  }
}

function formatByteSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

async function fetchSinglePageSpeedStrategy(host, strategy, key) {
  const targetUrl = `https://${host}/`;
  const apiUrl =
    'https://www.googleapis.com/pagespeedonline/v5/runPagespeed' +
    `?url=${encodeURIComponent(targetUrl)}` +
    `&strategy=${encodeURIComponent(strategy)}` +
    '&category=performance' +
    '&category=seo' +
    `&key=${encodeURIComponent(key)}`;

  const res = await fetchJsonWithTimeout(apiUrl, { headers: { Accept: 'application/json' } }, 28000);
  if (!res.ok || !res.json?.lighthouseResult?.categories) {
    const apiMsg = res.json?.error?.message;
    return { available: false, reason: apiMsg || `PageSpeed (${strategy}) returned HTTP ${res.status}` };
  }

  const cats = res.json.lighthouseResult.categories;
  const audits = res.json.lighthouseResult.audits || {};
  const perfRaw = cats.performance?.score;
  const seoRaw = cats.seo?.score;
  const byteWeight = audits['total-byte-weight']?.numericValue;

  // INP strictly from real-user CrUX field data (loadingExperience), never faked from lab data
  const fieldInp = res.json?.loadingExperience?.metrics?.INTERACTION_TO_NEXT_PAINT?.percentile;
  const inpMs = typeof fieldInp === 'number' && Number.isFinite(fieldInp) ? Math.round(fieldInp) : null;

  return {
    available: typeof perfRaw === 'number' || typeof seoRaw === 'number',
    performanceScore: typeof perfRaw === 'number' ? Math.round(perfRaw * 100) : null,
    seoScore: typeof seoRaw === 'number' ? Math.round(seoRaw * 100) : null,
    lcp: audits['largest-contentful-paint']?.displayValue || null,
    cls: audits['cumulative-layout-shift']?.displayValue || null,
    fcp: audits['first-contentful-paint']?.displayValue || null,
    pageSizeBytes: typeof byteWeight === 'number' ? Math.round(byteWeight) : null,
    pageSizeLabel: formatByteSize(byteWeight),
    inpMs,
  };
}

// 5. Mobile & Desktop speed, LCP, CLS, page size, and real-user INP (Google PageSpeed Insights v5)
async function getPageSpeed(host) {
  const key = (process.env.PAGESPEED_KEY || '').trim();
  const base = {
    available: false,
    performanceScore: null,
    seoScore: null,
    metrics: null,
    mobile: null,
    desktop: null,
  };

  if (!key) {
    return { ...base, reason: 'PAGESPEED_KEY is not set in .env' };
  }

  try {
    const [mobRes, deskRes] = await Promise.allSettled([
      fetchSinglePageSpeedStrategy(host, 'mobile', key),
      fetchSinglePageSpeedStrategy(host, 'desktop', key),
    ]);

    const mobile = mobRes.status === 'fulfilled'
      ? mobRes.value
      : { available: false, reason: 'Mobile PageSpeed request failed' };
    const desktop = deskRes.status === 'fulfilled'
      ? deskRes.value
      : { available: false, reason: 'Desktop PageSpeed request failed' };

    const anyAvailable = Boolean(mobile.available || desktop.available);
    return {
      available: anyAvailable,
      performanceScore: mobile.available ? mobile.performanceScore : (desktop.performanceScore ?? null),
      seoScore: mobile.available ? mobile.seoScore : (desktop.seoScore ?? null),
      metrics: mobile.available
        ? { fcp: mobile.fcp, lcp: mobile.lcp, cls: mobile.cls }
        : (desktop.available ? { fcp: desktop.fcp, lcp: desktop.lcp, cls: desktop.cls } : null),
      mobile,
      desktop,
      reason: anyAvailable ? undefined : (mobile.reason || desktop.reason || 'PageSpeed unavailable'),
    };
  } catch (err) {
    return {
      ...base,
      reason: err.name === 'AbortError' ? 'PageSpeed test timed out' : 'PageSpeed request failed',
    };
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function serveStatic(res, filePath, contentType) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';",
    });
    res.end(data);
  });
}

async function handleApiReport(req, res, urlObj) {
  const limit = checkRateLimit(req);
  if (!limit.allowed) {
    sendJson(
      res,
      429,
      { error: `Rate limit reached (10 requests per minute). Please wait ${limit.retryAfterSec} seconds.` },
      { 'Retry-After': String(limit.retryAfterSec) }
    );
    return;
  }

  const parsed = normalizePublicDomain(urlObj.searchParams.get('domain') || '');
  if (!parsed.ok) {
    sendJson(res, 400, { error: parsed.error });
    return;
  }

  const { host, rootDomain } = parsed;
  const cached = reportCache.get(host);
  if (cached) {
    sendJson(res, 200, { ...cached, cached: true });
    return;
  }

  const [ahrefsRes, oprRes, mozRes, trancoRes, cfGlobalRes, rdapRes, seoRes] = await Promise.allSettled([
    getAhrefsDomainRating(rootDomain),
    getOpenPageRank(rootDomain),
    getMozMetrics(rootDomain),
    getTrancoRank(rootDomain),
    getCloudflareRank(rootDomain, 'GLOBAL'),
    getRdapInfo(rootDomain),
    analyzeSiteSeo(host),
  ]);

  const oprVal = oprRes.status === 'fulfilled'
    ? oprRes.value
    : { available: false, value: null, globalRank: null, scaleMax: 10, note: 'Open PageRank (0–10). This is NOT Moz DA or PA.', reason: 'Lookup failed' };
  const trancoVal = trancoRes.status === 'fulfilled'
    ? trancoRes.value
    : { available: false, latestRank: null, latestDate: null, history: [], note: 'Global popularity rank — NOT a visitor count.', reason: 'Lookup failed' };
  const cfGlobalVal = cfGlobalRes.status === 'fulfilled' ? cfGlobalRes.value : null;

  const report = {
    domain: host,
    rootDomain,
    generatedAt: new Date().toISOString(),
    cached: false,
    domainRating: ahrefsRes.status === 'fulfilled'
      ? ahrefsRes.value
      : { available: false, value: null, attribution: 'Domain Rating by Ahrefs', attributionUrl: 'https://ahrefs.com/', reason: 'Lookup failed' },
    authorityScore: oprVal,
    moz: mozRes.status === 'fulfilled'
      ? mozRes.value
      : { available: false, da: null, pa: null, monthlyUsed: 0, monthlyLimit: MOZ_MONTHLY_LIMIT, reason: 'Lookup failed' },
    popularityRank: buildGlobalPopularityRank(trancoVal, oprVal, cfGlobalVal),
    registration: rdapRes.status === 'fulfilled'
      ? rdapRes.value
      : { available: false, registeredAt: null, age: null, reason: 'Lookup failed' },
    seo: seoRes.status === 'fulfilled'
      ? seoRes.value
      : { available: false, error: 'Home page SEO check failed', checks: [], keywords: [], contentIdeas: [] },
    unavailableMetrics: [
      { label: 'Real visitor numbers and traffic sources', value: 'Not available' },
      { label: 'Backlink count', value: 'Not available' },
      { label: 'Backlink profile', value: 'Not available in free version' },
      { label: 'Toxic links', value: 'Not available in free version' },
      { label: 'Competitor backlinks', value: 'Not available in free version' },
      { label: 'Competitor keywords', value: 'Not available in free version' },
    ],
  };

  reportCache.set(host, report);
  sendJson(res, 200, report);
}

async function handleApiPageSpeed(req, res, urlObj) {
  const limit = checkRateLimit(req);
  if (!limit.allowed) {
    sendJson(
      res,
      429,
      { error: `Rate limit reached (10 requests per minute). Please wait ${limit.retryAfterSec} seconds.` },
      { 'Retry-After': String(limit.retryAfterSec) }
    );
    return;
  }

  const parsed = normalizePublicDomain(urlObj.searchParams.get('domain') || '');
  if (!parsed.ok) {
    sendJson(res, 400, { error: parsed.error });
    return;
  }

  const { host } = parsed;
  const cached = pagespeedCache.get(host);
  if (cached) {
    sendJson(res, 200, { ...cached, cached: true });
    return;
  }

  const result = await getPageSpeed(host);
  const payload = { domain: host, cached: false, ...result };
  pagespeedCache.set(host, payload);
  sendJson(res, 200, payload);
}

async function handleApiCrawl(req, res, urlObj) {
  const limit = checkRateLimit(req);
  if (!limit.allowed) {
    sendJson(
      res,
      429,
      { error: `Rate limit reached (10 requests per minute). Please wait ${limit.retryAfterSec} seconds.` },
      { 'Retry-After': String(limit.retryAfterSec) }
    );
    return;
  }

  const parsed = normalizePublicDomain(urlObj.searchParams.get('domain') || '');
  if (!parsed.ok) {
    sendJson(res, 400, { error: parsed.error });
    return;
  }

  const { host } = parsed;
  const cached = crawlCache.get(host);
  if (cached) {
    sendJson(res, 200, { ...cached, cached: true });
    return;
  }

  const result = await crawlSite(host);
  const payload = { domain: host, cached: false, ...result };
  crawlCache.set(host, payload);
  sendJson(res, 200, payload);
}

async function handleApiRank(req, res, urlObj) {
  const limit = checkRateLimit(req);
  if (!limit.allowed) {
    sendJson(
      res,
      429,
      { error: `Rate limit reached (10 requests per minute). Please wait ${limit.retryAfterSec} seconds.` },
      { 'Retry-After': String(limit.retryAfterSec) }
    );
    return;
  }

  const parsed = normalizePublicDomain(urlObj.searchParams.get('domain') || '');
  if (!parsed.ok) {
    sendJson(res, 400, { error: parsed.error });
    return;
  }

  const rawCountry = String(urlObj.searchParams.get('country') || 'GLOBAL').toUpperCase();
  if (!ALLOWED_RANK_COUNTRIES.has(rawCountry)) {
    sendJson(res, 400, { error: 'Unsupported country code.' });
    return;
  }

  const { host, rootDomain } = parsed;
  const cacheKey = `${rootDomain}:${rawCountry}`;
  const cached = rankCache.get(cacheKey);
  if (cached) {
    sendJson(res, 200, { ...cached, cached: true });
    return;
  }

  let payload;
  if (rawCountry === 'GLOBAL') {
    const cachedRep = reportCache.get(host);
    if (cachedRep?.popularityRank) {
      payload = { domain: host, ...cachedRep.popularityRank };
    } else {
      const [trancoRes, oprRes, cfRes] = await Promise.allSettled([
        getTrancoRank(rootDomain),
        getOpenPageRank(rootDomain),
        getCloudflareRank(rootDomain, 'GLOBAL'),
      ]);
      const built = buildGlobalPopularityRank(
        trancoRes.status === 'fulfilled' ? trancoRes.value : null,
        oprRes.status === 'fulfilled' ? oprRes.value : null,
        cfRes.status === 'fulfilled' ? cfRes.value : null
      );
      payload = { domain: host, ...built };
    }
  } else {
    const cfCountry = await getCloudflareRank(rootDomain, rawCountry);
    payload = {
      domain: host,
      country: rawCountry,
      available: cfCountry.available,
      latestRank: cfCountry.rank,
      displayRank: cfCountry.displayRank,
      source: cfCountry.source,
      note: `Country rank (${rawCountry}) — NOT a visitor count.`,
      reason: cfCountry.reason,
    };
  }

  rankCache.set(cacheKey, payload);
  sendJson(res, 200, { ...payload, cached: false });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    if (urlObj.pathname === '/' || urlObj.pathname === '/index.html') {
      serveStatic(res, path.join(__dirname, 'index.html'), 'text/html; charset=utf-8');
      return;
    }
    if (urlObj.pathname === '/csv.js') {
      serveStatic(res, path.join(__dirname, 'csv.js'), 'application/javascript; charset=utf-8');
      return;
    }
    if (urlObj.pathname === '/app.js') {
      serveStatic(res, path.join(__dirname, 'app.js'), 'application/javascript; charset=utf-8');
      return;
    }
    if (urlObj.pathname === '/logo.png') {
      serveStatic(res, path.join(__dirname, 'logo.png'), 'image/png');
      return;
    }
    if (urlObj.pathname === '/favicon.png' || urlObj.pathname === '/favicon.ico') {
      serveStatic(res, path.join(__dirname, 'favicon.png'), 'image/png');
      return;
    }
    if (urlObj.pathname === '/google7005c470b1c5ce65.html') {
      serveStatic(res, path.join(__dirname, 'google7005c470b1c5ce65.html'), 'text/html; charset=utf-8');
      return;
    }
    if (urlObj.pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        keysConfigured: {
          ahrefs: Boolean((process.env.AHREFS_KEY || '').trim()),
          openPageRank: Boolean((process.env.OPR_KEY || '').trim()),
          cloudflareRadar: Boolean((process.env.CLOUDFLARE_RADAR_TOKEN || '').trim()),
          moz: Boolean((process.env.MOZ_KEY || '').trim()),
          pageSpeed: Boolean((process.env.PAGESPEED_KEY || '').trim()),
        },
        mozQuota: readMozUsage(),
      });
      return;
    }
    if (urlObj.pathname === '/api/report') {
      await handleApiReport(req, res, urlObj);
      return;
    }
    if (urlObj.pathname === '/api/pagespeed') {
      await handleApiPageSpeed(req, res, urlObj);
      return;
    }
    if (urlObj.pathname === '/api/crawl') {
      await handleApiCrawl(req, res, urlObj);
      return;
    }
    if (urlObj.pathname === '/api/rank') {
      await handleApiRank(req, res, urlObj);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (err) {
    console.error('Unhandled request error:', err);
    sendJson(res, 500, { error: 'Something went wrong on the server.' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Web View running at http://localhost:${PORT}`);
  });
}

module.exports = {
  server,
  reportCache,
  pagespeedCache,
  crawlCache,
  rankCache,
  getAhrefsDomainRating,
  getOpenPageRank,
  getCloudflareRank,
  getMozMetrics,
  getTrancoRank,
  getRdapInfo,
  getPageSpeed,
  formatDomainAge,
};
