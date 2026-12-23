'use strict';

(() => {
  const DEFAULT_TIMEOUT_MS = 3000;
  const MAX_TIMEOUT_MS = 30000;
  const OUTER_TIMEOUT_BUFFER_MS = 1000;

  const iframe = document.getElementById('sandbox-frame');
  const pending = new Map();
  let requestSeq = 0;

  let isFrameReady = false;
  let resolveFrameReady = null;
  const frameReadyPromise = new Promise((resolve) => {
    resolveFrameReady = resolve;
  });

  function markFrameReady() {
    if (!isFrameReady) {
      isFrameReady = true;
      if (resolveFrameReady) {
        resolveFrameReady();
      }
    }
  }

  if (iframe) {
    iframe.addEventListener('load', markFrameReady, { once: true });
    if (document.readyState === 'complete') {
      markFrameReady();
    } else {
      window.addEventListener('load', markFrameReady, { once: true });
    }
  }

  function safeRespond(sendResponse, payload) {
    try {
      sendResponse(payload);
    } catch (_) {
      // Message channel may already be closed.
    }
  }

  function settleRequest(id, payload) {
    const entry = pending.get(id);
    if (!entry) {
      return;
    }
    pending.delete(id);
    clearTimeout(entry.timer);
    safeRespond(entry.sendResponse, payload);
  }

  window.addEventListener('message', (event) => {
    if (!iframe || event.source !== iframe.contentWindow) {
      return;
    }
    const data = event.data;
    if (!data || typeof data !== 'object') {
      return;
    }

    if (data.type === 'SANDBOX_READY') {
      markFrameReady();
      return;
    }

    if (data.type === 'EXEC_RESULT' && typeof data.id === 'string') {
      settleRequest(data.id, {
        ok: Boolean(data.ok),
        result: data.result,
        logs: Array.isArray(data.logs) ? data.logs : [],
        error: data.error ? String(data.error) : undefined
      });
    }
  });

  function allocateRequestId(rawId) {
    if (typeof rawId === 'string' && rawId.length > 0 && !pending.has(rawId)) {
      return rawId;
    }
    if (typeof rawId === 'number' && Number.isFinite(rawId)) {
      const candidate = String(rawId);
      if (!pending.has(candidate)) {
        return candidate;
      }
    }
    requestSeq += 1;
    return `sandbox_${Date.now()}_${requestSeq}`;
  }

  function normalizeTimeout(rawTimeout) {
    if (typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0) {
      return Math.min(Math.floor(rawTimeout), MAX_TIMEOUT_MS);
    }
    return DEFAULT_TIMEOUT_MS;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'offscreen' || message.type !== 'RUN_SANDBOX_JS') {
      return false;
    }

    if (typeof message.code !== 'string') {
      safeRespond(sendResponse, {
        ok: false,
        result: undefined,
        logs: [],
        error: 'Invalid JavaScript code payload'
      });
      return true;
    }

    if (!iframe) {
      safeRespond(sendResponse, {
        ok: false,
        result: undefined,
        logs: [],
        error: 'Sandbox iframe not found'
      });
      return true;
    }

    const id = allocateRequestId(message.id);
    const timeoutMs = normalizeTimeout(message.timeoutMs);
    const outerTimeoutMs = timeoutMs + OUTER_TIMEOUT_BUFFER_MS;

    const timer = setTimeout(() => {
      settleRequest(id, {
        ok: false,
        result: undefined,
        logs: [],
        error: '沙盒無回應（逾時中止）'
      });
    }, outerTimeoutMs);

    pending.set(id, { sendResponse, timer });

    frameReadyPromise.then(() => {
      if (!pending.has(id)) {
        return;
      }
      if (!iframe.contentWindow) {
        settleRequest(id, {
          ok: false,
          result: undefined,
          logs: [],
          error: 'Sandbox iframe window unavailable'
        });
        return;
      }
      try {
        iframe.contentWindow.postMessage(
          {
            type: 'EXEC_JS',
            id,
            code: message.code,
            timeoutMs
          },
          '*'
        );
      } catch (err) {
        settleRequest(id, {
          ok: false,
          result: undefined,
          logs: [],
          error: err && err.message ? err.message : String(err)
        });
      }
    });

    return true;
  });
})();
