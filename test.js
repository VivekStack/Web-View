'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePublicDomain, isPublicIp, extractKeywordGroups } = require('./seo');
const { analyzeGscQueries, analyzeGa4Pages } = require('./csv');
const { parseRobotsTxt, isPathAllowed, analyzeHtmlPage } = require('./crawler');
const { server, reportCache, pagespeedCache, crawlCache, rankCache } = require('./server');

test('normalizePublicDomain accepts valid public domains and strips URL parts', () => {
  const a = normalizePublicDomain('https://www.Example.COM/pricing?plan=pro#top');
  assert.equal(a.ok, true);
  assert.equal(a.host, 'www.example.com');
  assert.equal(a.rootDomain, 'example.com');

  const b = normalizePublicDomain('wikipedia.org');
  assert.equal(b.ok, true);
  assert.equal(b.host, 'wikipedia.org');
  assert.equal(b.rootDomain, 'wikipedia.org');
});

test('normalizePublicDomain blocks invalid links, localhost, IPs, and internal domains', () => {
  const badInputs = [
    '',
    'not a domain',
    'ftp://example.com',
    'http://user:pass@example.com',
    'localhost',
    'http://localhost:3000',
    'sub.localhost',
    '127.0.0.1',
    'http://192.168.1.10/admin',
    '169.254.169.254',
    'http://[::1]:8080',
    'intranet.local',
    'api.internal',
    'singlelabel',
  ];

  for (const input of badInputs) {
    const res = normalizePublicDomain(input);
    assert.equal(res.ok, false, `Expected "${input}" to be rejected`);
  }
});

test('isPublicIp blocks private, loopback, metadata, CGNAT, and mapped IPv6 addresses', () => {
  assert.equal(isPublicIp('8.8.8.8'), true);
  assert.equal(isPublicIp('1.1.1.1'), true);
  assert.equal(isPublicIp('2606:4700:4700::1111'), true);

  const blockedIps = [
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.5',
    '::ffff:7f00:1',
  ];

  for (const ip of blockedIps) {
    assert.equal(isPublicIp(ip), false, `Expected ${ip} to be blocked`);
  }
});

test('csv.js analyzes GSC Queries position 4-20 sorted by impressions', () => {
  const gscCsv = [
    'Top queries,Clicks,Impressions,CTR,Position',
    '"free site audit, online",12,4500,0.27%,8.4',
    'brand name,900,12000,7.5%,1.2',
    'seo checker free,35,9800,0.36%,14.0',
    'deep page query,1,5000,0.02%,24.5',
    'website health check,5,1200,0.42%,4.0',
  ].join('\n');

  const out = analyzeGscQueries(gscCsv);
  assert.equal(out.ok, true);
  assert.equal(out.matchingCount, 3);
  assert.equal(out.rows[0].query, 'seo checker free');
  assert.equal(out.rows[0].impressions, 9800);
  assert.equal(out.rows[1].query, 'free site audit, online');
  assert.equal(out.rows[2].query, 'website health check');
});

test('csv.js analyzes GA4 Pages report with # metadata comments and decimal bounce rates', () => {
  const ga4Csv = [
    '# Account: Demo Site',
    '# Property: Website View',
    '',
    'Page path and screen class,Views,Bounce rate',
    '/pricing,1200,0.421',
    '/old-post,350,0.885',
    '/docs/start,800,0.21',
    'Grand total,2350,0.45',
  ].join('\n');

  const out = analyzeGa4Pages(ga4Csv);
  assert.equal(out.ok, true);
  assert.equal(out.rows.length, 3);
  assert.equal(out.rows[0].page, '/old-post');
  assert.equal(out.rows[0].bounceRate, 88.5);
  assert.equal(out.rows[1].page, '/pricing');
  assert.equal(out.rows[2].page, '/docs/start');
});

test('crawler parses robots.txt Allow/Disallow precedence, Crawl-delay, and Sitemap', () => {
  const txt = [
    'User-agent: *',
    'Crawl-delay: 2',
    'Disallow: /admin',
    'Disallow: /private/',
    'Allow: /private/public-page',
    'Sitemap: https://example.com/sitemap.xml',
  ].join('\n');

  const parsed = parseRobotsTxt(txt);
  assert.equal(parsed.crawlDelaySec, 2);
  assert.deepEqual(parsed.sitemaps, ['https://example.com/sitemap.xml']);
  assert.equal(isPathAllowed(parsed.rules, '/'), true);
  assert.equal(isPathAllowed(parsed.rules, '/admin/users'), false);
  assert.equal(isPathAllowed(parsed.rules, '/private/secret'), false);
  assert.equal(isPathAllowed(parsed.rules, '/private/public-page'), true);
});

test('crawler analyzeHtmlPage checks schema, H1-H6, keyword density, URL structure, and estimates', () => {
  const html = `
    <!doctype html>
    <html>
    <head>
      <title>Best SEO Audit Tool Guide</title>
      <meta name="description" content="Learn how to run a complete technical and on-page SEO audit for your site.">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="canonical" href="https://example.com/SEO_Guide">
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Article"}</script>
    </head>
    <body>
      <h1>SEO Audit Guide</h1>
      <h3>Skipped H2 Heading</h3>
      <p>SEO audit tools check technical SEO, broken links, canonical tags, and content quality for search engines.</p>
      <img src="https://example.com/chart.png">
      <a href="/pricing">Pricing</a>
      <a href="https://other.org/">External</a>
    </body>
    </html>
  `;

  const analyzed = analyzeHtmlPage(
    {
      statusCode: 200,
      headers: {},
      body: html,
      finalUrl: 'https://example.com/SEO_Guide',
      redirectChain: [],
    },
    new URL('https://example.com')
  );

  assert.equal(analyzed.isHttps, true);
  assert.deepEqual(analyzed.schema.types, ['Article']);
  assert.deepEqual(analyzed.skippedHeadings, ['H1 -> H3']);
  assert.equal(analyzed.images.missingAlt, 1);
  assert.equal(analyzed.internalLinksOut, 1);
  assert.equal(analyzed.externalLinksOut, 1);
  assert.ok(analyzed.urlIssues.length >= 2); // uppercase + underscore
  assert.ok(analyzed.keywordDensity.length > 0);
  assert.equal(analyzed.contentQuality.isEstimate, true);
  assert.equal(analyzed.searchIntent.isEstimate, true);
});

test('extractKeywordGroups extracts 1, 2, 3, and 4 word keywords cleanly', () => {
  const groups = extractKeywordGroups(
    'Multi tenant SaaS product engineering helps product teams launch B2B cloud software faster. Multi tenant SaaS product engineering scales securely.',
    'AI Powered SaaS Product Engineering',
    ['Multi Tenant SaaS Core']
  );

  assert.ok(groups.oneWord.length > 0);
  assert.ok(groups.twoWord.length > 0);
  assert.ok(groups.threeWord.length > 0);
  assert.ok(groups.fourWord.length > 0);
  assert.ok(groups.fourWord.some((x) => x.term === 'multi tenant saas product'));
});

test('HTTP server integration: static, validation, real sites, failing source, cache, rate limit', async () => {
  reportCache.store.clear();
  pagespeedCache.store.clear();
  crawlCache.store.clear();
  rankCache.store.clear();

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Static files
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.ok(homeHtml.includes('Web View'));

    const logoRes = await fetch(`${baseUrl}/logo.png`);
    assert.equal(logoRes.status, 200);

    const favRes = await fetch(`${baseUrl}/favicon.png`);
    assert.equal(favRes.status, 200);

    const csvRes = await fetch(`${baseUrl}/csv.js`);
    assert.equal(csvRes.status, 200);

    const appRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(appRes.status, 200);

    const gscVerifyRes = await fetch(`${baseUrl}/google7005c470b1c5ce65.html`);
    assert.equal(gscVerifyRes.status, 200);
    assert.equal((await gscVerifyRes.text()).trim(), 'google-site-verification: google7005c470b1c5ce65.html');

    // 2. Invalid links & SSRF targets rejected with 400
    const badRes = await fetch(`${baseUrl}/api/report?domain=localhost`);
    assert.equal(badRes.status, 400);

    const crawlBad = await fetch(`${baseUrl}/api/crawl?domain=169.254.169.254`);
    assert.equal(crawlBad.status, 400);

    // 3. Real site: example.com
    const exRes = await fetch(`${baseUrl}/api/report?domain=example.com`);
    assert.equal(exRes.status, 200);
    const exData = await exRes.json();
    assert.equal(exData.domain, 'example.com');
    assert.equal(exData.cached, false);
    assert.equal(exData.domainRating.attribution, 'Domain Rating by Ahrefs');
    assert.equal(exData.domainRating.attributionUrl, 'https://ahrefs.com/');
    assert.equal(exData.seo.available, true);
    assert.equal(exData.seo.checks.length, 12);
    assert.ok(typeof exData.seo.meta.title === 'string');
    assert.ok(exData.moz && exData.moz.monthlyLimit === 50);
    assert.ok(exData.seo.keywords.length > 0);
    assert.ok(exData.seo.contentIdeas.length > 0);
    assert.equal(exData.unavailableMetrics.length, 6);
    assert.ok(exData.unavailableMetrics.some((m) => m.value === 'Not available in free version'));

    // 4. Phase 1 multi-page crawl endpoint on real site (example.com)
    const crawlRes = await fetch(`${baseUrl}/api/crawl?domain=example.com`);
    assert.equal(crawlRes.status, 200);
    const crawlData = await crawlRes.json();
    assert.equal(crawlData.available, true);
    assert.ok(crawlData.pagesCrawled >= 1);
    assert.ok(Array.isArray(crawlData.problems));
    assert.ok(crawlData.pages[0].contentQuality.isEstimate);
    assert.ok(crawlData.pages[0].searchIntent.isEstimate);

    // 5. Real site with Tranco + RDAP: wikipedia.org
    const wikiRes = await fetch(`${baseUrl}/api/report?domain=https://www.wikipedia.org`);
    assert.equal(wikiRes.status, 200);
    const wikiData = await wikiRes.json();
    assert.equal(wikiData.rootDomain, 'wikipedia.org');
    assert.equal(wikiData.popularityRank.available, true);
    assert.ok(wikiData.popularityRank.latestRank > 0);
    assert.ok(wikiData.popularityRank.history.length >= 1);
    assert.equal(wikiData.registration.available, true);
    assert.ok(wikiData.registration.registeredAt);
    assert.equal(wikiData.seo.available, true);
    assert.equal(wikiData.seo.checks.length, 12);

    // 6. Failing source / unreachable domain still returns 200 report gracefully
    const deadRes = await fetch(`${baseUrl}/api/report?domain=nonexistent-domain-xyz-999999.com`);
    assert.equal(deadRes.status, 200);
    const deadData = await deadRes.json();
    assert.equal(deadData.seo.available, false);
    assert.equal(deadData.popularityRank.available, false);

    // 7. 24-hour cache check (report + crawl)
    const cachedRes = await fetch(`${baseUrl}/api/report?domain=example.com`);
    assert.equal(cachedRes.status, 200);
    const cachedData = await cachedRes.json();
    assert.equal(cachedData.cached, true);

    const cachedCrawlRes = await fetch(`${baseUrl}/api/crawl?domain=example.com`);
    assert.equal(cachedCrawlRes.status, 200);
    const cachedCrawlData = await cachedCrawlRes.json();
    assert.equal(cachedCrawlData.cached, true);

    // 8. PageSpeed endpoint (Mobile + Desktop with LCP, CLS, page size, real-user INP)
    const psiRes = await fetch(`${baseUrl}/api/pagespeed?domain=example.com`);
    assert.equal(psiRes.status, 200);
    const psiData = await psiRes.json();
    if (psiData.available) {
      assert.equal(psiData.mobile.available, true);
      assert.equal(psiData.desktop.available, true);
      assert.ok(psiData.mobile.pageSizeLabel);
      assert.ok(psiData.desktop.pageSizeLabel);
    }

    // 8b. Country rank endpoint (/api/rank)
    const rankRes = await fetch(`${baseUrl}/api/rank?domain=example.com&country=US`);
    assert.equal(rankRes.status, 200);
    const rankData = await rankRes.json();
    assert.equal(rankData.country, 'US');

    // 9. Rate limit check: 10 requests used above; 11th returns 429!
    const eleventh = await fetch(`${baseUrl}/api/report?domain=example.com`);
    assert.equal(eleventh.status, 429);
    const limitBody = await eleventh.json();
    assert.ok(limitBody.error.includes('Rate limit'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
