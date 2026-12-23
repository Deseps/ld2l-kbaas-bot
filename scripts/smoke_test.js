'use strict';

/**
 * One-command post-deploy smoke test for LD2L KBaaS Bot.
 * Usage:
 *   node scripts/smoke_test.js <baseUrl> <apiKey>
 */

const assert = require('node:assert');

async function main() {
  const baseUrl = (process.argv[2] || '').replace(/\/+$/, '');
  const apiKey = process.argv[3] || process.env.KB_API_KEY || '';
  if (!baseUrl || !apiKey) {
    console.error('Usage: KB_API_KEY=<key> node scripts/smoke_test.js <baseUrl> [apiKey]');
    process.exit(1);
  }

  // 1. Health check
  const health = await fetch(`${baseUrl}/health`).then(r => r.json());
  assert.equal(health.ok, true, 'health.ok must be true');
  console.log(`OK health (driver=${health.driver}, persistence=${health.persistence})`);

  // 2. Auth fail-closed check
  const unauth = await fetch(`${baseUrl}/lobbies`);
  assert.equal(unauth.status, 401, 'unauthenticated /lobbies must return 401');
  console.log('OK auth fail-closed (401)');

  // If still on mock driver, test full create -> list -> remove cycle
  if (health.driver === 'mock') {
    const ident = `smoke-test-${Date.now()}`;
    const createRes = await fetch(`${baseUrl}/lobbies/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: apiKey,
        ident,
        name: 'LD2L Smoke Test',
        teams: [
          { captain: '76561198000000001', players: ['76561198000000001','76561198000000002','76561198000000003','76561198000000004','76561198000000005'] },
          { captain: '76561198000000006', players: ['76561198000000006','76561198000000007','76561198000000008','76561198000000009','76561198000000010'] }
        ]
      })
    });
    assert.equal(createRes.status, 200, `expected 200 on create, got ${createRes.status}`);
    console.log(`OK create (${ident})`);

    const listRes = await fetch(`${baseUrl}/lobbies?key=${encodeURIComponent(apiKey)}`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.ok(listData.lobbies.some(l => l.ident === ident), 'smoke lobby missing from GET /lobbies');
    console.log('OK list');

    const rmRes = await fetch(`${baseUrl}/lobbies/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: apiKey, ident })
    });
    assert.equal(rmRes.status, 200, `expected 200 on remove, got ${rmRes.status}`);
    console.log('OK remove');
  } else {
    console.log(`INFO driver=${health.driver} — skipping mock create/list/remove cycle`);
  }

  console.log('SMOKE_TEST=PASS');
}

main().catch(err => {
  console.error('SMOKE_TEST=FAIL:', err.message);
  process.exit(1);
});
