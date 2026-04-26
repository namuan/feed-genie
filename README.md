# Feed Genie

Feed Genie is a Manifest V3 Chrome extension that filters content on any website using natural-language rules.

![](assets/intro.png)

The model runs once to turn a plain-English request into keywords. After that, filtering is handled in-page with synchronous DOM matching, MutationObserver updates, and no model calls in the hot path.

## Features

- Natural-language rules for `hide`, `dim`, and `label`
- Offscreen model host for long-lived local inference
- Per-site element picker and saved selectors
- Generic picked-element actions like `hide this card` or `remove that element`
- On-page boundary preview after picking so the selected scope is visible
- Side-panel scope hint showing how many elements match the saved selector
- Console-ready snippet showing the generated selectors for browser DevTools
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
2. Run `npm run sync:ort`.
3. Open `chrome://extensions`.
4. Enable Developer mode.
5. Click Load unpacked.
6. Select this repository root.

## Basic Usage

1. Open any site with repeated feed-like cards.
2. Click the Feed Genie toolbar button to open the side panel.
3. Choose a model and click Load.
4. Click Pick Element and hover the exact repeated element you want to target.
5. Confirm the selection.
6. The page briefly outlines matching elements so you can see the affected scope.
7. The panel shows a scope hint and a console-ready verification snippet.
8. Enter a rule like `hide posts about cryptocurrency and NFTs` for text-based matching, or `hide this card` / `remove that element` for picked-element matching.
9. Click Extract Keywords, review the result, and save the rule.

## Rule Types

- Text-based rules: match card text using extracted keywords.
- Picked-element rules: generic phrases like `hide this card`, `remove that element`, or `dim selected items` apply to all elements matched by the saved picked selector for the current site.

## Scripts

### Syntax and manifest checks

```bash
npm run check
```

### Package the extension

```bash
npm run package
```

This is the single packaging command. It validates required dependencies, regenerates `ort/` from `node_modules/onnxruntime-web/dist`, and creates a zip in `dist/` containing the extension and all required runtime files.

The command starts by clearing `dist/` and prints the generated zip path to stdout so you can pipe it into follow-up commands.

Example:

```bash
npm run package --silent | xargs -I {} unzip -o {} -d dist/unpacked
```

### Package and unzip

```bash
npm run package:unzip
```

This runs the package step and extracts the generated zip into `dist/unpacked`.

### Generate ONNX runtime assets

```bash
npm run sync:ort
```

This copies the required ONNX runtime `.mjs` and `.wasm` files into `ort/` for unpacked-extension use.

## Packaging Notes

- The ONNX runtime files in `ort/` are generated assets copied from `node_modules/onnxruntime-web/dist`.
- Run `npm run sync:ort` before loading the extension unpacked after a clean checkout.
- The package script includes the extension source plus the runtime assets required by `@huggingface/transformers` and `onnxruntime-web`.
- It does not include repository-only files like `.git`, the spec, or the README in the distributable archive.

## Development Notes

- `background/service_worker.js` handles storage, tab coordination, and panel updates.
- `offscreen/offscreen.js` loads the model and parses natural-language rules.
- `content/picker.js` handles visual element selection and granular selector scoring.
- `content/filter.js` applies keyword matching, match-all picked-element rules, DOM mutations, and temporary selection previews.
- `popup/panel.js` drives the side panel UI, scope hinting, and console snippet generation.

## Troubleshooting

- If the model does not load, verify WebGPU is available at `chrome://gpu/`.
- If filtering does not apply, re-run the picker and confirm the selected card selector matches repeated feed items.
- If a generic rule like `hide this card` does nothing, check that a site element has been picked for the current hostname.
- If the picker highlights too large a container, hover closer to the repeated card body and re-pick; the picker now prefers selectors closer in size to the hovered node.
- Use the Console Snippet section in the panel to verify the saved selectors directly in the page DevTools console.
- If the page layout changes, the saved selector for that hostname may need to be updated.
