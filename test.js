'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createBotServer, KB_STATE } = require('./server.js');

const TEST_KEY = 'test-kbaas-secret-123';

const REQUIRED_KB_PLAYER_KEYS = [
  'accountId',
  'heroId',
  'heroPickOrder',
  'kills',
  'deaths',
  'assists',
  'lastHits',
  'denies',
  'level',
  'XPPerMin',
  'goldPerMin',
  'netWorth',
  'heroDamage',
  'heroHealing',
  'towerDamage',
  'item0', 'item1', 'item2', 'item3', 'item4', 'item5', 'item6', 'item7', 'item8',
  'additionalUnitsInventory'
];

async function startFixture(opts = {}) {
  const receivedHooks = [];
  let failNextCount = opts.failNextCount || 0;

  const hookSrv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      if (failNextCount > 0) {
        failNextCount -= 1;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'simulated transient outage' }));
        return;
      }
      receivedHooks.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise(r => hookSrv.listen(0, '127.0.0.1', r));
  const hookPort = hookSrv.address().port;

  const bot = createBotServer(Object.assign({
    apiKey: TEST_KEY,
    driverMode: 'mock',
    autoWebhook: true,
    retryDelaysMs: [20, 40],
    maxRetries: 3
  }, opts.botOpts || {}));

  await new Promise(r => bot.server.listen(0, '127.0.0.1', r));
  const botPort = bot.server.address().port;

  return {
    baseUrl: `http://127.0.0.1:${botPort}`,
    hookUrl: `http://127.0.0.1:${hookPort}/lobbies/results`,
    receivedHooks,
    flushOutbox: bot.flushOutbox,
    close: async () => {
      await new Promise(r => bot.server.close(r));
      await new Promise(r => hookSrv.close(r));
    }
  };
}

function makeTeams(offset = 1) {
  const s64 = i => String(BigInt('76561198000000000') + BigInt(i));
  const t0 = [0, 1, 2, 3, 4].map(i => s64(offset + i));
  const t1 = [5, 6, 7, 8, 9].map(i => s64(offset + i));
  return [
    { captain: t0[0], players: t0 },
    { captain: t1[0], players: t1 }
  ];
}

test('full KBaaS contract: auth, stray space, config, dup guard, remove guard, FAILED hiding, full state=5 stats', async () => {
  const fx = await startFixture();
  try {
    // 1. Health check
    const h = await fetch(`${fx.baseUrl}/health`).then(r => r.json());
    assert.equal(h.ok, true);
    assert.equal(h.driver, 'mock');

    // 2. Rejects missing/wrong key
    assert.equal((await fetch(`${fx.baseUrl}/lobbies`)).status, 401);
    assert.equal((await fetch(`${fx.baseUrl}/lobbies?key=wrong`)).status, 401);
    assert.equal((await fetch(`${fx.baseUrl}/outbox`)).status, 401);

    // 3. Accepts unpatched upstream stray space in '/lobbies?key= <key>'
    const okSpace = await fetch(`${fx.baseUrl}/lobbies?key=%20${TEST_KEY}`);
    assert.equal(okSpace.status, 200);
    assert.deepEqual((await okSpace.json()).lobbies, []);

    // 4. Creates lobby even without Content-Type: application/json and preserves config + tournament
    const createBody = {
      key: TEST_KEY,
      ident: 'ld2l-match-42',
      name: 'LD2L - Radiant vs Dire',
      hook: fx.hookUrl,
      tournament: 12345,
      config: { selection_priority_rules: 1 },
      teams: makeTeams(1)
    };
    const createRes = await fetch(`${fx.baseUrl}/lobbies/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(createBody)
    });
    assert.equal(createRes.status, 200);
    const createdJson = await createRes.json();
    assert.equal(createdJson.tournament, 12345);
    assert.deepEqual(createdJson.config, { selection_priority_rules: 1 });
    assert.equal(fx.receivedHooks.length, 1);
    assert.equal(fx.receivedHooks[0].state, KB_STATE.CREATED);

    // 5. Duplicate active ident rejected with 409 Conflict
    const dupRes = await fetch(`${fx.baseUrl}/lobbies/create`, {
      method: 'POST',
      body: JSON.stringify(createBody)
    });
    assert.equal(dupRes.status, 409);

    // 6. GET /lobbies lists the active lobby with config & tournament
    const listData = await fetch(`${fx.baseUrl}/lobbies?key=${TEST_KEY}`).then(r => r.json());
    assert.equal(listData.lobbies.length, 1);
    assert.equal(listData.lobbies[0].ident, 'ld2l-match-42');
    assert.equal(listData.lobbies[0].tournament, 12345);
    assert.deepEqual(listData.lobbies[0].config, { selection_priority_rules: 1 });
    assert.equal(listData.lobbies[0].lobby.members.length, 10);

    // 7. Transition to STARTED blocks /lobbies/remove with 409 Conflict
    const startRes = await fetch(`${fx.baseUrl}/mock/state`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-42', state: KB_STATE.STARTED })
    });
    assert.equal(startRes.status, 200);
    const blockedRm = await fetch(`${fx.baseUrl}/lobbies/remove`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-42' })
    });
    assert.equal(blockedRm.status, 409);

    // 8. Complete webhook emits ALL fields required by lib/lobbies.js _propHandlers & isSwapNeeded
    const comp = await fetch(`${fx.baseUrl}/mock/complete`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-42', matchId: '9000000042', winner: 'radiant' })
    }).then(r => r.json());
    assert.equal(comp.ok, true);
    const completeHook = fx.receivedHooks.find(h => h.state === KB_STATE.COMPLETE);
    assert.ok(completeHook, 'Expected state=5 webhook');
    assert.equal(completeHook.match.match.matchOutcome, 'k_EMatchOutcome_RadiantVictory');
    assert.equal(completeHook.match.match.picksBans.length, 10);
    assert.equal(completeHook.match.match.players.length, 10);

    // Verify every player maps cleanly to picksBans (never undefined.team crash) & carries all 25 handler keys
    for (const p of completeHook.match.match.players) {
      for (const k of REQUIRED_KB_PLAYER_KEYS) {
        assert.ok(Object.prototype.hasOwnProperty.call(p, k), `Missing required KB field: ${k}`);
      }
      const pick = completeHook.match.match.picksBans.find(pb => pb.heroId === p.heroId);
      assert.ok(pick && (pick.team === 0 || pick.team === 1), `Missing picksBans team for heroId ${p.heroId}`);
    }

    // 9. FAILED (state=2) lobby is hidden from GET /lobbies
    await fetch(`${fx.baseUrl}/lobbies/create`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-43', hook: fx.hookUrl, teams: makeTeams(20) })
    });
    await fetch(`${fx.baseUrl}/mock/state`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-43', state: KB_STATE.FAILED, reason: 'No-show' })
    });
    const afterFail = await fetch(`${fx.baseUrl}/lobbies?key=${TEST_KEY}`).then(r => r.json());
    assert.equal(afterFail.lobbies.length, 0);

    // 10. Normal CREATED lobby can still be removed
    await fetch(`${fx.baseUrl}/lobbies/create`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-44', hook: fx.hookUrl, teams: makeTeams(40) })
    });
    const rm = await fetch(`${fx.baseUrl}/lobbies/remove`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-44' })
    });
    assert.equal(rm.status, 200);
    assert.equal((await rm.json()).state, KB_STATE.REMOVED);
  } finally {
    await fx.close();
  }
});

test('persistence + webhook retry outbox survive restart and deliver on recovery', async () => {
  const tmpFile = path.join(os.tmpdir(), `ld2l-kbaas-state-${Date.now()}.json`);
  const fx = await startFixture({ failNextCount: 1, botOpts: { stateFile: tmpFile } });
  try {
    // First webhook fails with 500 -> queued in outbox
    const res = await fetch(`${fx.baseUrl}/lobbies/create`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-99', hook: fx.hookUrl, teams: makeTeams(100) })
    });
    assert.equal(res.status, 200);
    assert.equal(fx.receivedHooks.length, 0);

    // Retry delivers cleanly
    await new Promise(r => setTimeout(r, 80));
    await fx.flushOutbox();
    assert.equal(fx.receivedHooks.length, 1);
    assert.equal(fx.receivedHooks[0].ident, 'ld2l-match-99');

    // Restart a fresh server pointing at the same state file -> lobby still present
    await fx.close();
    const bot2 = createBotServer({ apiKey: TEST_KEY, driverMode: 'mock', stateFile: tmpFile });
    assert.equal(bot2.lobbies.has('ld2l-match-99'), true);
    assert.equal(bot2.lobbies.get('ld2l-match-99').state, KB_STATE.CREATED);
  } finally {
    await fx.close().catch(() => {});
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('dota-gc driver returns honest 501 with explicit Steam/GC requirements', async () => {
  const fx = await startFixture({ botOpts: { driverMode: 'dota-gc' } });
  try {
    for (const [method, url, body] of [
      ['GET', `${fx.baseUrl}/lobbies?key=${TEST_KEY}`, undefined],
      ['POST', `${fx.baseUrl}/lobbies/create`, JSON.stringify({ key: TEST_KEY, ident: 'x', teams: makeTeams(1) })],
      ['POST', `${fx.baseUrl}/lobbies/remove`, JSON.stringify({ key: TEST_KEY, ident: 'x' })]
    ]) {
      const r = await fetch(url, { method, body });
      assert.equal(r.status, 501);
      const j = await r.json();
      assert.ok(Array.isArray(j.requires) && j.requires.length >= 3);
    }
  } finally {
    await fx.close();
  }
});
