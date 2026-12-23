'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { findMissingMatches, run } = require('./sunday_backfill.js');

test('skips matches already recorded by KaedeBot and flags only missing ones', () => {
  const openDotaMatches = [
    { match_id: 9001, start_time: 1700000001, duration: 2100, radiant_win: true },
    { match_id: 9002, start_time: 1700003600, duration: 2400, radiant_win: false },
    { match_id: 9003, start_time: 1700007200, duration: 1900, radiant_win: true },
    { match_id: 0 }
  ];
  const existingDotaIds = ['9001', 9003, '0', null, ''];

  const { skipped, missing } = findMissingMatches(openDotaMatches, existingDotaIds);
  assert.deepEqual(skipped, ['9001', '9003']);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].match_id, '9002');
  assert.equal(missing[0].target_format, 'RESULTS_FORMAT_OPENDOTA');
});

test('CLI dry-run with fixture writes clean JSON report without touching any DB', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld2l-backfill-'));
  const fixturePath = path.join(dir, 'league.json');
  const existingPath = path.join(dir, 'existing.json');
  const outPath = path.join(dir, 'report.json');

  try {
    fs.writeFileSync(fixturePath, JSON.stringify([
      { match_id: 8801, radiant_win: true },
      { match_id: 8802, radiant_win: false }
    ]));
    fs.writeFileSync(existingPath, JSON.stringify({ dotaids: ['8801'] }));

    const report = await run([
      '--fixture', fixturePath,
      '--existing', existingPath,
      '--out', outPath,
      '--dry-run'
    ]);

    assert.equal(report.dry_run, true);
    assert.equal(report.already_recorded_by_bot, 1);
    assert.equal(report.missing_for_backfill, 1);
    assert.equal(report.missing_matches[0].match_id, '8802');
    assert.equal(fs.existsSync(outPath), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
