'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createBotServer, KB_STATE } = require('./server.js');

const TEST_KEY = 'test-kbaas-secret-123';

async function startFixture() {
  const receivedHooks = [];
  const hookSrv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      receivedHooks.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise(r => hookSrv.listen(0, '127.0.0.1', r));
  const hookPort = hookSrv.address().port;

  const { server: botSrv } = createBotServer({ apiKey: TEST_KEY, driverMode: 'mock', autoWebhook: true });
  await new Promise(r => botSrv.listen(0, '127.0.0.1', r));
  const botPort = botSrv.address().port;

  return {
    baseUrl: `http://127.0.0.1:${botPort}`,
    hookUrl: `http://127.0.0.1:${hookPort}/lobbies/results`,
    receivedHooks,
    close: async () => {
      await new Promise(r => botSrv.close(r));
      await new Promise(r => hookSrv.close(r));
    }
  };
}

test('full KBaaS lifecycle: auth fail-closed, stray space, create, list, complete webhook, remove', async () => {
  const fx = await startFixture();
  try {
    // 1. Health check
    const h = await fetch(`${fx.baseUrl}/health`).then(r => r.json());
    assert.equal(h.ok, true);
    assert.equal(h.driver, 'mock');

    // 2. Rejects missing/wrong key on GET /lobbies
    assert.equal((await fetch(`${fx.baseUrl}/lobbies`)).status, 401);
    assert.equal((await fetch(`${fx.baseUrl}/lobbies?key=wrong`)).status, 401);

    // 3. Accepts unpatched upstream stray space in '/lobbies?key= <key>'
    const okSpace = await fetch(`${fx.baseUrl}/lobbies?key=%20${TEST_KEY}`);
    assert.equal(okSpace.status, 200);
    assert.deepEqual((await okSpace.json()).lobbies, []);

    // 4. Creates lobby even when caller omits Content-Type: application/json (upstream request bug)
    const createRes = await fetch(`${fx.baseUrl}/lobbies/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({
        key: TEST_KEY,
        ident: 'ld2l-match-42',
        name: 'LD2L - Radiant vs Dire',
        hook: fx.hookUrl,
        teams: [
          { captain: '76561198000000001', players: ['76561198000000001','76561198000000002','76561198000000003','76561198000000004','76561198000000005'] },
          { captain: '76561198000000006', players: ['76561198000000006','76561198000000007','76561198000000008','76561198000000009','76561198000000010'] }
        ]
      })
    });
    assert.equal(createRes.status, 200);
    assert.equal(fx.receivedHooks.length, 1);
    assert.equal(fx.receivedHooks[0].state, KB_STATE.CREATED);
    assert.equal(fx.receivedHooks[0].ident, 'ld2l-match-42');

    // 5. GET /lobbies lists the active lobby
    const listData = await fetch(`${fx.baseUrl}/lobbies?key=${TEST_KEY}`).then(r => r.json());
    assert.equal(listData.lobbies.length, 1);
    assert.equal(listData.lobbies[0].ident, 'ld2l-match-42');
    assert.equal(listData.lobbies[0].lobby.members.length, 10);

    // 6. Complete webhook emits exact RESULTS_FORMAT_KAEDEBOT payload
    const comp = await fetch(`${fx.baseUrl}/mock/complete`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-42', matchId: '9000000042', winner: 'radiant' })
    }).then(r => r.json());
    assert.equal(comp.ok, true);
    assert.equal(fx.receivedHooks.length, 2);
    assert.equal(fx.receivedHooks[1].state, KB_STATE.COMPLETE);
    assert.equal(fx.receivedHooks[1].match.match.matchOutcome, 'k_EMatchOutcome_RadiantVictory');
    assert.equal(fx.receivedHooks[1].match.match.players.length, 10);
    assert.equal(fx.receivedHooks[1].match.match.picksBans.length, 10);

    // 7. Create a second lobby and remove it via /lobbies/remove
    await fetch(`${fx.baseUrl}/lobbies/create`, {
      method: 'POST',
      body: JSON.stringify({
        key: TEST_KEY,
        ident: 'ld2l-match-43',
        hook: fx.hookUrl,
        teams: [
          { captain: '1', players: ['1','2','3','4','5'] },
          { captain: '6', players: ['6','7','8','9','10'] }
        ]
      })
    });
    const rm = await fetch(`${fx.baseUrl}/lobbies/remove`, {
      method: 'POST',
      body: JSON.stringify({ key: TEST_KEY, ident: 'ld2l-match-43' })
    });
    assert.equal(rm.status, 200);
    assert.equal((await rm.json()).state, KB_STATE.REMOVED);
  } finally {
    await fx.close();
  }
});
