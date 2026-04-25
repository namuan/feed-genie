importScripts('../shared/messages.js');

const Shared = globalThis.FeedGenieShared;
const { DEFAULT_CONTINUOUS, MODEL_CONFIGS, MSG, STORAGE_KEYS, getSiteConfigKey, normalizeHostname } = Shared;

const LOG_PREFIX = '[FeedGenie:bg]';

let creatingOffscreenPromise = null;
let cachedModelStatus = { ready: false, modelKey: null };

function log(...args) {
  console.log(LOG_PREFIX, ...args);
}

function warn(...args) {
  console.warn(LOG_PREFIX, ...args);
}

function error(...args) {
  console.error(LOG_PREFIX, ...args);
}

async function initializeDefaults() {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.RULES, STORAGE_KEYS.CONTINUOUS]);
  const patch = {};

  if (!Array.isArray(stored[STORAGE_KEYS.RULES])) {
    patch[STORAGE_KEYS.RULES] = [];
  }

  if (typeof stored[STORAGE_KEYS.CONTINUOUS] !== 'boolean') {
    patch[STORAGE_KEYS.CONTINUOUS] = DEFAULT_CONTINUOUS;
  }

  if (Object.keys(patch).length) {
    await chrome.storage.local.set(patch);
  }
}

async function ensureOffscreenDocument() {
  if (creatingOffscreenPromise) {
    return creatingOffscreenPromise;
  }

  creatingOffscreenPromise = (async () => {
    try {
      if (chrome.offscreen && typeof chrome.offscreen.hasDocument === 'function') {
        const hasDocument = await chrome.offscreen.hasDocument();
        if (hasDocument) {
          return;
        }
      }

      await chrome.offscreen.createDocument({
        url: 'offscreen/offscreen.html',
        reasons: ['DOM_PARSER'],
        justification: 'Load and keep the local language model warm for rule parsing.'
      });
    } catch (createError) {
      if (!String(createError).includes('single offscreen document')) {
        throw createError;
      }
    }
  })();

  try {
    await creatingOffscreenPromise;
  } finally {
    creatingOffscreenPromise = null;
  }
}

async function emitRuntimeMessage(message) {
  try {
    await chrome.runtime.sendMessage({ ...message, target: 'panel', source: 'background' });
  } catch (sendError) {
    if (!String(sendError).includes('Receiving end does not exist')) {
      warn('Runtime relay failed', sendError);
    }
  }
}

async function safeSendToTab(tabId, message) {
  if (!tabId) {
    return null;
  }

  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (sendError) {
    if (!String(sendError).includes('Receiving end does not exist')) {
      warn('Tab relay failed', tabId, sendError);
    }
    return null;
  }
}

async function broadcastToTabs(message) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map((tab) => safeSendToTab(tab.id, message)));
}

async function getRules() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.RULES);
  return Array.isArray(stored[STORAGE_KEYS.RULES]) ? stored[STORAGE_KEYS.RULES] : [];
}

async function setRules(rules) {
  await chrome.storage.local.set({ [STORAGE_KEYS.RULES]: rules });
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs[0] || null;
}

async function getActiveContext() {
  const activeTab = await getActiveTab();

  if (!activeTab || !activeTab.id) {
    return null;
  }

  const url = activeTab.url || '';
  let hostname = '';
  try {
    hostname = normalizeHostname(url ? new URL(url).hostname : '');
  } catch (urlError) {
    hostname = '';
  }
  const siteKey = hostname ? getSiteConfigKey(hostname) : null;
  const stored = siteKey ? await chrome.storage.local.get(siteKey) : {};
  const siteConfig = siteKey ? stored[siteKey] || null : null;
  const contentState = await safeSendToTab(activeTab.id, { type: MSG.PING });

  return {
    tabId: activeTab.id,
    url,
    hostname,
    title: activeTab.title || '',
    siteConfig,
    contentState: contentState || null
  };
}

async function getModelStatus() {
  try {
    if (chrome.offscreen && typeof chrome.offscreen.hasDocument === 'function') {
      const hasDocument = await chrome.offscreen.hasDocument();
      if (!hasDocument) {
        return cachedModelStatus;
      }
    }

    const response = await chrome.runtime.sendMessage({ type: MSG.GET_MODEL_STATUS, target: 'offscreen' });
    if (response && typeof response.ready === 'boolean') {
      cachedModelStatus = response;
      return response;
    }
  } catch (statusError) {
    warn('Model status lookup failed', statusError);
  }

  return cachedModelStatus;
}

async function getPanelState() {
  const [stored, activeContext, modelStatus] = await Promise.all([
    chrome.storage.local.get([STORAGE_KEYS.RULES, STORAGE_KEYS.CONTINUOUS, STORAGE_KEYS.LAST_MODEL]),
    getActiveContext(),
    getModelStatus()
  ]);

  return {
    ok: true,
    rules: Array.isArray(stored[STORAGE_KEYS.RULES]) ? stored[STORAGE_KEYS.RULES] : [],
    continuous: typeof stored[STORAGE_KEYS.CONTINUOUS] === 'boolean' ? stored[STORAGE_KEYS.CONTINUOUS] : DEFAULT_CONTINUOUS,
    lastModel: stored[STORAGE_KEYS.LAST_MODEL] || Object.keys(MODEL_CONFIGS)[0],
    modelStatus,
    activeContext
  };
}

async function loadModel(modelKey) {
  const selectedModelKey = MODEL_CONFIGS[modelKey] ? modelKey : Object.keys(MODEL_CONFIGS)[0];
  await ensureOffscreenDocument();
  await chrome.storage.local.set({ [STORAGE_KEYS.LAST_MODEL]: selectedModelKey });
  return chrome.runtime.sendMessage({ type: MSG.OFFSCREEN_LOAD, modelKey: selectedModelKey, target: 'offscreen' });
}

async function parseRule(text) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({ type: MSG.OFFSCREEN_PARSE, text, target: 'offscreen' });
}

async function saveRule(rule) {
  const rules = await getRules();
  const nextRules = rules.concat(rule);
  await setRules(nextRules);
  await broadcastToTabs({ type: MSG.RULES_UPDATED, rules: nextRules });
  await emitRuntimeMessage({ type: MSG.RULES_UPDATED, rules: nextRules });
  return nextRules;
}

async function toggleRule(ruleId) {
  const rules = await getRules();
  const nextRules = rules.map((rule) => rule.id === ruleId ? { ...rule, enabled: !rule.enabled } : rule);
  await setRules(nextRules);
  await broadcastToTabs({ type: MSG.RULES_UPDATED, rules: nextRules });
  await emitRuntimeMessage({ type: MSG.RULES_UPDATED, rules: nextRules });
  return nextRules;
}

async function deleteRule(ruleId) {
  const rules = await getRules();
  const nextRules = rules.filter((rule) => rule.id !== ruleId);
  await setRules(nextRules);
  await broadcastToTabs({ type: MSG.RULES_UPDATED, rules: nextRules });
  await emitRuntimeMessage({ type: MSG.RULES_UPDATED, rules: nextRules });
  return nextRules;
}

async function updateMode(continuous) {
  const nextContinuous = Boolean(continuous);
  await chrome.storage.local.set({ [STORAGE_KEYS.CONTINUOUS]: nextContinuous });
  await broadcastToTabs({ type: MSG.MODE_UPDATED, continuous: nextContinuous });
  await emitRuntimeMessage({ type: MSG.MODE_UPDATED, continuous: nextContinuous });
  return nextContinuous;
}

async function startPicker() {
  const activeTab = await getActiveTab();

  if (!activeTab || !activeTab.id) {
    throw new Error('No active tab available for picker.');
  }

  await safeSendToTab(activeTab.id, { type: MSG.PICKER_START });
  return { ok: true, tabId: activeTab.id };
}

async function saveSiteConfigFromPicker(message, sender) {
  const senderUrl = sender && sender.tab && sender.tab.url ? sender.tab.url : '';
  const hostname = normalizeHostname(message.hostname || (senderUrl ? new URL(senderUrl).hostname : ''));

  if (!hostname) {
    throw new Error('Could not resolve hostname for picker result.');
  }

  const siteConfig = {
    hostname,
    cardSelector: message.cardSelector,
    textSelector: message.textSelector,
    candidates: Array.isArray(message.candidates) ? message.candidates.slice(0, 5) : [],
    savedAt: Date.now()
  };

  await chrome.storage.local.set({ [getSiteConfigKey(hostname)]: siteConfig });

  if (sender && sender.tab && sender.tab.id) {
    await safeSendToTab(sender.tab.id, { type: MSG.SITE_CONFIG_UPDATED, hostname, siteConfig });
  }

  await emitRuntimeMessage({
    type: MSG.PICKER_RESULT,
    hostname,
    siteConfig,
    tabId: sender && sender.tab ? sender.tab.id : null
  });

  const activeContext = await getActiveContext();
  await emitRuntimeMessage({ type: MSG.ACTIVE_CONTEXT_UPDATED, context: activeContext });

  return siteConfig;
}

async function handlePing() {
  const activeContext = await getActiveContext();
  return {
    ok: true,
    activeContext,
    timestamp: Date.now()
  };
}

async function notifyActiveContextChanged() {
  const context = await getActiveContext();
  await emitRuntimeMessage({ type: MSG.ACTIVE_CONTEXT_UPDATED, context });
}

chrome.runtime.onInstalled.addListener(() => {
  initializeDefaults().catch((installError) => error('Failed to initialize defaults', installError));
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  initializeDefaults().catch((startupError) => error('Startup init failed', startupError));
});

chrome.action.onClicked.addListener((tab) => {
  if (!tab || !tab.id || !chrome.sidePanel || typeof chrome.sidePanel.open !== 'function') {
    return;
  }

  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
});

chrome.tabs.onActivated.addListener(() => {
  notifyActiveContextChanged().catch((tabError) => warn('Failed to notify active tab change', tabError));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete' || changeInfo.url) {
    notifyActiveContextChanged().catch((updateError) => warn('Failed to notify tab update', updateError));
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) {
    return false;
  }

  if (message.target === 'offscreen' || message.target === 'panel') {
    return false;
  }

  (async () => {
    switch (message.type) {
      case MSG.GET_PANEL_STATE:
        sendResponse(await getPanelState());
        return;

      case MSG.LOAD_MODEL:
        sendResponse(await loadModel(message.modelKey));
        return;

      case MSG.PARSE_RULE: {
        const parsed = await parseRule(message.text);
        if (parsed && parsed.rule) {
          await emitRuntimeMessage({ type: MSG.RULE_PARSED, rule: parsed.rule, fallback: parsed.fallback === true });
        }
        sendResponse(parsed);
        return;
      }

      case MSG.SAVE_RULE:
        sendResponse({ ok: true, rules: await saveRule(message.rule) });
        return;

      case MSG.TOGGLE_RULE:
        sendResponse({ ok: true, rules: await toggleRule(message.ruleId) });
        return;

      case MSG.DELETE_RULE:
        sendResponse({ ok: true, rules: await deleteRule(message.ruleId) });
        return;

      case MSG.MODE_UPDATED:
        sendResponse({ ok: true, continuous: await updateMode(message.continuous) });
        return;

      case MSG.PICKER_START:
        sendResponse(await startPicker());
        return;

      case MSG.PICKER_RESULT:
        sendResponse({ ok: true, siteConfig: await saveSiteConfigFromPicker(message, sender) });
        return;

      case MSG.PICKER_CANCELLED:
        await emitRuntimeMessage({ type: MSG.PICKER_CANCELLED, tabId: sender && sender.tab ? sender.tab.id : null });
        sendResponse({ ok: true });
        return;

      case MSG.PROGRESS:
      case MSG.MODEL_READY:
        if (message.type === MSG.MODEL_READY) {
          cachedModelStatus = { ready: true, modelKey: message.modelKey || null };
        }
        await emitRuntimeMessage(message);
        sendResponse({ ok: true });
        return;

      case MSG.FILTER_STATS:
        await emitRuntimeMessage({
          type: MSG.FILTER_STATS,
          hostname: message.hostname,
          stats: message.stats || {},
          tabId: sender && sender.tab ? sender.tab.id : null
        });
        sendResponse({ ok: true });
        return;

      case MSG.PING:
        sendResponse(await handlePing());
        return;

      default:
        sendResponse({ ok: false, ignored: true });
    }
  })().catch((messageError) => {
    error('Message handling failed', message && message.type, messageError);
    sendResponse({ ok: false, error: String(messageError && messageError.message ? messageError.message : messageError) });
  });

  return true;
});

log('Service worker ready');
