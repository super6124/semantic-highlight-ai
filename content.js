(() => {
  'use strict';

  const HOST_ID = 'semantic-highlight-ai-host';
  if (document.documentElement.dataset.semanticHighlightReady === '1' && document.getElementById(HOST_ID)) {
    return;
  }

  // 1. Immediately mark extension readiness for test.html and host detection
  document.documentElement.dataset.semanticHighlightReady = '1';

  // --- Synced Settings State ---
  let enableAiRouter = false;
  let showDefaultActions = true;
  let customLibrary = [];
  let installedPlugins =
    typeof globalThis.cloneDefaultPlugins === 'function'
      ? globalThis.cloneDefaultPlugins()
      : [];

  // --- UI & Session State ---
  let isVisible = false;
  let isPinned = false;
  let isStreaming = false;
  let currentSelectedText = '';
  let editableContext = null;
  let activePort = null;
  let selectionRequestId = 0;
  let currentRawText = '';
  let currentInstruction = '';
  let isCurrentAdHoc = false;
  let conversationHistory = [];
  let userScrolledResult = false;
  let panelPos = { left: 16, top: 16 };
  let isDragging = false;
  let dragOffset = { x: 0, y: 0 };

  const VIEWPORT_MARGIN = 12;

  const DEFAULT_ACTIONS = [
    {
      label: '解釋重點',
      prompt: '請用繁體中文簡潔解釋選取文字的核心重點與含義。第一行請用粗體給出最直接的核心結論，第二行起簡要補充說明。'
    },
    {
      label: '翻譯／潤飾',
      prompt: '如果選取文字是外文，請翻譯成自然流暢的繁體中文；如果已是中文，請檢查錯別字、語病並進行流暢潤飾。第一行請用粗體直接給出最終的翻譯或修正後完整句子，第二行起簡要說明修改重點。'
    }
  ];

  // --- Storage Sync ---
  function normalizeLibrary(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item.label === 'string' && typeof item.prompt === 'string')
      .map((item, idx) => ({
        id: typeof item.id === 'string' && item.id ? item.id : `lib-${idx}`,
        label: item.label.trim(),
        prompt: item.prompt.trim()
      }))
      .filter((item) => item.label && item.prompt);
  }

  function loadSettings() {
    try {
      chrome.storage.local.get(
        ['enableAiRouter', 'showDefaultActions', 'customLibrary', 'installedPlugins'],
        (data) => {
          if (chrome.runtime.lastError || !data) return;
          enableAiRouter = Boolean(data.enableAiRouter);
          showDefaultActions = data.showDefaultActions !== false;
          customLibrary = normalizeLibrary(data.customLibrary);
          if (typeof globalThis.normalizePlugins === 'function') {
            installedPlugins = globalThis.normalizePlugins(data.installedPlugins);
          }
          if (isVisible) {
            renderLibrarySection();
          }
        }
      );
    } catch (_) {
      // Ignore if extension context invalidated
    }
  }

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.enableAiRouter) {
        enableAiRouter = Boolean(changes.enableAiRouter.newValue);
      }
      if (changes.showDefaultActions) {
        showDefaultActions = changes.showDefaultActions.newValue !== false;
      }
      if (changes.installedPlugins && typeof globalThis.normalizePlugins === 'function') {
        installedPlugins = globalThis.normalizePlugins(changes.installedPlugins.newValue);
      }
      if (changes.customLibrary) {
        customLibrary = normalizeLibrary(changes.customLibrary.newValue);
        if (isVisible) {
          renderLibrarySection();
        }
      }
    });
  } catch (_) {
    // Ignore if storage API unavailable
  }

  loadSettings();

  // --- Layer 1: 0ms Local Semantic Rule Engine ---
  const CURRENCY_SYMBOL_RE = /(?:US\$|NT\$|HK\$|AU\$|CA\$|CN¥|JP¥|[$€£¥₩])\s?\d[\d,]*(?:\.\d+)?/i;
  const CURRENCY_NUM_ZH_RE = /\d[\d,]*(?:\.\d+)?\s*(?:美元|美金|日圓|日元|歐元|英鎊|人民幣|台幣|新台幣|韓元|澳幣|加幣)/;
  const CURRENCY_NUM_CODE_RE = /\d[\d,]*(?:\.\d+)?\s*(?:USD|EUR|GBP|JPY|CNY|RMB|AUD|CAD|TWD|KRW|SGD)\b/i;
  const CURRENCY_CODE_NUM_RE = /\b(?:USD|EUR|GBP|JPY|CNY|RMB|AUD|CAD|TWD|KRW|SGD)\s*\d[\d,]*(?:\.\d+)?/i;

  const TZ_OFFSET_RE = /\b(?:UTC|GMT)\s*[+-]\s*\d{1,2}(?::\d{2})?\b/i;
  const TZ_TIME_CODE_RE = /\b\d{1,2}(?::\d{2})?\s*(?:AM|PM)?\s*(?:EST|EDT|PST|PDT|CST|CDT|MST|MDT|GMT|UTC|JST|KST|SGT|CET|CEST|BST|IST|AEST)\b/i;
  const TZ_CODE_TIME_RE = /\b(?:EST|EDT|PST|PDT|CST|CDT|MST|MDT|JST|KST|SGT|CET|CEST|BST|IST|AEST)\s*\d{1,2}(?::\d{2})?\s*(?:AM|PM)?\b/i;

  const CODE_KEYWORD_RE = /(?:\bfunction\b|\bconst\s+|\blet\s+|\bvar\s+|\bdef\s+|\bclass\s+|\bimport\s+|\breturn\s+|\bawait\s+|=>|<\/[a-zA-Z]|\{\s*\})/;
  const CODE_BRACES_RE = /\{[^}]*[;=():][^}]*\}/;

  const CHINESE_CHAR_RE = /[\u4e00-\u9fff]/;
  const LETTER_CHAR_RE = /[a-zA-Z\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\uAC00-\uD7AF]/;

  function matchesPlugin(plugin, trimmed) {
    switch (plugin.matcherType) {
      case 'currency':
        return (
          CURRENCY_SYMBOL_RE.test(trimmed) ||
          CURRENCY_NUM_ZH_RE.test(trimmed) ||
          CURRENCY_NUM_CODE_RE.test(trimmed) ||
          CURRENCY_CODE_NUM_RE.test(trimmed)
        );
      case 'timezone':
        return (
          TZ_OFFSET_RE.test(trimmed) ||
          TZ_TIME_CODE_RE.test(trimmed) ||
          TZ_CODE_TIME_RE.test(trimmed)
        );
      case 'code':
        return CODE_KEYWORD_RE.test(trimmed) || CODE_BRACES_RE.test(trimmed);
      case 'foreign':
        return !CHINESE_CHAR_RE.test(trimmed) && trimmed.length > 8 && LETTER_CHAR_RE.test(trimmed);
      case 'regex':
        if (!plugin.pattern) return false;
        try {
          const re = new RegExp(plugin.pattern, plugin.flags || 'i');
          return re.test(trimmed);
        } catch (_) {
          return false;
        }
      default:
        return false;
    }
  }

  function getAlwaysActions() {
    const out = [];
    for (const plugin of installedPlugins) {
      if (!plugin || plugin.enabled === false || plugin.matcherType !== 'always') continue;
      if (!Array.isArray(plugin.actions)) continue;
      for (const act of plugin.actions) {
        if (act && act.label && (act.urlTemplate || act.prompt)) {
          out.push(act);
        }
      }
    }
    return out;
  }

  function detectLayer1Rules(text) {
    const trimmed = text.trim();
    if (!trimmed) return null;

    for (const plugin of installedPlugins) {
      if (!plugin || plugin.enabled === false || plugin.matcherType === 'always') continue;
      if (!Array.isArray(plugin.actions) || plugin.actions.length === 0) continue;
      if (matchesPlugin(plugin, trimmed)) {
        return {
          category: plugin.id,
          actions: plugin.actions,
        };
      }
    }

    return null;
  }

  // --- Safe Lightweight Markdown Renderer ---
  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatInlineMarkdown(escapedLine) {
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000TOK${idx}\u0000`;
    };

    // 1. Inline code first so URLs/bold inside code stay untouched
    let processed = escapedLine.replace(/`([^`\n]+)`/g, (_, code) =>
      stash(`<code class="sh-inline-code">${code}</code>`)
    );

    // 2. Markdown links [text](https://...)
    processed = processed.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_, label, href) =>
        stash(`<a class="sh-link" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`)
    );

    // 3. Bare http(s) URLs
    processed = processed.replace(
      /(https?:\/\/[^\s<>"'`\u0000]+?)(?=[.,;:!?)]*(?:\s|$|\u0000))/g,
      (url) =>
        stash(`<a class="sh-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)
    );

    // 4. Bold
    processed = processed.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');

    // Restore stashed tokens (allow bold wrapping a stashed link)
    processed = processed.replace(/\u0000TOK(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || '');
    return processed;
  }

  function renderSafeMarkdown(rawText) {
    if (!rawText) return '';
    const normalized = rawText.replace(/\r\n/g, '\n');
    const segments = [];
    const fenceRe = /```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g;
    let lastIdx = 0;
    let match;

    while ((match = fenceRe.exec(normalized)) !== null) {
      if (match.index > lastIdx) {
        segments.push({ type: 'text', content: normalized.slice(lastIdx, match.index) });
      }
      segments.push({ type: 'code', lang: match[1] || '', content: match[2].replace(/\n$/, '') });
      lastIdx = fenceRe.lastIndex;
    }

    if (lastIdx < normalized.length) {
      segments.push({ type: 'text', content: normalized.slice(lastIdx) });
    }

    let styledFirstLine = false;
    const htmlParts = segments.map((seg) => {
      if (seg.type === 'code') {
        const langBadge = seg.lang ? `<div class="sh-code-lang">${escapeHtml(seg.lang)}</div>` : '';
        return `<div class="sh-code-wrap">${langBadge}<pre class="sh-code-block"><code>${escapeHtml(seg.content)}</code></pre></div>`;
      }

      const lines = seg.content.split('\n');
      return lines
        .map((line) => {
          const escaped = escapeHtml(line);
          const formatted = formatInlineMarkdown(escaped);
          if (!styledFirstLine && line.trim().length > 0) {
            styledFirstLine = true;
            return `<div class="sh-first-line">${formatted}</div>`;
          }
          if (line.trim().length === 0) {
            return '<div class="sh-spacer"></div>';
          }
          return `<div class="sh-line">${formatted}</div>`;
        })
        .join('');
    });

    return htmlParts.join('');
  }

  // --- Smart Replacement Text Extraction ---
  function extractReplacementText(rawText) {
    if (!rawText) return '';
    const fenceMatch = rawText.match(/```(?:[a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/);
    if (fenceMatch && fenceMatch[1] !== undefined) {
      return fenceMatch[1].replace(/\r?\n$/, '');
    }

    const lines = rawText.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      return trimmed
        .replace(/^#+\s+/, '')
        .replace(/^>\s+/, '')
        .replace(/\*\*/g, '')
        .replace(/__/g, '')
        .replace(/`/g, '')
        .trim();
    }

    return rawText.trim();
  }

  // --- Clipboard Helper ---
  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      // Fallback below
    }

    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  // --- Shadow DOM Host & Styles ---
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;';
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = `
    :host {
      all: initial;
      color-scheme: dark;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    .sh-panel {
      --unslop-color-background: #08090a;
      --unslop-color-surface: #0f1011;
      --unslop-color-surface-elevated: #161719;
      --unslop-color-text: #f7f8f8;
      --unslop-color-text-muted: #9297a1;
      --unslop-color-border: rgba(255, 255, 255, 0.09);
      --unslop-color-border-strong: rgba(255, 255, 255, 0.16);
      --unslop-color-accent: #5e6ad2;
      --unslop-color-accent-hover: #6c77de;
      --unslop-color-accent-text: #ffffff;
      --unslop-color-interactive: #1c1e22;
      --unslop-color-interactive-hover: #25282e;
      --unslop-color-success: #4cb782;
      --unslop-color-warning: #d7a642;
      --unslop-color-danger: #eb5757;
      --unslop-color-info: #70a5eb;
      --unslop-color-focus: #5e6ad2;
      --unslop-font-sans: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif;
      --unslop-font-mono: "Berkeley Mono", SFMono-Regular, Consolas, monospace;
      --unslop-radius-sm: 4px;
      --unslop-radius-md: 6px;
      --unslop-radius-lg: 8px;
      --unslop-radius-full: 9999px;
      --unslop-shadow-lg: 0 0 0 1px rgba(255, 255, 255, 0.06), 0 16px 48px rgba(0, 0, 0, 0.42);
      --unslop-duration: 140ms;
      --unslop-easing: cubic-bezier(0.25, 0.46, 0.45, 0.94);

      position: fixed;
      top: 0;
      left: 0;
      width: 384px;
      max-width: calc(100vw - 24px);
      background: var(--unslop-color-surface);
      color: var(--unslop-color-text);
      border: 1px solid var(--unslop-color-border);
      border-radius: var(--unslop-radius-lg);
      box-shadow: var(--unslop-shadow-lg);
      pointer-events: auto;
      display: none;
      flex-direction: column;
      overflow: hidden;
      opacity: 0;
      transform: translateY(4px);
      transition: opacity var(--unslop-duration) var(--unslop-easing), transform var(--unslop-duration) var(--unslop-easing);
      font-family: var(--unslop-font-sans);
      font-size: 13px;
      line-height: 1.5;
      letter-spacing: -0.011em;
      -webkit-font-smoothing: antialiased;
    }

    .sh-panel.sh-visible {
      display: flex;
      opacity: 1;
      transform: translateY(0);
    }

    .sh-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--unslop-color-border);
      background: var(--unslop-color-surface);
      user-select: none;
    }

    .sh-panel.sh-pinned .sh-header {
      cursor: grab;
      background: var(--unslop-color-surface-elevated);
    }

    .sh-panel.sh-pinned.sh-dragging .sh-header {
      cursor: grabbing;
    }

    .sh-brand {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 500;
      color: var(--unslop-color-text-muted);
      min-width: 0;
    }

    .sh-brand-dot {
      width: 6px;
      height: 6px;
      border-radius: var(--unslop-radius-full);
      background: var(--unslop-color-accent);
      flex-shrink: 0;
    }

    .sh-brand-title {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .sh-header-controls {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    .sh-icon-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: var(--unslop-color-text-muted);
      width: 24px;
      height: 24px;
      border-radius: var(--unslop-radius-sm);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      font-size: 14px;
      line-height: 1;
      padding: 0;
      transition: background-color var(--unslop-duration) var(--unslop-easing), color var(--unslop-duration) var(--unslop-easing);
    }

    .sh-icon-btn:hover {
      background: var(--unslop-color-interactive);
      color: var(--unslop-color-text);
    }

    .sh-icon-btn:focus-visible {
      outline: 2px solid var(--unslop-color-focus);
      outline-offset: 2px;
    }

    .sh-body {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .sh-section-label {
      font-size: 11px;
      font-weight: 500;
      color: var(--unslop-color-text-muted);
      margin-bottom: 8px;
      letter-spacing: 0.01em;
    }

    .sh-actions-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .sh-pill {
      appearance: none;
      border: 1px solid var(--unslop-color-border);
      background: var(--unslop-color-interactive);
      color: var(--unslop-color-text);
      border-radius: var(--unslop-radius-md);
      height: 28px;
      padding: 0 10px;
      font-size: 12px;
      font-weight: 500;
      font-family: inherit;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      transition: background-color var(--unslop-duration) var(--unslop-easing), border-color var(--unslop-duration) var(--unslop-easing);
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .sh-pill:hover:not(:disabled) {
      background: var(--unslop-color-interactive-hover);
      border-color: var(--unslop-color-border-strong);
    }

    .sh-pill:focus-visible {
      outline: 2px solid var(--unslop-color-focus);
      outline-offset: 2px;
    }

    .sh-pill.sh-pill-active {
      background: var(--unslop-color-accent);
      border-color: var(--unslop-color-accent);
      color: var(--unslop-color-accent-text);
    }

    .sh-pill:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .sh-skeleton {
      height: 28px;
      width: 112px;
      border-radius: var(--unslop-radius-md);
      background: var(--unslop-color-interactive);
      border: 1px solid var(--unslop-color-border);
      animation: sh-pulse 1.2s ease-in-out infinite;
    }

    @keyframes sh-pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.45; }
    }

    .sh-library-section {
      display: none;
      padding-top: 10px;
      border-top: 1px solid var(--unslop-color-border);
    }

    .sh-library-section.sh-has-items {
      display: block;
    }

    .sh-input-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .sh-input {
      flex: 1;
      min-width: 0;
      height: 32px;
      padding: 0 10px;
      border-radius: var(--unslop-radius-md);
      border: 1px solid var(--unslop-color-border);
      background: var(--unslop-color-background);
      color: var(--unslop-color-text);
      font-family: inherit;
      font-size: 13px;
      outline: none;
      transition: border-color var(--unslop-duration) var(--unslop-easing);
    }

    .sh-input::placeholder {
      color: var(--unslop-color-text-muted);
    }

    .sh-input:focus {
      border-color: var(--unslop-color-focus);
    }

    .sh-input:focus-visible {
      outline: 2px solid var(--unslop-color-focus);
      outline-offset: 1px;
    }

    .sh-primary-btn {
      appearance: none;
      border: 1px solid var(--unslop-color-accent);
      background: var(--unslop-color-accent);
      color: var(--unslop-color-accent-text);
      height: 32px;
      padding: 0 12px;
      border-radius: var(--unslop-radius-md);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color var(--unslop-duration) var(--unslop-easing), opacity var(--unslop-duration) var(--unslop-easing);
    }

    .sh-primary-btn:hover:not(:disabled) {
      background: var(--unslop-color-accent-hover);
    }

    .sh-primary-btn:focus-visible {
      outline: 2px solid var(--unslop-color-focus);
      outline-offset: 2px;
    }

    .sh-primary-btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    /* Result Area */
    .sh-result-wrap {
      max-height: 0;
      opacity: 0;
      overflow: hidden;
      transition: max-height var(--unslop-duration) var(--unslop-easing), opacity var(--unslop-duration) var(--unslop-easing);
    }

    .sh-result-wrap.sh-open {
      max-height: 460px;
      opacity: 1;
    }

    .sh-result-card {
      border-top: 1px solid var(--unslop-color-border);
      padding-top: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .sh-result-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--unslop-color-text-muted);
      font-variant-numeric: tabular-nums;
    }

    .sh-result-status {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .sh-spinner {
      width: 12px;
      height: 12px;
      border: 1.5px solid var(--unslop-color-border-strong);
      border-top-color: var(--unslop-color-accent);
      border-radius: var(--unslop-radius-full);
      animation: sh-spin 0.7s linear infinite;
      flex-shrink: 0;
      display: none;
    }

    .sh-spinner.sh-active {
      display: inline-block;
    }

    @keyframes sh-spin {
      to { transform: rotate(360deg); }
    }

    .sh-save-lib-btn {
      appearance: none;
      border: 1px solid var(--unslop-color-border);
      background: var(--unslop-color-interactive);
      color: var(--unslop-color-text);
      border-radius: var(--unslop-radius-md);
      height: 24px;
      padding: 0 8px;
      font-size: 11px;
      font-weight: 500;
      font-family: inherit;
      cursor: pointer;
      flex-shrink: 0;
      display: none;
      transition: background-color var(--unslop-duration) var(--unslop-easing), border-color var(--unslop-duration) var(--unslop-easing);
    }

    .sh-save-lib-btn.sh-show {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }

    .sh-save-lib-btn:hover:not(:disabled) {
      background: var(--unslop-color-interactive-hover);
      border-color: var(--unslop-color-border-strong);
    }

    .sh-save-lib-btn:focus-visible {
      outline: 2px solid var(--unslop-color-focus);
      outline-offset: 2px;
    }

    .sh-save-lib-btn:disabled {
      color: var(--unslop-color-success);
      border-color: var(--unslop-color-border);
      background: var(--unslop-color-surface-elevated);
      cursor: default;
    }

    .sh-result-body {
      max-height: 296px;
      overflow-y: auto;
      padding: 12px;
      border-radius: var(--unslop-radius-md);
      background: var(--unslop-color-surface-elevated);
      border: 1px solid var(--unslop-color-border);
      font-size: 13px;
      line-height: 1.55;
      word-break: break-word;
      font-variant-numeric: tabular-nums;
      scrollbar-width: thin;
      scrollbar-color: var(--unslop-color-border-strong) transparent;
    }

    .sh-result-body::-webkit-scrollbar {
      width: 6px;
    }

    .sh-result-body::-webkit-scrollbar-thumb {
      background: var(--unslop-color-border-strong);
      border-radius: var(--unslop-radius-full);
    }

    .sh-first-line {
      font-size: 14px;
      font-weight: 600;
      line-height: 1.45;
      color: var(--unslop-color-text);
      margin-bottom: 6px;
    }

    .sh-line {
      color: var(--unslop-color-text);
    }

    .sh-spacer {
      height: 8px;
    }

    .sh-link {
      color: var(--unslop-color-info);
      text-decoration: underline;
      text-underline-offset: 2px;
      word-break: break-all;
    }

    .sh-link:hover {
      color: var(--unslop-color-text);
    }

    .sh-inline-code {
      font-family: var(--unslop-font-mono);
      font-size: 12px;
      padding: 1px 4px;
      border-radius: var(--unslop-radius-sm);
      background: var(--unslop-color-background);
      border: 1px solid var(--unslop-color-border);
    }

    .sh-code-wrap {
      margin: 8px 0;
      border-radius: var(--unslop-radius-md);
      overflow: hidden;
      border: 1px solid var(--unslop-color-border);
      background: var(--unslop-color-background);
    }

    .sh-code-lang {
      font-size: 11px;
      color: var(--unslop-color-text-muted);
      padding: 4px 10px;
      border-bottom: 1px solid var(--unslop-color-border);
      font-family: var(--unslop-font-mono);
    }

    .sh-code-block {
      margin: 0;
      padding: 8px 10px;
      overflow-x: auto;
      font-family: var(--unslop-font-mono);
      font-size: 12px;
      line-height: 1.5;
      white-space: pre;
    }

    .sh-error-box {
      padding: 10px 12px;
      border-radius: var(--unslop-radius-md);
      background: var(--unslop-color-background);
      border: 1px solid var(--unslop-color-danger);
      color: var(--unslop-color-danger);
      font-size: 12.5px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .sh-setup-btn {
      align-self: flex-start;
      appearance: none;
      border: 1px solid var(--unslop-color-border-strong);
      background: var(--unslop-color-interactive);
      color: var(--unslop-color-text);
      border-radius: var(--unslop-radius-md);
      height: 28px;
      padding: 0 10px;
      font-size: 12px;
      font-weight: 500;
      font-family: inherit;
      cursor: pointer;
      transition: background-color var(--unslop-duration) var(--unslop-easing), border-color var(--unslop-duration) var(--unslop-easing);
    }

    .sh-setup-btn:hover {
      background: var(--unslop-color-interactive-hover);
      border-color: var(--unslop-color-accent);
    }

    .sh-setup-btn:focus-visible {
      outline: 2px solid var(--unslop-color-focus);
      outline-offset: 2px;
    }

    .sh-toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }

    .sh-tool-btn {
      appearance: none;
      border: 1px solid var(--unslop-color-border);
      background: var(--unslop-color-interactive);
      color: var(--unslop-color-text);
      border-radius: var(--unslop-radius-md);
      height: 28px;
      padding: 0 10px;
      font-size: 12px;
      font-weight: 500;
      font-family: inherit;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      transition: background-color var(--unslop-duration) var(--unslop-easing), border-color var(--unslop-duration) var(--unslop-easing);
    }

    .sh-tool-btn:hover:not(:disabled) {
      background: var(--unslop-color-interactive-hover);
      border-color: var(--unslop-color-border-strong);
    }

    .sh-tool-btn:focus-visible {
      outline: 2px solid var(--unslop-color-focus);
      outline-offset: 2px;
    }

    .sh-tool-btn.sh-active {
      background: var(--unslop-color-accent);
      border-color: var(--unslop-color-accent);
      color: var(--unslop-color-accent-text);
    }

    .sh-tool-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .sh-hidden {
      display: none !important;
    }

    .sh-followup-row {
      display: none;
      align-items: center;
      gap: 8px;
      padding-top: 4px;
    }

    .sh-followup-row.sh-open {
      display: flex;
    }

    .sh-tool-status-pill {
      display: none;
      align-items: center;
      gap: 8px;
      align-self: flex-start;
      max-width: 100%;
      padding: 4px 10px;
      border-radius: var(--unslop-radius-full);
      border: 1px solid var(--unslop-color-border);
      background: var(--unslop-color-surface-elevated);
      color: var(--unslop-color-info);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.35;
    }

    .sh-tool-status-pill.sh-show {
      display: inline-flex;
    }

    .sh-tool-status-dot {
      width: 6px;
      height: 6px;
      border-radius: var(--unslop-radius-full);
      background: var(--unslop-color-info);
      flex-shrink: 0;
    }

    @media (prefers-reduced-motion: reduce) {
      .sh-panel,
      .sh-icon-btn,
      .sh-pill,
      .sh-input,
      .sh-primary-btn,
      .sh-result-wrap,
      .sh-save-lib-btn,
      .sh-setup-btn,
      .sh-tool-btn {
        transition: none;
      }

      .sh-skeleton,
      .sh-spinner {
        animation: none;
      }
    }
  `;

  shadow.appendChild(styleEl);

  // --- Build Panel DOM ---
  const panel = document.createElement('div');
  panel.className = 'sh-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Semantic Highlight AI');
  panel.innerHTML = `
    <div class="sh-header" data-sh-drag-handle>
      <div class="sh-brand">
        <span class="sh-brand-dot"></span>
        <span class="sh-brand-title">Semantic Highlight AI</span>
      </div>
      <div class="sh-header-controls">
        <button type="button" class="sh-icon-btn" data-sh-close title="關閉 (Esc)" aria-label="關閉">✕</button>
      </div>
    </div>
    <div class="sh-body">
      <div class="sh-actions-row" data-sh-actions></div>
      <div class="sh-library-section" data-sh-library-section>
        <div class="sh-section-label">我的選擇庫</div>
        <div class="sh-actions-row" data-sh-library-list></div>
      </div>
      <div class="sh-input-row">
        <input type="text" class="sh-input" data-sh-custom-input placeholder="輸入自定義指令..." autocomplete="off" />
        <button type="button" class="sh-primary-btn" data-sh-custom-run>執行</button>
      </div>
      <div class="sh-result-wrap" data-sh-result-wrap>
        <div class="sh-result-card">
          <div class="sh-result-meta">
            <span class="sh-result-status">
              <span class="sh-spinner" data-sh-spinner></span>
              <span data-sh-status-text>準備中...</span>
            </span>
            <button type="button" class="sh-save-lib-btn" data-sh-save-lib>存入選擇庫</button>
          </div>
          <div class="sh-tool-status-pill" data-sh-tool-status role="status" aria-live="polite">
            <span class="sh-tool-status-dot"></span>
            <span data-sh-tool-status-text></span>
          </div>
          <div class="sh-result-body" data-sh-result-body></div>
          <div class="sh-toolbar">
            <button type="button" class="sh-tool-btn" data-sh-copy>複製</button>
            <button type="button" class="sh-tool-btn sh-hidden" data-sh-replace>替換選取文字</button>
            <button type="button" class="sh-tool-btn" data-sh-followup-toggle>追問</button>
            <button type="button" class="sh-tool-btn" data-sh-pin>釘選</button>
          </div>
          <div class="sh-followup-row" data-sh-followup-row>
            <input type="text" class="sh-input" data-sh-followup-input placeholder="針對以上結果繼續追問..." autocomplete="off" />
            <button type="button" class="sh-primary-btn" data-sh-followup-send>送出</button>
          </div>
        </div>
      </div>
    </div>
  `;

  shadow.appendChild(panel);

  // --- Query Shadow Elements ---
  const headerEl = panel.querySelector('[data-sh-drag-handle]');
  const closeBtn = panel.querySelector('[data-sh-close]');
  const actionsContainer = panel.querySelector('[data-sh-actions]');
  const librarySection = panel.querySelector('[data-sh-library-section]');
  const libraryList = panel.querySelector('[data-sh-library-list]');
  const customInput = panel.querySelector('[data-sh-custom-input]');
  const customRunBtn = panel.querySelector('[data-sh-custom-run]');
  const resultWrap = panel.querySelector('[data-sh-result-wrap]');
  const spinnerEl = panel.querySelector('[data-sh-spinner]');
  const statusTextEl = panel.querySelector('[data-sh-status-text]');
  const saveLibBtn = panel.querySelector('[data-sh-save-lib]');
  const toolStatusEl = panel.querySelector('[data-sh-tool-status]');
  const toolStatusTextEl = panel.querySelector('[data-sh-tool-status-text]');
  const resultBody = panel.querySelector('[data-sh-result-body]');
  const copyBtn = panel.querySelector('[data-sh-copy]');
  const replaceBtn = panel.querySelector('[data-sh-replace]');
  const followUpToggleBtn = panel.querySelector('[data-sh-followup-toggle]');
  const pinBtn = panel.querySelector('[data-sh-pin]');
  const followUpRow = panel.querySelector('[data-sh-followup-row]');
  const followUpInput = panel.querySelector('[data-sh-followup-input]');
  const followUpSendBtn = panel.querySelector('[data-sh-followup-send]');

  // --- Event Isolation inside Shadow Container ---
  ['mousedown', 'mouseup', 'keydown', 'keyup', 'click'].forEach((evtName) => {
    panel.addEventListener(evtName, (e) => {
      e.stopPropagation();
    });
  });

  // Escape inside panel (since keydown stops propagation above)
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      hidePanel();
    }
  });

  // --- Positioning & Viewport Clamping ---
  function applyPosition(left, top) {
    const width = panel.offsetWidth || 376;
    const height = panel.offsetHeight || 140;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);

    const clampedLeft = Math.min(Math.max(VIEWPORT_MARGIN, Math.round(left)), maxLeft);
    const clampedTop = Math.min(Math.max(VIEWPORT_MARGIN, Math.round(top)), maxTop);

    panelPos = { left: clampedLeft, top: clampedTop };
    panel.style.left = `${clampedLeft}px`;
    panel.style.top = `${clampedTop}px`;
  }

  function positionNearRect(rect) {
    const width = panel.offsetWidth || 376;
    const height = panel.offsetHeight || 160;
    const centerX = (rect.left + rect.right) / 2;
    const desiredLeft = centerX - width / 2;

    let desiredTop = rect.bottom + 10;
    if (desiredTop + height + VIEWPORT_MARGIN > window.innerHeight) {
      const aboveTop = rect.top - height - 10;
      if (aboveTop >= VIEWPORT_MARGIN) {
        desiredTop = aboveTop;
      }
    }

    applyPosition(desiredLeft, desiredTop);
  }

  function clampCurrentPosition() {
    if (!isVisible) return;
    requestAnimationFrame(() => {
      if (!isVisible) return;
      applyPosition(panelPos.left, panelPos.top);
    });
  }

  // --- Draggable Header when Pinned ---
  headerEl.addEventListener('mousedown', (e) => {
    if (!isPinned) return;
    if (e.target && e.target.closest('[data-sh-close]')) return;
    isDragging = true;
    panel.classList.add('sh-dragging');
    dragOffset = {
      x: e.clientX - panelPos.left,
      y: e.clientY - panelPos.top
    };
    e.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    applyPosition(e.clientX - dragOffset.x, e.clientY - dragOffset.y);
  });

  window.addEventListener('mouseup', () => {
    if (!isDragging) return;
    isDragging = false;
    panel.classList.remove('sh-dragging');
  });

  window.addEventListener('resize', clampCurrentPosition);

  // --- Port & Stream Cleanup ---
  function showToolStatus(text) {
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (!trimmed) return;
    toolStatusTextEl.textContent = trimmed;
    toolStatusEl.classList.add('sh-show');
    clampCurrentPosition();
  }

  function clearToolStatus() {
    toolStatusEl.classList.remove('sh-show');
    toolStatusTextEl.textContent = '';
  }

  function disconnectActivePort() {
    if (activePort) {
      try {
        activePort.disconnect();
      } catch (_) {
        // Ignore already disconnected port
      }
      activePort = null;
    }
    isStreaming = false;
    spinnerEl.classList.remove('sh-active');
    clearToolStatus();
  }

  function hidePanel() {
    disconnectActivePort();
    selectionRequestId += 1;
    isVisible = false;
    isPinned = false;
    isDragging = false;
    panel.classList.remove('sh-visible', 'sh-pinned', 'sh-dragging');
    updatePinButtonUI();
    resultWrap.classList.remove('sh-open');
    followUpRow.classList.remove('sh-open');
    customInput.value = '';
    followUpInput.value = '';
  }

  function updatePinButtonUI() {
    if (isPinned) {
      pinBtn.classList.add('sh-active');
      pinBtn.textContent = '已釘選';
      panel.classList.add('sh-pinned');
    } else {
      pinBtn.classList.remove('sh-active');
      pinBtn.textContent = '釘選';
      panel.classList.remove('sh-pinned');
    }
  }

  // --- Rendering Action Pills & Library ---
  function createActionPill(act) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sh-pill';
    btn.textContent = act.label;
    btn.title = act.urlTemplate
      ? `直接開啟：${act.urlTemplate}`
      : act.prompt || act.label;
    btn.addEventListener('click', () => {
      if (act.urlTemplate) {
        const targetUrl = act.urlTemplate.replace(
          /\{\{text\}\}/g,
          encodeURIComponent(currentSelectedText.trim())
        );
        try {
          chrome.runtime.sendMessage({ type: 'OPEN_URL_DIRECT', url: targetUrl });
        } catch (_) {
          window.open(targetUrl, '_blank', 'noopener,noreferrer');
        }
        if (!isPinned) {
          hidePanel();
        }
        return;
      }
      executePrompt({
        instruction: act.prompt,
        displayLabel: act.label,
        isAdHoc: false,
        isFollowUp: false
      });
    });
    return btn;
  }

  function renderActionButtons(actions) {
    actionsContainer.innerHTML = '';
    const alwaysActions = getAlwaysActions();
    const seenLabels = new Set();
    const combined = [...actions, ...alwaysActions].filter((act) => {
      if (!act || !act.label) return false;
      const key = act.label.trim();
      if (seenLabels.has(key)) return false;
      seenLabels.add(key);
      return true;
    });

    combined.forEach((act) => {
      actionsContainer.appendChild(createActionPill(act));
    });
    actionsContainer.style.display = combined.length > 0 ? '' : 'none';
    clampCurrentPosition();
  }

  function renderLoadingSkeletons() {
    actionsContainer.style.display = '';
    actionsContainer.innerHTML = `
      <span class="sh-skeleton" aria-label="AI 路由分析中"></span>
      <span class="sh-skeleton" aria-hidden="true"></span>
    `;
    const alwaysActions = getAlwaysActions();
    alwaysActions.forEach((act) => {
      actionsContainer.appendChild(createActionPill(act));
    });
  }

  function renderLibrarySection() {
    libraryList.innerHTML = '';
    if (!customLibrary.length) {
      librarySection.classList.remove('sh-has-items');
      return;
    }
    librarySection.classList.add('sh-has-items');
    customLibrary.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sh-pill';
      btn.textContent = item.label;
      btn.title = item.prompt;
      btn.addEventListener('click', () => {
        executePrompt({
          instruction: item.prompt,
          displayLabel: item.label,
          isAdHoc: false,
          isFollowUp: false
        });
      });
      libraryList.appendChild(btn);
    });
    clampCurrentPosition();
  }

  function isInstructionInLibrary(instruction) {
    const trimmed = instruction.trim();
    return customLibrary.some(
      (item) => item.prompt.trim() === trimmed || item.label.trim() === trimmed
    );
  }

  function updateReplaceButtonVisibility() {
    if (editableContext) {
      replaceBtn.classList.remove('sh-hidden');
      replaceBtn.disabled = !currentRawText || isStreaming;
    } else {
      replaceBtn.classList.add('sh-hidden');
    }
  }

  // --- Execute Prompt via Streaming Port ---
  function executePrompt({ instruction, displayLabel, isAdHoc, isFollowUp }) {
    const trimmedInstruction = (instruction || '').trim();
    if (!trimmedInstruction || !currentSelectedText) return;

    disconnectActivePort();

    currentInstruction = trimmedInstruction;
    isCurrentAdHoc = Boolean(isAdHoc);
    currentRawText = '';
    userScrolledResult = false;
    isStreaming = true;

    resultWrap.classList.add('sh-open');
    spinnerEl.classList.add('sh-active');
    statusTextEl.textContent = isFollowUp
      ? `追問：${trimmedInstruction.slice(0, 20)}`
      : `${displayLabel || trimmedInstruction.slice(0, 20)}...`;
    resultBody.innerHTML = '';

    // Show save-to-library button only for newly typed ad-hoc instructions not already saved
    if (isCurrentAdHoc && !isInstructionInLibrary(trimmedInstruction)) {
      saveLibBtn.textContent = '存入選擇庫';
      saveLibBtn.disabled = false;
      saveLibBtn.classList.add('sh-show');
    } else {
      saveLibBtn.classList.remove('sh-show');
    }

    copyBtn.disabled = true;
    updateReplaceButtonVisibility();
    clampCurrentPosition();

    // Build history for follow-ups vs fresh execution
    let payloadHistory = [];
    if (isFollowUp && conversationHistory.length > 0) {
      conversationHistory.push({ role: 'user', content: trimmedInstruction });
      payloadHistory = conversationHistory.slice();
    } else {
      const initialUserContent = `指令：${trimmedInstruction}\n\n選取文字：\n"""\n${currentSelectedText}\n"""`;
      conversationHistory = [{ role: 'user', content: initialUserContent }];
      payloadHistory = [];
    }

    let port;
    try {
      port = chrome.runtime.connect({ name: 'semantic-ai-stream' });
    } catch (err) {
      handleStreamError('擴充套件連線失敗，請重新整理頁面後再試。', false);
      return;
    }

    activePort = port;

    port.onMessage.addListener((msg) => {
      if (activePort !== port || !msg) return;

      if (msg.type === 'STATUS') {
        showToolStatus(msg.text);
      } else if (msg.type === 'CHUNK') {
        clearToolStatus();
        currentRawText += msg.content || '';
        resultBody.innerHTML = renderSafeMarkdown(currentRawText);
        if (!userScrolledResult) {
          resultBody.scrollTop = resultBody.scrollHeight;
        }
        clampCurrentPosition();
      } else if (msg.type === 'DONE') {
        clearToolStatus();
        currentRawText = typeof msg.fullText === 'string' && msg.fullText ? msg.fullText : currentRawText;
        resultBody.innerHTML = renderSafeMarkdown(currentRawText);
        isStreaming = false;
        spinnerEl.classList.remove('sh-active');
        statusTextEl.textContent = isFollowUp ? '追問完成' : (displayLabel || '完成');
        conversationHistory.push({ role: 'assistant', content: currentRawText });
        copyBtn.disabled = !currentRawText;
        updateReplaceButtonVisibility();
        disconnectActivePort();
        clampCurrentPosition();
      } else if (msg.type === 'ERROR') {
        clearToolStatus();
        // Roll back unanswered user turn on error
        if (conversationHistory.length > 0 && conversationHistory[conversationHistory.length - 1].role === 'user') {
          conversationHistory.pop();
        }
        handleStreamError(msg.error || '請求失敗，請檢查 API 設定。', Boolean(msg.needSetup));
        disconnectActivePort();
      }
    });

    port.onDisconnect.addListener(() => {
      if (activePort === port && isStreaming) {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) {
          handleStreamError(`連線中斷：${lastErr.message}`, false);
        }
        activePort = null;
        isStreaming = false;
        spinnerEl.classList.remove('sh-active');
        updateReplaceButtonVisibility();
      }
    });

    try {
      port.postMessage({
        type: 'EXECUTE_PROMPT',
        payload: {
          selectedText: currentSelectedText,
          instruction: trimmedInstruction,
          systemPromptOverride: '',
          history: payloadHistory
        }
      });
    } catch (err) {
      handleStreamError('傳送指令失敗，請重新整理頁面後再試。', false);
      disconnectActivePort();
    }
  }

  function handleStreamError(message, needSetup) {
    isStreaming = false;
    spinnerEl.classList.remove('sh-active');
    statusTextEl.textContent = '發生錯誤';
    copyBtn.disabled = true;
    updateReplaceButtonVisibility();

    const errorBox = document.createElement('div');
    errorBox.className = 'sh-error-box';

    const msgSpan = document.createElement('div');
    msgSpan.textContent = message;
    errorBox.appendChild(msgSpan);

    if (needSetup) {
      const setupBtn = document.createElement('button');
      setupBtn.type = 'button';
      setupBtn.className = 'sh-setup-btn';
      setupBtn.textContent = '前往設定';
      setupBtn.addEventListener('click', () => {
        try {
          chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' });
        } catch (_) {
          // Ignore
        }
      });
      errorBox.appendChild(setupBtn);
    }

    resultBody.innerHTML = '';
    resultBody.appendChild(errorBox);
    clampCurrentPosition();
  }

  resultBody.addEventListener('scroll', () => {
    const distanceFromBottom = resultBody.scrollHeight - resultBody.scrollTop - resultBody.clientHeight;
    userScrolledResult = distanceFromBottom > 24;
  });

  // --- UI Button Event Listeners ---
  closeBtn.addEventListener('click', hidePanel);

  function submitCustomInstruction() {
    const val = customInput.value.trim();
    if (!val) return;
    customInput.value = '';
    executePrompt({
      instruction: val,
      displayLabel: val.slice(0, 18),
      isAdHoc: true,
      isFollowUp: false
    });
  }

  customRunBtn.addEventListener('click', submitCustomInstruction);
  customInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      submitCustomInstruction();
    }
  });

  saveLibBtn.addEventListener('click', () => {
    const trimmed = currentInstruction.trim();
    if (!trimmed) return;
    const newItem = {
      id: `lib-${Date.now()}`,
      label: trimmed.slice(0, 24),
      prompt: trimmed
    };

    try {
      chrome.storage.local.get(['customLibrary'], (data) => {
        const existing = normalizeLibrary(data && data.customLibrary);
        const alreadyExists = existing.some(
          (item) => item.prompt === newItem.prompt || item.label === newItem.label
        );
        const updated = alreadyExists ? existing : [...existing, newItem];
        chrome.storage.local.set({ customLibrary: updated }, () => {
          customLibrary = updated;
          saveLibBtn.textContent = '已存入';
          saveLibBtn.disabled = true;
          renderLibrarySection();
        });
      });
    } catch (_) {
      // Ignore if context invalidated
    }
  });

  copyBtn.addEventListener('click', async () => {
    if (!currentRawText) return;
    const ok = await copyToClipboard(currentRawText);
    if (ok) {
      copyBtn.textContent = '已複製';
      setTimeout(() => {
        copyBtn.textContent = '複製';
      }, 1600);
    }
  });

  replaceBtn.addEventListener('click', () => {
    if (!editableContext || !currentRawText) return;
    const replacement = extractReplacementText(currentRawText);
    if (!replacement) return;

    let replaced = false;
    try {
      if (editableContext.type === 'input') {
        const { el, start, end } = editableContext;
        if (el && el.isConnected) {
          el.focus();
          if (typeof el.setRangeText === 'function') {
            el.setRangeText(replacement, start, end, 'select');
          } else {
            const val = el.value;
            el.value = val.slice(0, start) + replacement + val.slice(end);
            el.setSelectionRange(start, start + replacement.length);
          }
          editableContext.end = start + replacement.length;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          replaced = true;
        }
      } else if (editableContext.type === 'contenteditable') {
        const { el, range } = editableContext;
        if (el && el.isConnected && range) {
          el.focus();
          range.deleteContents();
          const textNode = document.createTextNode(replacement);
          range.insertNode(textNode);
          range.selectNode(textNode);
          const sel = window.getSelection();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          replaced = true;
        }
      }
    } catch (_) {
      replaced = false;
    }

    if (replaced) {
      replaceBtn.textContent = '已替換';
      setTimeout(() => {
        replaceBtn.textContent = '替換選取文字';
      }, 1600);
    }
  });

  followUpToggleBtn.addEventListener('click', () => {
    const isOpen = followUpRow.classList.toggle('sh-open');
    followUpToggleBtn.classList.toggle('sh-active', isOpen);
    if (isOpen) {
      followUpInput.focus();
    }
    clampCurrentPosition();
  });

  function submitFollowUp() {
    const val = followUpInput.value.trim();
    if (!val) return;
    followUpInput.value = '';
    executePrompt({
      instruction: val,
      displayLabel: val.slice(0, 18),
      isAdHoc: false,
      isFollowUp: true
    });
  }

  followUpSendBtn.addEventListener('click', submitFollowUp);
  followUpInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      submitFollowUp();
    }
  });

  pinBtn.addEventListener('click', () => {
    isPinned = !isPinned;
    updatePinButtonUI();
  });

  // --- Selection Detection & Trigger ---
  function isSupportedTextInput(el) {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') {
      const type = (el.type || 'text').toLowerCase();
      return ['text', 'search', 'url', 'email', 'tel', ''].includes(type);
    }
    return false;
  }

  function findContentEditableAncestor(node) {
    let cur = node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    while (cur && cur !== document.documentElement) {
      if (cur.isContentEditable) {
        // Find outermost contenteditable root
        let root = cur;
        while (root.parentElement && root.parentElement.isContentEditable) {
          root = root.parentElement;
        }
        return root;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function captureSelection(mouseEvent) {
    const activeEl = document.activeElement;

    // 1. Check <input> / <textarea> selection
    if (isSupportedTextInput(activeEl)) {
      const start = activeEl.selectionStart;
      const end = activeEl.selectionEnd;
      if (typeof start === 'number' && typeof end === 'number' && start !== end) {
        const text = activeEl.value.slice(start, end);
        if (text.trim().length > 0) {
          const canEdit = !activeEl.readOnly && !activeEl.disabled;
          const elRect = activeEl.getBoundingClientRect();
          const rect = {
            left: mouseEvent.clientX,
            right: mouseEvent.clientX,
            top: Math.max(elRect.top, Math.min(mouseEvent.clientY - 12, elRect.bottom)),
            bottom: Math.max(elRect.top, Math.min(mouseEvent.clientY + 6, elRect.bottom))
          };
          return {
            text,
            rect,
            editable: canEdit ? { type: 'input', el: activeEl, start, end } : null
          };
        }
      }
    }

    // 2. Check standard DOM selection
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const text = sel.toString();
    if (!text.trim()) return null;

    const range = sel.getRangeAt(0);
    let rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      const clientRects = range.getClientRects();
      if (clientRects && clientRects.length > 0) {
        rect = clientRects[0];
      } else {
        rect = {
          left: mouseEvent.clientX,
          right: mouseEvent.clientX,
          top: mouseEvent.clientY,
          bottom: mouseEvent.clientY
        };
      }
    }

    const ceRoot = findContentEditableAncestor(sel.anchorNode || range.commonAncestorContainer);
    const editable = ceRoot
      ? { type: 'contenteditable', el: ceRoot, range: range.cloneRange() }
      : null;

    return { text, rect, editable };
  }

  function showPanelForSelection(captured) {
    disconnectActivePort();
    selectionRequestId += 1;
    const reqId = selectionRequestId;

    currentSelectedText = captured.text;
    editableContext = captured.editable;
    currentRawText = '';
    currentInstruction = '';
    conversationHistory = [];

    resultWrap.classList.remove('sh-open');
    followUpRow.classList.remove('sh-open');
    followUpToggleBtn.classList.remove('sh-active');
    saveLibBtn.classList.remove('sh-show');
    customInput.value = '';
    followUpInput.value = '';
    updateReplaceButtonVisibility();
    renderLibrarySection();

    // Show panel (keep pinned coordinates if already pinned & visible)
    const keepPinnedPos = isPinned && isVisible;
    isVisible = true;
    panel.classList.add('sh-visible');

    // Layer 1: 0ms local semantic rule engine
    const fallbackActions = showDefaultActions ? DEFAULT_ACTIONS : [];
    const layer1 = detectLayer1Rules(currentSelectedText);
    if (layer1) {
      renderActionButtons(layer1.actions);
    } else if (enableAiRouter) {
      renderLoadingSkeletons();
      try {
        chrome.runtime.sendMessage(
          {
            type: 'ROUTE_ACTIONS',
            payload: {
              selectedText: currentSelectedText,
              customLibrary
            }
          },
          (res) => {
            if (reqId !== selectionRequestId || !isVisible) return;
            if (!chrome.runtime.lastError && res && res.ok && Array.isArray(res.actions) && res.actions.length > 0) {
              renderActionButtons(res.actions.slice(0, 3));
            } else {
              renderActionButtons(fallbackActions);
            }
          }
        );
      } catch (_) {
        renderActionButtons(fallbackActions);
      }
    } else {
      renderActionButtons(fallbackActions);
    }

    if (keepPinnedPos) {
      applyPosition(panelPos.left, panelPos.top);
    } else {
      positionNearRect(captured.rect);
    }
  }

  // Document listeners
  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0) return;
    if (e.composedPath && e.composedPath().includes(host)) return;

    setTimeout(() => {
      const captured = captureSelection(e);
      if (captured) {
        showPanelForSelection(captured);
      }
    }, 10);
  });

  document.addEventListener('mousedown', (e) => {
    if (!isVisible) return;
    if (e.composedPath && e.composedPath().includes(host)) return;
    if (!isPinned) {
      hidePanel();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!isVisible) return;
    if (e.key === 'Escape') {
      hidePanel();
    }
  });
})();
