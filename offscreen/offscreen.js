(function initOffscreen(global) {
  const Shared = global.FeedGenieShared;
  const { MODEL_CONFIGS, MSG, buildFilterRule, createFallbackRule, isPickedElementRuleText, sanitizeKeywords } = Shared;

  const LOG_PREFIX = '[Tweet Genie Offscreen]';
  const GENERATION_OPTIONS = {
    max_new_tokens: 200,
    do_sample: false,
    temperature: 1.0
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
  let model = null;
  let processor = null;
  let loadedModelKey = null;
  let lastProgressLogAt = 0;
  let lastProgressLogPercent = -1;

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function logProgress(info, percent) {
    const roundedPercent = Math.max(0, Math.min(100, Math.round(typeof percent === 'number' ? percent : 0)));
    const now = Date.now();
    const file = info && info.file ? info.file : 'current file unknown';
    const shouldLog = roundedPercent === 100
      || lastProgressLogPercent < 0
      || roundedPercent >= lastProgressLogPercent + 5
      || now - lastProgressLogAt >= 3000;

    if (!shouldLog) {
      return;
    }

    lastProgressLogAt = now;
    lastProgressLogPercent = roundedPercent;
    log(`Load progress ${roundedPercent}% (${file})`);
  }

  function progressText(info) {
    if (!info) {
      return 'Loading model...';
    }

    if (info.status === 'progress_total') {
      return 'Downloading model files...';
    }

    if (info.status === 'progress') {
      return info.file ? `Downloading ${info.file}...` : 'Downloading model files...';
    }

    if (info.status === 'initiate') {
      return 'Starting download...';
    }

    if (info.status === 'download') {
      return info.file ? `Preparing ${info.file}...` : 'Preparing download...';
    }

    if (info.status === 'done') {
      return info.file ? `Cached ${info.file}` : 'Download complete.';
    }

    if (info.status === 'ready') {
      return 'Model ready.';
    }

    const file = info.file ? ' ' + info.file : '';
    if (info.status) {
      return 'Loading model...' + file;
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
      transformersModulePromise = import(chrome.runtime.getURL('node_modules/@huggingface/transformers/dist/transformers.js'));
    }

    return transformersModulePromise;
  }

  async function loadModel(modelKey) {
    const selectedModelKey = MODEL_CONFIGS[modelKey] ? modelKey : Object.keys(MODEL_CONFIGS)[0];

    if (model && processor && loadedModelKey === selectedModelKey) {
      await emit({ type: MSG.MODEL_READY, modelKey: loadedModelKey });
      return { ok: true, modelKey: loadedModelKey, cached: true };
    }

    if (modelPromise) {
      return modelPromise;
    }

    modelPromise = (async () => {
      const modelConfig = MODEL_CONFIGS[selectedModelKey];
      const { AutoProcessor, Gemma4ForConditionalGeneration, TextStreamer, env } = await getTransformersModule();
      lastProgressLogAt = 0;
      lastProgressLogPercent = -1;

      env.allowRemoteModels = true;
      env.useBrowserCache = true;
      env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('ort/');

      if (env.backends.onnx.webgpu) {
        env.backends.onnx.webgpu.powerPreference = 'high-performance';
      }

      await emit({ type: MSG.PROGRESS, text: 'Initializing model runtime...', percent: 1 });

      let lastReportedProgress = -1;

      const progressCallback = (info) => {
        if (info && info.status === 'progress_total') {
          const overall = Math.max(0, Math.min(100, Math.round(typeof info.progress === 'number' ? info.progress : 0)));
          logProgress(info, overall);
          if (overall !== lastReportedProgress) {
            lastReportedProgress = overall;
            emit({
              type: MSG.PROGRESS,
              text: progressText(info),
              percent: overall
            });
          }
          return;
        }

        if (info && info.status === 'progress' && info.file != null) {
          logProgress(info, lastReportedProgress >= 0 ? lastReportedProgress : progressPercent(info));
          emit({
            type: MSG.PROGRESS,
            text: progressText(info),
            percent: lastReportedProgress >= 0 ? lastReportedProgress : progressPercent(info)
          });
          return;
        }

        emit({
          type: MSG.PROGRESS,
          text: progressText(info),
          percent: progressPercent(info)
        });
      };

      const loaded = await Promise.all([
        Gemma4ForConditionalGeneration.from_pretrained(modelConfig.modelId, {
          dtype: modelConfig.dtype,
          device: 'webgpu',
          progress_callback: progressCallback
        }),
        AutoProcessor.from_pretrained(modelConfig.modelId)
      ]);

      model = loaded[0];
      processor = loaded[1];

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

    if (isPickedElementRuleText(sourceText)) {
      return { ok: true, rule: createFallbackRule(sourceText), fallback: false };
    }

    if (!model || !processor) {
      const fallbackRule = createFallbackRule(sourceText);
      return { ok: true, rule: fallbackRule, fallback: true };
    }

    try {
      const inputs = processor.tokenizer(buildPrompt(sourceText), {
        add_special_tokens: false,
        return_tensor: 'pt'
      });

      let generatedText = '';
      const streamer = new TextStreamer(processor.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: false,
        callback_function(chunk) {
          generatedText += chunk;
        }
      });

      await model.generate({
        ...inputs,
        max_new_tokens: GENERATION_OPTIONS.max_new_tokens,
        do_sample: GENERATION_OPTIONS.do_sample,
        temperature: GENERATION_OPTIONS.temperature,
        streamer
      });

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
          sendResponse({ ready: Boolean(model && processor), modelKey: loadedModelKey });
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

  chrome.runtime.sendMessage({ type: MSG.OFFSCREEN_READY, source: 'offscreen' }).catch(() => {});
  log('Offscreen ready');
})(globalThis);
