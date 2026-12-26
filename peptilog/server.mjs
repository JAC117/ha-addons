import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_ROOT = path.resolve(process.env.PEPTILOG_DIST_DIR || path.join(__dirname, 'dist'));
const DATA_DIR = process.env.PEPTILOG_DATA_DIR || '/data';
const STATE_FILE = path.join(DATA_DIR, 'peptilog-state.json');
const STATE_BACKUP_FILE = `${STATE_FILE}.bak`;
const OPTIONS_FILE = path.join(DATA_DIR, 'options.json');
const PORT = Number(process.env.PORT || 8099);
const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB

const DOWNLOAD_TTL_MS = 60 * 1000;
const MAX_PENDING_DOWNLOADS = 20;
// Tokens allow a few GETs rather than one: Android WebView (HA Companion App) hands
// attachment responses to the system DownloadManager, which re-requests the same URL.
const MAX_DOWNLOAD_GETS = 3;
const ALLOWED_EXPORT_MIME_TYPES = {
  'application/json': 'application/json; charset=utf-8',
  'text/csv': 'text/csv; charset=utf-8',
  'text/calendar': 'text/calendar; charset=utf-8',
};
const SAFE_EXPORT_FILENAME_RE = /^[a-zA-Z0-9._-]{1,120}\.(json|csv|ics)$/i;
const pendingDownloads = new Map();

function pruneExpiredDownloads() {
  const now = Date.now();
  for (const [token, entry] of pendingDownloads.entries()) {
    if (entry.expiresAt <= now) {
      pendingDownloads.delete(token);
    }
  }
}

// Home Assistant Supervisor Ingress proxy IP and local container loopback addresses
const ALLOWED_INGRESS_IPS = new Set([
  '172.30.32.2',
  '::ffff:172.30.32.2',
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload too large');
    this.name = 'PayloadTooLargeError';
  }
}

function readAddonOptions() {
  try {
    if (fs.existsSync(OPTIONS_FILE)) {
      return JSON.parse(fs.readFileSync(OPTIONS_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('Could not read /data/options.json, using defaults:', err.message);
  }
  return { persist_on_server: true, ingress_only: true };
}

const options = readAddonOptions();
const persistOnServer = options.persist_on_server !== false;
const ingressOnly =
  process.env.PEPTILOG_ALLOW_DIRECT === '1'
    ? false
    : options.ingress_only !== false;

function sendJson(res, statusCode, payload, method = 'GET') {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(method === 'HEAD' ? undefined : body);
}

function sendText(res, statusCode, message, method = 'GET') {
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(message),
    'Cache-Control': 'no-store',
  });
  res.end(method === 'HEAD' ? undefined : message);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        reject(new PayloadTooLargeError());
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf-8'));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

/** Reads and validates a saved state file; throws if it is unreadable or malformed. */
function parseStateFile(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  if (!parsed || !Array.isArray(parsed.users)) {
    throw new Error('missing users array');
  }
  return {
    users: parsed.users,
    revision: typeof parsed.revision === 'number' && parsed.revision > 0 ? parsed.revision : 1,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
    // Identifies this add-on's data store across saves; a new install or wiped data gets a new
    // one, so clients can tell "a different store" from "this store, restored to an older copy".
    ...(typeof parsed.storeId === 'string' && parsed.storeId ? { storeId: parsed.storeId } : {}),
    // Set when the server itself restored the .bak copy after damage (writes after it were lost)
    ...(typeof parsed.recoveredAt === 'string' && !Number.isNaN(Date.parse(parsed.recoveredAt))
      ? { recoveredAt: parsed.recoveredAt }
      : {}),
    // The revision that .bak copy held: a device that saw a later one still has the lost writes
    ...(Number.isInteger(parsed.recoveredRevision)
      ? { recoveredRevision: parsed.recoveredRevision }
      : {}),
  };
}

/** Writes a file so it survives a power cut: temp file, fsync, rename, then fsync the folder. */
function writeFileDurably(file, contents) {
  const tmpFile = `${file}.${process.pid}.${++writeSeq}.tmp`;
  const fd = fs.openSync(tmpFile, 'w');
  try {
    fs.writeFileSync(fd, contents, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpFile, file);
  try {
    const dirFd = fs.openSync(path.dirname(file), 'r');
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // Directory fsync isn't supported on every filesystem; the file itself is already synced
  }
}

/**
 * Current saved state, or null when there is none. A damaged state file is moved aside (kept
 * for manual recovery) and the last good backup is restored; with no usable backup the state
 * reads as empty, so the next device to connect saves its copy instead of every request failing.
 */
function readPersistedState() {
  if (fs.existsSync(STATE_FILE)) {
    try {
      return parseStateFile(STATE_FILE);
    } catch (err) {
      const aside = `${STATE_FILE}.corrupt-${Date.now()}`;
      console.error(`[PepiLog] State file is damaged (${err.message}); moving it to ${aside}`);
      try {
        fs.renameSync(STATE_FILE, aside);
      } catch (renameErr) {
        console.error('[PepiLog] Could not move the damaged state file:', renameErr.message);
      }
    }
  }
  if (fs.existsSync(STATE_BACKUP_FILE)) {
    try {
      const saved = parseStateFile(STATE_BACKUP_FILE);
      const backup = {
        ...saved,
        recoveredAt: new Date().toISOString(),
        recoveredRevision: saved.revision,
      };
      writeFileDurably(STATE_FILE, JSON.stringify(backup, null, 2));
      console.warn(`[PepiLog] Restored saved state from backup (revision ${backup.revision})`);
      return backup;
    } catch (err) {
      console.error(`[PepiLog] Backup state file is unusable too (${err.message})`);
    }
  }
  return null;
}

let writeQueue = Promise.resolve();
let writeSeq = 0;

function enqueueStateWrite(task) {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => {});
  return next;
}

function serveStaticFile(res, filePath, urlPathname, method) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  let cacheControl = 'public, max-age=3600';
  if (ext === '.html') {
    cacheControl = 'no-cache';
  } else if (urlPathname.startsWith('/assets/')) {
    cacheControl = 'public, max-age=31536000, immutable';
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      sendText(res, 404, 'Not Found', method);
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': content.length,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(method === 'HEAD' ? undefined : content);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const remoteAddress = req.socket.remoteAddress || '';
    if (ingressOnly && !ALLOWED_INGRESS_IPS.has(remoteAddress)) {
      sendJson(
        res,
        403,
        {
          error:
            'Direct network access is disabled (ingress_only: true). Open PepiLog through Home Assistant Ingress.',
        },
        req.method
      );
      return;
    }

    let pathname;
    try {
      const rawUrl = req.url || '/';
      if (!rawUrl.startsWith('/')) {
        sendJson(res, 400, { error: 'Malformed request URL' }, req.method);
        return;
      }
      const urlObj = new URL(`http://localhost${rawUrl}`);
      pathname = decodeURIComponent(urlObj.pathname).replace(/^\/+/, '/');
    } catch {
      sendJson(res, 400, { error: 'Malformed request URL' }, req.method);
      return;
    }

    if (pathname.includes('\0')) {
      sendJson(res, 400, { error: 'Invalid path' }, req.method);
      return;
    }

    // Health endpoint (used by Home Assistant watchdog, Docker HEALTHCHECK, and frontend capability check)
    if (pathname === '/api/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed', req.method);
        return;
      }
      sendJson(res, 200, { ok: true, persistOnServer, ingressOnly }, req.method);
      return;
    }

    // Native HTTP attachment download endpoints for Home Assistant Ingress & Companion App
    if (pathname === '/api/download') {
      if (req.method !== 'POST') {
        sendText(res, 405, 'Method Not Allowed', req.method);
        return;
      }
      pruneExpiredDownloads();
      let parsed;
      try {
        const body = await readRequestBody(req);
        parsed = JSON.parse(body);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(res, 413, { error: 'Export payload exceeds 10 MB limit' });
          return;
        }
        sendJson(res, 400, { error: 'Invalid JSON request body' });
        return;
      }

      const filename = typeof parsed?.filename === 'string' ? parsed.filename.trim() : '';
      const rawMime =
        typeof parsed?.mimeType === 'string'
          ? parsed.mimeType.split(';')[0].trim().toLowerCase()
          : '';
      const content = typeof parsed?.content === 'string' ? parsed.content : null;

      if (!SAFE_EXPORT_FILENAME_RE.test(filename) || content === null) {
        sendJson(res, 400, { error: 'Invalid filename or export content' });
        return;
      }
      const resolvedMime = ALLOWED_EXPORT_MIME_TYPES[rawMime];
      if (!resolvedMime) {
        sendJson(res, 400, { error: 'Unsupported export MIME type' });
        return;
      }

      if (pendingDownloads.size >= MAX_PENDING_DOWNLOADS) {
        const oldestKey = pendingDownloads.keys().next().value;
        if (oldestKey) pendingDownloads.delete(oldestKey);
      }

      const token = crypto.randomBytes(24).toString('hex');
      pendingDownloads.set(token, {
        filename,
        mimeType: resolvedMime,
        buffer: Buffer.from(content, 'utf-8'),
        expiresAt: Date.now() + DOWNLOAD_TTL_MS,
        remainingGets: MAX_DOWNLOAD_GETS,
      });

      sendJson(res, 200, { token, filename });
      return;
    }

    if (pathname.startsWith('/api/download/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed', req.method);
        return;
      }
      pruneExpiredDownloads();
      const token = pathname.slice('/api/download/'.length);
      if (!/^[a-f0-9]{48}$/.test(token)) {
        sendText(res, 404, 'Not Found', req.method);
        return;
      }
      const entry = pendingDownloads.get(token);
      if (!entry || entry.expiresAt <= Date.now()) {
        pendingDownloads.delete(token);
        sendText(res, 404, 'Download link expired', req.method);
        return;
      }

      if (req.method === 'GET') {
        entry.remainingGets -= 1;
        if (entry.remainingGets <= 0) {
          pendingDownloads.delete(token);
        }
      }

      res.writeHead(200, {
        'Content-Type': entry.mimeType,
        'Content-Disposition': `attachment; filename="${entry.filename}"`,
        'Content-Length': entry.buffer.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : entry.buffer);
      return;
    }

    // Persistent state API backed by Home Assistant's /data volume
    if (pathname === '/api/state') {
      if (!persistOnServer) {
        sendJson(
          res,
          404,
          { error: 'Server-side persistence disabled in add-on options' },
          req.method
        );
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        try {
          const current = await enqueueStateWrite(() => readPersistedState());
          if (!current) {
            sendJson(res, 404, { error: 'No saved state yet', revision: 0 }, req.method);
            return;
          }
          sendJson(res, 200, current, req.method);
        } catch (err) {
          console.error('Error reading state file:', err);
          sendJson(res, 500, { error: 'Failed to read state' }, req.method);
        }
        return;
      }

      if (req.method === 'PUT') {
        let parsed;
        try {
          const body = await readRequestBody(req);
          parsed = JSON.parse(body);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { error: 'State payload exceeds 10 MB limit' });
            return;
          }
          sendJson(res, 400, { error: 'Invalid JSON request body' });
          return;
        }

        if (!parsed || !Array.isArray(parsed.users) || parsed.users.length === 0) {
          sendJson(res, 400, { error: 'Invalid state payload: non-empty users array required' });
          return;
        }

        if (
          parsed.baseRevision !== undefined &&
          (!Number.isInteger(parsed.baseRevision) || parsed.baseRevision < 0)
        ) {
          sendJson(res, 400, { error: 'Invalid baseRevision: expected a non-negative integer' });
          return;
        }

        if (parsed.baseUpdatedAt !== undefined && typeof parsed.baseUpdatedAt !== 'string') {
          sendJson(res, 400, { error: 'Invalid baseUpdatedAt: expected a string' });
          return;
        }

        if (parsed.clearRecovery !== undefined && typeof parsed.clearRecovery !== 'boolean') {
          sendJson(res, 400, { error: 'Invalid clearRecovery: expected a boolean' });
          return;
        }

        try {
          const outcome = await enqueueStateWrite(() => {
            const current = readPersistedState();
            // After a backup is restored, revision numbers are used again for different data, so
            // the save time has to match too (older clients don't send it)
            const basedOnCurrent =
              !current ||
              (parsed.baseRevision === current.revision &&
                (parsed.baseUpdatedAt === undefined || parsed.baseUpdatedAt === current.updatedAt));
            if (!basedOnCurrent) {
              return { conflict: true, state: current };
            }

            const nextRevision = (current ? current.revision : 0) + 1;
            const updatedAt = new Date().toISOString();
            const keepRecovery = parsed.clearRecovery !== true;
            const record = {
              users: parsed.users,
              revision: nextRevision,
              updatedAt,
              storeId: current?.storeId ?? crypto.randomUUID(),
              ...(keepRecovery && current?.recoveredAt ? { recoveredAt: current.recoveredAt } : {}),
              ...(keepRecovery && current?.recoveredRevision !== undefined
                ? { recoveredRevision: current.recoveredRevision }
                : {}),
            };

            fs.mkdirSync(DATA_DIR, { recursive: true });
            // Keep the previous good state as a backup before replacing it
            if (current) {
              writeFileDurably(STATE_BACKUP_FILE, JSON.stringify(current, null, 2));
            }
            writeFileDurably(STATE_FILE, JSON.stringify(record, null, 2));
            return { conflict: false, revision: nextRevision, updatedAt, storeId: record.storeId };
          });

          if (outcome.conflict) {
            sendJson(res, 409, {
              error: 'State was updated on another device',
              state: outcome.state,
            });
            return;
          }

          sendJson(res, 200, {
            ok: true,
            revision: outcome.revision,
            updatedAt: outcome.updatedAt,
            storeId: outcome.storeId,
          });
        } catch (err) {
          console.error('Error saving state file:', err);
          sendJson(res, 500, { error: 'Failed to save state to disk' });
        }
        return;
      }

      sendText(res, 405, 'Method Not Allowed', req.method);
      return;
    }

    // Unknown API routes return 404 JSON rather than SPA HTML
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'API endpoint not found' }, req.method);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, 'Method Not Allowed', req.method);
      return;
    }

    // Static file resolution with strict root boundary check
    const relativeTarget = pathname.replace(/^\/+/, '') || 'index.html';
    const candidate = path.resolve(DIST_ROOT, relativeTarget);
    const withinDist =
      candidate === DIST_ROOT || candidate.startsWith(DIST_ROOT + path.sep);

    if (!withinDist) {
      sendText(res, 403, 'Forbidden', req.method);
      return;
    }

    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      serveStaticFile(res, candidate, pathname, req.method);
      return;
    }

    // Missing static assets (e.g. stale hashed JS/CSS chunks) should 404 instead of returning HTML
    if (pathname.startsWith('/assets/') || path.extname(pathname) !== '') {
      sendText(res, 404, 'Not Found', req.method);
      return;
    }

    // SPA navigation fallback
    serveStaticFile(res, path.join(DIST_ROOT, 'index.html'), '/index.html', req.method);
  } catch (err) {
    console.error('Unhandled request error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal Server Error' });
    } else {
      res.end();
    }
  }
});

function shutdown(signal) {
  console.log(`[PepiLog] Received ${signal}, shutting down gracefully...`);
  const forceTimer = setTimeout(() => process.exit(0), 3000);
  forceTimer.unref();
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    `[PepiLog] Home Assistant Add-on listening on http://0.0.0.0:${PORT} (persistence: ${
      persistOnServer ? STATE_FILE : 'disabled'
    }, ingressOnly: ${ingressOnly})`
  );
});
