# Feed Genie

Feed Genie is a Manifest V3 Chrome extension that filters content on any website using natural-language rules.

The model runs once to turn a plain-English request into keywords. After that, filtering is handled in-page with synchronous DOM matching, MutationObserver updates, and no model calls in the hot path.

## Features

- Natural-language rules for `hide`, `dim`, and `label`
- Offscreen model host for long-lived local inference
- Per-site element picker and saved selectors
- Continuous filtering for infinite-scroll feeds
- One-shot filtering mode
- Live per-rule filtered counts in the side panel

## Project Layout

```text
feed-genie/
├── manifest.json
├── shared/
├── background/
├── offscreen/
├── content/
├── popup/
├── icons/
├── scripts/
└── node_modules/
```

## Requirements

- Chrome 113+
- WebGPU-enabled Chrome for local model inference
- Network access on first model load so Hugging Face assets can be cached

## Install Dependencies

```bash
npm install
```

## Load the Extension

1. Run `npm install`.
2. Open `chrome://extensions`.
3. Enable Developer mode.
4. Click Load unpacked.
5. Select this repository root.

## Basic Usage

1. Open any site with repeated feed-like cards.
2. Click the Feed Genie toolbar button to open the side panel.
3. Choose a model and click Load.
4. Click Pick Element and select a representative feed card.
5. Enter a rule like `hide posts about cryptocurrency and NFTs`.
6. Click Extract Keywords, review the result, and save the rule.

## Scripts

### Syntax and manifest checks

```bash
npm run check
```

### Package the extension

```bash
npm run package
```

This creates a zip in `dist/` containing the extension files needed for distribution or manual inspection.

## Packaging Notes

- The package script includes the extension source plus the runtime assets required by `@huggingface/transformers` and `onnxruntime-web`.
- It does not include repository-only files like `.git`, the spec, or the README in the distributable archive.

## Development Notes

- `background/service_worker.js` handles storage, tab coordination, and panel updates.
- `offscreen/offscreen.js` loads the model and parses natural-language rules.
- `content/picker.js` handles visual element selection.
- `content/filter.js` applies keyword matching and DOM mutations.
- `popup/panel.js` drives the side panel UI.

## Troubleshooting

- If the model does not load, verify WebGPU is available at `chrome://gpu/`.
- If filtering does not apply, re-run the picker and confirm the selected card selector matches repeated feed items.
- If the page layout changes, the saved selector for that hostname may need to be updated.
