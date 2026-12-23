/**
 * Drop-in KBaaS (KaedeBot) replacement HTTP server for gmalysa/ld2l.
 * Zero external dependencies — runs on Node.js 18+.
 *
 * Implements the exact 3 endpoints lib/lobbies.js calls:
 *   GET  /lobbies?key=<key>
 *   POST /lobbies/create
 *   POST /lobbies/remove
 * Plus:
 *   GET  /health
 *   POST /mock/complete   (mock driver only: fires a state=5 webhook back to LD2L)
 *
 * Driver mode (env KB_DRIVER):
 *   mock    (default) — in-memory lobby state machine + webhook emitter for safe testing
 *   dota-gc           — adapter hook ready for a dedicated Steam account + Dota 2 GC client
 */

'use strict';

const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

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

// Fail closed if no API key configured (unless explicitly testing with KB_ALLOW_EMPTY_KEY=1)
function isValidKey(supplied) {
  if (process.env.KB_ALLOW_EMPTY_KEY === '1' && !API_KEY) return true;
  if (typeof API_KEY !== 'string' || API_KEY.length === 0) return false;
  if (typeof supplied !== 'string') return false;
  // Trim leading space to stay compatible with unpatched upstream lib/lobbies.js:199
  const cleaned = supplied.trim();
  const a = Buffer.from(cleaned, 'utf8');
  const b = Buffer.from(API_KEY, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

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

async function postWebhook(hookUrl, payload) {
  if (!hookUrl || !AUTO_WEBHOOK) return { skipped: true };
  try {
    const res = await fetch(hookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function createBotServer(opts = {}) {
  const apiKey = opts.apiKey !== undefined ? opts.apiKey : API_KEY;
  const driverMode = opts.driverMode || DRIVER_MODE;
  const autoWebhook = opts.autoWebhook !== undefined ? opts.autoWebhook : AUTO_WEBHOOK;
  const lobbies = new Map();

  function checkKey(supplied) {
    if (opts.allowEmptyKey && !apiKey) return true;
    if (typeof apiKey !== 'string' || apiKey.length === 0) return false;
    if (typeof supplied !== 'string') return false;
    const cleaned = supplied.trim();
    const a = Buffer.from(cleaned, 'utf8');
    const b = Buffer.from(apiKey, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  async function emit(hookUrl, payload) {
    if (!hookUrl || !autoWebhook) return { skipped: true };
    try {
      const res = await fetch(hookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      return { ok: res.ok, status: res.status };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  function toPublicLobby(entry) {
    return {
      ident: entry.ident,
      name: entry.name,
      state: entry.state,
      reason: entry.reason,
      lobby: {
        members: entry.members
      }
    };
  }

  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const path = parsed.pathname;

    if (req.method === 'GET' && path === '/health') {
      return sendJson(res, 200, {
        ok: true,
        driver: driverMode,
        activeLobbies: lobbies.size
      });
    }

    // 1. GET /lobbies?key=<key>
    if (req.method === 'GET' && path === '/lobbies') {
      const supplied = parsed.searchParams.get('key');
      if (!checkKey(supplied)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      const list = Array.from(lobbies.values())
        .filter(l => l.state < KB_STATE.COMPLETE && l.state !== KB_STATE.REMOVED)
        .map(toPublicLobby);
      return sendJson(res, 200, { lobbies: list });
    }

    // 2. POST /lobbies/create
    if (req.method === 'POST' && path === '/lobbies/create') {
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
        return sendJson(res, 501, {
          error: 'dota-gc driver requires live Steam bot credentials (STEAM_USER, STEAM_PASS). Use KB_DRIVER=mock for testing.'
        });
      }

      const members = [
        ...body.teams[0].players.map(id => ({ id: String(id), team: 0 })),
        ...body.teams[1].players.map(id => ({ id: String(id), team: 1 }))
      ];
      const entry = {
        ident: String(body.ident),
        name: String(body.name || body.ident),
        password: String(body.password || 'ld2l'),
        hook: body.hook || '',
        tournament: body.tournament || 0,
        teams: body.teams,
        members,
        state: KB_STATE.CREATED,
        reason: 'Mock lobby created (ready for testing)',
        createdAt: new Date().toISOString()
      };
      lobbies.set(entry.ident, entry);

      // Fire state=0 webhook back to LD2L (just like KaedeBot)
      await emit(entry.hook, {
        key: apiKey,
        ident: entry.ident,
        state: KB_STATE.CREATED,
        reason: entry.reason
      });

      return sendJson(res, 200, {
        ok: true,
        ident: entry.ident,
        state: entry.state,
        driver: driverMode
      });
    }

    // 3. POST /lobbies/remove
    if (req.method === 'POST' && path === '/lobbies/remove') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
      if (!checkKey(body && body.key)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      const entry = lobbies.get(String(body.ident || ''));
      if (!entry) {
        return sendJson(res, 404, { error: 'Lobby not found' });
      }
      entry.state = KB_STATE.REMOVED;
      entry.reason = 'Removed via /lobbies/remove';
      await emit(entry.hook, {
        key: apiKey,
        ident: entry.ident,
        state: KB_STATE.REMOVED,
        reason: entry.reason
      });
      return sendJson(res, 200, { ok: true, ident: entry.ident, state: entry.state });
    }

    // 4. POST /mock/complete — emits a RESULTS_FORMAT_KAEDEBOT state=5 webhook
    if (req.method === 'POST' && path === '/mock/complete') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
      if (!checkKey(body && body.key)) {
        return sendJson(res, 401, { error: 'Incorrect API key given' });
      }
      const entry = lobbies.get(String(body.ident || ''));
      if (!entry) {
        return sendJson(res, 404, { error: 'Lobby not found' });
      }
      const dotaMatchId = String(body.matchId || Math.floor(8900000000 + Math.random() * 99999999));
      const radiantWins = body.winner !== 'dire';
      const picksBans = [];
      const players = [];
      entry.members.forEach((m, idx) => {
        const heroId = idx + 1;
        // Convert Steam64 to accountId (32-bit) if numeric Steam64 provided
        let accountId = m.id;
        try {
          const big = BigInt(m.id);
          const base = BigInt('76561197960265728');
          if (big > base) accountId = String(big - base);
        } catch (_) {}
        picksBans.push({ isPick: true, heroId, team: m.team, order: idx });
        players.push({
          accountId: Number(accountId) || idx + 1000,
          heroId,
          kills: 5,
          deaths: 3,
          assists: 10
        });
      });
      entry.state = KB_STATE.COMPLETE;
      entry.reason = 'Mock match complete';
      const payload = {
        key: apiKey,
        ident: entry.ident,
        state: KB_STATE.COMPLETE,
        reason: entry.reason,
        match: {
          match: {
            matchId: dotaMatchId,
            matchOutcome: radiantWins ? 'k_EMatchOutcome_RadiantVictory' : 'k_EMatchOutcome_DireVictory',
            picksBans,
            players
          }
        }
      };
      const hookResult = await emit(entry.hook, payload);
      return sendJson(res, 200, { ok: true, ident: entry.ident, dotaMatchId, hookResult });
    }

    return sendJson(res, 404, { error: 'Not found' });
  });

  return { server, lobbies };
}

if (require.main === module) {
  if (!API_KEY && process.env.KB_ALLOW_EMPTY_KEY !== '1') {
    console.error('[kbaas-bot] ERROR: KB_API_KEY env var is required (or set KB_ALLOW_EMPTY_KEY=1 for local dev).');
    process.exit(1);
  }
  const { server } = createBotServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[kbaas-bot] listening on http://127.0.0.1:${PORT} (driver=${DRIVER_MODE})`);
  });
}

module.exports = { createBotServer, KB_STATE };
