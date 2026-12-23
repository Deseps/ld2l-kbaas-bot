'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { AccountPool, parseAccountsFromEnv } = require('./account_pool.js');
const { normalizeGcMatch } = require('./normalize_gc.js');

test('AccountPool acquires, prevents double-booking, caps capacity, and releases', () => {
  const pool = new AccountPool([
    { username: 'ld2l_bot_1' },
    { username: 'ld2l_bot_2' }
  ]);
  assert.deepEqual(pool.status(), { total: 2, busy: 0, available: 2 });
  assert.equal(pool.acquire('m-1'), 'ld2l_bot_1');
  assert.equal(pool.acquire('m-1'), 'ld2l_bot_1'); // idempotent
  assert.equal(pool.acquire('m-2'), 'ld2l_bot_2');
  assert.equal(pool.acquire('m-3'), null); // pool full
  assert.deepEqual(pool.status(), { total: 2, busy: 2, available: 0 });
  assert.equal(pool.release('m-1'), true);
  assert.equal(pool.acquire('m-3'), 'ld2l_bot_1');
});

test('parseAccountsFromEnv ignores secrets safely and rejects non-array', () => {
  const list = parseAccountsFromEnv(JSON.stringify([
    { username: 'bot_a', password: 'pw', sharedSecret: 'sec' },
    { username: ' ' }
  ]));
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { username: 'bot_a', hasPassword: true, hasSharedSecret: true });
  assert.throws(() => parseAccountsFromEnv('{}'));
});

test('normalizeGcMatch converts snake_case GC protobufs to camelCase LD2L KBaaS format', () => {
  const out = normalizeGcMatch({
    match_id: '9001234567',
    match_outcome: 2,
    picks_bans: [{ is_pick: true, hero_id: 14, team: 0, order: 0 }],
    players: [{
      account_id: 42,
      hero_id: 14,
      kills: 8,
      deaths: 2,
      assists: 15,
      last_hits: 90,
      denies: 5,
      level: 19,
      xp_per_min: 550,
      gold_per_min: 440,
      net_worth: 13200,
      hero_damage: 21000,
      hero_healing: 0,
      tower_damage: 900,
      item_0: 1,
      additional_units: [{ item_0: 63, item_1: 108 }]
    }]
  });

  assert.equal(out.match.matchId, '9001234567');
  assert.equal(out.match.matchOutcome, 'k_EMatchOutcome_RadiantVictory');
  assert.deepEqual(out.match.picksBans[0], { isPick: true, heroId: 14, team: 0, order: 0 });
  const p = out.match.players[0];
  assert.equal(p.accountId, 42);
  assert.equal(p.heroPickOrder, 0);
  assert.equal(p.XPPerMin, 550);
  assert.equal(p.goldPerMin, 440);
  assert.equal(p.netWorth, 13200);
  assert.equal(p.item0, 1);
  assert.deepEqual(p.additionalUnitsInventory, [{ items: [63, 108, 0, 0, 0, 0, 0, 0, 0] }]);
});
