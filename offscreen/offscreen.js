(function initOffscreen(global) {
  const Shared = global.FeedGenieShared;
  const { MODEL_CONFIGS, MSG, buildFilterRule, createFallbackRule, sanitizeKeywords } = Shared;

  const LOG_PREFIX = '[Tweet Genie Offscreen]';
  const GENERATION_OPTIONS = {
    max_new_tokens: 200,
    do_sample: false,
    temperature: 1.0,
    return_full_text: false
  };

  const PARSE_PROMPT = [
    'You are a JSON-only rule compiler for a browser feed filter.',
    'Return exactly one JSON object and nothing else.',
    'Schema: {"action":"hide|dim|label","label":"short human label","keywords":["lowercase keywords"]}',
    'Generate 5 to 15 lowercase keywords including synonyms, abbreviations, slang, and common variants.',
    'Examples:',
    'User: hide posts about cryptocurrency and NFTs',
    '{"action":"hide","label":"Crypto","keywords":["crypto","cryptocurrency","cryptocurrencies","nft","nfts","bitcoin","btc","ethereum","eth","web3","tokens"]}',
    'User: dim political news and election arguments',
    '{"action":"dim","label":"Politics","keywords":["politics","political","election","elections","campaign","campaigns","democrat","democrats","republican","republicans","policy"]}',
    'User: label movie spoilers',
    '{"action":"label","label":"Spoilers","keywords":["spoiler","spoilers","ending","plot twist","twist","finale","leak","leaks","post-credit"]}',
    'User: hide ads and sponsored posts',
    '{"action":"hide","label":"Ads","keywords":["ad","ads","advertisement","advertising","sponsored","sponsor","promotion","promoted","brand deal"]}'
  ].join('\n');

  let transformersModulePromise = null;
  let modelPromise = null;
  let generator = null;
  let loadedModelKey = null;

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function progressText(info) {
    if (!info) {
      return 'Loading model...';
    }

    const file = info.file ? ' ' + info.file : '';
    if (info.status) {
      return info.status + file;
    }

    return 'Loading' + file;
  }

  function progressPercent(info) {
    if (!info) {
      return 0;
    }

    if (typeof info.progress === 'number') {
      return Math.max(0, Math.min(100, Math.round(info.progress * 100)));
    }

    if (typeof info.loaded === 'number' && typeof info.total === 'number' && info.total > 0) {
      return Math.max(0, Math.min(100, Math.round((info.loaded / info.total) * 100)));
    }

    return 0;
  }

  async function emit(message) {
    try {
      await chrome.runtime.sendMessage({ ...message, source: 'offscreen' });
    } catch (sendError) {
      if (!String(sendError).includes('Receiving end does not exist')) {
        log('Relay error', sendError);
      }
    }
  }

  async function getTransformersModule() {
    if (!transformersModulePromise) {
      transformersModulePromise = import(chrome.runtime.getURL('node_modules/@huggingface/transformers/dist/transformers.web.js'));
    }

    return transformersModulePromise;
  }

  async function loadModel(modelKey) {
    const selectedModelKey = MODEL_CONFIGS[modelKey] ? modelKey : Object.keys(MODEL_CONFIGS)[0];

    if (generator && loadedModelKey === selectedModelKey) {
      await emit({ type: MSG.MODEL_READY, modelKey: loadedModelKey });
      return { ok: true, modelKey: loadedModelKey, cached: true };
    }

    if (modelPromise) {
      return modelPromise;
    }

    modelPromise = (async () => {
      const modelConfig = MODEL_CONFIGS[selectedModelKey];
      const { env, pipeline } = await getTransformersModule();

      env.allowRemoteModels = true;
      env.useBrowserCache = true;
      env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('node_modules/onnxruntime-web/dist/');

      if (env.backends.onnx.webgpu) {
        env.backends.onnx.webgpu.powerPreference = 'high-performance';
      }

      await emit({ type: MSG.PROGRESS, text: 'Initializing model runtime...', percent: 1 });

      generator = await pipeline('text-generation', modelConfig.modelId, {
        device: 'webgpu',
        dtype: modelConfig.dtype,
        progress_callback(info) {
          emit({
            type: MSG.PROGRESS,
            text: progressText(info),
            percent: progressPercent(info)
          });
        }
      });

      loadedModelKey = selectedModelKey;
      await emit({ type: MSG.MODEL_READY, modelKey: selectedModelKey });
      log('Model ready', selectedModelKey);
      return { ok: true, modelKey: selectedModelKey };
    })();

    try {
      return await modelPromise;
    } finally {
      modelPromise = null;
    }
  }

  function buildPrompt(text) {
    return PARSE_PROMPT + '\nUser: ' + String(text || '').trim() + '\n';
  }

  function extractJSONObject(rawText) {
    const text = String(rawText || '').trim();
    if (!text) {
      return null;
    }

    const fenced = text.replace(/```json|```/gi, '').trim();
    const firstBrace = fenced.indexOf('{');
    const lastBrace = fenced.lastIndexOf('}');

    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
      return null;
    }

    return fenced.slice(firstBrace, lastBrace + 1);
  }

  function parseModelOutput(rawText, sourceText) {
    const jsonText = extractJSONObject(rawText);
    if (!jsonText) {
      return null;
    }

    const parsed = JSON.parse(jsonText);
    return buildFilterRule({
      text: sourceText,
      action: parsed.action,
      label: parsed.label,
      keywords: sanitizeKeywords(parsed.keywords)
    });
  }

  async function parseRule(text) {
    const sourceText = String(text || '').trim();

    if (!sourceText) {
      return { ok: false, error: 'Rule text is required.' };
    }

    if (!generator) {
      const fallbackRule = createFallbackRule(sourceText);
      return { ok: true, rule: fallbackRule, fallback: true };
    }

    try {
      const output = await generator(buildPrompt(sourceText), GENERATION_OPTIONS);
      const generatedText = Array.isArray(output) && output[0] ? output[0].generated_text || '' : '';
      const parsedRule = parseModelOutput(generatedText, sourceText);

      if (!parsedRule) {
        return { ok: true, rule: createFallbackRule(sourceText), fallback: true };
      }

      return { ok: true, rule: parsedRule, fallback: false };
    } catch (parseError) {
      log('Model parse failed, using fallback', parseError);
      return { ok: true, rule: createFallbackRule(sourceText), fallback: true };
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type || message.target !== 'offscreen') {
      return false;
    }

    (async () => {
      switch (message.type) {
        case MSG.OFFSCREEN_LOAD:
          sendResponse(await loadModel(message.modelKey));
          return;

        case MSG.OFFSCREEN_PARSE:
          sendResponse(await parseRule(message.text));
          return;

        case MSG.GET_MODEL_STATUS:
          sendResponse({ ready: Boolean(generator), modelKey: loadedModelKey });
          return;

        default:
          sendResponse({ ok: false, ignored: true });
      }
    })().catch((messageError) => {
      log('Offscreen message failure', message.type, messageError);
      sendResponse({ ok: false, error: String(messageError && messageError.message ? messageError.message : messageError) });
    });

    return true;
  });

  log('Offscreen ready');
})(globalThis);
