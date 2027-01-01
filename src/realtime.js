/**
 * Zero-dependency pure Node ESM real-time SSE push hub for BlackNote (F19).
 */

const DEFAULT_HEARTBEAT_MS = 25000;
const MIN_HEARTBEAT_MS = 100;
const DEFAULT_BUFFER_SIZE = 256;
const MIN_BUFFER_SIZE = 16;
const DEFAULT_MAX_CLIENTS_PER_USER = 8;
const DEFAULT_RETRY_MS = 3000;

function clampInt(value, fallback, min) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.floor(num));
}

function normalizeKey(value) {
  if (value === undefined || value === null) return null;
  const str = String(value);
  return str.length > 0 ? str : null;
}

function parseNonNegInt(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function resolveLastEventId(req, explicitLastEventId) {
  if (
    explicitLastEventId !== undefined &&
    explicitLastEventId !== null &&
    explicitLastEventId !== ''
  ) {
    return parseNonNegInt(explicitLastEventId) ?? 0;
  }

  const headers = req?.headers;
  if (headers && typeof headers === 'object') {
    const rawHeader = headers['last-event-id'] ?? headers['Last-Event-ID'];
    const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (headerValue !== undefined && headerValue !== null && headerValue !== '') {
      return parseNonNegInt(headerValue) ?? 0;
    }
  }

  if (typeof req?.url === 'string' && req.url.includes('?')) {
    try {
      const parsedUrl = new URL(req.url, 'http://localhost');
      const queryValue = parsedUrl.searchParams.get('lastEventId');
      if (queryValue !== null && queryValue !== '') {
        return parseNonNegInt(queryValue) ?? 0;
      }
    } catch {
      // Ignore malformed request URL cleanly.
    }
  }

  return 0;
}

function sanitizeEventType(eventType) {
  const cleaned = String(eventType ?? 'message').replace(/[\r\n]+/g, '');
  return cleaned.length > 0 ? cleaned : 'message';
}

function formatSseFrame(id, event, json) {
  return `id: ${id}\nevent: ${event}\ndata: ${json}\n\n`;
}

function detachListener(emitter, eventName, handler) {
  if (!emitter || !handler) return;
  if (typeof emitter.off === 'function') {
    emitter.off(eventName, handler);
  } else if (typeof emitter.removeListener === 'function') {
    emitter.removeListener(eventName, handler);
  }
}

function safeEndResponse(res, req, { preWrite = null, destroySocket = false } = {}) {
  try {
    if (res && !res.writableEnded && !res.destroyed) {
      if (preWrite) {
        res.write(preWrite);
      }
      if (typeof res.end === 'function') {
        res.end();
      }
    }
  } catch {
    // Ignore errors from already-closed or broken streams.
  }

  if (destroySocket) {
    try {
      const socket = res?.socket || req?.socket;
      if (socket && !socket.destroyed && typeof socket.destroy === 'function') {
        socket.destroy();
      }
    } catch {
      // Ignore socket destroy errors during teardown.
    }
  }
}

export function createRealtimeHub(options = {}) {
  const heartbeatMs = clampInt(options.heartbeatMs, DEFAULT_HEARTBEAT_MS, MIN_HEARTBEAT_MS);
  const bufferSize = clampInt(options.bufferSize, DEFAULT_BUFFER_SIZE, MIN_BUFFER_SIZE);
  const maxClientsPerUser = clampInt(
    options.maxClientsPerUser,
    DEFAULT_MAX_CLIENTS_PER_USER,
    1
  );
  const retryMs = clampInt(options.retryMs, DEFAULT_RETRY_MS, 0);

  let lastEventId = 0;
  let nextClientId = 0;
  let heartbeatTimer = null;
  let closed = false;

  const activeClients = new Set();
  const clientsByUser = new Map();
  const clientsBySession = new Map();
  const buffersByUser = new Map();

  function stopHeartbeat() {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function sendHeartbeat() {
    if (closed || activeClients.size === 0) {
      stopHeartbeat();
      return;
    }

    for (const client of [...activeClients]) {
      const { res } = client;
      if (client.closed || !res || res.writableEnded || res.destroyed) {
        removeClient(client, { endResponse: false });
        continue;
      }
      try {
        res.write(': heartbeat\n\n');
      } catch {
        removeClient(client, { endResponse: true, destroySocket: true });
      }
    }

    if (activeClients.size === 0) {
      stopHeartbeat();
    }
  }

  function ensureHeartbeat() {
    if (closed || heartbeatTimer !== null || activeClients.size === 0) {
      return;
    }
    heartbeatTimer = setInterval(sendHeartbeat, heartbeatMs);
    heartbeatTimer.unref?.();
  }

  function removeClient(client, { endResponse = false, preWrite = null, destroySocket = false } = {}) {
    if (!client || client.closed) return false;
    client.closed = true;

    detachListener(client.req, 'close', client.onReqClose);
    detachListener(client.res, 'close', client.onResClose);
    detachListener(client.res, 'error', client.onResError);

    activeClients.delete(client);

    const userClients = clientsByUser.get(client.userKey);
    if (userClients) {
      userClients.delete(client);
      if (userClients.size === 0) {
        clientsByUser.delete(client.userKey);
      }
    }

    if (client.sessionKey !== null) {
      const sessionClients = clientsBySession.get(client.sessionKey);
      if (sessionClients) {
        sessionClients.delete(client);
        if (sessionClients.size === 0) {
          clientsBySession.delete(client.sessionKey);
        }
      }
    }

    if (activeClients.size === 0) {
      stopHeartbeat();
    }

    if (endResponse || destroySocket) {
      safeEndResponse(client.res, client.req, { preWrite, destroySocket });
    }

    return true;
  }

  function subscribe(req, res, { userId, sessionToken, lastEventId: explicitLastEventId } = {}) {
    if (closed) {
      try {
        if (res && !res.headersSent && typeof res.writeHead === 'function') {
          res.writeHead(503, {
            'Content-Type': 'text/plain; charset=utf-8',
            Connection: 'close',
          });
        }
      } catch {
        // Ignore header errors on closed response.
      }
      safeEndResponse(res, req, { destroySocket: true });
      return null;
    }

    const userKey = normalizeKey(userId);
    if (userKey === null) {
      throw new TypeError('subscribe requires a non-empty userId');
    }

    const sessionKey = normalizeKey(sessionToken);
    const parsedLastEventId = resolveLastEventId(req, explicitLastEventId);

    const sseHeaders = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };

    if (typeof res.writeHead === 'function') {
      res.writeHead(200, sseHeaders);
    } else if (typeof res.setHeader === 'function') {
      res.statusCode = 200;
      for (const [headerName, headerValue] of Object.entries(sseHeaders)) {
        res.setHeader(headerName, headerValue);
      }
    }

    res.socket?.setNoDelay?.(true);
    res.flushHeaders?.();

    try {
      if (res.writableEnded || res.destroyed) {
        return null;
      }
      res.write(`retry: ${retryMs}\n: connected\n\n`);

      if (parsedLastEventId > 0) {
        const buffer = buffersByUser.get(userKey);
        if (buffer && buffer.length > 0) {
          for (const ev of buffer) {
            if (ev.id > parsedLastEventId) {
              if (res.writableEnded || res.destroyed) {
                return null;
              }
              res.write(formatSseFrame(ev.id, ev.event, ev.json));
            }
          }
        }
      }
    } catch {
      safeEndResponse(res, req, { destroySocket: true });
      return null;
    }

    if (res.writableEnded || res.destroyed) {
      return null;
    }

    const client = {
      id: ++nextClientId,
      userKey,
      sessionKey,
      req,
      res,
      closed: false,
      onReqClose: null,
      onResClose: null,
      onResError: null,
    };

    const cleanup = () => {
      removeClient(client, { endResponse: false });
    };

    // On Node 16+, a GET IncomingMessage whose body was drained can emit 'close'
    // while the underlying socket and SSE response are still open. Only treat
    // req 'close' as disconnect when the stream/socket actually closed or aborted
    // (or in mock streams where req.complete is not true).
    client.onReqClose = () => {
      if (
        req &&
        req.complete === true &&
        !req.aborted &&
        req.socket &&
        !req.socket.destroyed &&
        !res.writableEnded &&
        !res.destroyed
      ) {
        return;
      }
      cleanup();
    };
    client.onResClose = cleanup;
    client.onResError = cleanup;

    activeClients.add(client);

    let userClients = clientsByUser.get(userKey);
    if (!userClients) {
      userClients = new Set();
      clientsByUser.set(userKey, userClients);
    }
    userClients.add(client);

    if (sessionKey !== null) {
      let sessionClients = clientsBySession.get(sessionKey);
      if (!sessionClients) {
        sessionClients = new Set();
        clientsBySession.set(sessionKey, sessionClients);
      }
      sessionClients.add(client);
    }

    while (userClients.size > maxClientsPerUser) {
      const oldest = userClients.values().next().value;
      if (!oldest || oldest === client) break;
      removeClient(oldest, { endResponse: true });
    }

    req?.on?.('close', client.onReqClose);
    res?.on?.('close', client.onResClose);
    res?.on?.('error', client.onResError);

    ensureHeartbeat();

    return {
      id: client.id,
      userId: userKey,
      sessionToken: sessionKey,
      close: () => removeClient(client, { endResponse: true }),
    };
  }

  function publishToUser(userId, eventType, payload) {
    const userKey = normalizeKey(userId);
    if (closed || userKey === null) {
      return { id: 0, deliveredCount: 0 };
    }

    const event = sanitizeEventType(eventType);
    const json = JSON.stringify(payload === undefined ? null : payload);
    const id = ++lastEventId;
    const frame = formatSseFrame(id, event, json);

    let buffer = buffersByUser.get(userKey);
    if (!buffer) {
      buffer = [];
      buffersByUser.set(userKey, buffer);
    }
    if (buffer.length >= bufferSize) {
      buffer.splice(0, buffer.length - bufferSize + 1);
    }
    buffer.push({ id, event, data: payload, json });

    let deliveredCount = 0;
    const userClients = clientsByUser.get(userKey);
    if (userClients && userClients.size > 0) {
      for (const client of [...userClients]) {
        const { res } = client;
        if (client.closed || !res || res.writableEnded || res.destroyed) {
          removeClient(client, { endResponse: false });
          continue;
        }
        try {
          res.write(frame);
          deliveredCount += 1;
        } catch {
          removeClient(client, { endResponse: true, destroySocket: true });
        }
      }
    }

    return { id, deliveredCount };
  }

  function disconnectSession(sessionToken) {
    const sessionKey = normalizeKey(sessionToken);
    if (sessionKey === null) return 0;

    const sessionClients = clientsBySession.get(sessionKey);
    if (!sessionClients || sessionClients.size === 0) return 0;

    let count = 0;
    for (const client of [...sessionClients]) {
      if (removeClient(client, { endResponse: true, preWrite: ': logout\n\n' })) {
        count += 1;
      }
    }
    return count;
  }

  function disconnectUser(userId) {
    const userKey = normalizeKey(userId);
    if (userKey === null) return 0;

    const userClients = clientsByUser.get(userKey);
    if (!userClients || userClients.size === 0) return 0;

    let count = 0;
    for (const client of [...userClients]) {
      if (removeClient(client, { endResponse: true })) {
        count += 1;
      }
    }
    return count;
  }

  function close() {
    if (closed) {
      stopHeartbeat();
      return;
    }
    closed = true;
    stopHeartbeat();

    for (const client of [...activeClients]) {
      removeClient(client, { endResponse: true, destroySocket: true });
    }

    activeClients.clear();
    clientsByUser.clear();
    clientsBySession.clear();
    buffersByUser.clear();
  }

  function getStats() {
    return {
      activeClients: activeClients.size,
      activeUsers: clientsByUser.size,
      lastEventId,
      heartbeatActive: heartbeatTimer !== null,
      closed,
    };
  }

  return {
    subscribe,
    publishToUser,
    disconnectSession,
    disconnectUser,
    close,
    getStats,
  };
}
