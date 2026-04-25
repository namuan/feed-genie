(function initFeedGenieShared(global) {
  const MSG = {
    ACTIVE_CONTEXT_UPDATED: 'ACTIVE_CONTEXT_UPDATED',
    DELETE_RULE: 'DELETE_RULE',
    FILTER_STATS: 'FILTER_STATS',
    GET_MODEL_STATUS: 'GET_MODEL_STATUS',
    GET_PANEL_STATE: 'GET_PANEL_STATE',
    LOAD_MODEL: 'LOAD_MODEL',
    MODE_UPDATED: 'MODE_UPDATED',
    MODEL_READY: 'MODEL_READY',
    OFFSCREEN_LOAD: 'OFFSCREEN_LOAD',
    OFFSCREEN_PARSE: 'OFFSCREEN_PARSE',
    OFFSCREEN_READY: 'OFFSCREEN_READY',
    PARSE_RULE: 'PARSE_RULE',
    PICKER_CANCELLED: 'PICKER_CANCELLED',
    PICKER_RESULT: 'PICKER_RESULT',
    PICKER_START: 'PICKER_START',
    PING: 'PING',
    PROGRESS: 'PROGRESS',
    RULE_PARSED: 'RULE_PARSED',
    RULES_UPDATED: 'RULES_UPDATED',
    SAVE_RULE: 'SAVE_RULE',
    SITE_CONFIG_UPDATED: 'SITE_CONFIG_UPDATED',
    TOGGLE_RULE: 'TOGGLE_RULE'
  };

  const STORAGE_KEYS = {
    CONTINUOUS: 'filterContinuous',
    LAST_MODEL: 'lastModel',
    RULES: 'filterRules'
  };

  const DEFAULT_CONTINUOUS = true;

  const MODEL_CONFIGS = {
    'gemma-4-E2B': {
      label: 'Gemma 4 E2B',
      modelId: 'onnx-community/gemma-4-E2B-it-ONNX',
      dtype: 'q4f16',
      size: '~500 MB',
      recommended: true
    },
    'gemma-4-E4B': {
      label: 'Gemma 4 E4B',
      modelId: 'onnx-community/gemma-4-E4B-it-ONNX',
      dtype: 'q4f16',
      size: '~1.5 GB',
      recommended: false
    }
  };

  const STOPWORDS = new Set([
    'about', 'after', 'again', 'against', 'also', 'among', 'because', 'before',
    'being', 'below', 'between', 'could', 'every', 'from', 'have', 'into',
    'just', 'label', 'labels', 'mark', 'posts', 'show', 'that', 'their', 'them',
    'there', 'these', 'they', 'this', 'those', 'through', 'want', 'what', 'when',
    'where', 'which', 'while', 'with', 'would', 'your', 'hide', 'dim', 'warn',
    'content', 'items', 'item', 'card', 'cards'
  ]);

  const PICKED_ELEMENT_RULE_RE = /\b(hide|remove|block|filter|dim|fade|mute|label|mark|warn)\b[\s\S]*\b(this|that|picked|selected|same)\b[\s\S]*\b(element|elements|item|items|card|cards|post|posts)\b/i;

  function normalizeHostname(hostname) {
    return String(hostname || '').replace(/^www\./i, '').toLowerCase();
  }

  function getSiteConfigKey(hostname) {
    return 'siteConfig:' + normalizeHostname(hostname);
  }

  function titleCase(value) {
    return String(value || '')
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(' ');
  }

  function sanitizeKeywords(keywords) {
    const unique = new Set();
    const output = [];

    for (const rawKeyword of Array.isArray(keywords) ? keywords : []) {
      const keyword = String(rawKeyword || '')
        .trim()
        .toLowerCase()
        .replace(/^#+/, '')
        .replace(/^[^a-z0-9]+|[^a-z0-9+.#-]+$/gi, '');

      if (!keyword || unique.has(keyword)) {
        continue;
      }

      unique.add(keyword);
      output.push(keyword);

      if (output.length >= 15) {
        break;
      }
    }

    return output;
  }

  function isPickedElementRuleText(text) {
    return PICKED_ELEMENT_RULE_RE.test(String(text || '').trim());
  }

  function inferAction(text) {
    const lower = String(text || '').toLowerCase();

    if (/\b(dim|fade|mute|grey|gray|de-emphasize|deemphasize)\b/.test(lower)) {
      return 'dim';
    }

    if (/\b(label|warn|badge|mark|tag)\b/.test(lower)) {
      return 'label';
    }

    return 'hide';
  }

  function deriveLabel(text, keywords, action) {
    if (typeof text === 'string' && text.trim()) {
      const labelWords = text
        .replace(/^(hide|dim|label|warn|mark)\s+/i, '')
        .split(/[^a-z0-9+#.-]+/i)
        .filter((word) => word && !STOPWORDS.has(word.toLowerCase()))
        .slice(0, 3);

      if (labelWords.length) {
        return titleCase(labelWords.join(' '));
      }
    }

    if (keywords && keywords.length) {
      return titleCase(keywords.slice(0, 2).join(' '));
    }

    return titleCase(action || 'Hide');
  }

  function createFallbackRule(text) {
    if (isPickedElementRuleText(text)) {
      return buildFilterRule({
        text,
        action: inferAction(text),
        keywords: [],
        label: 'Picked Elements',
        matchAll: true
      });
    }

    const words = String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9+#.-]+/i)
      .filter((word) => word.length >= 4 && !STOPWORDS.has(word))
      .slice(0, 12);

    const keywords = sanitizeKeywords(words.length ? words : String(text || '').split(/\s+/));

    return buildFilterRule({
      text,
      action: inferAction(text),
      keywords: keywords.length ? keywords : ['filter'],
      label: deriveLabel(text, keywords, inferAction(text))
    });
  }

  function buildFilterRule(input) {
    const createdAt = Number(input && input.createdAt) || Date.now();
    const text = String((input && input.text) || '').trim();
    const action = ['hide', 'dim', 'label'].includes(input && input.action) ? input.action : inferAction(text);
    const matchAll = Boolean(input && input.matchAll);
    const keywords = matchAll ? [] : sanitizeKeywords(input && input.keywords);
    const label = String((input && input.label) || deriveLabel(text, keywords, action)).trim();

    return {
      id: String((input && input.id) || createdAt),
      text,
      action,
      keywords: matchAll ? [] : (keywords.length ? keywords : createFallbackRule(text).keywords),
      label: label || titleCase(action),
      matchAll,
      enabled: input && typeof input.enabled === 'boolean' ? input.enabled : true,
      createdAt
    };
  }

  function getRuleAttrName(ruleId) {
    return 'data-fg-rule-' + String(ruleId || '');
  }

  global.FeedGenieShared = {
    DEFAULT_CONTINUOUS,
    MODEL_CONFIGS,
    MSG,
    STORAGE_KEYS,
    buildFilterRule,
    createFallbackRule,
    deriveLabel,
    getRuleAttrName,
    getSiteConfigKey,
    inferAction,
    isPickedElementRuleText,
    normalizeHostname,
    sanitizeKeywords,
    titleCase
  };
})(globalThis);
