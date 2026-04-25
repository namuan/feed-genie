# Feed Genie — Product Specification

**Version:** 2.0.0  
**Type:** Chrome Extension (Manifest V3)  
**Last updated:** Reverse-engineered from source

---

## 1. Overview

Feed Genie is a Chrome extension that filters content on any website using natural language. The user describes what they want to hide, dim, or label in plain English. A locally-running LLM (Gemma 4) converts that description into a set of keywords once. A pure JavaScript content script then uses those keywords to filter content continuously as new items appear, or on demand as a one-shot scan — with zero ongoing model involvement in the hot path.

**Core design principle:** the model runs once per rule; the browser does all the real-time work.

---

## 2. Key Features

| Feature | Description |
|---|---|
| Natural language rules | User types intent in plain English; Gemma 4 extracts structured keywords + action |
| On-device LLM | Gemma 4 runs entirely in the browser via WebGPU — no API keys, no cloud calls |
| Generic site support | Works on any website, not just social media |
| Visual element picker | User clicks a feed card on any page; extension generates a stable CSS selector |
| Per-hostname config | Element selectors are saved and recalled per domain automatically |
| Continuous filtering | MutationObserver watches for new DOM nodes as user scrolls |
| One-shot mode | Single scan of the current page, no ongoing observation |
| Three filter actions | Hide (collapsible), Dim (opacity + greyscale), Label (warning badge) |
| Live stats | Per-rule count of filtered items displayed in side panel |
| Rule management | Toggle, delete, and hot-reload rules without page refresh |
| Reveal on demand | Hidden items show a "Show ▾" strip the user can click to peek |
| Hover-to-reveal | Dimmed items restore full opacity on mouse hover |

---

## 3. Architecture

### 3.1 Process Map

```
┌─────────────────────────────┐
│       Side Panel UI         │  popup/panel.html + panel.js
│  (persistent, stays open    │
│   while user browses)       │
└────────────┬────────────────┘
             │ chrome.runtime.sendMessage
             ▼
┌─────────────────────────────┐
│   Background Service Worker │  background/service_worker.js
│   Central message router.   │
│   Manages offscreen doc     │
│   lifecycle. Persists rules │
│   and site configs.         │
└──────┬──────────────┬───────┘
       │              │
       │ OFFSCREEN_*  │ tabs.sendMessage
       ▼              ▼
┌─────────────┐  ┌──────────────────────────────┐
│  Offscreen  │  │  Content Scripts (every tab)  │
│  Document   │  │                               │
│             │  │  content/picker.js            │
│  Hosts      │  │   Visual element picker       │
│  Gemma 4    │  │   Floating toolbar UI         │
│  WebGPU     │  │   Stable selector generation  │
│  inference  │  │                               │
│             │  │  content/filter.js            │
│  One-time   │  │   MutationObserver            │
│  NL → JSON  │  │   Keyword matching            │
│  per rule   │  │   DOM manipulation            │
└─────────────┘  └──────────────────────────────┘
```

### 3.2 Component Responsibilities

**`background/service_worker.js`**
- Routes all messages between panel, offscreen, and content scripts
- Creates and manages the offscreen document lifecycle
- Persists filter rules to `chrome.storage.local` under key `filterRules`
- Persists per-hostname site configs under key `siteConfig:{hostname}`
- Persists continuous mode preference under key `filterContinuous`
- Broadcasts rule and mode changes to all open tabs
- Opens the side panel when the toolbar icon is clicked

**`offscreen/offscreen.js`** (hidden persistent document)
- Loads Gemma 4 via `@huggingface/transformers@3` with WebGPU device
- Survives the side panel being closed — model stays in memory
- Single responsibility: parse NL text → structured JSON rule
- Reports download progress back to panel via relayed messages
- Falls back to naive word-extraction if JSON parsing fails

**`content/picker.js`** (injected into every page)
- Dormant until `PICKER_START` message received
- Injects a floating 44px toolbar pinned to the top of the viewport
- Adds CSS highlight/crosshair overlay without affecting page layout
- On hover: walks up DOM ancestry scoring each element for selector stability
- On click: locks selection, auto-detects best text child, shows confirm UI
- On confirm: sends `PICKER_RESULT` with `cardSelector`, `textSelector`, and all candidates
- Escape or Cancel cleans up all injected elements and restores page

**`content/filter.js`** (injected into every page)
- Loads site config and rules from storage on page load
- In continuous mode: starts `MutationObserver` on `document.body`
- In one-shot mode: runs `scanAll()` once, never starts observer
- All filtering is synchronous, in-memory keyword matching — zero async work in hot path
- Debounces stats reporting (400ms) to avoid message flood
- Periodic full re-scan every 100 mutation batches to catch missed elements

**`shared/messages.js`**
- Single source of truth for all message type strings
- Defines model configurations and data shapes

---

## 4. Data Schemas

### 4.1 FilterRule

```typescript
{
  id:        string;       // String(Date.now()) at creation time
  text:      string;       // Original natural language input from user
  action:    'hide' | 'dim' | 'label';
  keywords:  string[];     // Lowercase, trimmed. 5–15 items typical
  label:     string;       // Human-readable name; badge text for 'label' action
  enabled:   boolean;      // Can be toggled without deletion
  createdAt: number;       // Unix timestamp ms
}
```

### 4.2 SiteConfig

```typescript
{
  hostname:      string;   // e.g. "reddit.com" — www. prefix stripped
  cardSelector:  string;   // CSS selector for repeating feed card element
  textSelector:  string;   // CSS selector for text node relative to card
  candidates:    SelectorCandidate[];  // Top 5 alternatives from picker
  savedAt:       number;   // Unix timestamp ms
}
```

### 4.3 SelectorCandidate

```typescript
{
  selector:   string;
  score:      number;
  matchCount: number;   // Elements matched on page at pick time
  reason:     string;   // Human-readable explanation e.g. 'data-testid attribute'
}
```

### 4.4 Storage Keys

| Key | Type | Description |
|---|---|---|
| `filterRules` | `FilterRule[]` | All rules, all sites |
| `siteConfig:{hostname}` | `SiteConfig` | Per-domain element config |
| `filterContinuous` | `boolean` | Global mode preference, default `true` |
| `lastModel` | `string` | Last selected model key |

---

## 5. LLM Integration

### 5.1 Model Options

| Key | HuggingFace ID | Quantisation | Approx. Size | Notes |
|---|---|---|---|---|
| `gemma-4-E2B` | `onnx-community/gemma-4-E2B-it-ONNX` | q4f16 | ~500 MB | Default, fast |
| `gemma-4-E4B` | `onnx-community/gemma-4-E4B-it-ONNX` | q4f16 | ~1.5 GB | Higher quality |

Models are downloaded from Hugging Face CDN on first use and cached indefinitely in the browser's Cache Storage under the extension origin. Subsequent loads are instant.

### 5.2 Inference Parameters

```javascript
{
  max_new_tokens: 200,
  do_sample:      false,   // greedy decoding
  temperature:    1.0,     // Gemma 4 recommended default
}
```

### 5.3 System Prompt Strategy

The model is given a compact few-shot system prompt that:
- Constrains output to pure JSON only (no prose, no markdown fences)
- Defines three valid actions: `hide`, `dim`, `label`
- Instructs the model to generate 5–15 keywords including synonyms, plurals, abbreviations, and slang
- Includes 4 worked examples covering crypto, politics, spoilers, and ads

### 5.4 JSON Fallback

If the model output cannot be parsed as valid JSON, the extension falls back to extracting meaningful words directly from the user's input — filtering out stopwords and words shorter than 4 characters — and creates a `hide` rule from those words. This ensures the user always gets some result.

### 5.5 Why an Offscreen Document

Chrome MV3 service workers are terminated after ~30 seconds of inactivity. Loading a 500MB–1.5GB model into a service worker is unreliable because the worker is killed before the download completes, and models can't be cached mid-download. An offscreen document is a persistent hidden page with a stable, long-running JavaScript context — the model loads once and stays resident for the browser session.

---

## 6. Element Picker

### 6.1 Selector Stability Scoring

When the user hovers or clicks an element, the picker walks up to 10 ancestor levels scoring each for selector stability:

| Priority | Attribute | Score | Rationale |
|---|---|---|---|
| 1 | `data-testid="..."` | 100 | Explicitly set by developers for testing; rarely changed |
| 2 | `role="article\|listitem\|feed\|main\|region"` | 90 | Semantic HTML; tied to accessibility requirements |
| 3 | `itemtype="..."` (schema.org) | 85 | Structured data markup; stable by design |
| 4 | `aria-label="..."` (short, non-numeric) | 75 | Accessibility labels; reasonably stable |
| 5 | Non-numeric, non-hash `id` attribute | 70 | Stable if not auto-generated |
| 6 | `tag + 1–2 meaningful class names` | 50 | Hash/numeric/CSS-in-JS classes filtered out |
| 7 | Tag name only | 10 | Last resort fallback |

Selectors are only included as candidates if they match between 1 and 500 elements on the current page. Selectors matching more than 100 elements receive a 30-point score penalty to avoid selecting generic container elements.

### 6.2 Text Child Detection

After a card element is selected, the picker recursively walks its descendants (up to 8 levels deep) scoring each for text content quality:

| Signal | Score adjustment |
|---|---|
| `h1`, `h2`, `h3` tag | +50 |
| `h4`, `h5` tag | +40 |
| `a` tag | +25 |
| `p` tag | +35 |
| `span` tag | +20 |
| `div` tag | +15 |
| Text length > 200 chars | +30 |
| Text length > 80 chars | +20 |
| Text length > 30 chars | +10 |
| Text length < 10 chars | −20 |

The highest-scoring descendant is used as the `textSelector`. If no suitable child is found, the full card text content is used as fallback.

### 6.3 Floating Toolbar States

**Hover state:** Shows live-updating selector preview and element count as user moves the mouse.

**Confirm state:** Appears after click. Shows:
- Card selector + match count + stability reason
- Text selector + text preview (first 60 chars)
- "Use This" confirm button
- "Re-pick" button to return to hover mode
- "Cancel" button

**Active pick indicator:** The "Pick Element" button in the panel pulses with an amber border animation while picker is active.

---

## 7. Filtering Engine

### 7.1 Keyword Matching Logic

For each card element against each enabled rule:

1. Extract text using `textSelector` if configured, else fall back to full card `innerText`
2. For keywords ≤ 3 characters: use regex word boundary match (`\bkw\b`) to avoid false positives (e.g. `eth` inside `method`)
3. For keywords > 3 characters: case-insensitive substring match
4. Short-circuit on first keyword match — no need to check remaining keywords

### 7.2 Filter Actions

**Hide**
- Wraps the card in a `div.fg-wrapper` with `max-height: 0; overflow: hidden`
- Inserts a `div.fg-reveal-strip` above the wrapper with: the Feed Genie icon, the rule label in purple, and a "Show ▾" affordance
- Clicking the strip expands wrapper to `max-height: 2000px` and hides the strip

**Dim**
- Wraps card in `div.fg-wrapper` with `opacity: 0.15; filter: grayscale(0.6)`
- On `mouseenter`: restores to full opacity and no filter
- On `mouseleave`: re-applies dim

**Label**
- Inserts a `div.fg-label` badge at the top of the card element
- Styled: red tint background, red border, small pill shape

### 7.3 Processed Element Tracking

Each card element is stamped with `data-fg-processed="1"` after its first pass. This prevents redundant processing in continuous mode. When rules or site config change, all processed stamps are cleared so the next scan applies updated rules to all elements.

Per-rule application is tracked with `data-fg-rule-{id}="{action}"` attributes. This prevents the same rule from being applied twice to the same card, and enables selective undo when a rule is disabled or deleted.

### 7.4 MutationObserver Strategy

In continuous mode:
- Observes `document.body` with `{ childList: true, subtree: true }`
- For each added node: checks if it directly matches `cardSelector`; if not, queries inside it for matching descendants
- Every 100 mutation batches triggers a full `scanAll()` to catch anything missed
- Has a mid-observation guard: if mode is toggled off while the observer is active, it disconnects immediately

In one-shot mode:
- `scanAll()` runs once on init (after a 600ms delay to allow page to settle) and whenever rules change
- Observer is never started, or is stopped immediately if mode is toggled

### 7.5 Rule Hot-Reload

When rules change (add, toggle, delete):
1. Old rules that no longer exist or are now disabled have their DOM effects reversed (`undoRule`)
2. `data-fg-processed` stamps are cleared from all cards
3. A new scan runs immediately using updated rules

`undoRule` for hide/dim: unwraps `fg-wrapper`, removes reveal strip, restores card to its original position in the DOM.  
`undoRule` for label: removes the `fg-label` badge element.

---

## 8. User Flows

### 8.1 First-Time Setup

```
1. Install extension from chrome://extensions (load unpacked)
2. Navigate to any website with a feed
3. Click the Feed Genie toolbar icon
   → Side panel opens on the right
4. Select a model from the dropdown (Gemma 4 E2B recommended)
5. Click "Load"
   → Offscreen document is created
   → Model downloads from Hugging Face (~500 MB)
   → Progress bar shows per-file download status
   → "ready" status indicator appears when complete
   → Model is cached — subsequent loads are instant
```

### 8.2 Configuring a New Site

```
1. Navigate to target site (Reddit, HN, LinkedIn, any feed)
2. Open the Feed Genie side panel
   → Panel shows "No element configured for this site" warning
3. Click "Pick Element"
   → Button animates with pulsing amber border
   → Floating toolbar appears at top of page
   → Cursor changes to crosshair
4. Move mouse over the page
   → Feed items highlight with blue outline as you hover
   → Toolbar shows best candidate selector and match count
5. Click one feed card
   → Toolbar transitions to confirm state
   → Shows: card selector, text selector, and text preview
6. Review and click "Use This"  (or "Re-pick" to try again)
   → Toolbar and highlights disappear
   → Config saved to storage under siteConfig:{hostname}
   → Content script begins using the new selectors immediately
   → Panel shows the saved selectors
```

### 8.3 Adding a Filter Rule

```
1. Ensure model is loaded and site element is configured
2. Type natural language in the text area:
   e.g. "hide posts about cryptocurrency and NFTs"
3. Press "Extract Keywords" (or Ctrl+Enter)
   → Panel shows loading spinner
   → Gemma 4 runs inference (~1–3 seconds on E2B)
   → Extracted rule previewed: action badge + keyword chips
4. Review extracted keywords
   → e.g. action=hide, keywords=[crypto, cryptocurrency, NFT, bitcoin, ...]
5. Click "Save Rule"
   → Rule persisted to chrome.storage.local
   → Broadcast to all open tabs
   → Content script immediately scans existing cards
   → Rule appears in the rules list with its label
```

### 8.4 Managing Rules

**Toggle a rule on/off:**
Click the ⏸/▶ icon on any rule card. The rule's DOM effects are immediately reversed or re-applied. The rule is not deleted — it can be re-enabled at any time.

**Delete a rule:**
Click the ✕ icon. The rule is permanently removed and its DOM effects are reversed on all open tabs.

**View filter counts:**
The `N filtered` badge on each rule card updates live as the content script finds matching cards during scrolling.

### 8.5 Switching Filter Mode

The "Continuous" toggle in the rules section header controls whether the MutationObserver runs:

**Continuous ON (default):**
- MutationObserver watches for new DOM nodes
- New cards are filtered as they appear (infinite scroll, live feeds)
- Badge counts increase as user scrolls

**Continuous OFF (one-shot):**
- Observer is stopped immediately
- Current page is scanned once; no further automatic filtering
- Toggling back to continuous mode re-starts the observer
- Preference is persisted to storage and restored on next page load

### 8.6 Revealing Hidden Content

For hidden items:
- Click the "🧞 Hidden by Feed Genie · [label] · Show ▾" strip
- The card expands smoothly via CSS transition
- The strip disappears

For dimmed items:
- Move the mouse over the card
- The card restores to full opacity while hovered

---

## 9. Message Flow Reference

### 9.1 Model Load

```
Panel: LOAD_MODEL { modelKey }
  → Background: ensureOffscreen() → OFFSCREEN_LOAD { modelKey }
    → Offscreen: downloads model, fires PROGRESS { text, percent } repeatedly
      → Background relays → Panel: updates progress bar
    → Offscreen: fires MODEL_READY
      → Background relays → Panel: enables textarea + button
```

### 9.2 Rule Parse

```
Panel: PARSE_RULE { text }
  → Background: OFFSCREEN_PARSE { text }
    → Offscreen: runs inference → fires RULE_PARSED { rule }
      → Background relays → Panel: shows keyword preview
Panel: SAVE_RULE { rule }
  → Background: persists to storage, fires RULES_UPDATED to all tabs
    → Content scripts: applyRuleUpdate(), scan all cards
```

### 9.3 Element Pick

```
Panel: PICKER_START
  → Background: tabs.sendMessage active tab → PICKER_START
    → picker.js: enterPickerMode(), inject toolbar
    → User hovers/clicks
    → picker.js: fires PICKER_RESULT { cardSelector, textSelector, candidates }
  → Background: saves siteConfig:{hostname}, fires SITE_CONFIG_UPDATED to tab
    → filter.js: applySiteConfig(), start observer, scan all
  → Background: relays PICKER_RESULT to panel
    → Panel: renders saved selectors
```

### 9.4 Mode Toggle

```
Panel: MODE_UPDATED { continuous: bool }
  → Background: saves filterContinuous, broadcasts to all tabs
    → filter.js: applyModeUpdate()
      if continuous=true:  startObserver()
      if continuous=false: stopObserver(), reset processed stamps, scheduleScan()
```

---

## 10. Debug System

### 10.1 Log Prefixes

Every console statement uses a consistent prefix for filtering in DevTools:

| Prefix | File | Level |
|---|---|---|
| `[FeedGenie:filter@{hostname}]` | content/filter.js | LOG, WARN, ERR |
| `[FeedGenie:filter:trace@{hostname}]` | content/filter.js | TRACE (verbose only) |
| `[FeedGenie:picker]` | content/picker.js | DBG, LOG, WARN, ERR |
| `[FeedGenie:bg]` | background/service_worker.js | LOG, WARN, ERR |
| `[FeedGenie:panel]` | popup/panel.js | LOG, WARN, ERR |
| `[Tweet Genie Offscreen]` | offscreen/offscreen.js | log |

### 10.2 Verbose Mode

Set `localStorage.setItem('FG_DEBUG', '1')` in the page's DevTools console, then reload the page. This enables `TRACE` and `DBG` level logs in the content scripts, including per-card keyword match attempts.

### 10.3 DevTools Contexts

| Component | How to inspect |
|---|---|
| Side panel | chrome://extensions → Feed Genie → "Inspect views: side_panel.html" |
| Service worker | chrome://extensions → Feed Genie → "Inspect views: service worker" |
| Offscreen document | chrome://extensions → Feed Genie → "Inspect views: offscreen.html" |
| Content scripts | DevTools on any page → Console (filter by `[FeedGenie`) |

### 10.4 Common Diagnostic Commands

```javascript
// Verify content script is alive and check its state
chrome.runtime.sendMessage({ type: 'PING' }, console.log)

// Manually verify a selector works on the current page
document.querySelectorAll('[data-testid="post-container"]').length

// Enable verbose filter logging
localStorage.setItem('FG_DEBUG', '1'); location.reload()

// Check what's stored for this host
chrome.storage.local.get('siteConfig:reddit.com', console.log)

// See all saved rules
chrome.storage.local.get('filterRules', console.log)
```

---

## 11. Requirements

### 11.1 Browser
- Chrome 113 or later (required for WebGPU)
- WebGPU must be hardware-accelerated — check at `chrome://gpu/`

### 11.2 Hardware
- Any modern GPU with WebGPU driver support (most integrated GPUs from 2019+ work)
- Minimum ~1 GB VRAM for E2B model, ~3 GB for E4B
- First load requires internet connection; all subsequent inference is offline

### 11.3 Permissions Used

| Permission | Reason |
|---|---|
| `activeTab` | Read current tab URL for hostname detection |
| `scripting` | Inject picker.js and filter.js into pages |
| `storage` | Persist rules, site configs, and preferences |
| `offscreen` | Create persistent document to host Gemma 4 |
| `tabs` | Query all tabs to broadcast rule/mode changes |
| `sidePanel` | Render the persistent side panel UI |
| `<all_urls>` (host) | Run content scripts on any website |

---

## 12. File Structure

```
feed-genie/
├── manifest.json                  MV3 manifest
├── shared/
│   └── messages.js                Message type constants, model configs, data shapes
├── background/
│   └── service_worker.js          Central router, storage, tab management
├── offscreen/
│   ├── offscreen.html             Minimal HTML host for the model
│   └── offscreen.js              Gemma 4 load + NL→JSON inference
├── content/
│   ├── picker.js                  Visual element picker, floating toolbar
│   └── filter.js                  MutationObserver, keyword matching, DOM manipulation
├── popup/
│   ├── panel.html                 Side panel UI markup + styles
│   └── panel.js                   Side panel logic, state management
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```
