(function initFeedGenieFilter(global) {
  const Shared = global.FeedGenieShared;
  const { DEFAULT_CONTINUOUS, MSG, STORAGE_KEYS, getRuleAttrName, getSiteConfigKey, normalizeHostname } = Shared;

  const hostname = normalizeHostname(location.hostname);
  const LOG_PREFIX = `[FeedGenie:filter@${hostname}]`;
  const TRACE_PREFIX = `[FeedGenie:filter:trace@${hostname}]`;
  const STYLE_ID = 'fg-filter-style';
  const PREVIEW_CLASS = 'fg-selection-preview';
  const PREVIEW_LIMIT = 12;
  const PREVIEW_DURATION_MS = 6000;

  const state = {
    continuous: DEFAULT_CONTINUOUS,
    debug: false,
    fullScanTimer: null,
    observer: null,
    mutationBatchCount: 0,
    previewTimer: null,
    reportTimer: null,
    rules: [],
    siteConfig: null
  };

  function readDebugFlag() {
    try {
      return localStorage.getItem('FG_DEBUG') === '1';
    } catch (error) {
      return false;
    }
  }

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  function err(...args) {
    console.error(LOG_PREFIX, ...args);
  }

  function trace(...args) {
    if (state.debug) {
      console.debug(TRACE_PREFIX, ...args);
    }
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) {
      return;
    }

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .fg-wrapper {
        position: relative;
        transition: opacity 180ms ease, filter 180ms ease, max-height 220ms ease;
      }
      .fg-wrapper[data-fg-mode="hide"] {
        overflow: hidden;
        max-height: 0;
      }
      .fg-wrapper[data-fg-mode="hide"][data-fg-revealed="1"] {
        max-height: 2000px;
      }
      .fg-wrapper[data-fg-mode="dim"] {
        opacity: 0.15;
        filter: grayscale(0.6);
      }
      .fg-wrapper[data-fg-mode="dim"].fg-hover {
        opacity: 1;
        filter: none;
      }
      .fg-reveal-strip {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 6px 0;
        padding: 8px 12px;
        border: 1px solid rgba(139, 92, 246, 0.35);
        border-radius: 12px;
        background: rgba(92, 42, 160, 0.12);
        color: #6d28d9;
        font: 12px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        cursor: pointer;
      }
      .fg-reveal-strip strong {
        color: #5b21b6;
      }
      .fg-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        margin: 0 0 8px;
        padding: 4px 8px;
        border-radius: 999px;
        border: 1px solid rgba(220, 38, 38, 0.28);
        background: rgba(254, 226, 226, 0.92);
        color: #991b1b;
        font: 11px/1.3 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-weight: 700;
      }
      .${PREVIEW_CLASS} {
        outline: 2px solid rgba(245, 158, 11, 0.95) !important;
        outline-offset: 2px !important;
        box-shadow: 0 0 0 9999px rgba(245, 158, 11, 0.04) inset;
        transition: outline-color 180ms ease, box-shadow 180ms ease;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function clearSelectionPreview() {
    if (state.previewTimer) {
      clearTimeout(state.previewTimer);
      state.previewTimer = null;
    }

    document.querySelectorAll(`.${PREVIEW_CLASS}`).forEach((node) => {
      node.classList.remove(PREVIEW_CLASS);
    });
  }

  function previewSelectedCards() {
    clearSelectionPreview();

    if (!state.siteConfig || !state.siteConfig.cardSelector) {
      return;
    }

    ensureStyles();
    const cards = getCards().slice(0, PREVIEW_LIMIT);
    if (!cards.length) {
      return;
    }

    cards.forEach((card) => card.classList.add(PREVIEW_CLASS));
    state.previewTimer = setTimeout(() => {
      clearSelectionPreview();
    }, PREVIEW_DURATION_MS);
  }

  function enabledRules() {
    return state.rules.filter((rule) => rule && rule.enabled);
  }

  function clearReportTimer() {
    if (state.reportTimer) {
      clearTimeout(state.reportTimer);
      state.reportTimer = null;
    }
  }

  function scheduleStatsReport() {
    clearReportTimer();
    state.reportTimer = setTimeout(reportStats, 400);
  }

  function reportStats() {
    state.reportTimer = null;
    const stats = {};
    const cards = getCards();
    for (const rule of state.rules) {
      let count = 0;
      const attrName = getRuleAttrName(rule.id);
      for (const card of cards) {
        if (card.hasAttribute(attrName)) {
          count += 1;
        }
      }
      stats[rule.id] = count;
    }

    chrome.runtime.sendMessage({ type: MSG.FILTER_STATS, hostname, stats }).catch(() => {});
  }

  function buildShortKeywordRegex(keyword) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i');
  }

  function getCardText(card) {
    if (!card) {
      return '';
    }

    if (state.siteConfig && state.siteConfig.textSelector) {
      const node = card.querySelector(state.siteConfig.textSelector);
      if (node && node.innerText) {
        return node.innerText;
      }
    }

    return card.innerText || '';
  }

  function ruleMatchesText(rule, text) {
    if (rule && rule.matchAll) {
      return true;
    }

    const lowerText = String(text || '').toLowerCase();
    for (const keyword of Array.isArray(rule.keywords) ? rule.keywords : []) {
      const lowerKeyword = String(keyword || '').toLowerCase();
      if (!lowerKeyword) {
        continue;
      }

      const matched = lowerKeyword.length <= 3
        ? buildShortKeywordRegex(lowerKeyword).test(lowerText)
        : lowerText.includes(lowerKeyword);

      trace('match-check', rule.label, lowerKeyword, matched);
      if (matched) {
        return true;
      }
    }
    return false;
  }

  function getCards() {
    if (!state.siteConfig || !state.siteConfig.cardSelector) {
      return [];
    }

    try {
      return Array.from(document.querySelectorAll(state.siteConfig.cardSelector)).filter((node) => node instanceof HTMLElement);
    } catch (error) {
      warn('Invalid card selector', state.siteConfig.cardSelector, error);
      return [];
    }
  }

  function getWrapper(card) {
    return card.parentElement && card.parentElement.classList.contains('fg-wrapper') ? card.parentElement : null;
  }

  function createRevealStrip(card, rule, wrapper) {
    const strip = document.createElement('div');
    strip.className = 'fg-reveal-strip';
    strip.setAttribute('data-fg-owned', '1');
    strip.setAttribute('data-fg-rule-id', rule.id);
    strip.textContent = 'Hidden by Feed Genie | ';
    const label = document.createElement('strong');
    label.textContent = rule.label;
    strip.appendChild(label);
    strip.appendChild(document.createTextNode(' | Show v'));
    strip.addEventListener('click', () => {
      wrapper.dataset.fgRevealed = '1';
      strip.hidden = true;
    });
    return strip;
  }

  function applyPrimaryEffect(card, rule) {
    if (card.dataset.fgPrimaryRuleId && card.dataset.fgPrimaryRuleId !== rule.id) {
      return;
    }

    if (getWrapper(card)) {
      return;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'fg-wrapper';
    wrapper.setAttribute('data-fg-owned', '1');
    wrapper.setAttribute('data-fg-mode', rule.action);
    wrapper.setAttribute('data-fg-rule-id', rule.id);
    card.dataset.fgPrimaryRuleId = rule.id;

    const parent = card.parentNode;
    if (!parent) {
      return;
    }

    parent.insertBefore(wrapper, card);
    wrapper.appendChild(card);

    if (rule.action === 'hide') {
      const strip = createRevealStrip(card, rule, wrapper);
      parent.insertBefore(strip, wrapper);
    }

    if (rule.action === 'dim') {
      wrapper.addEventListener('mouseenter', () => wrapper.classList.add('fg-hover'));
      wrapper.addEventListener('mouseleave', () => wrapper.classList.remove('fg-hover'));
    }
  }

  function applyLabel(card, rule) {
    if (card.querySelector(`.fg-label[data-fg-rule-id="${CSS.escape(rule.id)}"]`)) {
      return;
    }

    const badge = document.createElement('div');
    badge.className = 'fg-label';
    badge.setAttribute('data-fg-owned', '1');
    badge.setAttribute('data-fg-rule-id', rule.id);
    badge.textContent = 'Warning: ' + rule.label;
    card.insertBefore(badge, card.firstChild);
  }

  function applyRule(card, rule, text) {
    const attrName = getRuleAttrName(rule.id);
    if (card.hasAttribute(attrName)) {
      return false;
    }

    if (!ruleMatchesText(rule, text)) {
      return false;
    }

    if (rule.action === 'label') {
      applyLabel(card, rule);
    } else {
      applyPrimaryEffect(card, rule);
    }

    card.setAttribute(attrName, rule.action);
    return true;
  }

  function processCard(card) {
    if (!(card instanceof HTMLElement) || !card.isConnected) {
      return;
    }

    if (card.closest('#fg-picker-toolbar')) {
      return;
    }

    const text = getCardText(card);
    let changed = false;

    for (const rule of enabledRules()) {
      if (applyRule(card, rule, text)) {
        changed = true;
      }
    }

    card.dataset.fgProcessed = '1';
    if (changed) {
      scheduleStatsReport();
    }
  }

  function clearCardMarkers(card) {
    delete card.dataset.fgProcessed;
    delete card.dataset.fgPrimaryRuleId;
    for (const name of card.getAttributeNames()) {
      if (name.startsWith('data-fg-rule-')) {
        card.removeAttribute(name);
      }
    }
  }

  function unwrapWrapper(wrapper) {
    const parent = wrapper.parentNode;
    if (!parent) {
      return;
    }

    while (wrapper.firstChild) {
      parent.insertBefore(wrapper.firstChild, wrapper);
    }
    parent.removeChild(wrapper);
  }

  function resetDomEffects() {
    document.querySelectorAll('.fg-label, .fg-reveal-strip').forEach((node) => node.remove());

    const wrappers = Array.from(document.querySelectorAll('.fg-wrapper'));
    wrappers.forEach((wrapper) => unwrapWrapper(wrapper));

    document.querySelectorAll('[data-fg-processed], [data-fg-primary-rule-id]').forEach((card) => {
      if (card instanceof HTMLElement) {
        clearCardMarkers(card);
      }
    });
    scheduleStatsReport();
  }

  function scanAll() {
    if (!state.siteConfig || !state.siteConfig.cardSelector) {
      return;
    }

    ensureStyles();
    getCards().forEach(processCard);
    scheduleStatsReport();
  }

  function scheduleFullScan(delay) {
    if (state.fullScanTimer) {
      clearTimeout(state.fullScanTimer);
    }
    state.fullScanTimer = setTimeout(() => {
      state.fullScanTimer = null;
      scanAll();
    }, delay);
  }

  function stopObserver() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
  }

  function handleMutations(mutations) {
    if (!state.continuous) {
      stopObserver();
      return;
    }

    state.mutationBatchCount += 1;
    const cards = new Set();

    for (const mutation of mutations) {
      for (const node of Array.from(mutation.addedNodes || [])) {
        if (!(node instanceof Element)) {
          continue;
        }

        if (state.siteConfig && state.siteConfig.cardSelector && node.matches(state.siteConfig.cardSelector)) {
          cards.add(node);
        }

        if (state.siteConfig && state.siteConfig.cardSelector) {
          node.querySelectorAll(state.siteConfig.cardSelector).forEach((card) => cards.add(card));
        }
      }
    }

    cards.forEach(processCard);

    if (state.mutationBatchCount % 100 === 0) {
      scanAll();
    }
  }

  function startObserver() {
    if (!state.continuous || !state.siteConfig || !state.siteConfig.cardSelector || !document.body || state.observer) {
      return;
    }

    state.observer = new MutationObserver(handleMutations);
    state.observer.observe(document.body, { childList: true, subtree: true });
  }

  function applyRuleUpdate(rules) {
    state.rules = Array.isArray(rules) ? rules : [];
    resetDomEffects();
    scanAll();
  }

  function applySiteConfig(siteConfig) {
    state.siteConfig = siteConfig || null;
    previewSelectedCards();
    resetDomEffects();
    stopObserver();

    if (state.continuous) {
      startObserver();
      scanAll();
    } else {
      scheduleFullScan(600);
    }
  }

  function applyModeUpdate(continuous) {
    state.continuous = Boolean(continuous);

    if (state.continuous) {
      resetDomEffects();
      startObserver();
      scanAll();
    } else {
      stopObserver();
      resetDomEffects();
      scheduleFullScan(600);
    }
  }

  async function loadInitialState() {
    state.debug = readDebugFlag();
    const siteKey = getSiteConfigKey(hostname);
    const stored = await chrome.storage.local.get([STORAGE_KEYS.RULES, STORAGE_KEYS.CONTINUOUS, siteKey]);
    state.rules = Array.isArray(stored[STORAGE_KEYS.RULES]) ? stored[STORAGE_KEYS.RULES] : [];
    state.continuous = typeof stored[STORAGE_KEYS.CONTINUOUS] === 'boolean' ? stored[STORAGE_KEYS.CONTINUOUS] : DEFAULT_CONTINUOUS;
    state.siteConfig = stored[siteKey] || null;

    if (state.continuous) {
      startObserver();
      scanAll();
    } else {
      scheduleFullScan(600);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type) {
      return false;
    }

    switch (message.type) {
      case MSG.RULES_UPDATED:
        applyRuleUpdate(message.rules || []);
        break;

      case MSG.SITE_CONFIG_UPDATED:
        if (message.hostname === hostname) {
          applySiteConfig(message.siteConfig || null);
        }
        break;

      case MSG.MODE_UPDATED:
        applyModeUpdate(message.continuous);
        break;

      case MSG.PING:
        {
          const matchedCards = getCards().length;
          const cardSelector = state.siteConfig && state.siteConfig.cardSelector ? state.siteConfig.cardSelector : null;
          const textSelector = state.siteConfig && state.siteConfig.textSelector ? state.siteConfig.textSelector : null;

          sendResponse({
            ok: true,
            hostname,
            ruleCount: state.rules.length,
            continuous: state.continuous,
            siteConfigured: Boolean(cardSelector),
            cardSelector,
            textSelector,
            matchedCards
          });
          return true;
        }

      default:
        break;
    }

    return false;
  });

  loadInitialState().then(() => log('Content filter ready')).catch((error) => err('Failed to initialize filter', error));
})(globalThis);
