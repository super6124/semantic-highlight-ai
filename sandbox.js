'use strict';

(() => {
  const DEFAULT_TIMEOUT_MS = 3000;
  const MAX_TIMEOUT_MS = 30000;

  const WORKER_BOOTSTRAP_SOURCE = `'use strict';
(() => {
  const MAX_LOG_ENTRIES = 40;
  const MAX_LOG_CHARS = 4000;
  const MAX_OUTPUT_CHARS = 8000;

  const __postMessage = self.postMessage.bind(self);

  function disabledNetworkApi() {
    throw new Error('Network access is disabled in sandbox');
  }

  function disableGlobal(name, replacement) {
    try {
      Object.defineProperty(self, name, {
        value: replacement,
        writable: false,
        configurable: false
      });
    } catch (_) {
      try {
        self[name] = replacement;
      } catch (__) {
        // Ignore non-configurable globals.
      }
    }
  }

  // Neutralize network & exfiltration APIs before running any user/LLM code.
  disableGlobal('fetch', disabledNetworkApi);
  disableGlobal('XMLHttpRequest', disabledNetworkApi);
  disableGlobal('WebSocket', disabledNetworkApi);
  disableGlobal('EventSource', disabledNetworkApi);
  disableGlobal('importScripts', disabledNetworkApi);
  disableGlobal('WebTransport', disabledNetworkApi);
  disableGlobal('BroadcastChannel', disabledNetworkApi);
  disableGlobal('Worker', disabledNetworkApi);
  disableGlobal('SharedWorker', disabledNetworkApi);
  disableGlobal('postMessage', () => {
    throw new Error('Direct postMessage is disabled in sandbox');
  });

  if (typeof navigator !== 'undefined' && navigator && 'sendBeacon' in navigator) {
    try {
      Object.defineProperty(navigator, 'sendBeacon', {
        value: disabledNetworkApi,
        writable: false,
        configurable: false
      });
    } catch (_) {
      // Ignore if non-configurable.
    }
  }

  function truncate(str, maxLen) {
    if (str.length <= maxLen) {
      return str;
    }
    const suffix = '... [truncated]';
    const sliceLen = Math.max(0, maxLen - suffix.length);
    return str.slice(0, sliceLen) + suffix;
  }

  function safeJsonStringify(value) {
    const seen = new WeakSet();
    return JSON.stringify(
      value,
      (_key, val) => {
        if (typeof val === 'bigint') {
          return val.toString() + 'n';
        }
        if (typeof val === 'number') {
          if (Number.isNaN(val)) return 'NaN';
          if (val === Infinity) return 'Infinity';
          if (val === -Infinity) return '-Infinity';
        }
        if (typeof val === 'function') {
          return '[Function' + (val.name ? ': ' + val.name : '') + ']';
        }
        if (typeof val === 'symbol') {
          return val.toString();
        }
        if (val instanceof Error) {
          return {
            name: val.name,
            message: val.message
          };
        }
        if (val instanceof RegExp) {
          return val.toString();
        }
        if (val instanceof Map) {
          return { __type: 'Map', entries: Array.from(val.entries()) };
        }
        if (val instanceof Set) {
          return { __type: 'Set', values: Array.from(val.values()) };
        }
        if (val && typeof val === 'object') {
          if (seen.has(val)) {
            return '[Circular]';
          }
          seen.add(val);
        }
        return val;
      },
      2
    );
  }

  function safeSerialize(value, maxLen) {
    let out;
    if (value === undefined) {
      out = 'undefined';
    } else if (value === null) {
      out = 'null';
    } else if (typeof value === 'string') {
      out = value;
    } else if (typeof value === 'number') {
      if (Number.isNaN(value)) out = 'NaN';
      else if (value === Infinity) out = 'Infinity';
      else if (value === -Infinity) out = '-Infinity';
      else out = String(value);
    } else if (typeof value === 'boolean') {
      out = String(value);
    } else if (typeof value === 'bigint') {
      out = value.toString() + 'n';
    } else if (typeof value === 'symbol') {
      out = value.toString();
    } else if (typeof value === 'function') {
      out = '[Function' + (value.name ? ': ' + value.name : '') + ']';
    } else if (value instanceof Error) {
      out = value.name + ': ' + value.message;
    } else {
      try {
        const json = safeJsonStringify(value);
        out = json === undefined ? String(value) : json;
      } catch (_) {
        try {
          out = String(value);
        } catch (__) {
          out = '[Unserializable]';
        }
      }
    }
    return truncate(out, maxLen);
  }

  const logs = [];
  let totalLogChars = 0;

  function appendLog(prefix, args) {
    if (logs.length >= MAX_LOG_ENTRIES || totalLogChars >= MAX_LOG_CHARS) {
      return;
    }
    const parts = [];
    for (let i = 0; i < args.length; i += 1) {
      parts.push(safeSerialize(args[i], 1000));
    }
    let line = (prefix ? prefix + ' ' : '') + parts.join(' ');
    const remaining = MAX_LOG_CHARS - totalLogChars;
    if (line.length > remaining) {
      line = truncate(line, remaining);
    }
    if (line.length > 0) {
      logs.push(line);
      totalLogChars += line.length;
    }
  }

  const sandboxConsole = {
    log: (...args) => appendLog('', args),
    warn: (...args) => appendLog('[warn]', args),
    error: (...args) => appendLog('[error]', args)
  };

  disableGlobal('console', sandboxConsole);

  function compileCode(code) {
    const trimmed = code.trim();
    const looksLikeSingleExpr =
      trimmed.length > 0 &&
      !/\\breturn\\b/.test(trimmed) &&
      !/[;\\r\\n]/.test(trimmed);

    if (looksLikeSingleExpr) {
      try {
        return new Function(
          '"use strict"; return (async () => { return (' + trimmed + '); })();'
        );
      } catch (_) {
        // Fall through to standard async block compilation.
      }
    }

    return new Function(
      '"use strict"; return (async () => {\\n' + code + '\\n})();'
    );
  }

  self.onmessage = async (event) => {
    const payload = event && event.data;
    const code = payload && typeof payload.code === 'string' ? payload.code : '';
    try {
      const runner = compileCode(code);
      const rawResult = await runner();
      const result = safeSerialize(rawResult, MAX_OUTPUT_CHARS);
      __postMessage({
        ok: true,
        result,
        logs
      });
    } catch (err) {
      __postMessage({
        ok: false,
        error: err && err.message ? err.message : String(err),
        logs
      });
    }
  };
})();
`;

  function normalizeTimeout(rawTimeout) {
    if (typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0) {
      return Math.min(Math.floor(rawTimeout), MAX_TIMEOUT_MS);
    }
    return DEFAULT_TIMEOUT_MS;
  }

  function formatTimeoutMessage(timeoutMs) {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    return `執行逾時（超過 ${seconds} 秒，已自動中止）`;
  }

  function replyToSource(source, payload) {
    if (!source || typeof source.postMessage !== 'function') {
      return;
    }
    try {
      source.postMessage(payload, '*');
    } catch (_) {
      // Ignore postMessage failures if parent closed.
    }
  }

  function executeInWorker(code, timeoutMs, onDone) {
    let blobUrl = null;
    let worker = null;
    let timer = null;
    let settled = false;

    function finish(resultPayload) {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (worker) {
        try {
          worker.terminate();
        } catch (_) {
          // Ignore terminate errors.
        }
        worker = null;
      }
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch (_) {
          // Ignore revoke errors.
        }
        blobUrl = null;
      }
      onDone(resultPayload);
    }

    try {
      const blob = new Blob([WORKER_BOOTSTRAP_SOURCE], {
        type: 'application/javascript'
      });
      blobUrl = URL.createObjectURL(blob);
      worker = new Worker(blobUrl);
    } catch (err) {
      finish({
        ok: false,
        result: undefined,
        logs: [],
        error: err && err.message ? err.message : String(err)
      });
      return;
    }

    worker.onmessage = (workerEvent) => {
      const data = workerEvent && workerEvent.data;
      if (!data || typeof data !== 'object') {
        finish({
          ok: false,
          result: undefined,
          logs: [],
          error: 'Invalid worker response'
        });
        return;
      }
      finish({
        ok: Boolean(data.ok),
        result: data.result,
        logs: Array.isArray(data.logs) ? data.logs : [],
        error: data.error ? String(data.error) : undefined
      });
    };

    worker.onerror = (errEvent) => {
      if (errEvent && typeof errEvent.preventDefault === 'function') {
        errEvent.preventDefault();
      }
      finish({
        ok: false,
        result: undefined,
        logs: [],
        error: (errEvent && errEvent.message) || 'Worker execution error'
      });
    };

    worker.onmessageerror = () => {
      finish({
        ok: false,
        result: undefined,
        logs: [],
        error: 'Failed to deserialize worker result'
      });
    };

    timer = setTimeout(() => {
      finish({
        ok: false,
        result: undefined,
        logs: [],
        error: formatTimeoutMessage(timeoutMs)
      });
    }, timeoutMs);

    try {
      worker.postMessage({ code });
    } catch (err) {
      finish({
        ok: false,
        result: undefined,
        logs: [],
        error: err && err.message ? err.message : String(err)
      });
    }
  }

  window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (!data || typeof data !== 'object' || data.type !== 'EXEC_JS') {
      return;
    }

    const id = typeof data.id === 'string' ? data.id : String(data.id ?? '');
    const source = event.source;

    if (typeof data.code !== 'string') {
      replyToSource(source, {
        type: 'EXEC_RESULT',
        id,
        ok: false,
        result: undefined,
        logs: [],
        error: 'Invalid JavaScript code payload'
      });
      return;
    }

    const timeoutMs = normalizeTimeout(data.timeoutMs);
    executeInWorker(data.code, timeoutMs, (outcome) => {
      replyToSource(source, {
        type: 'EXEC_RESULT',
        id,
        ok: outcome.ok,
        result: outcome.result,
        logs: outcome.logs,
        error: outcome.error
      });
    });
  });

  if (window.parent && window.parent !== window) {
    replyToSource(window.parent, { type: 'SANDBOX_READY' });
  }
})();
