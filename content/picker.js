(function initFeedGeniePicker(global) {
  const Shared = global.FeedGenieShared;
  const { MSG, normalizeHostname } = Shared;
  const LOG_PREFIX = '[FeedGenie:picker]';
  const MAX_ANCESTORS = 10;
  const MAX_TEXT_DEPTH = 8;
  const TOOLBAR_ID = 'fg-picker-toolbar';
  const HIGHLIGHT_ID = 'fg-picker-highlight';
  const STYLE_ID = 'fg-picker-style';

  const state = {
    active: false,
    locked: false,
    hoveredElement: null,
    selectedCard: null,
    selectedCandidate: null,
    selectedText: null,
    selectedTextSelector: '',
    selectedTextPreview: '',
    candidates: [],
    toolbar: null,
    highlight: null,
    debug: false,
    cleanupFns: []
  };

  function isDebugEnabled() {
    try {
      return localStorage.getItem('FG_DEBUG') === '1';
    } catch (error) {
      return false;
    }
  }

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function dbg(...args) {
    if (state.debug) {
      console.debug(LOG_PREFIX, ...args);
    }
  }

  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) {
      return;
    }

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${TOOLBAR_ID} {
        position: fixed;
        top: 12px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483646;
        min-width: 360px;
        max-width: min(92vw, 760px);
        padding: 12px 14px;
        border-radius: 14px;
        border: 1px solid rgba(255, 191, 71, 0.45);
        background: rgba(19, 20, 30, 0.94);
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.35);
        color: #f5f7ff;
        font: 12px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        backdrop-filter: blur(18px);
      }
      #${TOOLBAR_ID} * { box-sizing: border-box; }
      #${TOOLBAR_ID} .fg-picker-title {
        margin-bottom: 6px;
        color: #ffbf47;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      #${TOOLBAR_ID} .fg-picker-line {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #${TOOLBAR_ID} .fg-picker-meta {
        margin-top: 8px;
        color: #b7c0d8;
      }
      #${TOOLBAR_ID} .fg-picker-actions {
        display: flex;
        gap: 8px;
        margin-top: 10px;
        flex-wrap: wrap;
      }
      #${TOOLBAR_ID} button {
        appearance: none;
        border: 0;
        border-radius: 10px;
        padding: 8px 12px;
        cursor: pointer;
        font: inherit;
        font-weight: 600;
      }
      #${TOOLBAR_ID} .fg-primary {
        background: linear-gradient(135deg, #7c4dff, #a855f7);
        color: #fff;
      }
      #${TOOLBAR_ID} .fg-secondary {
        background: rgba(255,255,255,0.08);
        color: #fff;
      }
      #${TOOLBAR_ID} .fg-danger {
        background: rgba(255, 99, 132, 0.16);
        color: #ffd6df;
      }
      #${HIGHLIGHT_ID} {
        position: fixed;
        z-index: 2147483645;
        pointer-events: none;
        border: 2px solid rgba(79, 172, 254, 0.95);
        background: rgba(79, 172, 254, 0.08);
        box-shadow: 0 0 0 1px rgba(255,255,255,0.2) inset;
        border-radius: 12px;
      }
      html.fg-picker-active,
      html.fg-picker-active * {
        cursor: crosshair !important;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function cleanup() {
    state.cleanupFns.forEach((fn) => fn());
    state.cleanupFns = [];
    state.active = false;
    state.locked = false;
    state.hoveredElement = null;
    state.selectedCard = null;
    state.selectedCandidate = null;
    state.selectedText = null;
    state.selectedTextSelector = '';
    state.selectedTextPreview = '';
    state.candidates = [];
    state.toolbar = null;
    state.highlight = null;
    document.documentElement.classList.remove('fg-picker-active');
  }

  function escapeValue(value) {
    return CSS.escape(String(value));
  }

  function isMeaningfulClassName(className) {
    if (!className || className.length < 2 || className.length > 40) {
      return false;
    }

    if (/^\d+$/.test(className) || /^[a-f0-9]{8,}$/i.test(className)) {
      return false;
    }

    if (/(^|[-_])(css|jsx|emotion|styled|sc|chakra)([-_]|$)/i.test(className)) {
      return false;
    }

    const digitCount = (className.match(/\d/g) || []).length;
    return digitCount <= Math.floor(className.length / 3);
  }

  function elementDepth(element) {
    let depth = 0;
    let cursor = element;
    while (cursor && cursor.parentElement) {
      depth += 1;
      cursor = cursor.parentElement;
    }
    return depth;
  }

  function selectorMatchCount(selector) {
    try {
      return document.querySelectorAll(selector).length;
    } catch (error) {
      return 0;
    }
  }

  function buildClassSelector(element) {
    const classes = Array.from(element.classList || []).filter(isMeaningfulClassName).slice(0, 2);
    if (!classes.length) {
      return null;
    }

    return element.tagName.toLowerCase() + classes.map((name) => '.' + escapeValue(name)).join('');
  }

  function getRectArea(element) {
    if (!(element instanceof Element)) {
      return 0;
    }

    const rect = element.getBoundingClientRect();
    return Math.max(1, rect.width * rect.height);
  }

  function scoreSelectorCandidate(selector, baseScore, reason, hoveredElement, sourceElement, depthFromHover) {
    const matchCount = selectorMatchCount(selector);
    if (matchCount < 1 || matchCount > 500) {
      return null;
    }

    let score = baseScore;
    if (matchCount > 100) {
      score -= 30;
    }

    const primaryMatch = document.querySelector(selector);
    const hoveredArea = getRectArea(hoveredElement);
    const matchArea = getRectArea(primaryMatch || sourceElement || hoveredElement);
    const areaRatio = hoveredArea > 0 ? matchArea / hoveredArea : 1;

    if (areaRatio > 1.4) {
      score -= Math.min(45, Math.round((areaRatio - 1.4) * 12));
    }

    if (depthFromHover > 0) {
      score -= depthFromHover * 4;
    }

    return {
      selector,
      score,
      matchCount,
      reason,
      areaRatio,
      depthFromHover
    };
  }

  function buildCandidatesForElement(element, hoveredElement, depthFromHover) {
    const candidates = [];
    const dataTestId = element.getAttribute('data-testid');
    if (dataTestId) {
      candidates.push(scoreSelectorCandidate(`[data-testid="${escapeValue(dataTestId)}"]`, 100, 'data-testid attribute', hoveredElement, element, depthFromHover));
    }

    const role = element.getAttribute('role');
    if (role && ['article', 'listitem', 'feed', 'main', 'region'].includes(role)) {
      candidates.push(scoreSelectorCandidate(`${element.tagName.toLowerCase()}[role="${escapeValue(role)}"]`, 90, 'semantic role attribute', hoveredElement, element, depthFromHover));
    }

    const itemtype = element.getAttribute('itemtype');
    if (itemtype) {
      candidates.push(scoreSelectorCandidate(`${element.tagName.toLowerCase()}[itemtype="${escapeValue(itemtype)}"]`, 85, 'schema itemtype attribute', hoveredElement, element, depthFromHover));
    }

    const ariaLabel = element.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.length <= 40 && !/\d{3,}/.test(ariaLabel)) {
      candidates.push(scoreSelectorCandidate(`${element.tagName.toLowerCase()}[aria-label="${escapeValue(ariaLabel)}"]`, 75, 'aria-label attribute', hoveredElement, element, depthFromHover));
    }

    const id = element.getAttribute('id');
    if (id && !/\d{4,}/.test(id) && !/^[a-f0-9]{8,}$/i.test(id)) {
      candidates.push(scoreSelectorCandidate(`#${escapeValue(id)}`, 70, 'stable id attribute', hoveredElement, element, depthFromHover));
    }

    const classSelector = buildClassSelector(element);
    if (classSelector) {
      candidates.push(scoreSelectorCandidate(classSelector, 50, 'tag and stable classes', hoveredElement, element, depthFromHover));
    }

    candidates.push(scoreSelectorCandidate(element.tagName.toLowerCase(), 10, 'tag fallback', hoveredElement, element, depthFromHover));

    return candidates.filter(Boolean);
  }

  function getSelectorCandidates(element) {
    const unique = new Map();
    let cursor = element;
    let depth = 0;

    while (cursor && cursor !== document.body && depth < MAX_ANCESTORS) {
      for (const candidate of buildCandidatesForElement(cursor, element, depth)) {
        const previous = unique.get(candidate.selector);
        if (!previous || previous.score < candidate.score) {
          unique.set(candidate.selector, candidate);
        }
      }
      cursor = cursor.parentElement;
      depth += 1;
    }

    return Array.from(unique.values()).sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      if (left.matchCount !== right.matchCount) {
        return left.matchCount - right.matchCount;
      }
      if (left.areaRatio !== right.areaRatio) {
        return left.areaRatio - right.areaRatio;
      }
      if (left.depthFromHover !== right.depthFromHover) {
        return left.depthFromHover - right.depthFromHover;
      }
      return elementDepth(document.querySelector(left.selector) || document.body) - elementDepth(document.querySelector(right.selector) || document.body);
    });
  }

  function scoreTextNode(element, depth) {
    const text = (element.innerText || '').trim();
    if (!text) {
      return null;
    }

    let score = 0;
    const tag = element.tagName.toLowerCase();
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') score += 50;
    if (tag === 'h4' || tag === 'h5') score += 40;
    if (tag === 'a') score += 25;
    if (tag === 'p') score += 35;
    if (tag === 'span') score += 20;
    if (tag === 'div') score += 15;
    if (text.length > 200) score += 30;
    else if (text.length > 80) score += 20;
    else if (text.length > 30) score += 10;
    if (text.length < 10) score -= 20;
    score -= depth * 2;

    return { element, text, score };
  }

  function detectBestTextChild(card) {
    let best = scoreTextNode(card, 0);
    const queue = [{ element: card, depth: 0 }];

    while (queue.length) {
      const current = queue.shift();
      if (current.depth >= MAX_TEXT_DEPTH) {
        continue;
      }

      for (const child of Array.from(current.element.children)) {
        const scored = scoreTextNode(child, current.depth + 1);
        if (scored && (!best || scored.score > best.score)) {
          best = scored;
        }
        queue.push({ element: child, depth: current.depth + 1 });
      }
    }

    return best;
  }

  function buildRelativeSelector(root, element) {
    if (!root || !element || root === element) {
      return '';
    }

    const parts = [];
    let cursor = element;
    while (cursor && cursor !== root) {
      const dataTestId = cursor.getAttribute('data-testid');
      if (dataTestId) {
        parts.unshift(`[data-testid="${escapeValue(dataTestId)}"]`);
        break;
      }

      const id = cursor.getAttribute('id');
      if (id && !/\d{4,}/.test(id)) {
        parts.unshift(`#${escapeValue(id)}`);
        break;
      }

      const classSelector = buildClassSelector(cursor);
      if (classSelector) {
        parts.unshift(classSelector);
      } else {
        const siblings = Array.from(cursor.parentElement ? cursor.parentElement.children : []).filter((candidate) => candidate.tagName === cursor.tagName);
        const index = siblings.indexOf(cursor) + 1;
        parts.unshift(`${cursor.tagName.toLowerCase()}:nth-of-type(${index})`);
      }

      cursor = cursor.parentElement;
    }

    return parts.join(' > ');
  }

  function updateHighlight(element) {
    if (!state.highlight || !element) {
      return;
    }

    const rect = element.getBoundingClientRect();
    state.highlight.style.top = rect.top + 'px';
    state.highlight.style.left = rect.left + 'px';
    state.highlight.style.width = rect.width + 'px';
    state.highlight.style.height = rect.height + 'px';
    state.highlight.hidden = false;
  }

  function setToolbarHTML(html) {
    if (state.toolbar) {
      state.toolbar.innerHTML = html;
    }
  }

  function renderHoverState(candidate) {
    const selector = candidate ? candidate.selector : 'Move over a feed card';
    const matchCount = candidate ? candidate.matchCount + ' matches' : 'Waiting for hover';
    const reason = candidate ? candidate.reason : 'Pick an element that represents one repeated feed item.';
    setToolbarHTML(`
      <div class="fg-picker-title">Feed Genie Picker</div>
      <div class="fg-picker-line"><strong>Selector:</strong> ${selector}</div>
      <div class="fg-picker-meta">${matchCount} / ${reason}</div>
      <div class="fg-picker-meta">Click to lock selection. Press Esc to cancel.</div>
    `);
  }

  function renderConfirmState() {
    const cardSelector = state.selectedCandidate ? state.selectedCandidate.selector : '(none)';
    const matchCount = state.selectedCandidate ? state.selectedCandidate.matchCount : 0;
    const reason = state.selectedCandidate ? state.selectedCandidate.reason : 'No selector';
    const textSelector = state.selectedTextSelector || '(use full card text)';
    const preview = state.selectedTextPreview || '(no text preview)';

    setToolbarHTML(`
      <div class="fg-picker-title">Confirm Selection</div>
      <div class="fg-picker-line"><strong>Card:</strong> ${cardSelector}</div>
      <div class="fg-picker-meta">${matchCount} matches / ${reason}</div>
      <div class="fg-picker-line" style="margin-top:6px;"><strong>Text:</strong> ${textSelector}</div>
      <div class="fg-picker-meta">${preview}</div>
      <div class="fg-picker-actions">
        <button type="button" class="fg-primary" data-fg-action="confirm">Use This</button>
        <button type="button" class="fg-secondary" data-fg-action="repick">Re-pick</button>
        <button type="button" class="fg-danger" data-fg-action="cancel">Cancel</button>
      </div>
    `);
  }

  function getHoverTarget(event) {
    const target = event.target;
    if (!(target instanceof Element)) {
      return null;
    }
    if (target.closest('#' + TOOLBAR_ID) || target.id === HIGHLIGHT_ID || target.closest('.fg-wrapper') || target.closest('.fg-reveal-strip') || target.closest('.fg-label')) {
      return null;
    }
    return target;
  }

  function handleMouseMove(event) {
    if (!state.active || state.locked) {
      return;
    }

    const target = getHoverTarget(event);
    if (!target) {
      return;
    }

    state.hoveredElement = target;
    const candidates = getSelectorCandidates(target);
    const best = candidates[0] || null;
    state.candidates = candidates.slice(0, 5);
    updateHighlight(target);
    renderHoverState(best);
    dbg('hover', best);
  }

  function lockSelection(target) {
    const candidates = getSelectorCandidates(target);
    if (!candidates.length) {
      warn('No selector candidates found for selected element');
      return;
    }

    state.locked = true;
    state.selectedCard = target;
    state.selectedCandidate = candidates[0];
    state.candidates = candidates.slice(0, 5);
    updateHighlight(target);

    const textMatch = detectBestTextChild(target);
    state.selectedText = textMatch ? textMatch.element : null;
    state.selectedTextSelector = textMatch ? buildRelativeSelector(target, textMatch.element) : '';
    state.selectedTextPreview = textMatch ? textMatch.text.slice(0, 60) : (target.innerText || '').trim().slice(0, 60);
    renderConfirmState();
  }

  function handleClick(event) {
    if (!state.active) {
      return;
    }

    const actionButton = event.target instanceof Element ? event.target.closest('[data-fg-action]') : null;
    if (actionButton) {
      event.preventDefault();
      event.stopPropagation();
      const action = actionButton.getAttribute('data-fg-action');
      if (action === 'confirm') {
        confirmSelection();
      } else if (action === 'repick') {
        state.locked = false;
        state.selectedCard = null;
        state.selectedCandidate = null;
        state.selectedText = null;
        state.selectedTextSelector = '';
        state.selectedTextPreview = '';
        renderHoverState(state.candidates[0] || null);
      } else if (action === 'cancel') {
        cancelPicker();
      }
      return;
    }

    if (state.locked) {
      return;
    }

    const target = getHoverTarget(event);
    if (!target) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    lockSelection(target);
  }

  function handleKeyDown(event) {
    if (!state.active) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelPicker();
    }
  }

  async function confirmSelection() {
    if (!state.selectedCandidate) {
      return;
    }

    const hostname = normalizeHostname(location.hostname);
    const payload = {
      type: MSG.PICKER_RESULT,
      hostname,
      cardSelector: state.selectedCandidate.selector,
      textSelector: state.selectedTextSelector,
      candidates: state.candidates
    };

    await chrome.runtime.sendMessage(payload);
    cleanup();
  }

  async function cancelPicker() {
    cleanup();
    try {
      await chrome.runtime.sendMessage({ type: MSG.PICKER_CANCELLED });
    } catch (error) {
      dbg('cancel relay failed', error);
    }
  }

  function createUI() {
    ensureStyles();

    const toolbar = document.createElement('div');
    toolbar.id = TOOLBAR_ID;
    toolbar.setAttribute('role', 'dialog');

    const highlight = document.createElement('div');
    highlight.id = HIGHLIGHT_ID;
    highlight.hidden = true;

    document.documentElement.appendChild(toolbar);
    document.documentElement.appendChild(highlight);
    document.documentElement.classList.add('fg-picker-active');

    state.toolbar = toolbar;
    state.highlight = highlight;
    renderHoverState(null);

    state.cleanupFns.push(() => toolbar.remove());
    state.cleanupFns.push(() => highlight.remove());
  }

  function startPicker() {
    if (state.active) {
      return;
    }

    state.debug = isDebugEnabled();
    state.active = true;
    createUI();

    const mouseMoveListener = (event) => handleMouseMove(event);
    const clickListener = (event) => handleClick(event);
    const keyListener = (event) => handleKeyDown(event);

    document.addEventListener('mousemove', mouseMoveListener, true);
    document.addEventListener('click', clickListener, true);
    document.addEventListener('keydown', keyListener, true);

    state.cleanupFns.push(() => document.removeEventListener('mousemove', mouseMoveListener, true));
    state.cleanupFns.push(() => document.removeEventListener('click', clickListener, true));
    state.cleanupFns.push(() => document.removeEventListener('keydown', keyListener, true));
    log('Picker started');
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type) {
      return false;
    }

    if (message.type === MSG.PICKER_START) {
      startPicker();
      sendResponse({ ok: true, started: true });
      return true;
    }

    if (message.type === MSG.SITE_CONFIG_UPDATED && state.active) {
      cleanup();
    }

    return false;
  });
})(globalThis);
