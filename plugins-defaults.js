'use strict';

(function (root) {
  const DEFAULT_PLUGINS = [
    {
      id: 'plugin-currency',
      name: '💱 貨幣與匯率換算',
      description: '自動偵測外幣金額，顯示港幣換算與購買力對比，並啟用即時匯率查詢工具。',
      enabled: true,
      builtin: true,
      matcherType: 'currency',
      pattern: '',
      flags: 'i',
      agentTools: ['get_exchange_rates'],
      actions: [
        {
          label: '💱 換算成港幣 (HKD)',
          prompt:
            '請將選取文字中的所有外幣金額換算成港幣 (HKD)。第一行請用粗體直接列出最終港幣金額（如有多筆金額請同時列出各項與總計），第二行起簡要列出匯率換算算式；若使用了即時匯率工具請註明即時匯率與更新時間，否則註明為 AI 參考估算匯率。',
        },
        {
          label: '📊 購買力對比',
          prompt:
            '請將選取文字中的金額以香港日常生活情境進行購買力對比。第一行請用粗體寫出最直觀的核心對比（例如相當於多少頓茶餐廳、幾張機票或幾個月生活費等），第二行起簡要說明換算基準與對比細節。',
        },
      ],
    },
    {
      id: 'plugin-timezone',
      name: '🕒 時區轉換',
      description: '偵測常見時區與時間格式（如 EST、UTC+0、JST），一鍵換算為香港時間 (HKT)。',
      enabled: true,
      builtin: true,
      matcherType: 'timezone',
      pattern: '',
      flags: 'i',
      agentTools: [],
      actions: [
        {
          label: '🕒 轉為香港時間 (HKT)',
          prompt:
            '請將選取文字中的時間與時區轉換為香港時間 (HKT, UTC+8)。第一行請用粗體直接寫出轉換後的香港時間（若跨日請標明次日或前一日），第二行起簡要說明原時區與香港時間的時差換算。',
        },
      ],
    },
    {
      id: 'plugin-code',
      name: '💻 程式碼分析',
      description: '偵測程式碼片段，提供快速邏輯解釋與潛在錯誤審查。',
      enabled: true,
      builtin: true,
      matcherType: 'code',
      pattern: '',
      flags: '',
      agentTools: [],
      actions: [
        {
          label: '💻 解釋這段代碼',
          prompt:
            '請用繁體中文簡潔解釋這段程式碼的功能與執行邏輯。第一行請用粗體一句話總結這段程式碼的核心用途，第二行起條列說明關鍵步驟與重點。',
        },
        {
          label: '🐛 檢查潛在問題',
          prompt:
            '請審查這段程式碼的潛在錯誤、邊界條件、效能或安全性問題。第一行請用粗體指出最關鍵的問題或結論，第二行起簡要說明原因並提供修正建議（如有修正程式碼請放在程式碼區塊中）。',
        },
      ],
    },
    {
      id: 'plugin-foreign',
      name: '🌐 外文翻譯與摘要',
      description: '偵測純外語長句，提供繁體中文翻譯與一句話總結。',
      enabled: true,
      builtin: true,
      matcherType: 'foreign',
      pattern: '',
      flags: '',
      agentTools: [],
      actions: [
        {
          label: '🌐 翻譯成繁體中文',
          prompt:
            '請將選取的外文精準、自然地翻譯成繁體中文。第一行請用粗體直接給出完整譯文，第二行起如有專有名詞或語境補充可簡要說明。',
        },
        {
          label: '📝 一句話總結',
          prompt:
            '請用繁體中文一句話精準總結選取文字的核心重點。第一行請用粗體寫出該句總結，第二行可簡要補充關鍵要點。',
        },
      ],
    },
    {
      id: 'plugin-browser-open',
      name: '🔗 瀏覽器開啟網頁',
      description:
        '允許 AI 在你輸入「去官網」「打開」「搜尋」等指令時直接開啟新分頁，並在偵測到網址時顯示快速開啟按鈕。',
      enabled: true,
      builtin: true,
      matcherType: 'regex',
      pattern: 'https?://[^\\s]+|\\bwww\\.[a-z0-9-]+\\.[a-z]{2,}[^\\s]*',
      flags: 'i',
      agentTools: ['open_url'],
      actions: [
        {
          label: '🔗 開啟網址',
          prompt:
            '請使用 open_url 工具在新分頁開啟選取文字中的網址；第一行用粗體寫出已開啟的網址。',
        },
      ],
    },
    {
      id: 'plugin-web-search',
      name: '🔍 快速網頁搜尋（常駐）',
      description:
        '每次反白文字都會顯示，點擊直接在新分頁開啟 Google 搜尋（0ms 免消耗 AI 額度；可在下方新增 YouTube、維基百科等更多常駐搜尋）。',
      enabled: true,
      builtin: true,
      matcherType: 'always',
      pattern: '',
      flags: '',
      agentTools: [],
      actions: [
        {
          label: '🔍 Google',
          urlTemplate: 'https://www.google.com/search?q={{text}}',
        },
      ],
    },
  ];

  function cloneDefaultPlugins() {
    return JSON.parse(JSON.stringify(DEFAULT_PLUGINS));
  }

  const VALID_MATCHER_TYPES = new Set(['always', 'currency', 'timezone', 'code', 'foreign', 'regex']);

  function normalizePlugins(raw) {
    if (raw === undefined || raw === null) {
      return cloneDefaultPlugins();
    }
    if (!Array.isArray(raw)) {
      return cloneDefaultPlugins();
    }

    const seenIds = new Set();
    const result = [];

    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (!item || typeof item !== 'object') continue;

      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const matcherType = VALID_MATCHER_TYPES.has(item.matcherType) ? item.matcherType : 'regex';
      const pattern = typeof item.pattern === 'string' ? item.pattern.trim() : '';
      const flags = typeof item.flags === 'string' ? item.flags.replace(/[^gimsuy]/g, '') : 'i';

      if (!name) continue;
      if (matcherType === 'regex' && !pattern) continue;

      const actions = Array.isArray(item.actions)
        ? item.actions
            .filter((a) => a && typeof a.label === 'string')
            .map((a) => {
              const label = a.label.trim();
              const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : '';
              const urlTemplate = typeof a.urlTemplate === 'string' ? a.urlTemplate.trim() : '';
              if (!label) return null;
              if (urlTemplate && /^https?:\/\//i.test(urlTemplate)) {
                return { label, urlTemplate };
              }
              if (prompt) {
                return { label, prompt };
              }
              return null;
            })
            .filter(Boolean)
        : [];

      if (actions.length === 0) continue;

      let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `plugin-custom-${i}`;
      if (seenIds.has(id)) {
        id = `${id}-${i}`;
      }
      seenIds.add(id);

      const agentTools = Array.isArray(item.agentTools)
        ? item.agentTools.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim())
        : [];

      result.push({
        id,
        name,
        description: typeof item.description === 'string' ? item.description.trim() : '',
        enabled: item.enabled !== false,
        builtin: Boolean(item.builtin),
        matcherType,
        pattern,
        flags,
        agentTools,
        actions,
      });
    }

    return result;
  }

  root.SEMANTIC_DEFAULT_PLUGINS = DEFAULT_PLUGINS;
  root.cloneDefaultPlugins = cloneDefaultPlugins;
  root.normalizePlugins = normalizePlugins;
})(typeof globalThis !== 'undefined' ? globalThis : self);
