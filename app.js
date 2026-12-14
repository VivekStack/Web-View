(function () {
  'use strict';

  const form = document.getElementById('lookup-form');
  const domainInput = document.getElementById('domain-input');
  const submitBtn = document.getElementById('submit-btn');
  const pdfBtn = document.getElementById('pdf-btn');
  const exportBtn = document.getElementById('export-btn');
  const errorBanner = document.getElementById('error-banner');
  const introNote = document.getElementById('intro-note');
  const activeDomainBadge = document.getElementById('active-domain-badge');
  const cacheBadge = document.getElementById('cache-badge');

  // Top 4 KPI elements
  const kpiDrValue = document.getElementById('kpi-dr-value');
  const kpiTrancoValue = document.getElementById('kpi-tranco-value');
  const kpiTrancoSub = document.getElementById('kpi-tranco-sub');
  const rankCountrySelect = document.getElementById('rank-country-select');
  const kpiAgeValue = document.getElementById('kpi-age-value');
  const kpiAgeSub = document.getElementById('kpi-age-sub');
  const kpiPsiValue = document.getElementById('kpi-psi-value');
  const kpiPsiSub = document.getElementById('kpi-psi-sub');

  // Speed Mobile vs Desktop
  const speedStatusBadge = document.getElementById('speed-status-badge');
  const mobScore = document.getElementById('mob-score');
  const mobLcp = document.getElementById('mob-lcp');
  const mobCls = document.getElementById('mob-cls');
  const mobSize = document.getElementById('mob-size');
  const mobInp = document.getElementById('mob-inp');
  const deskScore = document.getElementById('desk-score');
  const deskLcp = document.getElementById('desk-lcp');
  const deskCls = document.getElementById('desk-cls');
  const deskSize = document.getElementById('desk-size');
  const deskInp = document.getElementById('desk-inp');

  // Audit & On-Page Summary Chips
  const auditSummaryBadge = document.getElementById('audit-summary-badge');
  const siteAuditChips = document.getElementById('site-audit-chips');
  const onpageChips = document.getElementById('onpage-chips');

  // Keywords & Ideas
  const tabKwBtn = document.getElementById('tab-kw-btn');
  const tabIdeasBtn = document.getElementById('tab-ideas-btn');
  const kwPanel = document.getElementById('kw-panel');
  const ideasPanel = document.getElementById('ideas-panel');
  const kwLenFilters = document.getElementById('kw-len-filters');
  const kwLenButtons = Array.from(document.querySelectorAll('[data-kwlen]'));
  const kwTableWrap = document.getElementById('kw-table-wrap');
  const ideasList = document.getElementById('ideas-list');
  const ideasNote = document.getElementById('ideas-note');

  // Full 25-page Crawl
  const tabCrawlProblems = document.getElementById('tab-crawl-problems');
  const tabCrawlPages = document.getElementById('tab-crawl-pages');
  const crawlSubtitle = document.getElementById('crawl-subtitle');
  const crawlSummaryRow = document.getElementById('crawl-summary-row');
  const crawlProblemsPanel = document.getElementById('crawl-problems-panel');
  const crawlPagesPanel = document.getElementById('crawl-pages-panel');
  const crawlSevFilters = document.getElementById('crawl-sev-filters');
  const crawlProblemsList = document.getElementById('crawl-problems-list');
  const crawlPagesWrap = document.getElementById('crawl-pages-wrap');
  const sevButtons = Array.from(document.querySelectorAll('#crawl-sev-filters .sev-btn'));

  // Extra Tools: Compare & Generators
  const tabToolCompare = document.getElementById('tab-tool-compare');
  const tabToolGen = document.getElementById('tab-tool-gen');
  const toolComparePanel = document.getElementById('tool-compare-panel');
  const toolGenPanel = document.getElementById('tool-gen-panel');
  const compareForm = document.getElementById('compare-form');
  const cmpDomainA = document.getElementById('cmp-domain-a');
  const cmpDomainB = document.getElementById('cmp-domain-b');
  const cmpBtn = document.getElementById('cmp-btn');
  const cmpResult = document.getElementById('cmp-result');
  const genTypeButtons = Array.from(document.querySelectorAll('[data-gen]'));
  const genInputs = document.getElementById('gen-inputs');
  const genOutput = document.getElementById('gen-output');
  const genCopyBtn = document.getElementById('gen-copy-btn');
  const genDownloadBtn = document.getElementById('gen-download-btn');
  const genStatus = document.getElementById('gen-status');

  // CSV Tools
  const gscFile = document.getElementById('gsc-file');
  const gscDrop = document.getElementById('gsc-drop');
  const gscResult = document.getElementById('gsc-result');
  const ga4File = document.getElementById('ga4-file');
  const ga4Drop = document.getElementById('ga4-drop');
  const ga4Result = document.getElementById('ga4-result');

  let currentReport = null;
  let currentCrawlData = null;
  let activeLookupId = 0;
  let activeSeverityFilter = 'All';
  let activeGenerator = 'meta';
  let activeKeywordLen = 'all';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function showError(message) {
    errorBanner.textContent = message;
    errorBanner.classList.add('visible');
  }

  function hideError() {
    errorBanner.textContent = '';
    errorBanner.classList.remove('visible');
  }

  function setKpiText(node, text, isMuted) {
    clearNode(node);
    node.textContent = text;
    node.classList.toggle('is-muted', Boolean(isMuted));
  }

  function renderChipGrid(container, items) {
    clearNode(container);
    for (const item of items) {
      const chip = el('div', 'check-chip');
      chip.appendChild(el('span', 'check-chip-name', item.name));
      chip.appendChild(el('span', `check-chip-val ${item.tone || ''}`.trim(), item.value));
      container.appendChild(chip);
    }
  }

  function renderPopularityRank(rankData) {
    if (rankData && rankData.available && (rankData.displayRank || rankData.latestRank !== null)) {
      const display = rankData.displayRank || `#${Number(rankData.latestRank).toLocaleString()}`;
      setKpiText(kpiTrancoValue, display, false);
      const src = rankData.source || 'Global';
      const datePart = rankData.latestDate ? `, ${rankData.latestDate}` : '';
      const scope = rankData.country && rankData.country !== 'GLOBAL' ? `${rankData.country} rank` : 'Global rank';
      kpiTrancoSub.textContent = `${scope} (${src}${datePart}) \u2022 Rank, NOT visitors`;
    } else {
      setKpiText(kpiTrancoValue, 'Not available', true);
      kpiTrancoSub.textContent = rankData?.reason
        ? `${rankData.reason} \u2022 Rank, NOT visitors`
        : 'Global rank \u2022 Rank, NOT visitors';
    }
  }

  async function loadCountryRank(domain, country) {
    clearNode(kpiTrancoValue);
    kpiTrancoValue.classList.add('is-muted');
    const spin = el('span', 'spinner');
    spin.setAttribute('aria-hidden', 'true');
    kpiTrancoValue.appendChild(spin);
    kpiTrancoValue.appendChild(document.createTextNode('Checking...'));
    kpiTrancoSub.textContent = country === 'GLOBAL' ? 'Checking global rank...' : `Checking ${country} rank...`;

    try {
      const res = await fetch(`/api/rank?domain=${encodeURIComponent(domain)}&country=${encodeURIComponent(country)}`);
      const body = await res.json();
      if (!res.ok) {
        renderPopularityRank({ available: false, reason: body?.error || 'Could not load rank' });
        return;
      }
      renderPopularityRank(body);
    } catch {
      renderPopularityRank({ available: false, reason: 'Could not load rank' });
    }
  }

  function renderReport(data) {
    currentReport = data;
    exportBtn.disabled = false;
    pdfBtn.disabled = false;
    introNote.hidden = true;

    activeDomainBadge.textContent = data.domain;
    cacheBadge.hidden = !data.cached;
    if (!cmpDomainA.value.trim()) {
      cmpDomainA.value = data.domain;
    }

    // 1. Domain Rating (Ahrefs)
    if (data.domainRating && data.domainRating.available && data.domainRating.value !== null) {
      setKpiText(kpiDrValue, `${data.domainRating.value} / 100`, false);
    } else {
      setKpiText(kpiDrValue, 'Not available', true);
    }

    // 2. Popularity Rank (Global or selected country)
    if (rankCountrySelect.value !== 'GLOBAL') {
      loadCountryRank(data.domain, rankCountrySelect.value);
    } else {
      renderPopularityRank(data.popularityRank);
    }

    // 3. Domain Age (RDAP)
    if (data.registration && data.registration.available) {
      setKpiText(kpiAgeValue, data.registration.age || 'Registered', false);
      kpiAgeSub.textContent = `Registered: ${data.registration.registeredAt} (RDAP)`;
    } else {
      setKpiText(kpiAgeValue, 'Not available', true);
      kpiAgeSub.textContent = data.registration?.reason || 'Registration date via RDAP';
    }

    renderHomeSummary(data.seo);
    renderKeywordsAndIdeas(data.seo);
    renderGeneratorForm(activeGenerator);
  }

  function renderHomeSummary(seo) {
    if (!seo || !seo.available) {
      auditSummaryBadge.textContent = 'Not available';
      return;
    }

    const checks = Array.isArray(seo.checks) ? seo.checks : [];
    const byId = new Map(checks.map((c) => [c.id, c]));
    const toneOf = (c) => (c?.status === 'pass' ? 'ok' : (c?.status === 'fail' ? 'bad' : 'warn'));

    auditSummaryBadge.textContent = 'Home page checked (crawling full site...)';

    renderChipGrid(siteAuditChips, [
      { name: 'robots.txt', value: byId.get('robotsTxt')?.status === 'pass' ? 'Found' : 'Check', tone: toneOf(byId.get('robotsTxt')) },
      { name: 'Sitemap', value: byId.get('sitemapXml')?.status === 'pass' ? 'Valid' : 'Missing', tone: toneOf(byId.get('sitemapXml')) },
      { name: 'Canonical tags', value: byId.get('canonical')?.status === 'pass' ? 'Set' : 'Missing', tone: toneOf(byId.get('canonical')) },
      { name: 'Broken links', value: 'Checking...', tone: '' },
      { name: 'Redirects', value: 'Checking...', tone: '' },
      { name: 'HTTPS', value: byId.get('https')?.status === 'pass' ? 'Enabled' : 'No HTTPS', tone: toneOf(byId.get('https')) },
      { name: 'Schema', value: 'Checking...', tone: '' },
    ]);

    renderChipGrid(onpageChips, [
      { name: 'Title', value: byId.get('title')?.status === 'pass' ? 'Good' : 'Tune', tone: toneOf(byId.get('title')) },
      { name: 'Description', value: byId.get('description')?.status === 'pass' ? 'Good' : 'Tune', tone: toneOf(byId.get('description')) },
      { name: 'Headings', value: byId.get('h1')?.status === 'pass' ? '1 H1' : (byId.get('h1')?.value || 'Check'), tone: toneOf(byId.get('h1')) },
      { name: 'Image alt text', value: byId.get('imageAlt')?.value || 'Check', tone: toneOf(byId.get('imageAlt')) },
      { name: 'Internal links', value: 'Checking...', tone: '' },
      { name: 'URL structure', value: 'Checking...', tone: '' },
      { name: 'Keyword density', value: seo.keywords?.[0] ? `${seo.keywords[0].term} (${seo.keywords[0].count}x)` : 'None', tone: 'ok' },
    ]);
  }

  function updateSummaryFromCrawl(crawl) {
    if (!crawl || !crawl.available) return;
    const pages = Array.isArray(crawl.pages) ? crawl.pages : [];
    const schemaTypes = Array.from(new Set(pages.flatMap((p) => p.schemaTypes || [])));
    const redirectPages = pages.filter((p) => p.redirectHops > 0).length;
    const missingCanon = pages.filter((p) => !p.canonical).length;
    const urlIssuesCount = pages.filter((p) => (p.urlIssues || []).length > 0).length;
    const zeroInternal = pages.filter((p) => p.internalLinksOut === 0).length;
    const topKw = pages[0]?.topKeyword;

    auditSummaryBadge.textContent = `${crawl.pagesCrawled} pages • ${crawl.summary.totalProblems} issues`;

    renderChipGrid(siteAuditChips, [
      { name: 'robots.txt', value: crawl.robots.found ? 'Found' : 'Missing', tone: crawl.robots.found ? 'ok' : 'warn' },
      { name: 'Sitemap', value: crawl.sitemap.found ? `${crawl.sitemap.urlsFound} URLs` : 'Missing', tone: crawl.sitemap.found ? 'ok' : 'warn' },
      { name: 'Canonical tags', value: missingCanon === 0 ? 'All set' : `${missingCanon} missing`, tone: missingCanon === 0 ? 'ok' : 'warn' },
      { name: 'Broken links', value: crawl.brokenLinksCount === 0 ? '0 broken' : `${crawl.brokenLinksCount} broken`, tone: crawl.brokenLinksCount === 0 ? 'ok' : 'bad' },
      { name: 'Redirects', value: redirectPages === 0 ? 'Clean' : `${redirectPages} redirected`, tone: redirectPages === 0 ? 'ok' : 'warn' },
      { name: 'HTTPS', value: crawl.https.enabled ? 'Enabled' : 'No HTTPS', tone: crawl.https.enabled ? 'ok' : 'bad' },
      { name: 'Schema', value: schemaTypes.length ? schemaTypes.slice(0, 2).join(', ') : 'None found', tone: schemaTypes.length ? 'ok' : 'warn' },
    ]);

    const titleDupes = crawl.duplicateTitles.length;
    const missingAltTotal = pages.reduce((sum, p) => sum + (p.imagesMissingAlt || 0), 0);
    const home = pages[0];

    renderChipGrid(onpageChips, [
      { name: 'Title', value: titleDupes > 0 ? `${titleDupes} duplicate group(s)` : (home?.titleLength ? `${home.titleLength} chars` : 'Missing'), tone: titleDupes > 0 ? 'warn' : (home?.titleLength ? 'ok' : 'bad') },
      { name: 'Description', value: home?.metaDescriptionLength ? `${home.metaDescriptionLength} chars` : 'Missing', tone: home?.metaDescriptionLength ? 'ok' : 'warn' },
      { name: 'Headings', value: home ? `H1:${home.headings.h1 || 0} H2:${home.headings.h2 || 0}` : '—', tone: home?.h1Count === 1 ? 'ok' : 'warn' },
      { name: 'Image alt text', value: missingAltTotal === 0 ? 'All good' : `${missingAltTotal} missing`, tone: missingAltTotal === 0 ? 'ok' : 'warn' },
      { name: 'Internal links', value: zeroInternal === 0 ? `${home?.internalLinksOut ?? 0} on home` : `${zeroInternal} dead-end(s)`, tone: zeroInternal === 0 ? 'ok' : 'warn' },
      { name: 'URL structure', value: urlIssuesCount === 0 ? 'Clean' : `${urlIssuesCount} page(s)`, tone: urlIssuesCount === 0 ? 'ok' : 'warn' },
      { name: 'Keyword density', value: topKw ? `${topKw.word} (${topKw.densityPct}%)` : '—', tone: topKw && topKw.densityPct > 4.5 ? 'warn' : 'ok' },
    ]);
  }

  function renderKeywordChipsList(seo) {
    clearNode(kwTableWrap);
    const groups = seo?.keywordGroups;
    if (!seo || !seo.available || !groups) {
      kwLenFilters.hidden = true;
      kwTableWrap.appendChild(el('div', 'chart-empty', 'Not available \u2014 no readable keywords found on the home page.'));
      return;
    }

    const definitions = [
      { key: '1', title: '1-Word Keywords', list: groups.oneWord || [] },
      { key: '2', title: '2-Word Phrases', list: groups.twoWord || [] },
      { key: '3', title: '3-Word Phrases', list: groups.threeWord || [] },
      { key: '4', title: '4-Word Phrases', list: groups.fourWord || [] },
    ];

    const hasAny = definitions.some((d) => d.list.length > 0);
    if (!hasAny) {
      kwLenFilters.hidden = true;
      kwTableWrap.appendChild(el('div', 'chart-empty', 'Not available \u2014 no readable keywords found on the home page.'));
      return;
    }

    kwLenFilters.hidden = false;
    const toRender = activeKeywordLen === 'all'
      ? definitions
      : definitions.filter((d) => d.key === activeKeywordLen);

    for (const group of toRender) {
      const block = el('div', 'kw-group-block');
      block.appendChild(el('h3', 'kw-group-title', group.title));
      const items = activeKeywordLen === 'all' ? group.list.slice(0, 5) : group.list;
      if (items.length === 0) {
        block.appendChild(el('div', 'panel-subtitle', `No ${group.title.toLowerCase()} found on this page.`));
      } else {
        const chipBox = el('div', 'kw-chips');
        for (const kw of items) {
          const chip = el('span', 'kw-chip');
          chip.appendChild(el('span', null, kw.term));
          chip.appendChild(el('span', 'kw-chip-count', `${kw.count}x`));
          chipBox.appendChild(chip);
        }
        block.appendChild(chipBox);
      }
      kwTableWrap.appendChild(block);
    }
  }

  function renderKeywordsAndIdeas(seo) {
    clearNode(ideasList);

    renderKeywordChipsList(seo);

    if (!seo || !seo.available || !Array.isArray(seo.keywords) || seo.keywords.length === 0) {
      ideasList.appendChild(el('div', 'chart-empty', 'Not available \u2014 content ideas require home page keywords.'));
      return;
    }

    if (seo.contentIdeasNote) {
      ideasNote.textContent = seo.contentIdeasNote;
    }

    const ideas = Array.isArray(seo.contentIdeas) ? seo.contentIdeas : [];
    if (ideas.length === 0) {
      ideasList.appendChild(el('div', 'chart-empty', 'Not available'));
      return;
    }

    for (const idea of ideas) {
      const card = el('article', 'idea-card');
      card.appendChild(el('span', 'idea-kw', `Keyword: ${idea.keyword} \u2022 No search volume data`));
      card.appendChild(el('h3', 'idea-title', idea.title));
      card.appendChild(el('p', 'idea-angle', idea.angle));
      ideasList.appendChild(card);
    }
  }

  function renderPageSpeedLoading() {
    clearNode(kpiPsiValue);
    kpiPsiValue.classList.add('is-muted');
    const spin = el('span', 'spinner');
    spin.setAttribute('aria-hidden', 'true');
    kpiPsiValue.appendChild(spin);
    kpiPsiValue.appendChild(document.createTextNode('Checking...'));
    kpiPsiSub.textContent = 'Running mobile & desktop tests (10\u201325s)';
    speedStatusBadge.textContent = 'Testing...';

    [mobScore, deskScore].forEach((n) => { n.textContent = '...'; });
    [mobLcp, mobCls, mobSize, mobInp, deskLcp, deskCls, deskSize, deskInp].forEach((n) => {
      n.textContent = 'Loading...';
    });
  }

  function fillSpeedColumn(data, scoreEl, lcpEl, clsEl, sizeEl, inpEl) {
    if (!data || !data.available) {
      scoreEl.textContent = 'N/A';
      lcpEl.textContent = 'Not available';
      clsEl.textContent = 'Not available';
      sizeEl.textContent = 'Not available';
      inpEl.textContent = 'Not available';
      return;
    }
    scoreEl.textContent = data.performanceScore !== null ? `${data.performanceScore}/100` : 'N/A';
    lcpEl.textContent = data.lcp || 'Not available';
    clsEl.textContent = data.cls || 'Not available';
    sizeEl.textContent = data.pageSizeLabel || 'Not available';
    inpEl.textContent = data.inpMs !== null ? `${data.inpMs} ms` : 'Not available (busier sites only)';
  }

  function renderPageSpeedResult(psi) {
    if (currentReport) {
      currentReport.pageSpeed = psi;
    }
    if (!psi || !psi.available) {
      setKpiText(kpiPsiValue, 'Not available', true);
      kpiPsiSub.textContent = psi?.reason || 'Google PageSpeed Insights';
      speedStatusBadge.textContent = 'Not available';
      fillSpeedColumn(null, mobScore, mobLcp, mobCls, mobSize, mobInp);
      fillSpeedColumn(null, deskScore, deskLcp, deskCls, deskSize, deskInp);
      return;
    }

    const mPerf = psi.mobile?.performanceScore;
    const dPerf = psi.desktop?.performanceScore;
    setKpiText(kpiPsiValue, `${mPerf ?? 'N/A'} / ${dPerf ?? 'N/A'}`, false);
    kpiPsiSub.textContent = `Mobile ${mPerf ?? 'N/A'} \u2022 Desktop ${dPerf ?? 'N/A'}`;
    speedStatusBadge.textContent = 'Mobile & Desktop loaded';

    fillSpeedColumn(psi.mobile, mobScore, mobLcp, mobCls, mobSize, mobInp);
    fillSpeedColumn(psi.desktop, deskScore, deskLcp, deskCls, deskSize, deskInp);
  }

  function renderCrawlLoading() {
    clearNode(crawlSummaryRow);
    const badge = el('span', 'badge badge-indigo');
    const spin = el('span', 'spinner');
    spin.setAttribute('aria-hidden', 'true');
    badge.appendChild(spin);
    badge.appendChild(document.createTextNode('Crawling up to 25 pages politely (obeying robots.txt)...'));
    crawlSummaryRow.appendChild(badge);
    crawlSevFilters.hidden = true;
    clearNode(crawlProblemsList);
    crawlProblemsList.appendChild(el('div', 'chart-empty', 'Scanning internal pages, redirects, links, schema, headings, and content...'));
    clearNode(crawlPagesWrap);
    crawlPagesWrap.appendChild(el('div', 'chart-empty', 'Crawling pages...'));
  }

  function renderCrawlProblems() {
    clearNode(crawlProblemsList);
    if (!currentCrawlData || !currentCrawlData.available) {
      crawlProblemsList.appendChild(el('div', 'chart-empty', currentCrawlData?.error || 'Site crawl data is not available.'));
      return;
    }

    const allProblems = Array.isArray(currentCrawlData.problems) ? currentCrawlData.problems : [];
    const filtered = activeSeverityFilter === 'All'
      ? allProblems
      : allProblems.filter((p) => p.severity === activeSeverityFilter);

    if (filtered.length === 0) {
      crawlProblemsList.appendChild(
        el('div', 'chart-empty', activeSeverityFilter === 'All'
          ? 'No technical or on-page problems found across the crawled pages.'
          : `No ${activeSeverityFilter} severity problems found.`)
      );
      return;
    }

    for (const prob of filtered) {
      const card = el('article', 'problem-card');
      const top = el('div', 'problem-top');
      top.appendChild(el('span', 'problem-title', prob.title));

      const badges = el('span', 'problem-badges');
      badges.appendChild(el('span', 'badge', prob.category));
      badges.appendChild(el('span', `sev-tag sev-${prob.severity.toLowerCase()}`, prob.severity));
      top.appendChild(badges);

      card.appendChild(top);
      card.appendChild(el('div', 'problem-page', prob.page));
      card.appendChild(el('div', 'problem-detail', prob.detail));

      const fixLine = el('div', 'problem-fix');
      fixLine.appendChild(el('strong', null, 'How to fix: '));
      fixLine.appendChild(document.createTextNode(prob.fix));
      card.appendChild(fixLine);
      crawlProblemsList.appendChild(card);
    }
  }

  function renderCrawlResult(crawl) {
    currentCrawlData = crawl;
    if (currentReport) {
      currentReport.siteCrawl = crawl;
    }

    clearNode(crawlSummaryRow);
    clearNode(crawlPagesWrap);

    if (!crawl || !crawl.available) {
      crawlSummaryRow.appendChild(el('span', 'badge', 'Crawl not available'));
      crawlSubtitle.textContent = crawl?.error || 'Could not crawl this website.';
      crawlSevFilters.hidden = true;
      renderCrawlProblems();
      crawlPagesWrap.appendChild(el('div', 'chart-empty', crawl?.error || 'Not available'));
      return;
    }

    updateSummaryFromCrawl(crawl);
    if (activeGenerator === 'sitemap') {
      renderGeneratorForm('sitemap');
    }

    crawlSubtitle.textContent = `Crawled ${crawl.pagesCrawled} page(s) in ${(crawl.elapsedMs / 1000).toFixed(1)}s \u2022 Skipped by robots.txt: ${crawl.robots.skippedCount}`;

    crawlSummaryRow.appendChild(el('span', 'badge badge-indigo', `${crawl.pagesCrawled} pages crawled`));
    crawlSummaryRow.appendChild(el('span', `badge ${crawl.robots.found ? 'badge-green' : ''}`, crawl.robots.found ? 'robots.txt: Found' : 'robots.txt: Missing'));
    crawlSummaryRow.appendChild(el('span', `badge ${crawl.sitemap.found ? 'badge-green' : ''}`, crawl.sitemap.found ? `Sitemap: ${crawl.sitemap.urlsFound} URLs` : 'Sitemap: Missing'));
    crawlSummaryRow.appendChild(el('span', `badge ${crawl.https.enabled ? 'badge-green' : ''}`, crawl.https.enabled ? 'HTTPS: Enabled' : 'HTTPS: Missing'));
    crawlSummaryRow.appendChild(el('span', 'badge', `Broken links: ${crawl.brokenLinksCount}`));
    crawlSummaryRow.appendChild(el('span', 'badge', `Duplicate titles: ${crawl.duplicateTitles.length}`));
    crawlSummaryRow.appendChild(el('span', 'sev-tag sev-high', `High: ${crawl.summary.high}`));
    crawlSummaryRow.appendChild(el('span', 'sev-tag sev-medium', `Medium: ${crawl.summary.medium}`));
    crawlSummaryRow.appendChild(el('span', 'sev-tag sev-low', `Low: ${crawl.summary.low}`));

    activeSeverityFilter = 'All';
    sevButtons.forEach((b) => b.classList.toggle('active', b.dataset.sev === 'All'));
    crawlSevFilters.hidden = false;
    renderCrawlProblems();

    const pageRows = Array.isArray(crawl.pages) ? crawl.pages : [];
    if (pageRows.length === 0) {
      crawlPagesWrap.appendChild(el('div', 'chart-empty', 'No pages were allowed to be crawled.'));
      return;
    }

    const table = el('table');
    const thead = el('thead');
    const hr = el('tr');
    const headers = [
      'Page URL', 'Status / Redirects', 'Title (chars)', 'Desc (chars)', 'H1\u2013H6',
      'Words', 'Top Keyword & Density', 'Missing Alt', 'Int. Links', 'Schema', 'Mobile',
      'Content Quality (Estimate)', 'Search Intent (Estimate)',
    ];
    for (const h of headers) hr.appendChild(el('th', null, h));
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el('tbody');
    for (const p of pageRows) {
      const tr = el('tr');
      tr.appendChild(el('td', null, p.url));
      tr.appendChild(el('td', null, p.redirectHops > 0 ? `${p.statusCode} (${p.redirectHops} hop)` : String(p.statusCode)));
      tr.appendChild(el('td', null, p.titleLength ? `${p.titleLength}ch` : 'Missing'));
      tr.appendChild(el('td', null, p.metaDescriptionLength ? `${p.metaDescriptionLength}ch` : 'Missing'));
      tr.appendChild(el('td', null, `H1:${p.headings.h1 || 0} H2:${p.headings.h2 || 0} H3:${p.headings.h3 || 0}`));
      tr.appendChild(el('td', null, String(p.wordCount)));
      tr.appendChild(el('td', null, p.topKeyword ? `${p.topKeyword.word} (${p.topKeyword.densityPct}%)` : '\u2014'));
      tr.appendChild(el('td', null, p.imagesTotal ? `${p.imagesMissingAlt}/${p.imagesTotal}` : '0'));
      tr.appendChild(el('td', null, String(p.internalLinksOut)));
      tr.appendChild(el('td', null, p.schemaTypes.length ? p.schemaTypes.join(', ') : 'None'));
      tr.appendChild(el('td', null, p.mobileFriendly ? 'Yes' : 'Needs fix'));

      const cqCell = el('td');
      cqCell.appendChild(document.createTextNode(p.contentQuality.label));
      cqCell.appendChild(el('span', 'est-pill', 'Estimate'));
      tr.appendChild(cqCell);

      const intentCell = el('td');
      intentCell.appendChild(document.createTextNode(p.searchIntent.intent));
      intentCell.appendChild(el('span', 'est-pill', 'Estimate'));
      tr.appendChild(intentCell);

      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    crawlPagesWrap.appendChild(table);
  }

  async function runSiteLookup(rawDomain) {
    hideError();
    const trimmed = rawDomain.trim();
    if (!trimmed) {
      showError('Please enter a website link or domain name.');
      return;
    }

    const lookupId = ++activeLookupId;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Checking...';
    renderPageSpeedLoading();
    renderCrawlLoading();

    try {
      const reportRes = await fetch(`/api/report?domain=${encodeURIComponent(trimmed)}`);
      const reportJson = await reportRes.json();
      if (lookupId !== activeLookupId) return;

      if (!reportRes.ok) {
        showError(reportJson.error || 'Could not check that website.');
        setKpiText(kpiPsiValue, 'Not available', true);
        kpiPsiSub.textContent = 'Google PageSpeed Insights';
        renderPageSpeedResult({ available: false, reason: reportJson.error });
        renderCrawlResult({ available: false, error: reportJson.error || 'Crawl skipped' });
        return;
      }

      renderReport(reportJson);

      fetch(`/api/pagespeed?domain=${encodeURIComponent(reportJson.domain)}`)
        .then((r) => r.json().then((body) => ({ ok: r.ok, body })))
        .then(({ ok, body }) => {
          if (lookupId !== activeLookupId) return;
          renderPageSpeedResult(ok ? body : { available: false, reason: body?.error || 'PageSpeed failed' });
        })
        .catch(() => {
          if (lookupId !== activeLookupId) return;
          renderPageSpeedResult({ available: false, reason: 'PageSpeed request failed' });
        });

      fetch(`/api/crawl?domain=${encodeURIComponent(reportJson.domain)}`)
        .then((r) => r.json().then((body) => ({ ok: r.ok, body })))
        .then(({ ok, body }) => {
          if (lookupId !== activeLookupId) return;
          renderCrawlResult(ok ? body : { available: false, error: body?.error || 'Site crawl failed' });
        })
        .catch(() => {
          if (lookupId !== activeLookupId) return;
          renderCrawlResult({ available: false, error: 'Site crawl request failed' });
        });
    } catch {
      if (lookupId !== activeLookupId) return;
      showError('Could not reach the Web View server. Please try again.');
      renderPageSpeedResult({ available: false, reason: 'Server error' });
      renderCrawlResult({ available: false, error: 'Could not reach server' });
    } finally {
      if (lookupId === activeLookupId) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Check site \u2192';
      }
    }
  }

  // Compare Two Websites side by side
  async function runCompare(siteA, siteB) {
    clearNode(cmpResult);
    cmpBtn.disabled = true;
    cmpBtn.textContent = 'Comparing...';
    cmpResult.appendChild(el('div', 'chart-empty', 'Loading scores, mobile & desktop speed, and keywords for both sites...'));

    try {
      const fetchSiteBundle = async (site) => {
        const [repRes, psiRes] = await Promise.all([
          fetch(`/api/report?domain=${encodeURIComponent(site)}`),
          fetch(`/api/pagespeed?domain=${encodeURIComponent(site)}`),
        ]);
        const rep = await repRes.json();
        const psi = await psiRes.json();
        if (!repRes.ok) throw new Error(`${site}: ${rep.error || 'Invalid domain'}`);
        return { rep, psi: psiRes.ok ? psi : null };
      };

      const [a, b] = await Promise.all([fetchSiteBundle(siteA), fetchSiteBundle(siteB)]);
      clearNode(cmpResult);

      const fmtDr = (r) => (r.domainRating?.available ? `${r.domainRating.value} / 100` : 'Not available');
      const fmtAge = (r) => (r.registration?.available ? `${r.registration.age} (${r.registration.registeredAt})` : 'Not available');
      const fmtRank = (r) => (r.popularityRank?.available ? (r.popularityRank.displayRank || `#${r.popularityRank.latestRank.toLocaleString()}`) : 'Not available');
      const fmtSpeed = (p, k) => (p?.[k]?.available ? `${p[k].performanceScore}/100 (LCP ${p[k].lcp || 'N/A'}, CLS ${p[k].cls || 'N/A'}, ${p[k].pageSizeLabel || 'N/A'})` : 'Not available');
      const fmtInp = (p) => (p?.mobile?.inpMs !== null && p?.mobile?.inpMs !== undefined ? `${p.mobile.inpMs} ms` : 'Not available (busier sites)');
      const fmtKws = (r) => (r.seo?.keywords?.length ? r.seo.keywords.slice(0, 5).map((k) => k.term).join(', ') : 'Not available');

      const rows = [
        ['Domain Rating (Ahrefs)', fmtDr(a.rep), fmtDr(b.rep)],
        ['Domain Age (RDAP)', fmtAge(a.rep), fmtAge(b.rep)],
        ['Popularity Rank (Global)', fmtRank(a.rep), fmtRank(b.rep)],
        ['Mobile Speed & Vitals', fmtSpeed(a.psi, 'mobile'), fmtSpeed(b.psi, 'mobile')],
        ['Desktop Speed & Vitals', fmtSpeed(a.psi, 'desktop'), fmtSpeed(b.psi, 'desktop')],
        ['Mobile INP (real users)', fmtInp(a.psi), fmtInp(b.psi)],
        ['Top 5 Home Page Keywords', fmtKws(a.rep), fmtKws(b.rep)],
      ];

      const table = el('table');
      const thead = el('thead');
      const hr = el('tr');
      hr.appendChild(el('th', null, 'Metric'));
      hr.appendChild(el('th', null, a.rep.domain));
      hr.appendChild(el('th', null, b.rep.domain));
      thead.appendChild(hr);
      table.appendChild(thead);

      const tbody = el('tbody');
      for (const [label, valA, valB] of rows) {
        const tr = el('tr');
        tr.appendChild(el('td', null, label));
        tr.appendChild(el('td', null, valA));
        tr.appendChild(el('td', null, valB));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      cmpResult.appendChild(table);
    } catch (err) {
      clearNode(cmpResult);
      cmpResult.appendChild(el('div', 'chart-empty', err.message || 'Could not compare those websites.'));
    } finally {
      cmpBtn.disabled = false;
      cmpBtn.textContent = 'Compare';
    }
  }

  // SEO Generators (Meta Tags, robots.txt, XML Sitemap, JSON-LD Schema)
  function addGenField(id, labelText, defaultValue, isTextarea) {
    const row = el('div', 'field-row');
    const lbl = el('label', 'field-label', labelText);
    lbl.setAttribute('for', id);
    row.appendChild(lbl);
    const input = document.createElement(isTextarea ? 'textarea' : 'input');
    input.id = id;
    input.className = isTextarea ? 'textarea-input' : 'text-input';
    if (!isTextarea) input.type = 'text';
    input.value = defaultValue;
    row.appendChild(input);
    genInputs.appendChild(row);
    return input;
  }

  function renderGeneratorForm(type) {
    activeGenerator = type;
    clearNode(genInputs);
    genStatus.hidden = true;

    const baseDomain = currentReport?.domain || 'example.com';
    const baseUrl = currentReport?.seo?.finalUrl || `https://${baseDomain}/`;
    const meta = currentReport?.seo?.meta || {};

    if (type === 'meta') {
      const fTitle = addGenField('g-meta-title', 'Page Title (30–60 chars)', meta.title || `${baseDomain} — Official Website`, false);
      const fDesc = addGenField('g-meta-desc', 'Meta Description (70–160 chars)', meta.description || `Learn more about ${baseDomain}.`, true);
      const fUrl = addGenField('g-meta-url', 'Canonical URL', meta.canonical || baseUrl, false);
      const fImg = addGenField('g-meta-img', 'OG Image URL (optional)', meta.ogImage || `https://${baseDomain}/og-image.jpg`, false);

      const update = () => {
        const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        genOutput.value = [
          `<title>${esc(fTitle.value.trim())}</title>`,
          `<meta name="description" content="${esc(fDesc.value.trim())}">`,
          `<meta name="viewport" content="width=device-width, initial-scale=1">`,
          `<link rel="canonical" href="${esc(fUrl.value.trim())}">`,
          `<meta property="og:type" content="website">`,
          `<meta property="og:title" content="${esc(fTitle.value.trim())}">`,
          `<meta property="og:description" content="${esc(fDesc.value.trim())}">`,
          `<meta property="og:url" content="${esc(fUrl.value.trim())}">`,
          fImg.value.trim() ? `<meta property="og:image" content="${esc(fImg.value.trim())}">` : '',
        ].filter(Boolean).join('\n');
      };
      [fTitle, fDesc, fUrl, fImg].forEach((i) => i.addEventListener('input', update));
      update();
    } else if (type === 'robots') {
      const fDis = addGenField('g-rob-dis', 'Disallow paths (one per line)', '/admin/\n/private/', true);
      const fSm = addGenField('g-rob-sm', 'Sitemap URL', `https://${baseDomain}/sitemap.xml`, false);

      const update = () => {
        const lines = ['User-agent: *', 'Allow: /'];
        for (const p of fDis.value.split(/\r?\n/)) {
          const t = p.trim();
          if (t) lines.push(`Disallow: ${t}`);
        }
        if (fSm.value.trim()) {
          lines.push('', `Sitemap: ${fSm.value.trim()}`);
        }
        genOutput.value = lines.join('\n');
      };
      [fDis, fSm].forEach((i) => i.addEventListener('input', update));
      update();
    } else if (type === 'sitemap') {
      const crawledUrls = currentCrawlData?.pages?.length
        ? currentCrawlData.pages.map((p) => p.url).join('\n')
        : `${baseUrl}\nhttps://${baseDomain}/about\nhttps://${baseDomain}/contact`;
      const fUrls = addGenField('g-sm-urls', 'Page URLs (one per line)', crawledUrls, true);

      const update = () => {
        const today = new Date().toISOString().slice(0, 10);
        const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const entries = fUrls.value
          .split(/\r?\n/)
          .map((u) => u.trim())
          .filter((u) => /^https?:\/\//i.test(u))
          .map((u) => `  <url>\n    <loc>${xmlEsc(u)}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`);
        genOutput.value = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>`;
      };
      fUrls.addEventListener('input', update);
      update();
    } else if (type === 'schema') {
      const row = el('div', 'field-row');
      const lbl = el('label', 'field-label', 'Schema Type');
      lbl.setAttribute('for', 'g-sch-type');
      row.appendChild(lbl);
      const sel = document.createElement('select');
      sel.id = 'g-sch-type';
      sel.className = 'select-input';
      for (const optVal of ['Organization', 'WebSite', 'Article', 'LocalBusiness']) {
        const opt = document.createElement('option');
        opt.value = optVal;
        opt.textContent = optVal;
        sel.appendChild(opt);
      }
      row.appendChild(sel);
      genInputs.appendChild(row);

      const fName = addGenField('g-sch-name', 'Site / Brand / Article Title', meta.ogSiteName || meta.title || baseDomain, false);
      const fUrl = addGenField('g-sch-url', 'URL', baseUrl, false);
      const fDesc = addGenField('g-sch-desc', 'Description', meta.description || '', true);

      const update = () => {
        const obj = {
          '@context': 'https://schema.org',
          '@type': sel.value,
          name: fName.value.trim(),
          url: fUrl.value.trim(),
        };
        if (sel.value === 'Article') {
          obj.headline = fName.value.trim();
        }
        if (fDesc.value.trim()) {
          obj.description = fDesc.value.trim();
        }
        genOutput.value = `<script type="application/ld+json">\n${JSON.stringify(obj, null, 2)}\n</script>`;
      };
      [sel, fName, fUrl, fDesc].forEach((i) => i.addEventListener('input', update));
      sel.addEventListener('change', update);
      update();
    }
  }

  // Event wiring
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    runSiteLookup(domainInput.value);
  });

  rankCountrySelect.addEventListener('change', () => {
    const selected = rankCountrySelect.value;
    if (currentReport?.domain) {
      loadCountryRank(currentReport.domain, selected);
    } else {
      kpiTrancoSub.textContent = selected === 'GLOBAL'
        ? 'Global rank \u2022 Rank, NOT visitors'
        : `${selected} rank \u2022 Rank, NOT visitors`;
    }
  });

  compareForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const a = cmpDomainA.value.trim();
    const b = cmpDomainB.value.trim();
    if (!a || !b) {
      clearNode(cmpResult);
      cmpResult.appendChild(el('div', 'chart-empty', 'Please enter both Website A and Website B.'));
      return;
    }
    runCompare(a, b);
  });

  tabKwBtn.addEventListener('click', () => {
    tabKwBtn.classList.add('active');
    tabIdeasBtn.classList.remove('active');
    kwPanel.hidden = false;
    ideasPanel.hidden = true;
  });

  tabIdeasBtn.addEventListener('click', () => {
    tabIdeasBtn.classList.add('active');
    tabKwBtn.classList.remove('active');
    ideasPanel.hidden = false;
    kwPanel.hidden = true;
  });

  kwLenButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeKeywordLen = btn.dataset.kwlen || 'all';
      kwLenButtons.forEach((b) => b.classList.toggle('active', b === btn));
      if (currentReport?.seo) {
        renderKeywordChipsList(currentReport.seo);
      }
    });
  });

  tabCrawlProblems.addEventListener('click', () => {
    tabCrawlProblems.classList.add('active');
    tabCrawlPages.classList.remove('active');
    crawlProblemsPanel.hidden = false;
    crawlPagesPanel.hidden = true;
  });

  tabCrawlPages.addEventListener('click', () => {
    tabCrawlPages.classList.add('active');
    tabCrawlProblems.classList.remove('active');
    crawlPagesPanel.hidden = false;
    crawlProblemsPanel.hidden = true;
  });

  sevButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeSeverityFilter = btn.dataset.sev || 'All';
      sevButtons.forEach((b) => b.classList.toggle('active', b === btn));
      renderCrawlProblems();
    });
  });

  tabToolCompare.addEventListener('click', () => {
    tabToolCompare.classList.add('active');
    tabToolGen.classList.remove('active');
    toolComparePanel.hidden = false;
    toolGenPanel.hidden = true;
  });

  tabToolGen.addEventListener('click', () => {
    tabToolGen.classList.add('active');
    tabToolCompare.classList.remove('active');
    toolGenPanel.hidden = false;
    toolComparePanel.hidden = true;
  });

  genTypeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      genTypeButtons.forEach((b) => b.classList.toggle('active', b === btn));
      renderGeneratorForm(btn.dataset.gen || 'meta');
    });
  });

  genCopyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(genOutput.value);
      genStatus.textContent = 'Copied!';
      genStatus.hidden = false;
      setTimeout(() => { genStatus.hidden = true; }, 1800);
    } catch {
      genOutput.select();
    }
  });

  genDownloadBtn.addEventListener('click', () => {
    const names = {
      meta: 'meta-tags.html',
      robots: 'robots.txt',
      sitemap: 'sitemap.xml',
      schema: 'schema-markup.html',
    };
    const blob = new Blob([genOutput.value], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = names[activeGenerator] || 'seo-output.txt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  });

  pdfBtn.addEventListener('click', () => {
    if (!currentReport) return;
    const prevTitle = document.title;
    document.title = `Web View SEO Report - ${currentReport.domain}`;
    window.print();
    document.title = prevTitle;
  });

  exportBtn.addEventListener('click', () => {
    if (!currentReport) return;
    const blob = new Blob([JSON.stringify(currentReport, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `web-view-${currentReport.domain}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  });

  // Browser-only CSV tools
  function renderCsvError(container, message) {
    clearNode(container);
    const box = el('div', 'problem-detail', message);
    box.style.color = '#991b1b';
    container.appendChild(box);
  }

  function renderGscResults(text) {
    clearNode(gscResult);
    const res = window.WebsiteViewCsv.analyzeGscQueries(text);
    if (!res.ok) {
      renderCsvError(gscResult, res.error);
      return;
    }
    gscResult.appendChild(
      el('p', 'panel-subtitle', `Found ${res.matchingCount} queries in position 4\u201320 (out of ${res.totalRows} rows), sorted by impressions:`)
    );
    if (res.rows.length === 0) {
      gscResult.appendChild(el('div', 'chart-empty', 'No queries found between positions 4 and 20.'));
      return;
    }

    const wrap = el('div', 'table-wrap');
    const table = el('table');
    const thead = el('thead');
    const hr = el('tr');
    ['Query', 'Position', 'Impressions', 'Clicks'].forEach((h) => hr.appendChild(el('th', null, h)));
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el('tbody');
    for (const row of res.rows) {
      const tr = el('tr');
      tr.appendChild(el('td', null, row.query));
      tr.appendChild(el('td', null, String(row.position)));
      tr.appendChild(el('td', null, row.impressions.toLocaleString()));
      tr.appendChild(el('td', null, row.clicks !== null ? row.clicks.toLocaleString() : '\u2014'));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    gscResult.appendChild(wrap);
  }

  function renderGa4Results(text) {
    clearNode(ga4Result);
    const res = window.WebsiteViewCsv.analyzeGa4Pages(text);
    if (!res.ok) {
      renderCsvError(ga4Result, res.error);
      return;
    }
    ga4Result.appendChild(
      el('p', 'panel-subtitle', `Showing top ${res.rows.length} pages sorted by highest bounce rate:`)
    );
    if (res.rows.length === 0) {
      ga4Result.appendChild(el('div', 'chart-empty', 'No valid page rows with bounce rate found.'));
      return;
    }

    const wrap = el('div', 'table-wrap');
    const table = el('table');
    const thead = el('thead');
    const hr = el('tr');
    ['Page', 'Bounce rate', 'Views / Sessions'].forEach((h) => hr.appendChild(el('th', null, h)));
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el('tbody');
    for (const row of res.rows) {
      const tr = el('tr');
      tr.appendChild(el('td', null, row.page));
      tr.appendChild(el('td', null, `${row.bounceRate}%`));
      tr.appendChild(el('td', null, row.views !== null ? row.views.toLocaleString() : '\u2014'));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    ga4Result.appendChild(wrap);
  }

  function wireCsvZone(inputEl, dropEl, handler) {
    const readFile = (file) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => handler(String(reader.result || ''));
      reader.readAsText(file);
    };

    inputEl.addEventListener('change', () => {
      if (inputEl.files && inputEl.files[0]) readFile(inputEl.files[0]);
    });
    dropEl.addEventListener('dragover', (e) => { e.preventDefault(); dropEl.classList.add('drag-over'); });
    dropEl.addEventListener('dragleave', () => dropEl.classList.remove('drag-over'));
    dropEl.addEventListener('drop', (e) => {
      e.preventDefault();
      dropEl.classList.remove('drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file) readFile(file);
    });
  }

  wireCsvZone(gscFile, gscDrop, renderGscResults);
  wireCsvZone(ga4File, ga4Drop, renderGa4Results);
  renderGeneratorForm('meta');
})();
