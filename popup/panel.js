(function initFeedGeniePanel(global) {
  const Shared = global.FeedGenieShared;
  const { MODEL_CONFIGS, MSG } = Shared;
  const LOG_PREFIX = '[FeedGenie:panel]';

  const state = {
    activeContext: null,
    continuous: true,
    lastModel: Object.keys(MODEL_CONFIGS)[0],
    modelReady: false,
    modelKey: null,
    parsedRule: null,
    pickerActive: false,
    progressPercent: 0,
    progressText: 'Model idle.',
    ruleStats: {},
    rules: []
  };

  const els = {};

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function $(id) {
    return document.getElementById(id);
  }

  function cacheElements() {
    [
      'cardSelectorText', 'continuousToggle', 'extractBtn', 'hostBadge', 'loadModelBtn',
      'consoleSnippet', 'modelSelect', 'modelSize', 'pickElementBtn', 'previewAction', 'previewBox',
      'previewEmpty', 'previewKeywords', 'previewLabel', 'progressBar', 'progressText',
      'ruleInput', 'rulesList', 'saveRuleBtn', 'selectionHint', 'siteWarning', 'statusBadge', 'textSelectorText'
    ].forEach((id) => {
      els[id] = $(id);
    });
  }

  function escapeForSnippet(value) {
    return JSON.stringify(String(value || ''));
  }

  function buildConsoleSnippet() {
    const siteConfig = state.activeContext && state.activeContext.siteConfig;
    if (!siteConfig || !siteConfig.cardSelector) {
      return '// Pick an element to generate a console snippet.';
    }

    const cardSelector = escapeForSnippet(siteConfig.cardSelector);
    const textSelector = siteConfig.textSelector ? escapeForSnippet(siteConfig.textSelector) : 'null';

    return [
      `const cardSelector = ${cardSelector};`,
      `const textSelector = ${textSelector};`,
      'const cards = Array.from(document.querySelectorAll(cardSelector));',
      'console.log("Matched cards:", cards.length);',
      'cards.slice(0, 12).forEach((card, index) => {',
      '  card.style.outline = "2px solid #f59e0b";',
      '  card.style.outlineOffset = "2px";',
      '  const text = textSelector ? (card.querySelector(textSelector)?.innerText || "") : (card.innerText || "");',
      '  console.log(index + 1, { card, text: text.slice(0, 160) });',
      '});'
    ].join('\n');
  }

  function renderModels() {
    els.modelSelect.innerHTML = Object.entries(MODEL_CONFIGS).map(([key, config]) => {
      const recommended = config.recommended ? ' (recommended)' : '';
      return `<option value="${key}">${config.label}${recommended}</option>`;
    }).join('');
    els.modelSelect.value = state.lastModel;
    renderModelMeta();
  }

  function renderModelMeta() {
    const config = MODEL_CONFIGS[els.modelSelect.value] || MODEL_CONFIGS[state.lastModel];
    els.modelSize.textContent = config ? `${config.dtype} / ${config.size}` : '';
  }

  function renderHeader() {
    if (state.modelReady) {
      els.statusBadge.className = 'badge success';
      els.statusBadge.textContent = `Ready / ${MODEL_CONFIGS[state.modelKey]?.label || state.modelKey}`;
    } else {
      els.statusBadge.className = 'badge warn';
      els.statusBadge.textContent = 'Model not loaded';
    }

    if (state.activeContext && state.activeContext.hostname) {
      els.hostBadge.textContent = state.activeContext.hostname;
    } else {
      els.hostBadge.textContent = 'No active site';
    }
  }

  function renderProgress() {
    els.progressBar.style.width = `${state.progressPercent}%`;
    els.progressText.textContent = state.progressText;
  }

  function renderSiteConfig() {
    const siteConfig = state.activeContext && state.activeContext.siteConfig;
    const contentState = state.activeContext && state.activeContext.contentState;
    const hasConfig = Boolean(siteConfig && siteConfig.cardSelector);
    els.siteWarning.classList.toggle('hidden', hasConfig);
    els.cardSelectorText.textContent = hasConfig ? siteConfig.cardSelector : 'Not configured';
    els.textSelectorText.textContent = hasConfig
      ? (siteConfig.textSelector || 'Using full card text')
      : 'Using full card text';

    if (!hasConfig) {
      els.selectionHint.classList.add('hidden');
      els.selectionHint.textContent = '';
    } else {
      const matchedCards = contentState && typeof contentState.matchedCards === 'number' ? contentState.matchedCards : null;
      const impactText = matchedCards === null
        ? 'Actions will apply to the picked repeated element type on this page.'
        : `Actions will apply to ${matchedCards} matching element${matchedCards === 1 ? '' : 's'} on this page.`;
      const selectorText = contentState && contentState.cardSelector ? ` Selected pattern: ${contentState.cardSelector}.` : '';
      els.selectionHint.textContent = `${impactText}${selectorText} Generic commands like "hide this card" affect all matching picked elements.`;
      els.selectionHint.classList.remove('hidden');
    }

    els.pickElementBtn.classList.toggle('picker-live', state.pickerActive);
  }

  function renderParsedRule() {
    if (!state.parsedRule) {
      els.previewEmpty.classList.remove('hidden');
      els.previewBox.classList.add('hidden');
      els.saveRuleBtn.disabled = true;
      return;
    }

    els.previewEmpty.classList.add('hidden');
    els.previewBox.classList.remove('hidden');
    els.previewAction.className = `badge ${state.parsedRule.action}`;
    els.previewAction.textContent = state.parsedRule.action;
    els.previewLabel.textContent = state.parsedRule.label;
    const previewKeywords = state.parsedRule.matchAll
      ? ['all picked elements']
      : (state.parsedRule.keywords || []);
    els.previewKeywords.innerHTML = previewKeywords.map((keyword) => `<span class="chip">${keyword}</span>`).join('');
    els.saveRuleBtn.disabled = false;
  }

  function renderRules() {
    els.rulesList.innerHTML = '';
    if (!state.rules.length) {
      els.rulesList.innerHTML = '<div class="empty">No saved rules yet.</div>';
      return;
    }

    for (const rule of state.rules) {
      const card = document.createElement('div');
      card.className = 'rule-card';
      const count = state.ruleStats[rule.id] || 0;
      const keywords = rule.matchAll ? ['all picked elements'] : (rule.keywords || []).slice(0, 8);
      card.innerHTML = `
        <div class="between">
          <div class="row">
            <span class="badge ${rule.action}">${rule.action}</span>
            <strong>${rule.label}</strong>
          </div>
          <span class="badge">${count} filtered</span>
        </div>
        <div class="muted">${rule.text}</div>
        <div class="chips">${keywords.map((keyword) => `<span class="chip">${keyword}</span>`).join('')}</div>
        <div class="rule-actions">
          <button class="secondary" data-action="toggle" data-rule-id="${rule.id}">${rule.enabled ? 'Pause' : 'Resume'}</button>
          <button class="danger" data-action="delete" data-rule-id="${rule.id}">Delete</button>
        </div>
      `;
      els.rulesList.appendChild(card);
    }
  }

  function renderControls() {
    const hasSiteConfig = Boolean(state.activeContext && state.activeContext.siteConfig && state.activeContext.siteConfig.cardSelector);
    els.continuousToggle.checked = state.continuous;
    els.extractBtn.disabled = !state.modelReady || !hasSiteConfig;
    els.ruleInput.disabled = !state.modelReady || !hasSiteConfig;
    els.pickElementBtn.disabled = !state.activeContext || !state.activeContext.hostname;
    els.consoleSnippet.textContent = buildConsoleSnippet();
  }

  function renderAll() {
    renderModelMeta();
    renderHeader();
    renderProgress();
    renderSiteConfig();
    renderParsedRule();
    renderRules();
    renderControls();
  }

  async function refreshState() {
    const response = await chrome.runtime.sendMessage({ type: MSG.GET_PANEL_STATE });
    state.rules = response.rules || [];
    state.continuous = Boolean(response.continuous);
    state.lastModel = response.lastModel || state.lastModel;
    state.activeContext = response.activeContext || null;
    state.modelReady = Boolean(response.modelStatus && response.modelStatus.ready);
    state.modelKey = response.modelStatus ? response.modelStatus.modelKey : null;
    els.modelSelect.value = state.lastModel;
    if (state.modelReady && state.progressPercent < 100) {
      state.progressPercent = 100;
      state.progressText = 'Model ready.';
    }
    renderAll();
  }

  async function handleLoadModel() {
    state.progressPercent = 1;
    state.progressText = 'Requesting model load...';
    state.modelReady = false;
    state.modelKey = null;
    renderProgress();
    renderHeader();
    renderControls();

    const modelKey = els.modelSelect.value;
    state.lastModel = modelKey;
    await chrome.runtime.sendMessage({ type: MSG.LOAD_MODEL, modelKey });
  }

  async function handleExtractRule() {
    const text = els.ruleInput.value.trim();
    if (!text) {
      return;
    }

    state.progressText = 'Extracting keywords...';
    renderProgress();

    const response = await chrome.runtime.sendMessage({ type: MSG.PARSE_RULE, text });
    if (response && response.rule) {
      state.parsedRule = response.rule;
      if (response.fallback) {
        state.progressText = 'Model parse fallback used.';
      }
      renderParsedRule();
    }
  }

  async function handleSaveRule() {
    if (!state.parsedRule) {
      return;
    }

    await chrome.runtime.sendMessage({ type: MSG.SAVE_RULE, rule: state.parsedRule });
    state.parsedRule = null;
    els.ruleInput.value = '';
    renderParsedRule();
    await refreshState();
  }

  async function handleStartPicker() {
    state.pickerActive = true;
    renderSiteConfig();
    try {
      await chrome.runtime.sendMessage({ type: MSG.PICKER_START });
    } catch (error) {
      state.pickerActive = false;
      renderSiteConfig();
      log('Picker start failed', error);
    }
  }

  async function handleRuleAction(target) {
    const ruleId = target.getAttribute('data-rule-id');
    const action = target.getAttribute('data-action');

    if (action === 'toggle') {
      await chrome.runtime.sendMessage({ type: MSG.TOGGLE_RULE, ruleId });
    }

    if (action === 'delete') {
      await chrome.runtime.sendMessage({ type: MSG.DELETE_RULE, ruleId });
    }
  }

  function bindEvents() {
    els.modelSelect.addEventListener('change', () => {
      state.lastModel = els.modelSelect.value;
      renderModelMeta();
    });
    els.loadModelBtn.addEventListener('click', handleLoadModel);
    els.extractBtn.addEventListener('click', handleExtractRule);
    els.saveRuleBtn.addEventListener('click', handleSaveRule);
    els.pickElementBtn.addEventListener('click', handleStartPicker);

    els.ruleInput.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !els.extractBtn.disabled) {
        handleExtractRule();
      }
    });

    els.continuousToggle.addEventListener('change', async () => {
      state.continuous = els.continuousToggle.checked;
      renderControls();
      await chrome.runtime.sendMessage({ type: MSG.MODE_UPDATED, continuous: state.continuous });
    });

    els.rulesList.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
      if (target) {
        handleRuleAction(target).then(refreshState);
      }
    });

    chrome.runtime.onMessage.addListener((message) => {
      if (!message || !message.type || (message.target && message.target !== 'panel')) {
        return;
      }

      switch (message.type) {
        case MSG.PROGRESS:
          state.progressPercent = typeof message.percent === 'number' ? message.percent : state.progressPercent;
          state.progressText = message.text || state.progressText;
          if (state.progressPercent < 100) {
            state.modelReady = false;
          }
          renderProgress();
          renderHeader();
          renderControls();
          break;

        case MSG.MODEL_READY:
          state.modelReady = true;
          state.modelKey = message.modelKey;
          state.progressPercent = 100;
          state.progressText = 'Model ready.';
          renderAll();
          break;

        case MSG.RULE_PARSED:
          state.parsedRule = message.rule;
          renderParsedRule();
          break;

        case MSG.RULES_UPDATED:
          state.rules = message.rules || [];
          renderRules();
          break;

        case MSG.FILTER_STATS:
          if (!state.activeContext || message.hostname === state.activeContext.hostname) {
            state.ruleStats = message.stats || {};
            renderRules();
          }
          break;

        case MSG.PICKER_RESULT:
          state.pickerActive = false;
          refreshState();
          break;

        case MSG.PICKER_CANCELLED:
          state.pickerActive = false;
          renderSiteConfig();
          break;

        case MSG.ACTIVE_CONTEXT_UPDATED:
          state.activeContext = message.context || null;
          renderAll();
          refreshState();
          break;

        case MSG.MODE_UPDATED:
          state.continuous = Boolean(message.continuous);
          renderControls();
          break;

        default:
          break;
      }
    });
  }

  cacheElements();
  renderModels();
  bindEvents();
  refreshState().catch((error) => log('Initial panel state failed', error));
})(globalThis);
