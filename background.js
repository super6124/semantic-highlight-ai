'use strict';

if (typeof importScripts === 'function') {
  importScripts('plugins-defaults.js');
}

const PORT_NAME = 'semantic-ai-stream';

const STORAGE_KEYS = [
  'apiBaseUrl',
  'apiKey',
  'mainModel',
  'enableAiRouter',
  'routerModel',
  'enableAgentTools',
  'installedPlugins',
  'customLibrary',
];

const PLACEHOLDER_API_KEY = 'YOUR_API_KEY_HERE';
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_TOOL_ROUNDS = 3;

const TOP_FX_CURRENCIES = [
  'HKD',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CNY',
  'TWD',
  'AUD',
  'CAD',
  'SGD',
  'KRW',
  'CHF',
  'NZD',
  'MOP',
  'MYR',
  'THB',
  'VND',
  'PHP',
  'IDR',
  'INR',
  'AED',
  'SEK',
  'NOK',
  'DKK',
  'MXN',
];

const MISSING_CONFIG_ERROR =
  '尚未完成 API 設定，請先前往設定頁填寫 API Base URL、金鑰與模型。';

const BASE_SYSTEM_PROMPT = [
  '你是一個高效、精準的瀏覽器反白文字 AI 助手。請一律使用繁體中文（Traditional Chinese）簡潔回覆。',
  '【嚴格格式規範】',
  '1. 第一行必須直接給出最核心、最直接的單一答案，並用 **粗體** 包裹（例如：最終港幣金額、換算後的香港時間、翻譯後的句子、潤飾或修正後的文字）。',
  '2. 從第二行開始，再補充簡短說明、換算公式或備註（若未查詢即時匯率而涉及匯率換算，請註明為 AI 參考估算匯率；若已透過工具查詢即時匯率，請註明即時匯率與更新日期）。',
  '3. 若使用者要求撰寫或修正程式碼，請將程式碼放在對應語言的 Markdown 程式碼區塊（```）中。',
  '4. 避免冗長寒暄、重複題目或無關前言。',
].join('\n');

const AGENT_TOOLS_PROMPT = [
  '【可用工具（Agent 模式）】',
  '當需要精準數學運算、即時匯率換算、時區／日期計算、正規表達式解析或資料轉換時，請主動呼叫以下工具，不要憑空心算：',
  '- `get_exchange_rates({ base, target })`：查詢指定基準貨幣的即時匯率。',
  '- `run_javascript({ code })`：在無網路的本機隔離沙盒中執行 JavaScript 進行精準計算；`code` 必須以 `return <結果>;` 結尾。',
].join('\n');

const AGENT_TOOLS_SCHEMA = [
  {
    type: 'function',
    function: {
      name: 'get_exchange_rates',
      description:
        '查詢指定基準貨幣（3 碼 ISO 4217 代碼，例如 USD、JPY、EUR、GBP、HKD）的即時匯率。',
      parameters: {
        type: 'object',
        properties: {
          base: {
            type: 'string',
            description: '3 碼 ISO 4217 基準貨幣代碼，例如 USD、JPY、EUR。',
          },
          target: {
            type: 'string',
            description: '選填：3 碼目標貨幣代碼（例如 HKD），確保回傳清單包含該貨幣。',
          },
        },
        required: ['base'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_javascript',
      description:
        '在無網路權限的瀏覽器隔離沙盒中執行 JavaScript（3 秒逾時），適用於精準數學、匯率計算、時區／日期換算、正則解析或資料轉換。程式碼結尾必須包含 `return <value>;`。',
      parameters: {
        type: 'object',
        properties: {
          code: {
            type: 'string',
            description: '要執行的 JavaScript 函式主體，結尾必須有 `return <value>;`。',
          },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_url',
      description:
        '在瀏覽器開啟新分頁並前往指定的 https:// 或 http:// 網址。當使用者要求「去官網」、「打開網頁」、「前往」、「開啟連結」或搜尋某主題頁面時使用。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '完整且有效的 https:// 或 http:// 網址（例如 https://aistudio.google.com/）。',
          },
          active: {
            type: 'boolean',
            description: '選填：是否立即切換至該新分頁，預設為 true。',
          },
        },
        required: ['url'],
      },
    },
  },
];

// In-flight deduplication guard for concurrent offscreen document creation
let creatingOffscreenPromise = null;

/**
 * Check whether an API base URL points to a local host (localhost / 127.0.0.1 / ::1).
 * @param {string} urlStr
 * @returns {boolean}
 */
function isLocalApiUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr.trim()) {
    return false;
  }
  try {
    const parsed = new URL(urlStr.trim());
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Check whether an API base URL targets Ollama on port 11434 locally.
 * @param {string} urlStr
 * @returns {boolean}
 */
function isLocalOllamaUrl(urlStr) {
  if (!isLocalApiUrl(urlStr)) {
    return false;
  }
  try {
    const parsed = new URL(urlStr.trim());
    return parsed.port === '11434';
  } catch {
    return false;
  }
}

/**
 * Check whether an API base URL targets OpenRouter.
 * @param {string} urlStr
 * @returns {boolean}
 */
function isOpenRouterUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr.trim()) {
    return false;
  }
  try {
    const parsed = new URL(urlStr.trim());
    const host = parsed.hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

/**
 * Validate whether a configuration object has the minimum required fields.
 * @param {Record<string, unknown> | null | undefined} cfg
 * @returns {boolean}
 */
function isValidConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') {
    return false;
  }
  const apiBaseUrl = typeof cfg.apiBaseUrl === 'string' ? cfg.apiBaseUrl.trim() : '';
  const mainModel = typeof cfg.mainModel === 'string' ? cfg.mainModel.trim() : '';
  const apiKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';

  if (!apiBaseUrl || !mainModel) {
    return false;
  }

  try {
    const parsed = new URL(apiBaseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
  } catch {
    return false;
  }

  if (!isLocalApiUrl(apiBaseUrl)) {
    if (!apiKey || apiKey === PLACEHOLDER_API_KEY) {
      return false;
    }
  }

  return true;
}

/**
 * Load normalized extension configuration from chrome.storage.local.
 * @returns {Promise<{
 *   apiBaseUrl: string,
 *   apiKey: string,
 *   mainModel: string,
 *   enableAiRouter: boolean,
 *   routerModel: string,
 *   enableAgentTools: boolean,
 *   customLibrary: Array<{ id: string, label: string, prompt: string }>
 * }>}
 */
async function loadConfig() {
  const raw = await chrome.storage.local.get(STORAGE_KEYS);
  const installedPlugins =
    typeof globalThis.normalizePlugins === 'function'
      ? globalThis.normalizePlugins(raw.installedPlugins)
      : Array.isArray(raw.installedPlugins)
        ? raw.installedPlugins
        : [];
  return {
    apiBaseUrl: typeof raw.apiBaseUrl === 'string' ? raw.apiBaseUrl.trim() : '',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    mainModel: typeof raw.mainModel === 'string' ? raw.mainModel.trim() : '',
    enableAiRouter: Boolean(raw.enableAiRouter),
    routerModel: typeof raw.routerModel === 'string' ? raw.routerModel.trim() : '',
    enableAgentTools:
      raw.enableAgentTools === undefined ? true : Boolean(raw.enableAgentTools),
    installedPlugins,
    customLibrary: Array.isArray(raw.customLibrary) ? raw.customLibrary : [],
  };
}

/**
 * Determine which Agent tools are active based on enableAgentTools and enabled plugins.
 * Base sandbox JS interpreter (`run_javascript`) is always available when Agent mode is on;
 * optional plugin tools (such as `get_exchange_rates`) are only exposed if an enabled plugin requests them.
 * @param {{ enableAgentTools: boolean, installedPlugins: Array<{ enabled?: boolean, agentTools?: string[] }> }} config
 * @returns {Array<Record<string, unknown>>}
 */
function getActiveAgentTools(config) {
  if (config.enableAgentTools === false) {
    return [];
  }
  const enabledPluginToolNames = new Set();
  const plugins = Array.isArray(config.installedPlugins) ? config.installedPlugins : [];
  for (const plugin of plugins) {
    if (!plugin || plugin.enabled === false) continue;
    if (Array.isArray(plugin.agentTools)) {
      for (const toolName of plugin.agentTools) {
        enabledPluginToolNames.add(toolName);
      }
    }
  }
  return AGENT_TOOLS_SCHEMA.filter((tool) => {
    const name = tool?.function?.name;
    if (name === 'run_javascript') return true;
    return enabledPluginToolNames.has(name);
  });
}

/**
 * Build the dynamic Agent tools instruction block matching only currently active tools.
 * @param {Array<Record<string, unknown>>} activeTools
 * @returns {string}
 */
function buildAgentToolsPrompt(activeTools) {
  if (!Array.isArray(activeTools) || activeTools.length === 0) {
    return '';
  }
  const names = new Set(activeTools.map((t) => t?.function?.name));
  const lines = [
    '【可用工具（Agent 模式）】',
    '當需要精準數學運算、時區／日期計算、正規表達式解析或資料轉換時，請主動呼叫以下工具，不要憑空心算：',
  ];
  if (names.has('get_exchange_rates')) {
    lines.push('- `get_exchange_rates({ base, target })`：查詢指定基準貨幣的即時匯率。');
  }
  if (names.has('run_javascript')) {
    lines.push(
      '- `run_javascript({ code })`：在無網路的本機隔離沙盒中執行 JavaScript 進行精準計算；`code` 必須以 `return <結果>;` 結尾。'
    );
  }
  if (names.has('open_url')) {
    lines.push(
      '- `open_url({ url, active })`：當使用者要求「去官網」「打開」「前往」「開啟連結」時，直接呼叫此工具在新分頁開啟 https:// 網址（若不確定確切官網網址，可開啟 Google 搜尋頁 `https://www.google.com/search?q=...`）。'
    );
  }
  return lines.join('\n');
}

/**
 * Build OpenAI-compatible HTTP headers for the configured endpoint.
 * @param {{ apiBaseUrl: string, apiKey: string }} config
 * @returns {Record<string, string>}
 */
function buildRequestHeaders(config) {
  const headers = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }
  if (isOpenRouterUrl(config.apiBaseUrl)) {
    headers['X-Title'] = 'Semantic Highlight AI';
  }
  return headers;
}

/**
 * Build the /chat/completions endpoint URL from apiBaseUrl.
 * @param {string} apiBaseUrl
 * @returns {string}
 */
function buildChatCompletionsUrl(apiBaseUrl) {
  return `${apiBaseUrl.replace(/\/+$/, '')}/chat/completions`;
}

/**
 * Read error text detail from a non-OK Response safely.
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function readResponseErrorDetail(response) {
  try {
    const text = await response.text();
    if (!text) {
      return '';
    }
    try {
      const parsed = JSON.parse(text);
      return (
        parsed?.error?.message ||
        parsed?.message ||
        (typeof parsed?.error === 'string' ? parsed.error : '') ||
        text.slice(0, 240)
      );
    } catch {
      return text.slice(0, 240);
    }
  } catch {
    return '';
  }
}

/**
 * Check whether an HTTP error indicates that tool/function calling is unsupported by the model/server.
 * @param {number} status
 * @param {string} detail
 * @returns {boolean}
 */
function isToolsUnsupportedError(status, detail) {
  if (status === 400 || status === 422 || status === 501) {
    return true;
  }
  if (typeof detail === 'string' && /tool|function.?call|not support/i.test(detail)) {
    return true;
  }
  return false;
}

/**
 * Build a user-friendly Traditional Chinese error message for non-OK HTTP responses.
 * @param {Response} response
 * @param {string} apiBaseUrl
 * @param {string} [preReadDetail]
 * @returns {Promise<string>}
 */
async function formatHttpError(response, apiBaseUrl, preReadDetail) {
  const detail =
    typeof preReadDetail === 'string'
      ? preReadDetail
      : await readResponseErrorDetail(response);

  if (response.status === 403 && isLocalOllamaUrl(apiBaseUrl)) {
    return 'HTTP 403：本地 Ollama 拒絕了瀏覽器擴充功能的跨來源請求。請設定環境變數 OLLAMA_ORIGINS=* 並重新啟動 Ollama 後再試。';
  }

  if (response.status === 401) {
    return `HTTP 401：API 金鑰無效或未授權。${detail ? `（${detail}）` : ''}`;
  }

  if (response.status === 404) {
    return `HTTP 404：找不到對應的 API 端點或模型名稱。${detail ? `（${detail}）` : ''}`;
  }

  if (response.status === 429) {
    return `HTTP 429：請求過於頻繁或額度不足，請稍後再試。${detail ? `（${detail}）` : ''}`;
  }

  return `HTTP ${response.status} ${response.statusText || ''}`.trim() + (detail ? `：${detail}` : '');
}

/**
 * Format network or runtime fetch errors into readable Traditional Chinese messages.
 * @param {unknown} err
 * @param {string} apiBaseUrl
 * @returns {string}
 */
function formatFetchError(err, apiBaseUrl) {
  const message = err instanceof Error ? err.message : String(err || '未知錯誤');
  if (message.includes('Failed to fetch') || message.includes('NetworkError')) {
    if (isLocalApiUrl(apiBaseUrl)) {
      return `無法連線至本地 API（${apiBaseUrl}）。請確認本地模型服務（如 Ollama）已啟動。`;
    }
    return `網路連線失敗，無法存取 ${apiBaseUrl}。請檢查網路或 API Base URL 設定。`;
  }
  return message;
}

/**
 * Ensure the MV3 offscreen document (`offscreen.html`) exists before sending sandbox requests.
 * Uses a concurrency guard promise to prevent duplicate createDocument calls.
 * @returns {Promise<void>}
 */
async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');

  if (typeof chrome.runtime.getContexts === 'function') {
    const existingContexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl],
    });
    if (Array.isArray(existingContexts) && existingContexts.length > 0) {
      return;
    }
  }

  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  creatingOffscreenPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['IFRAME_SCRIPTING'],
        justification:
          'Run LLM-generated JavaScript calculations safely inside a sandboxed iframe',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '');
      if (!msg.toLowerCase().includes('single offscreen document')) {
        throw err;
      }
    }
  })();

  try {
    await creatingOffscreenPromise;
  } finally {
    creatingOffscreenPromise = null;
  }
}

/**
 * Built-in tool: query live exchange rates with 6-hour chrome.storage.local cache.
 * @param {{ base?: string, target?: string | string[] }} args
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ ok: boolean, base?: string, time_last_update_utc?: string, rates?: Record<string, number>, error?: string }>}
 */
async function toolGetExchangeRates(args, signal) {
  const rawBase = typeof args?.base === 'string' ? args.base.trim().toUpperCase() : 'USD';
  if (!/^[A-Z]{3}$/.test(rawBase)) {
    return { ok: false, error: `無效的基準貨幣代碼：${rawBase}` };
  }

  const cacheKey = `fxCache_${rawBase}`;
  let fullRates = null;
  let timeLastUpdateUtc = '';

  try {
    const cachedObj = await chrome.storage.local.get([cacheKey]);
    const cached = cachedObj?.[cacheKey];
    if (
      cached &&
      typeof cached === 'object' &&
      typeof cached.timestamp === 'number' &&
      Date.now() - cached.timestamp < FX_CACHE_TTL_MS &&
      cached.rates &&
      typeof cached.rates === 'object'
    ) {
      fullRates = cached.rates;
      timeLastUpdateUtc =
        typeof cached.timeLastUpdateUtc === 'string' ? cached.timeLastUpdateUtc : '';
    }
  } catch {
    // Ignore storage read errors and fetch fresh rates
  }

  if (!fullRates) {
    try {
      const url = `https://open.er-api.com/v6/latest/${encodeURIComponent(rawBase)}`;
      const response = await fetch(url, { method: 'GET', signal });
      if (!response.ok) {
        return { ok: false, error: `匯率 API 回傳錯誤（HTTP ${response.status}）` };
      }
      const data = await response.json();
      if (!data || data.result !== 'success' || !data.rates || typeof data.rates !== 'object') {
        return {
          ok: false,
          error: data?.['error-type']
            ? `匯率查詢失敗：${data['error-type']}`
            : '匯率 API 回傳格式無效',
        };
      }
      fullRates = data.rates;
      timeLastUpdateUtc =
        typeof data.time_last_update_utc === 'string' ? data.time_last_update_utc : '';

      try {
        await chrome.storage.local.set({
          [cacheKey]: {
            timestamp: Date.now(),
            rates: fullRates,
            timeLastUpdateUtc,
          },
        });
      } catch {
        // Non-fatal cache write failure
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      return {
        ok: false,
        error: `無法連線至即時匯率服務：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const wantedCodes = new Set(TOP_FX_CURRENCIES);
  wantedCodes.add(rawBase);

  if (typeof args?.target === 'string' && args.target.trim()) {
    wantedCodes.add(args.target.trim().toUpperCase());
  } else if (Array.isArray(args?.target)) {
    for (const code of args.target) {
      if (typeof code === 'string' && code.trim()) {
        wantedCodes.add(code.trim().toUpperCase());
      }
    }
  }

  const compactRates = {};
  for (const code of wantedCodes) {
    if (typeof fullRates[code] === 'number') {
      compactRates[code] = fullRates[code];
    }
  }

  return {
    ok: true,
    base: rawBase,
    time_last_update_utc: timeLastUpdateUtc,
    rates: compactRates,
  };
}

/**
 * Built-in tool: run LLM-generated JavaScript inside the MV3 offscreen sandboxed iframe.
 * @param {{ code?: string }} args
 * @returns {Promise<{ ok: boolean, result?: unknown, logs: string[], error?: string }>}
 */
async function toolRunJavascript(args) {
  const code = typeof args?.code === 'string' ? args.code : '';
  if (!code.trim()) {
    return { ok: false, logs: [], error: '未提供可執行的 JavaScript 程式碼。' };
  }

  try {
    await ensureOffscreenDocument();
    const id = `sandbox_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'RUN_SANDBOX_JS',
      id,
      code,
      timeoutMs: 3000,
    });

    if (!response || typeof response !== 'object') {
      return { ok: false, logs: [], error: '沙盒未回傳執行結果。' };
    }

    return {
      ok: Boolean(response.ok),
      result: response.result,
      logs: Array.isArray(response.logs) ? response.logs : [],
      ...(response.error ? { error: String(response.error) } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      logs: [],
      error: `沙盒執行失敗：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Built-in tool: open an https:// or http:// URL in a new browser tab.
 * @param {{ url?: string, active?: boolean }} args
 * @returns {Promise<{ ok: boolean, openedUrl?: string, error?: string }>}
 */
async function toolOpenUrl(args) {
  let rawUrl = typeof args?.url === 'string' ? args.url.trim() : '';
  if (!rawUrl) {
    return { ok: false, error: '未提供要開啟的網址。' };
  }
  if (/^www\./i.test(rawUrl)) {
    rawUrl = `https://${rawUrl}`;
  }

  let parsed = null;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: `網址格式無效：${rawUrl}` };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: `基於安全限制，僅允許開啟 http:// 或 https:// 網址（收到 ${parsed.protocol}）。` };
  }

  try {
    await chrome.tabs.create({
      url: parsed.href,
      active: args?.active !== false,
    });
    return { ok: true, openedUrl: parsed.href };
  } catch (err) {
    return {
      ok: false,
      error: `無法開啟新分頁：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Dispatch a tool call by name and return a JSON-serializable result object.
 * @param {string} name
 * @param {string} rawArgs
 * @param {AbortSignal} signal
 * @returns {Promise<Record<string, unknown>>}
 */
async function executeAgentTool(name, rawArgs, signal) {
  let parsedArgs = {};
  if (typeof rawArgs === 'string' && rawArgs.trim()) {
    try {
      parsedArgs = JSON.parse(rawArgs);
    } catch {
      return { ok: false, error: `工具參數 JSON 解析失敗：${rawArgs.slice(0, 120)}` };
    }
  }

  if (name === 'get_exchange_rates') {
    return await toolGetExchangeRates(parsedArgs, signal);
  }
  if (name === 'run_javascript') {
    return await toolRunJavascript(parsedArgs);
  }
  if (name === 'open_url') {
    return await toolOpenUrl(parsedArgs);
  }
  return { ok: false, error: `未知的工具名稱：${name}` };
}

/**
 * Build chat messages for EXECUTE_PROMPT requests.
 * @param {{
 *   selectedText?: string,
 *   instruction?: string,
 *   systemPromptOverride?: string,
 *   history?: Array<{ role: string, content: string }>
 * }} payload
 * @param {boolean} enableAgentTools
 * @returns {Array<{ role: string, content: string }>}
 */
function buildPromptMessages(payload, activeTools) {
  const selectedText = typeof payload?.selectedText === 'string' ? payload.selectedText : '';
  const instruction = typeof payload?.instruction === 'string' ? payload.instruction.trim() : '';
  const systemPromptOverride =
    typeof payload?.systemPromptOverride === 'string' ? payload.systemPromptOverride.trim() : '';
  const history = Array.isArray(payload?.history) ? payload.history : [];

  const systemParts = [BASE_SYSTEM_PROMPT];
  const toolsList = Array.isArray(activeTools) ? activeTools : activeTools ? AGENT_TOOLS_SCHEMA : [];
  if (toolsList.length > 0) {
    systemParts.push(buildAgentToolsPrompt(toolsList));
  }
  if (systemPromptOverride) {
    systemParts.push(systemPromptOverride);
  }

  const messages = [{ role: 'system', content: systemParts.join('\n\n') }];

  const validHistory = history.filter(
    (turn) =>
      turn &&
      typeof turn === 'object' &&
      (turn.role === 'user' || turn.role === 'assistant') &&
      typeof turn.content === 'string' &&
      turn.content.length > 0
  );

  if (validHistory.length > 0) {
    for (const turn of validHistory) {
      messages.push({ role: turn.role, content: turn.content });
    }
  } else {
    let userContent = '';
    if (instruction && selectedText) {
      userContent = `指令：${instruction}\n\n選取文字：\n${selectedText}`;
    } else if (instruction) {
      userContent = instruction;
    } else {
      userContent = selectedText;
    }
    messages.push({ role: 'user', content: userContent });
  }

  return messages;
}

/**
 * Read an OpenAI-compatible SSE stream, forwarding delta content via onChunk
 * and accumulating any delta.tool_calls by index.
 * @param {ReadableStream<Uint8Array>} body
 * @param {(chunk: string) => void} onChunk
 * @returns {Promise<{
 *   roundContent: string,
 *   toolCalls: Array<{ id: string, type: string, function: { name: string, arguments: string } }>
 * }>}
 */
async function readChatCompletionStream(body, onChunk) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let roundContent = '';
  let streamDone = false;
  const toolCallsMap = new Map();

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':') || !line.startsWith('data:')) {
      return false;
    }
    const dataStr = line.slice(5).trim();
    if (!dataStr) {
      return false;
    }
    if (dataStr === '[DONE]') {
      return true;
    }

    let parsed = null;
    try {
      parsed = JSON.parse(dataStr);
    } catch {
      return false;
    }

    if (parsed?.error?.message) {
      throw new Error(parsed.error.message);
    }

    const choice = parsed?.choices?.[0];
    const delta = choice?.delta;

    if (typeof delta?.content === 'string' && delta.content.length > 0) {
      roundContent += delta.content;
      onChunk(delta.content);
    }

    if (Array.isArray(delta?.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc?.index === 'number' ? tc.index : 0;
        let entry = toolCallsMap.get(idx);
        if (!entry) {
          entry = {
            id: '',
            type: 'function',
            function: { name: '', arguments: '' },
          };
          toolCallsMap.set(idx, entry);
        }
        if (typeof tc.id === 'string' && tc.id) {
          entry.id = tc.id;
        }
        if (typeof tc.type === 'string' && tc.type) {
          entry.type = tc.type;
        }
        if (typeof tc.function?.name === 'string' && tc.function.name) {
          entry.function.name += tc.function.name;
        }
        if (typeof tc.function?.arguments === 'string' && tc.function.arguments) {
          entry.function.arguments += tc.function.arguments;
        }
      }
    }

    return false;
  };

  while (!streamDone) {
    const { value, done } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        const remainingLines = buffer.split('\n');
        for (const line of remainingLines) {
          if (processLine(line)) {
            streamDone = true;
            break;
          }
        }
      }
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (processLine(line)) {
        streamDone = true;
        break;
      }
    }
  }

  const toolCalls = Array.from(toolCallsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, entry]) => entry)
    .filter((entry) => entry.function.name.trim().length > 0);

  return { roundContent, toolCalls };
}

/**
 * Parse and normalize AI router JSON output into 2-3 action objects.
 * @param {string} rawContent
 * @returns {Array<{ label: string, prompt: string }>}
 */
function parseRouterActions(rawContent) {
  if (typeof rawContent !== 'string' || !rawContent.trim()) {
    return [];
  }

  let cleaned = rawContent.trim();

  // Strip accidental markdown code fences
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Fallback: extract outermost JSON array substring
    const startIdx = cleaned.indexOf('[');
    const endIdx = cleaned.lastIndexOf(']');
    if (startIdx !== -1 && endIdx > startIdx) {
      try {
        parsed = JSON.parse(cleaned.slice(startIdx, endIdx + 1));
      } catch {
        return [];
      }
    } else {
      return [];
    }
  }

  let items = [];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.actions)) {
    items = parsed.actions;
  } else {
    return [];
  }

  const normalized = [];
  for (const item of items) {
    if (typeof item === 'string') {
      const text = item.trim();
      if (text) {
        normalized.push({
          label: text.slice(0, 14),
          prompt: text,
        });
      }
    } else if (item && typeof item === 'object') {
      const labelCandidate = item.label ?? item.title ?? item.name ?? '';
      const promptCandidate = item.prompt ?? item.instruction ?? item.action ?? labelCandidate;
      const label = typeof labelCandidate === 'string' ? labelCandidate.trim() : '';
      const prompt = typeof promptCandidate === 'string' ? promptCandidate.trim() : '';
      if (label && prompt) {
        normalized.push({ label, prompt });
      }
    }
  }

  return normalized.slice(0, 3);
}

/**
 * Handle one-shot ROUTE_ACTIONS request via non-streaming chat completions.
 * @param {{ selectedText?: string, customLibrary?: Array<{ id?: string, label?: string, prompt?: string }> }} payload
 * @returns {Promise<{ ok: boolean, actions?: Array<{ label: string, prompt: string }>, error?: string, needSetup?: boolean }>}
 */
async function handleRouteActions(payload) {
  const config = await loadConfig();
  if (!isValidConfig(config)) {
    return { ok: false, error: MISSING_CONFIG_ERROR, needSetup: true };
  }

  const selectedText = typeof payload?.selectedText === 'string' ? payload.selectedText.trim() : '';
  if (!selectedText) {
    return { ok: false, error: '未提供選取文字，無法執行 AI 路由分析。' };
  }

  const library = Array.isArray(payload?.customLibrary)
    ? payload.customLibrary
    : config.customLibrary;

  const libraryLines = library
    .filter((entry) => entry && typeof entry.label === 'string' && entry.label.trim())
    .slice(0, 20)
    .map((entry) => {
      const promptPart =
        typeof entry.prompt === 'string' && entry.prompt.trim()
          ? `（指令：${entry.prompt.trim()}）`
          : '';
      return `- ${entry.label.trim()}${promptPart}`;
    });

  const routerSystemPrompt = [
    '你是一個反白文字意圖分析與動作路由器。',
    '請根據使用者選取的文字內容，推薦 2 到 3 個最實用、最貼合語境的快捷操作。',
    '若下方提供了使用者自訂指令庫且其中有合適項目，可優先挑選或微調。',
    '【嚴格輸出規範】',
    '只輸出純 JSON 陣列，不可包含任何 Markdown 程式碼區塊（如 ```json）、前言或解釋文字。',
    '格式：[{"label":"<emoji + 2-6字繁中標籤>","prompt":"<給主力模型的精簡繁中指令>"}]',
  ].join('\n');

  const userParts = [`選取文字：\n${selectedText.slice(0, 1500)}`];
  if (libraryLines.length > 0) {
    userParts.push(`使用者自訂指令庫：\n${libraryLines.join('\n')}`);
  }

  const model = config.routerModel || config.mainModel;
  const endpoint = buildChatCompletionsUrl(config.apiBaseUrl);
  const headers = buildRequestHeaders(config);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: routerSystemPrompt },
          { role: 'user', content: userParts.join('\n\n') },
        ],
        stream: false,
        temperature: 0.2,
      }),
    });

    if (!response.ok) {
      const errorMsg = await formatHttpError(response, config.apiBaseUrl);
      return { ok: false, error: errorMsg };
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content || '';
    const actions = parseRouterActions(content);

    if (actions.length === 0) {
      return { ok: false, error: 'AI 路由回傳格式異常，無法解析快捷動作。' };
    }

    return { ok: true, actions };
  } catch (err) {
    return { ok: false, error: formatFetchError(err, config.apiBaseUrl) };
  }
}

/**
 * Install / update lifecycle handler:
 * Load default-config.json if valid, otherwise open options page if no valid config exists.
 */
chrome.runtime.onInstalled.addListener(async () => {
  let loadedValidDefault = false;

  try {
    const defaultConfigUrl = chrome.runtime.getURL('default-config.json');
    const response = await fetch(defaultConfigUrl);
    if (response.ok) {
      const defaultConfig = await response.json();
      if (isValidConfig(defaultConfig)) {
        const existing = await chrome.storage.local.get([
          'customLibrary',
          'enableAgentTools',
        ]);
        const preservedLibrary = Array.isArray(existing.customLibrary)
          ? existing.customLibrary
          : Array.isArray(defaultConfig.customLibrary)
            ? defaultConfig.customLibrary
            : [];
        const enableAgentTools =
          defaultConfig.enableAgentTools !== undefined
            ? Boolean(defaultConfig.enableAgentTools)
            : existing.enableAgentTools !== undefined
              ? Boolean(existing.enableAgentTools)
              : true;

        await chrome.storage.local.set({
          apiBaseUrl: defaultConfig.apiBaseUrl.trim(),
          apiKey: typeof defaultConfig.apiKey === 'string' ? defaultConfig.apiKey.trim() : '',
          mainModel: defaultConfig.mainModel.trim(),
          enableAiRouter: Boolean(defaultConfig.enableAiRouter),
          routerModel:
            typeof defaultConfig.routerModel === 'string' ? defaultConfig.routerModel.trim() : '',
          enableAgentTools,
          customLibrary: preservedLibrary,
        });
        loadedValidDefault = true;
      }
    }
  } catch {
    // default-config.json is optional and may not exist or may be invalid JSON
  }

  if (!loadedValidDefault) {
    const existingConfig = await loadConfig();
    if (!isValidConfig(existingConfig)) {
      await chrome.runtime.openOptionsPage();
    }
  }
});

/**
 * Toolbar icon click opens the options page.
 */
chrome.action.onClicked.addListener(async () => {
  await chrome.runtime.openOptionsPage();
});

/**
 * Long-lived streaming port for real-time SSE responses with optional Agent tool calling.
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) {
    return;
  }

  let activeController = null;
  let disconnected = false;

  const safePostMessage = (msg) => {
    if (disconnected) {
      return;
    }
    try {
      port.postMessage(msg);
    } catch {
      disconnected = true;
    }
  };

  port.onDisconnect.addListener(() => {
    disconnected = true;
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  });

  port.onMessage.addListener(async (message) => {
    if (!message || message.type !== 'EXECUTE_PROMPT') {
      return;
    }

    if (activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;

    let apiBaseUrl = '';
    try {
      const config = await loadConfig();
      apiBaseUrl = config.apiBaseUrl;

      if (!isValidConfig(config)) {
        safePostMessage({
          type: 'ERROR',
          error: MISSING_CONFIG_ERROR,
          needSetup: true,
        });
        return;
      }

      let activeTools = getActiveAgentTools(config);
      let useTools = activeTools.length > 0;
      let messages = buildPromptMessages(message.payload || {}, activeTools);
      const endpoint = buildChatCompletionsUrl(config.apiBaseUrl);
      const headers = buildRequestHeaders(config);

      let fullText = '';

      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        if (disconnected || controller.signal.aborted) {
          return;
        }

        const allowToolsThisRound = useTools && activeTools.length > 0 && round < MAX_TOOL_ROUNDS;
        const requestBody = {
          model: config.mainModel,
          messages,
          stream: true,
        };
        if (allowToolsThisRound) {
          requestBody.tools = activeTools;
          requestBody.tool_choice = 'auto';
        }

        const response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });

        if (!response.ok) {
          const detail = await readResponseErrorDetail(response);
          // Graceful fallback: retry round 0 without tools if the endpoint/model doesn't support tool calling
          if (round === 0 && allowToolsThisRound && isToolsUnsupportedError(response.status, detail)) {
            useTools = false;
            activeTools = [];
            messages = buildPromptMessages(message.payload || {}, []);
            round = -1;
            continue;
          }
          const errorMsg = await formatHttpError(response, config.apiBaseUrl, detail);
          safePostMessage({ type: 'ERROR', error: errorMsg });
          return;
        }

        if (!response.body) {
          safePostMessage({ type: 'ERROR', error: 'API 未回傳可讀取的串流資料。' });
          return;
        }

        let streamResult = null;
        try {
          streamResult = await readChatCompletionStream(response.body, (chunk) => {
            fullText += chunk;
            safePostMessage({ type: 'CHUNK', content: chunk });
          });
        } catch (streamErr) {
          const errMsg = streamErr instanceof Error ? streamErr.message : String(streamErr || '');
          if (
            round === 0 &&
            allowToolsThisRound &&
            !fullText &&
            isToolsUnsupportedError(0, errMsg)
          ) {
            useTools = false;
            messages = buildPromptMessages(message.payload || {}, false);
            round = -1;
            continue;
          }
          throw streamErr;
        }

        const { roundContent, toolCalls } = streamResult;

        if (allowToolsThisRound && toolCalls.length > 0) {
          const normalizedToolCalls = toolCalls.map((tc, idx) => ({
            id: tc.id || `call_${round}_${idx}`,
            type: 'function',
            function: {
              name: tc.function.name.trim(),
              arguments: tc.function.arguments || '{}',
            },
          }));

          messages.push({
            role: 'assistant',
            content: roundContent || null,
            tool_calls: normalizedToolCalls,
          });

          for (const tc of normalizedToolCalls) {
            if (disconnected || controller.signal.aborted) {
              return;
            }

            if (tc.function.name === 'get_exchange_rates') {
              safePostMessage({ type: 'STATUS', text: '💱 正在查詢即時匯率...' });
            } else if (tc.function.name === 'run_javascript') {
              safePostMessage({ type: 'STATUS', text: '🧮 正在本機沙盒執行計算...' });
            } else if (tc.function.name === 'open_url') {
              safePostMessage({ type: 'STATUS', text: '🔗 正在開啟新分頁...' });
            } else {
              safePostMessage({ type: 'STATUS', text: '⚙️ 正在執行工具...' });
            }

            const toolResult = await executeAgentTool(
              tc.function.name,
              tc.function.arguments,
              controller.signal
            );

            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify(toolResult),
            });
          }

          continue;
        }

        break;
      }

      if (!disconnected) {
        safePostMessage({ type: 'DONE', fullText });
      }
    } catch (err) {
      if (disconnected || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      safePostMessage({
        type: 'ERROR',
        error: formatFetchError(err, apiBaseUrl),
      });
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  });
});

/**
 * One-shot runtime message handler.
 * Must remain synchronous and return true for async sendResponse calls.
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') {
    return false;
  }

  if (message.type === 'OPEN_OPTIONS') {
    (async () => {
      try {
        await chrome.runtime.openOptionsPage();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'OPEN_URL_DIRECT') {
    (async () => {
      const result = await toolOpenUrl({ url: message.url, active: true });
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === 'ROUTE_ACTIONS') {
    (async () => {
      const result = await handleRouteActions(message.payload || {});
      sendResponse(result);
    })();
    return true;
  }

  return false;
});
