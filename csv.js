(function (root) {
  'use strict';

  /**
   * Parse RFC 4180 CSV text, skipping GA4-style `#` metadata lines and blank rows.
   */
  function parseCsv(rawText) {
    if (typeof rawText !== 'string') {
      return { headers: [], rows: [] };
    }
    const text = rawText.replace(/^\uFEFF/, '');
    const records = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') i += 1;
        row.push(field.trim());
        records.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field.trim());
        records.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field.trim());
      records.push(row);
    }

    // Skip empty lines and GA4 leading comment lines (# ...)
    const nonEmpty = records.filter((r) => {
      if (r.length === 0) return false;
      if (r.length === 1 && r[0] === '') return false;
      if (r[0].startsWith('#')) return false;
      return true;
    });

    if (nonEmpty.length === 0) {
      return { headers: [], rows: [] };
    }

    const headers = nonEmpty[0];
    const rows = nonEmpty.slice(1);
    return { headers, rows };
  }

  function findColumnIndex(headers, candidates) {
    const normalized = headers.map((h) => h.toLowerCase().replace(/\s+/g, ' ').trim());
    for (const candidate of candidates) {
      const idx = normalized.indexOf(candidate);
      if (idx !== -1) return idx;
    }
    for (const candidate of candidates) {
      const idx = normalized.findIndex((h) => h.includes(candidate));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  function parseNumeric(value) {
    if (value === null || value === undefined) return NaN;
    const cleaned = String(value).replace(/,/g, '').replace(/%/g, '').trim();
    if (!cleaned) return NaN;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : NaN;
  }

  /**
   * Analyze a Google Search Console Queries CSV export in the browser.
   * Finds keywords in position 4-20 sorted by impressions descending.
   */
  function analyzeGscQueries(csvText) {
    const { headers, rows } = parseCsv(csvText);
    if (headers.length === 0) {
      return { ok: false, error: 'The CSV file appears to be empty.' };
    }

    const queryIdx = findColumnIndex(headers, ['top queries', 'query', 'queries', 'search query', 'keyword']);
    const posIdx = findColumnIndex(headers, ['position', 'avg. position', 'avg position', 'average position']);
    const impIdx = findColumnIndex(headers, ['impressions']);
    const clicksIdx = findColumnIndex(headers, ['clicks']);
    const ctrIdx = findColumnIndex(headers, ['ctr']);

    if (queryIdx === -1 || posIdx === -1 || impIdx === -1) {
      return {
        ok: false,
        error: 'Could not find Google Search Console columns (Query, Impressions, Position). Please export the Queries tab CSV from Search Console.',
      };
    }

    const opportunities = [];
    for (const r of rows) {
      const query = (r[queryIdx] || '').trim();
      const position = parseNumeric(r[posIdx]);
      const impressions = parseNumeric(r[impIdx]);
      if (!query || !Number.isFinite(position) || !Number.isFinite(impressions)) continue;

      if (position >= 4 && position <= 20) {
        const clicks = clicksIdx !== -1 ? parseNumeric(r[clicksIdx]) : NaN;
        const ctr = ctrIdx !== -1 ? (r[ctrIdx] || '').trim() : '';
        opportunities.push({
          query,
          position: Math.round(position * 10) / 10,
          impressions: Math.round(impressions),
          clicks: Number.isFinite(clicks) ? Math.round(clicks) : null,
          ctr: ctr || null,
        });
      }
    }

    opportunities.sort((a, b) => b.impressions - a.impressions);

    return {
      ok: true,
      totalRows: rows.length,
      matchingCount: opportunities.length,
      rows: opportunities.slice(0, 100),
    };
  }

  /**
   * Analyze a Google Analytics 4 Pages CSV export with Bounce rate in the browser.
   * Returns pages sorted by highest bounce rate.
   */
  function analyzeGa4Pages(csvText) {
    const { headers, rows } = parseCsv(csvText);
    if (headers.length === 0) {
      return { ok: false, error: 'The CSV file appears to be empty.' };
    }

    const pageIdx = findColumnIndex(headers, [
      'page path and screen class',
      'page title and screen class',
      'page path + query string',
      'page path',
      'landing page',
      'page location',
      'page',
      'url',
    ]);
    const bounceIdx = findColumnIndex(headers, ['bounce rate']);
    const viewsIdx = findColumnIndex(headers, ['views', 'sessions', 'screen page views', 'active users', 'users']);

    if (pageIdx === -1 || bounceIdx === -1) {
      return {
        ok: false,
        error: 'Could not find GA4 Page and Bounce rate columns. Make sure your GA4 Pages report includes "Bounce rate" before exporting.',
      };
    }

    // Detect if GA4 exported bounce rate as 0..1 decimals (e.g. 0.654) vs 0..100% (e.g. 65.4% or 65.4)
    const rawValues = rows.map((r) => (r[bounceIdx] || '').trim()).filter(Boolean);
    const hasPercentSign = rawValues.some((v) => v.includes('%'));
    const numericSamples = rawValues.map(parseNumeric).filter((n) => Number.isFinite(n));
    const looksLikeRatio =
      !hasPercentSign &&
      numericSamples.length > 0 &&
      numericSamples.every((n) => n >= 0 && n <= 1) &&
      numericSamples.some((n) => n > 0 && n < 1);

    const parsedPages = [];
    for (const r of rows) {
      const page = (r[pageIdx] || '').trim();
      const rawBounce = parseNumeric(r[bounceIdx]);
      if (!page || !Number.isFinite(rawBounce)) continue;
      if (page.toLowerCase() === 'grand total' || page.toLowerCase() === 'total') continue;

      const bouncePct = looksLikeRatio ? rawBounce * 100 : rawBounce;
      const views = viewsIdx !== -1 ? parseNumeric(r[viewsIdx]) : NaN;

      parsedPages.push({
        page,
        bounceRate: Math.round(bouncePct * 10) / 10,
        views: Number.isFinite(views) ? Math.round(views) : null,
      });
    }

    parsedPages.sort((a, b) => b.bounceRate - a.bounceRate);

    return {
      ok: true,
      totalRows: rows.length,
      matchingCount: parsedPages.length,
      rows: parsedPages.slice(0, 100),
    };
  }

  const api = {
    parseCsv,
    analyzeGscQueries,
    analyzeGa4Pages,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.WebsiteViewCsv = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
