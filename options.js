(() => {
  'use strict';

  const STORAGE_KEYS = [
    'apiBaseUrl',
    'apiKey',
    'mainModel',
    'enableAiRouter',
    'routerModel',
    'showDefaultActions',
    'enableAgentTools',
    'installedPlugins',
    'customLibrary',
  ];

  const PRESETS = {
    openrouter: {
      apiBaseUrl: 'https://openrouter.ai/api/v1',
      apiKeyPlaceholder: 'sk-or-v1-...',
      mainModelPlaceholder: 'deepseek/deepseek-chat',
      routerModelPlaceholder: 'openai/gpt-4o-mini',
      label: 'OpenRouter',
    },
    ollama: {
      apiBaseUrl: 'http://localhost:11434/v1',
      apiKeyPlaceholder: '本地 Ollama 可留空',
      mainModelPlaceholder: 'qwen2.5:7b',
      routerModelPlaceholder: 'qwen2.5:3b',
      label: '本地 Ollama',
    },
  };

  const els = {
    settingsForm: document.getElementById('settingsForm'),
    apiBaseUrl: document.getElementById('apiBaseUrl'),
    apiKey: document.getElementById('apiKey'),
    toggleApiKey: document.getElementById('toggleApiKey'),
    mainModel: document.getElementById('mainModel'),
    enableAiRouter: document.getElementById('enableAiRouter'),
    routerModelField: document.getElementById('routerModelField'),
    routerModel: document.getElementById('routerModel'),
    showDefaultActions: document.getElementById('showDefaultActions'),
    enableAgentTools: document.getElementById('enableAgentTools'),
    presetOpenRouter: document.getElementById('presetOpenRouter'),
    presetOllama: document.getElementById('presetOllama'),
    saveSettingsBtn: document.getElementById('saveSettingsBtn'),
    testConnectionBtn: document.getElementById('testConnectionBtn'),
    connectionStatus: document.getElementById('connectionStatus'),
    libraryCount: document.getElementById('libraryCount'),
    exportLibraryBtn: document.getElementById('exportLibraryBtn'),
    importLibraryBtn: document.getElementById('importLibraryBtn'),
    importFileInput: document.getElementById('importFileInput'),
    addInstructionForm: document.getElementById('addInstructionForm'),
    newInstructionLabel: document.getElementById('newInstructionLabel'),
    newInstructionPrompt: document.getElementById('newInstructionPrompt'),
    libraryList: document.getElementById('libraryList'),
    pluginsCount: document.getElementById('pluginsCount'),
    restorePluginsBtn: document.getElementById('restorePluginsBtn'),
    pluginsList: document.getElementById('pluginsList'),
    addPluginForm: document.getElementById('addPluginForm'),
    newPluginName: document.getElementById('newPluginName'),
    newPluginMatcherType: document.getElementById('newPluginMatcherType'),
    newPluginActionType: document.getElementById('newPluginActionType'),
    newPluginPatternField: document.getElementById('newPluginPatternField'),
    newPluginPattern: document.getElementById('newPluginPattern'),
    newPluginActionLabel: document.getElementById('newPluginActionLabel'),
    newPluginUrlField: document.getElementById('newPluginUrlField'),
    newPluginUrlTemplate: document.getElementById('newPluginUrlTemplate'),
    newPluginPromptField: document.getElementById('newPluginPromptField'),
    newPluginActionPrompt: document.getElementById('newPluginActionPrompt'),
    toast: document.getElementById('toast'),
  };

  let currentLibrary = [];
  let currentPlugins = [];
  let toastTimer = null;

  function generateId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `inst-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function normalizeText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function normalizeBaseUrl(url) {
    return normalizeText(url).replace(/\/+$/, '');
  }

  function isLocalOllamaUrl(url) {
    return /^https?:\/\/(localhost|127\.0\.0\.1)(:11434)?(\/|$)/i.test(url);
  }

  function showToast(message, type = 'info') {
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    els.toast.textContent = message;
    els.toast.className = 'toast is-visible';
    if (type === 'success') {
      els.toast.classList.add('is-success');
    } else if (type === 'error') {
      els.toast.classList.add('is-error');
    }
    toastTimer = setTimeout(() => {
      els.toast.classList.remove('is-visible');
    }, 3200);
  }

  function setConnectionStatus(message, type = 'info') {
    if (!message) {
      els.connectionStatus.textContent = '';
      els.connectionStatus.className = 'status-box';
      return;
    }
    els.connectionStatus.textContent = message;
    els.connectionStatus.className = `status-box is-visible is-${type}`;
  }

  function updateRouterDimState() {
    const enabled = Boolean(els.enableAiRouter.checked);
    els.routerModelField.classList.toggle('is-dimmed', !enabled);
  }

  function sanitizeLibrary(raw) {
    if (!Array.isArray(raw)) {
      return [];
    }
    const seenIds = new Set();
    const cleaned = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const label = normalizeText(item.label);
      const prompt = normalizeText(item.prompt);
      if (!label || !prompt) {
        continue;
      }
      let id = normalizeText(item.id);
      if (!id || seenIds.has(id)) {
        id = generateId();
      }
      seenIds.add(id);
      cleaned.push({ id, label, prompt });
    }
    return cleaned;
  }

  function renderLibrary() {
    els.libraryCount.textContent = `${currentLibrary.length} 筆`;
    els.libraryList.textContent = '';

    if (currentLibrary.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'library-empty';
      empty.textContent = '目前尚無自訂指令。您可以在上方新增，或在網頁反白選取文字時直接收藏指令。';
      els.libraryList.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const item of currentLibrary) {
      const row = document.createElement('div');
      row.className = 'library-item';

      const body = document.createElement('div');
      body.className = 'library-item-body';

      const labelEl = document.createElement('div');
      labelEl.className = 'library-item-label';
      labelEl.textContent = item.label;

      const promptEl = document.createElement('div');
      promptEl.className = 'library-item-prompt';
      promptEl.textContent = item.prompt;

      body.appendChild(labelEl);
      body.appendChild(promptEl);

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn btn-danger-ghost';
      deleteBtn.textContent = '🗑️ 刪除';
      deleteBtn.dataset.id = item.id;
      deleteBtn.addEventListener('click', () => handleDeleteInstruction(item.id));

      row.appendChild(body);
      row.appendChild(deleteBtn);
      fragment.appendChild(row);
    }

    els.libraryList.appendChild(fragment);
  }

  function getMatcherBadgeText(plugin) {
    switch (plugin.matcherType) {
      case 'always':
        return '常駐：每次反白都顯示';
      case 'currency':
        return '內建規則：貨幣金額';
      case 'timezone':
        return '內建規則：時間／時區';
      case 'code':
        return '內建規則：程式碼';
      case 'foreign':
        return '內建規則：外文長句';
      default:
        return `Regex: /${plugin.pattern}/${plugin.flags || 'i'}`;
    }
  }

  function renderPlugins() {
    const enabledCount = currentPlugins.filter((p) => p.enabled !== false).length;
    els.pluginsCount.textContent = `${enabledCount} / ${currentPlugins.length} 已啟用`;
    els.pluginsList.textContent = '';

    if (currentPlugins.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'library-empty';
      empty.textContent = '目前未安裝任何語義外掛（僅保留基礎反白選取條）。可於下方新增自訂規則或點擊「還原預設外掛」。';
      els.pluginsList.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const plugin of currentPlugins) {
      const row = document.createElement('div');
      row.className = `plugin-item${plugin.enabled === false ? ' is-disabled' : ''}`;

      const body = document.createElement('div');
      body.className = 'library-item-body';

      const titleEl = document.createElement('div');
      titleEl.className = 'library-item-label';
      titleEl.textContent = plugin.name;

      const descEl = document.createElement('div');
      descEl.className = 'library-item-prompt';
      descEl.textContent =
        plugin.description ||
        `觸發後顯示按鈕：${plugin.actions.map((a) => a.label).join('、')}`;

      const metaEl = document.createElement('div');
      metaEl.className = 'plugin-meta';

      const matcherTag = document.createElement('span');
      matcherTag.className = 'plugin-tag';
      matcherTag.textContent = getMatcherBadgeText(plugin);
      metaEl.appendChild(matcherTag);

      if (Array.isArray(plugin.agentTools) && plugin.agentTools.includes('get_exchange_rates')) {
        const toolTag = document.createElement('span');
        toolTag.className = 'plugin-tag is-tool';
        toolTag.textContent = '⚡ 即時匯率工具';
        metaEl.appendChild(toolTag);
      }

      if (Array.isArray(plugin.agentTools) && plugin.agentTools.includes('open_url')) {
        const toolTag = document.createElement('span');
        toolTag.className = 'plugin-tag is-tool';
        toolTag.textContent = '⚡ 開啟分頁工具';
        metaEl.appendChild(toolTag);
      }

      if (Array.isArray(plugin.actions) && plugin.actions.some((a) => a.urlTemplate)) {
        const urlTag = document.createElement('span');
        urlTag.className = 'plugin-tag is-tool';
        urlTag.textContent = '⚡ 0ms 網址直開';
        metaEl.appendChild(urlTag);
      }

      for (const act of plugin.actions) {
        const actTag = document.createElement('span');
        actTag.className = 'plugin-tag';
        actTag.textContent = act.label;
        metaEl.appendChild(actTag);
      }

      body.appendChild(titleEl);
      body.appendChild(descEl);
      body.appendChild(metaEl);

      const controls = document.createElement('div');
      controls.className = 'plugin-controls';

      const switchLabel = document.createElement('label');
      switchLabel.className = 'switch';
      switchLabel.title = plugin.enabled === false ? '啟用此外掛' : '停用此外掛';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = plugin.enabled !== false;
      checkbox.setAttribute('aria-label', `切換外掛：${plugin.name}`);
      checkbox.addEventListener('change', () => handleTogglePlugin(plugin.id, checkbox.checked));

      const slider = document.createElement('span');
      slider.className = 'slider';

      switchLabel.appendChild(checkbox);
      switchLabel.appendChild(slider);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-danger-ghost';
      removeBtn.textContent = '🗑️ 移除';
      removeBtn.addEventListener('click', () => handleRemovePlugin(plugin.id));

      controls.appendChild(switchLabel);
      controls.appendChild(removeBtn);

      row.appendChild(body);
      row.appendChild(controls);
      fragment.appendChild(row);
    }

    els.pluginsList.appendChild(fragment);
  }

  async function savePlugins(nextPlugins) {
    const normalized =
      typeof globalThis.normalizePlugins === 'function'
        ? globalThis.normalizePlugins(nextPlugins)
        : nextPlugins;
    await chrome.storage.local.set({ installedPlugins: normalized });
    currentPlugins = normalized;
    renderPlugins();
  }

  async function handleTogglePlugin(id, enabled) {
    const next = currentPlugins.map((p) => (p.id === id ? { ...p, enabled: Boolean(enabled) } : p));
    try {
      await savePlugins(next);
      showToast(enabled ? '✅ 已啟用外掛' : '⏸️ 已停用外掛', 'info');
    } catch (err) {
      showToast(`更新外掛狀態失敗：${err.message || err}`, 'error');
    }
  }

  async function handleRemovePlugin(id) {
    const target = currentPlugins.find((p) => p.id === id);
    const next = currentPlugins.filter((p) => p.id !== id);
    try {
      await savePlugins(next);
      showToast(`🗑️ 已移除外掛「${target ? target.name : id}」`, 'info');
    } catch (err) {
      showToast(`移除外掛失敗：${err.message || err}`, 'error');
    }
  }

  async function handleRestoreDefaultPlugins() {
    if (typeof globalThis.cloneDefaultPlugins !== 'function') return;
    const defaults = globalThis.cloneDefaultPlugins();
    const existingIds = new Set(currentPlugins.map((p) => p.id));
    const customOnly = currentPlugins.filter((p) => !p.builtin);
    const merged = [
      ...defaults.map((def) => {
        const prev = currentPlugins.find((p) => p.id === def.id);
        return prev ? { ...def, enabled: true } : def;
      }),
      ...customOnly.filter((p) => !defaults.some((d) => d.id === p.id)),
    ];
    try {
      await savePlugins(merged);
      const restoredCount = defaults.filter((d) => !existingIds.has(d.id)).length;
      showToast(
        restoredCount > 0 ? `↺ 已還原 ${restoredCount} 個預設外掛` : '↺ 已重新啟用所有預設外掛',
        'success'
      );
    } catch (err) {
      showToast(`還原預設外掛失敗：${err.message || err}`, 'error');
    }
  }

  function updatePluginFormVisibility() {
    const isRegex = els.newPluginMatcherType.value === 'regex';
    els.newPluginPatternField.classList.toggle('is-dimmed', !isRegex);
    els.newPluginPattern.disabled = !isRegex;

    const isUrl = els.newPluginActionType.value === 'url';
    els.newPluginUrlField.hidden = !isUrl;
    els.newPluginPromptField.hidden = isUrl;
  }

  async function handleAddPlugin(event) {
    event.preventDefault();
    const name = normalizeText(els.newPluginName.value);
    const matcherType = els.newPluginMatcherType.value === 'regex' ? 'regex' : 'always';
    const actionType = els.newPluginActionType.value === 'prompt' ? 'prompt' : 'url';
    const pattern = normalizeText(els.newPluginPattern.value);
    const actionLabel = normalizeText(els.newPluginActionLabel.value);
    const urlTemplate = normalizeText(els.newPluginUrlTemplate.value);
    const actionPrompt = normalizeText(els.newPluginActionPrompt.value);

    if (!name || !actionLabel) {
      showToast('請填寫外掛名稱與按鈕標籤。', 'error');
      return;
    }

    if (matcherType === 'regex') {
      if (!pattern) {
        showToast('Regex 模式請填寫觸發正規表達式。', 'error');
        return;
      }
      try {
        new RegExp(pattern, 'i');
      } catch (err) {
        showToast(`正規表達式語法錯誤：${err.message || err}`, 'error');
        return;
      }
    }

    let actionObj = null;
    if (actionType === 'url') {
      if (!urlTemplate || !/^https?:\/\//i.test(urlTemplate)) {
        showToast('網址模板必須以 https:// 或 http:// 開頭（可用 {{text}} 代表反白文字）。', 'error');
        return;
      }
      actionObj = { label: actionLabel, urlTemplate };
    } else {
      if (!actionPrompt) {
        showToast('AI 指令模式請填寫執行指令（Prompt）。', 'error');
        return;
      }
      actionObj = { label: actionLabel, prompt: actionPrompt };
    }

    const newPlugin = {
      id: `plugin-custom-${Date.now()}`,
      name,
      description:
        actionType === 'url'
          ? `點擊直接開啟：${urlTemplate}`
          : `自訂 AI 規則外掛（按鈕：${actionLabel}）`,
      enabled: true,
      builtin: false,
      matcherType,
      pattern: matcherType === 'regex' ? pattern : '',
      flags: 'i',
      agentTools: [],
      actions: [actionObj],
    };

    try {
      await savePlugins([...currentPlugins, newPlugin]);
      els.newPluginName.value = '';
      els.newPluginPattern.value = '';
      els.newPluginActionLabel.value = '';
      els.newPluginUrlTemplate.value = '';
      els.newPluginActionPrompt.value = '';
      showToast(`✅ 已新增外掛「${name}」`, 'success');
    } catch (err) {
      showToast(`新增外掛失敗：${err.message || err}`, 'error');
    }
  }

  async function loadInitialState() {
    try {
      const data = await chrome.storage.local.get(STORAGE_KEYS);
      els.apiBaseUrl.value = typeof data.apiBaseUrl === 'string' ? data.apiBaseUrl : '';
      els.apiKey.value = typeof data.apiKey === 'string' ? data.apiKey : '';
      els.mainModel.value = typeof data.mainModel === 'string' ? data.mainModel : '';
      els.enableAiRouter.checked = Boolean(data.enableAiRouter);
      els.routerModel.value = typeof data.routerModel === 'string' ? data.routerModel : '';
      els.showDefaultActions.checked = data.showDefaultActions !== false;
      els.enableAgentTools.checked = data.enableAgentTools !== false;
      updateRouterDimState();

      currentPlugins =
        typeof globalThis.normalizePlugins === 'function'
          ? globalThis.normalizePlugins(data.installedPlugins)
          : [];
      renderPlugins();

      currentLibrary = sanitizeLibrary(data.customLibrary);
      renderLibrary();
    } catch (err) {
      showToast(`讀取設定失敗：${err.message || err}`, 'error');
    }
  }

  function applyPreset(presetKey) {
    const preset = PRESETS[presetKey];
    if (!preset) {
      return;
    }
    els.apiBaseUrl.value = preset.apiBaseUrl;
    els.apiKey.placeholder = preset.apiKeyPlaceholder;
    els.mainModel.placeholder = preset.mainModelPlaceholder;
    els.routerModel.placeholder = preset.routerModelPlaceholder;
    setConnectionStatus('', 'info');
    showToast(`已填入 ${preset.label} 端點，請確認模型與金鑰後儲存。`, 'info');
  }

  function handleToggleApiKey() {
    const isPassword = els.apiKey.type === 'password';
    els.apiKey.type = isPassword ? 'text' : 'password';
    els.toggleApiKey.textContent = isPassword ? '🙈' : '👁️';
    els.toggleApiKey.setAttribute('aria-pressed', String(isPassword));
  }

  async function handleSaveSettings(event) {
    event.preventDefault();
    const payload = {
      apiBaseUrl: normalizeBaseUrl(els.apiBaseUrl.value),
      apiKey: normalizeText(els.apiKey.value),
      mainModel: normalizeText(els.mainModel.value),
      enableAiRouter: Boolean(els.enableAiRouter.checked),
      routerModel: normalizeText(els.routerModel.value),
      showDefaultActions: Boolean(els.showDefaultActions.checked),
      enableAgentTools: Boolean(els.enableAgentTools.checked),
    };

    els.apiBaseUrl.value = payload.apiBaseUrl;
    els.apiKey.value = payload.apiKey;
    els.mainModel.value = payload.mainModel;
    els.routerModel.value = payload.routerModel;

    try {
      await chrome.storage.local.set(payload);
      showToast('✅ 設定已儲存', 'success');
    } catch (err) {
      showToast(`儲存失敗：${err.message || err}`, 'error');
    }
  }

  async function handleTestConnection() {
    const baseUrl = normalizeBaseUrl(els.apiBaseUrl.value);
    const apiKey = normalizeText(els.apiKey.value);
    const mainModel = normalizeText(els.mainModel.value);

    if (!baseUrl) {
      setConnectionStatus('請先填寫 API Base URL 再測試連線。', 'error');
      return;
    }

    const isOllama = isLocalOllamaUrl(baseUrl);
    const headers = {};
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    if (/openrouter\.ai/i.test(baseUrl)) {
      headers['X-Title'] = 'Semantic Highlight AI';
    }

    els.testConnectionBtn.disabled = true;
    const originalLabel = els.testConnectionBtn.textContent;
    els.testConnectionBtn.textContent = '⏳ 測試中...';
    setConnectionStatus(`正在測試連線至 ${baseUrl}/models ...`, 'info');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    try {
      const response = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      if (response.ok) {
        let detail = 'API 端點回應正常。';
        try {
          const json = await response.json();
          const list = Array.isArray(json?.data)
            ? json.data
            : Array.isArray(json?.models)
              ? json.models
              : null;
          if (list) {
            detail = `偵測到 ${list.length} 個可用模型。`;
            if (mainModel) {
              const found = list.some(
                (m) => (m?.id || m?.name || '') === mainModel
              );
              detail += found
                ? `（已確認模型「${mainModel}」存在）`
                : `（提示：清單中未直接列載「${mainModel}」，請確認名稱正確）`;
            }
          }
        } catch {
          // Non-JSON 200 response still indicates reachable endpoint
        }
        setConnectionStatus(`✅ 連線成功！${detail}`, 'success');
        showToast('✅ API 連線測試成功', 'success');
        return;
      }

      let errorBody = '';
      try {
        const text = await response.text();
        errorBody = text.slice(0, 200).trim();
      } catch {
        // ignore body read error
      }

      if (response.status === 403 && isOllama) {
        setConnectionStatus(
          '❌ 連線被拒 (HTTP 403)。\n' +
            '💡 本地 Ollama 提示：瀏覽器擴充功能存取本機 Ollama 需要開啟 CORS，請設定環境變數 OLLAMA_ORIGINS=* 後重新啟動 Ollama 服務。',
          'error'
        );
      } else if (response.status === 401) {
        setConnectionStatus(
          `❌ 驗證失敗 (HTTP 401)：請檢查 API 金鑰是否正確或已過期。${errorBody ? `\n伺服器訊息：${errorBody}` : ''}`,
          'error'
        );
      } else if (response.status === 403) {
        setConnectionStatus(
          `❌ 存取被拒 (HTTP 403)：權限不足或來源遭拒。若使用本地 Ollama，請確認已設定 OLLAMA_ORIGINS=*。${errorBody ? `\n伺服器訊息：${errorBody}` : ''}`,
          'error'
        );
      } else {
        setConnectionStatus(
          `❌ 連線失敗 (HTTP ${response.status} ${response.statusText})。${errorBody ? `\n伺服器訊息：${errorBody}` : ''}`,
          'error'
        );
      }
      showToast(`連線測試失敗 (HTTP ${response.status})`, 'error');
    } catch (err) {
      if (err?.name === 'AbortError') {
        setConnectionStatus('❌ 連線逾時（超過 12 秒），請檢查端點位址與網路狀態。', 'error');
      } else {
        const ollamaHint = isOllama
          ? '\n💡 若使用本地 Ollama，請確認 Ollama 正在執行且已設定 OLLAMA_ORIGINS=*。'
          : '';
        setConnectionStatus(
          `❌ 無法連線至端點：${err?.message || '網路或 CORS 錯誤'}。${ollamaHint}`,
          'error'
        );
      }
      showToast('連線測試失敗', 'error');
    } finally {
      clearTimeout(timeoutId);
      els.testConnectionBtn.disabled = false;
      els.testConnectionBtn.textContent = originalLabel;
    }
  }

  async function saveLibrary(nextLibrary) {
    currentLibrary = nextLibrary;
    renderLibrary();
    await chrome.storage.local.set({ customLibrary: nextLibrary });
  }

  async function handleAddInstruction(event) {
    event.preventDefault();
    const label = normalizeText(els.newInstructionLabel.value);
    const prompt = normalizeText(els.newInstructionPrompt.value);

    if (!label || !prompt) {
      showToast('請同時填寫指令標籤與指令內容', 'error');
      return;
    }

    const normLabel = label.toLowerCase();
    const normPrompt = prompt.toLowerCase();
    const isDuplicate = currentLibrary.some(
      (item) =>
        item.label.trim().toLowerCase() === normLabel ||
        item.prompt.trim().toLowerCase() === normPrompt
    );

    if (isDuplicate) {
      showToast('已存在相同標籤或內容的指令', 'error');
      return;
    }

    const newItem = {
      id: generateId(),
      label,
      prompt,
    };

    try {
      await saveLibrary([...currentLibrary, newItem]);
      els.newInstructionLabel.value = '';
      els.newInstructionPrompt.value = '';
      showToast(`✅ 已新增指令「${label}」`, 'success');
    } catch (err) {
      showToast(`新增指令失敗：${err.message || err}`, 'error');
    }
  }

  async function handleDeleteInstruction(id) {
    const target = currentLibrary.find((item) => item.id === id);
    if (!target) {
      return;
    }
    const nextLibrary = currentLibrary.filter((item) => item.id !== id);
    try {
      await saveLibrary(nextLibrary);
      showToast(`已刪除指令「${target.label}」`, 'info');
    } catch (err) {
      showToast(`刪除失敗：${err.message || err}`, 'error');
    }
  }

  function handleExportLibrary() {
    if (currentLibrary.length === 0) {
      showToast('指令選擇庫目前為空，無可匯出項目', 'error');
      return;
    }
    const payload = currentLibrary.map(({ id, label, prompt }) => ({
      id,
      label,
      prompt,
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'semantic-highlight-library.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`✅ 已匯出 ${payload.length} 筆指令`, 'success');
  }

  function handleTriggerImport() {
    els.importFileInput.click();
  }

  async function handleImportFileChange(event) {
    const file = event.target.files?.[0];
    els.importFileInput.value = '';
    if (!file) {
      return;
    }

    let parsed;
    try {
      const text = await file.text();
      parsed = JSON.parse(text);
    } catch {
      showToast('❌ 匯入失敗：檔案不是有效的 JSON 格式', 'error');
      return;
    }

    if (!Array.isArray(parsed)) {
      showToast('❌ 匯入失敗：JSON 根節點必須是指令陣列', 'error');
      return;
    }

    const validEntries = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const label = normalizeText(entry.label);
      const prompt = normalizeText(entry.prompt);
      if (!label || !prompt) {
        continue;
      }
      validEntries.push({
        id: normalizeText(entry.id),
        label,
        prompt,
      });
    }

    if (validEntries.length === 0) {
      showToast('❌ 匯入失敗：找不到有效的 { label, prompt } 指令項目', 'error');
      return;
    }

    const existingIds = new Set(currentLibrary.map((item) => item.id));
    const existingLabels = new Set(
      currentLibrary.map((item) => item.label.trim().toLowerCase())
    );
    const existingPrompts = new Set(
      currentLibrary.map((item) => item.prompt.trim().toLowerCase())
    );

    const added = [];
    let skipped = 0;

    for (const entry of validEntries) {
      const normLabel = entry.label.toLowerCase();
      const normPrompt = entry.prompt.toLowerCase();
      if (existingLabels.has(normLabel) || existingPrompts.has(normPrompt)) {
        skipped += 1;
        continue;
      }
      let id = entry.id;
      if (!id || existingIds.has(id)) {
        id = generateId();
      }
      existingIds.add(id);
      existingLabels.add(normLabel);
      existingPrompts.add(normPrompt);
      added.push({
        id,
        label: entry.label,
        prompt: entry.prompt,
      });
    }

    if (added.length === 0) {
      showToast(`ℹ️ 匯入完成：所有 ${skipped} 筆指令皆已存在`, 'info');
      return;
    }

    try {
      await saveLibrary([...currentLibrary, ...added]);
      const skipNote = skipped > 0 ? `（略過 ${skipped} 筆重複）` : '';
      showToast(`✅ 成功匯入 ${added.length} 筆指令${skipNote}`, 'success');
    } catch (err) {
      showToast(`匯入儲存失敗：${err.message || err}`, 'error');
    }
  }

  function handleStorageChanged(changes, areaName) {
    if (areaName !== 'local') {
      return;
    }
    if (changes.installedPlugins && typeof globalThis.normalizePlugins === 'function') {
      currentPlugins = globalThis.normalizePlugins(changes.installedPlugins.newValue);
      renderPlugins();
    }
    if (changes.customLibrary) {
      currentLibrary = sanitizeLibrary(changes.customLibrary.newValue);
      renderLibrary();
    }
  }

  function bindEvents() {
    els.presetOpenRouter.addEventListener('click', () => applyPreset('openrouter'));
    els.presetOllama.addEventListener('click', () => applyPreset('ollama'));
    els.toggleApiKey.addEventListener('click', handleToggleApiKey);
    els.enableAiRouter.addEventListener('change', updateRouterDimState);
    els.settingsForm.addEventListener('submit', handleSaveSettings);
    els.testConnectionBtn.addEventListener('click', handleTestConnection);
    els.restorePluginsBtn.addEventListener('click', handleRestoreDefaultPlugins);
    els.newPluginMatcherType.addEventListener('change', updatePluginFormVisibility);
    els.newPluginActionType.addEventListener('change', updatePluginFormVisibility);
    els.addPluginForm.addEventListener('submit', handleAddPlugin);
    updatePluginFormVisibility();
    els.addInstructionForm.addEventListener('submit', handleAddInstruction);
    els.exportLibraryBtn.addEventListener('click', handleExportLibrary);
    els.importLibraryBtn.addEventListener('click', handleTriggerImport);
    els.importFileInput.addEventListener('change', handleImportFileChange);
    chrome.storage.onChanged.addListener(handleStorageChanged);
  }

  bindEvents();
  loadInitialState();
})();
