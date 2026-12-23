/**
 * Drop-in KBaaS (KaedeBot) contract server for gmalysa/ld2l.
 * Zero external dependencies — runs on Node.js 18+.
 *
 * Implements the exact 3 endpoints lib/lobbies.js calls:
 *   GET  /lobbies?key=<key>
 *   POST /lobbies/create
 *   POST /lobbies/remove
 * Plus:
 *   GET  /health
 *   GET  /outbox?key=<key> (authenticated view of pending/failed webhooks)
 *   POST /mock/state       (mock driver only: advance state for testing)
 *   POST /mock/complete    (mock driver only: fires full RESULTS_FORMAT_KAEDEBOT state=5 webhook)
 *
 * Driver mode (env KB_DRIVER):
 *   mock    (default) — persistent/in-memory lobby state machine + retry outbox for safe testing
 *   dota-gc           — honest 501 adapter (see drivers/dota_gc.js for real Steam/GC requirements)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');
const dotaGcDriver = require('./drivers/dota_gc.js');

const KB_STATE = {
  CREATED: 0,
  CREATING: 1,
  FAILED: 2,
  REMOVED: 3,
  STARTED: 4,
  COMPLETE: 5
};

const PORT = parseInt(process.env.KB_PORT || '8200', 10);
const API_KEY = process.env.KB_API_KEY || '';
const DRIVER_MODE = (process.env.KB_DRIVER || 'mock').toLowerCase();
const AUTO_WEBHOOK = process.env.KB_AUTO_WEBHOOK !== '0';
const STATE_FILE = process.env.KB_STATE_FILE || '';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(payload);
}

function toAccountId32(steamId) {
  try {
    const big = BigInt(steamId);
    const base = BigInt('76561197960265728');
    if (big > base) return Number(big - base);
    const num = Number(big);
    if (Number.isFinite(num) && num > 0) return num;
  } catch (_) {}
  return 0;
}

function buildCompletePayload(entry, opts = {}) {
  const dotaMatchId = String(opts.matchId || Math.floor(8900000000 + Math.random() * 99999999));
  const radiantWins = opts.winner !== 'dire';
  const picksBans = [];
  const players = [];

  entry.members.forEach((m, idx) => {
    const heroId = idx + 1;
    const isRadiant = m.team === 0;
    const accountId = toAccountId32(m.id) || (idx + 1000);
    picksBans.push({
      isPick: true,
      heroId,
      team: m.team,
      order: idx
    });
    players.push({
      accountId,
      heroId,
      heroPickOrder: idx,
      kills: isRadiant ? 6 : 4,
      deaths: isRadiant ? 4 : 6,
      assists: isRadiant ? 11 : 7,
      lastHits: 120 + idx * 15,
      denies: 8 + idx,
      level: 18 + (idx % 6),
      XPPerMin: 520 + idx * 18,
      goldPerMin: 460 + idx * 20,
      netWorth: 14500 + idx * 900,
      heroDamage: 18000 + idx * 1200,
      heroHealing: idx % 3 === 0 ? 2400 : 0,
      towerDamage: 1500 + idx * 350,
      item0: 1,
      item1: 63,
      item2: 108,
      item3: 116,
      item4: 0,
      item5: 0,
      item6: 0,
      item7: 0,
      item8: 0,
      additionalUnitsInventory: []
    });
  });

  return {
    dotaMatchId,
    payload: {
      ident: entry.ident,
      state: KB_STATE.COMPLETE,
      reason: opts.reason || 'Mock match complete',
      match: {
        match: {
          matchId: dotaMatchId,
          matchOutcome: radiantWins ? 'k_EMatchOutcome_RadiantVictory' : 'k_EMatchOutcome_DireVictory',
          picksBans,
          players
        }
      }
    }
  };
}

function createBotServer(opts = {}) {
  const apiKey = opts.apiKey !== undefined ? opts.apiKey : API_KEY;
  const driverMode = (opts.driverMode || DRIVER_MODE).toLowerCase();
  const autoWebhook = opts.autoWebhook !== undefined ? opts.autoWebhook : AUTO_WEBHOOK;
  const stateFile = opts.stateFile !== undefined ? opts.stateFile : STATE_FILE;
  const retryDelaysMs = Array.isArray(opts.retryDelaysMs) ? opts.retryDelaysMs : [250, 1000, 3000];
  const maxRetries = opts.maxRetries !== undefined ? opts.maxRetries : retryDelaysMs.length + 1;

  const lobbies = new Map();
  let outbox = [];
  let retryTimer = null;
  let flushing = false;

  function loadState() {
    if (!stateFile) return;
    try {
      if (!fs.existsSync(stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (Array.isArray(raw.lobbies)) {
        raw.lobbies.forEach(entry => {
          if (entry && entry.ident) lobbies.set(entry.ident, entry);
        });
      }
      if (Array.isArray(raw.outbox)) {
        outbox = raw.outbox;
      }
    } catch (err) {
      console.error(`[kbaas-bot] failed to load state file ${stateFile}: ${err.message}`);
    }
  }

  function saveState() {
    if (!stateFile) return;
    try {
      const dir = path.dirname(stateFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${stateFile}.tmp`;
      const snapshot = {
        savedAt: new Date().toISOString(),
        lobbies: Array.from(lobbies.values()),
        outbox
      };
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch (err) {
      console.error(`[kbaas-bot] failed to save state file ${stateFile}: ${err.message}`);
    }
  }

  loadState();
  if (autoWebhook && outbox.some(i => !i.deadLetter)) {
    scheduleFlush(100);
  }

  function checkKey(supplied) {
    if (opts.allowEmptyKey && !apiKey) return true;
    if (typeof apiKey !== 'string' || apiKey.length === 0) return false;
    if (typeof supplied !== 'string') return false;
    // Trim leading space to stay compatible with unpatched upstream lib/lobbies.js:199
    const cleaned = supplied.trim();
    const a = Buffer.from(cleaned, 'utf8');
    const b = Buffer.from(apiKey, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  async function postOnce(hookUrl, payload) {
    const res = await fetch(hookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ key: apiKey }, payload))
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }
    return { ok: true, status: res.status };
  }

  function scheduleFlush(delayMs) {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      flushOutbox().catch(() => {});
    }, Math.max(10, delayMs));
    if (typeof retryTimer.unref === 'function') retryTimer.unref();
  }

  async function flushOutbox() {
    if (!autoWebhook || outbox.length === 0 || flushing) {
      return { flushed: 0, remaining: outbox.length };
    }
    flushing = true;
    try {
      const now = Date.now();
      const snapshot = outbox.slice();
      const processedIds = new Set(snapshot.map(i => i.id));
      const remaining = [];
      let flushed = 0;

      for (const item of snapshot) {
        if (item.deadLetter || item.nextAttemptAt > now) {
          remaining.push(item);
          continue;
        }
        try {
          const result = await postOnce(item.hookUrl, item.payload);
          if (result.ok) {
            flushed += 1;
            continue;
          }
          item.attempts += 1;
          item.lastError = result.error;
        } catch (err) {
          item.attempts += 1;
          item.lastError = err.message;
        }

        if (item.attempts < maxRetries) {
          const delay = retryDelaysMs[Math.min(item.attempts - 1, retryDelaysMs.length - 1)] || 1000;
          item.nextAttemptAt = Date.now() + delay;
          remaining.push(item);
          scheduleFlush(delay);
        } else {
          item.deadLetter = true;
          remaining.push(item);
        }
      }

      const newlyQueued = outbox.filter(i => !processedIds.has(i.id));
      outbox = remaining.concat(newlyQueued);
      saveState();
      return { flushed, remaining: outbox.length };
    } finally {
      flushing = false;
    }
  }

  async function emitWithRetry(hookUrl, payload) {
    if (!hookUrl || !autoWebhook) return { skipped: true };
    try {
      const result = await postOnce(hookUrl, payload);
      if (result.ok) return result;
      const delay = retryDelaysMs[0] || 250;
      outbox.push({
        id: crypto.randomUUID(),
        ident: payload.ident,
        state: payload.state,
        hookUrl,
        payload,
        attempts: 1,
        nextAttemptAt: Date.now() + delay,
        lastError: result.error,
        deadLetter: false,
        createdAt: new Date().toISOString()
      });
      saveState();
      scheduleFlush(delay);
      return { ok: false, queued: true, status: result.status, error: result.error };
    } catch (err) {
      const delay = retryDelaysMs[0] || 250;
      outbox.push({
        id: crypto.randomUUID(),
        ident: payload.ident,
        state: payload.state,
        hookUrl,
        payload,
        attempts: 1,
        nextAttemptAt: Date.now() + delay,
        lastError: err.message,
        deadLetter: false,
        createdAt: new Date().toISOString()
      });
      saveState();
      scheduleFlush(delay);
      return { ok: false, queued: true, error: err.message };
    }
  }

  function isActiveLobby(entry) {
    return (
      entry.state === KB_STATE.CREATED ||
      entry.state === KB_STATE.CREATING ||
      entry.state === KB_STATE.STARTED
    );
  }

  function toPublicLobby(entry) {
    return {
      ident: entry.ident,
      name: entry.name,
      state: entry.state,
      reason: entry.reason,
      tournament: entry.tournament,
      config: entry.config,
      lobby: {
        members: entry.members
      }
    };
  }

  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const reqPath = parsed.pathname;

    if (req.method === 'GET' && reqPath === '/health') {
      const activeCount = Array.from(lobbies.values()).filter(isActiveLobby).length;
      return sendJson(res, 200, {
        ok: true,
        driver: driverMode,
        persistence: Boolean(stateFile),
        activeLobbies: activeCount,
        totalLobbies: lobbies.size,
        pendingOutbox: outbox.filter(i => !i.deadLetter).length,
        deadLetterOutbox: outbox.filter(i => i.deadLetter).length
      });
    }

    // 1. GET /lobbies?key=<key>
    if (req.method === 'GET' && reqPath === '/lobbies') {
      const supplied = parsed.searchParams.get('key');
      if (!checkKey(supplied)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      if (driverMode === 'dota-gc') {
        const resStub = dotaGcDriver.listLobbies();
        return sendJson(res, resStub.status, resStub.body);
      }
      const list = Array.from(lobbies.values())
        .filter(isActiveLobby)
        .map(toPublicLobby);
      return sendJson(res, 200, { lobbies: list });
    }

    // Authenticated outbox inspection
    if (req.method === 'GET' && reqPath === '/outbox') {
      const supplied = parsed.searchParams.get('key');
      if (!checkKey(supplied)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      return sendJson(res, 200, {
        items: outbox.map(({ hookUrl, ident, state, attempts, lastError, deadLetter, createdAt }) => ({
          ident, state, hookUrl, attempts, lastError, deadLetter, createdAt
        }))
      });
    }

    // 2. POST /lobbies/create
    if (req.method === 'POST' && reqPath === '/lobbies/create') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
      if (!checkKey(body && body.key)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      if (!body.ident || !Array.isArray(body.teams) || body.teams.length !== 2) {
        return sendJson(res, 400, { error: 'Must provide ident and exactly 2 teams' });
      }
      if (
        !Array.isArray(body.teams[0].players) || body.teams[0].players.length !== 5 ||
        !Array.isArray(body.teams[1].players) || body.teams[1].players.length !== 5
      ) {
        return sendJson(res, 400, { error: 'Both teams must have exactly 5 players' });
      }
      if (!body.teams[0].captain || !body.teams[1].captain) {
        return sendJson(res, 400, { error: 'Both teams must specify a captain' });
      }

      if (driverMode === 'dota-gc') {
        const resStub = dotaGcDriver.createLobby(body);
        return sendJson(res, resStub.status, resStub.body);
      }

      const ident = String(body.ident);
      const existing = lobbies.get(ident);
      if (existing && isActiveLobby(existing)) {
        return sendJson(res, 409, {
          error: `Lobby "${ident}" is already active (state=${existing.state}).`
        });
      }

      const members = [
        ...body.teams[0].players.map(id => ({ id: String(id), team: 0 })),
        ...body.teams[1].players.map(id => ({ id: String(id), team: 1 }))
      ];
      const now = new Date().toISOString();
      const entry = {
        ident,
        name: String(body.name || ident),
        password: String(body.password || 'ld2l'),
        hook: body.hook ? String(body.hook) : '',
        tournament: Number.isFinite(Number(body.tournament)) ? Number(body.tournament) : 0,
        config: (body.config && typeof body.config === 'object') ? body.config : {},
        teams: body.teams,
        members,
        state: KB_STATE.CREATED,
        reason: 'Mock lobby created (ready for testing)',
        createdAt: now,
        updatedAt: now
      };
      lobbies.set(entry.ident, entry);
      saveState();

      await emitWithRetry(entry.hook, {
        ident: entry.ident,
        state: KB_STATE.CREATED,
        reason: entry.reason
      });

      return sendJson(res, 200, {
        ok: true,
        ident: entry.ident,
        state: entry.state,
        tournament: entry.tournament,
        config: entry.config,
        driver: driverMode
      });
    }

    // 3. POST /lobbies/remove
    if (req.method === 'POST' && reqPath === '/lobbies/remove') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
      if (!checkKey(body && body.key)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      if (driverMode === 'dota-gc') {
        const resStub = dotaGcDriver.removeLobby(body);
        return sendJson(res, resStub.status, resStub.body);
      }
      const entry = lobbies.get(String(body.ident || ''));
      if (!entry) {
        return sendJson(res, 404, { error: 'Lobby not found' });
      }
      if (entry.state >= KB_STATE.STARTED) {
        return sendJson(res, 409, {
          error: `Cannot remove lobby "${entry.ident}" in state=${entry.state} (already started or complete).`
        });
      }
      entry.state = KB_STATE.REMOVED;
      entry.reason = 'Removed via /lobbies/remove';
      entry.updatedAt = new Date().toISOString();
      saveState();

      await emitWithRetry(entry.hook, {
        ident: entry.ident,
        state: KB_STATE.REMOVED,
        reason: entry.reason
      });
      return sendJson(res, 200, { ok: true, ident: entry.ident, state: entry.state });
    }

    // 4. POST /mock/state — mock mode helper to transition lobby state (e.g., FAILED=2, STARTED=4)
    if (req.method === 'POST' && reqPath === '/mock/state') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
      if (driverMode !== 'mock') {
        return sendJson(res, 404, { error: 'Mock endpoint disabled outside mock mode' });
      }
      if (!checkKey(body && body.key)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      const entry = lobbies.get(String(body.ident || ''));
      if (!entry) {
        return sendJson(res, 404, { error: 'Lobby not found' });
      }
      const nextState = Number(body.state);
      if (!Object.values(KB_STATE).includes(nextState)) {
        return sendJson(res, 400, { error: 'Invalid KB state' });
      }
      entry.state = nextState;
      entry.reason = body.reason ? String(body.reason) : `State transitioned to ${nextState}`;
      entry.updatedAt = new Date().toISOString();
      saveState();

      const hookResult = await emitWithRetry(entry.hook, {
        ident: entry.ident,
        state: entry.state,
        reason: entry.reason
      });
      return sendJson(res, 200, { ok: true, ident: entry.ident, state: entry.state, hookResult });
    }

    // 5. POST /mock/complete — emits full RESULTS_FORMAT_KAEDEBOT state=5 webhook
    if (req.method === 'POST' && reqPath === '/mock/complete') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
      if (driverMode !== 'mock') {
        return sendJson(res, 404, { error: 'Mock endpoint disabled outside mock mode' });
      }
      if (!checkKey(body && body.key)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      const entry = lobbies.get(String(body.ident || ''));
      if (!entry) {
        return sendJson(res, 404, { error: 'Lobby not found' });
      }
      const { dotaMatchId, payload } = buildCompletePayload(entry, {
        matchId: body.matchId,
        winner: body.winner,
        reason: body.reason
      });
      entry.state = KB_STATE.COMPLETE;
      entry.reason = payload.reason;
      entry.dotaMatchId = dotaMatchId;
      entry.updatedAt = new Date().toISOString();
      saveState();

      const hookResult = await emitWithRetry(entry.hook, payload);
      return sendJson(res, 200, { ok: true, ident: entry.ident, dotaMatchId, hookResult });
    }

    return sendJson(res, 404, { error: 'Not found' });
  });

  return { server, lobbies, flushOutbox };
}

if (require.main === module) {
  if (!API_KEY && process.env.KB_ALLOW_EMPTY_KEY !== '1') {
    console.error('[kbaas-bot] ERROR: KB_API_KEY env var is required (or set KB_ALLOW_EMPTY_KEY=1 for local dev).');
    process.exit(1);
  }
  const { server } = createBotServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[kbaas-bot] listening on http://127.0.0.1:${PORT} (driver=${DRIVER_MODE}, persist=${Boolean(STATE_FILE)})`);
  });
}

module.exports = { createBotServer, KB_STATE, buildCompletePayload };
