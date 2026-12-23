/**
 * Sunday-night OpenDota backfill script for LD2L.
 * Zero external dependencies — runs on Node.js 18+.
 *
 * Purpose:
 *   Secondary safety net alongside KBaaS (KaedeBot).
 *   1. Loads the list of Dota match IDs already recorded in LD2L's `matches.dotaid`
 *      (never touches matches KaedeBot already figured out).
 *   2. Fetches league matches from OpenDota (`GET /api/leagues/{leagueId}/matches`)
 *      or reads a local JSON fixture (`--fixture`).
 *   3. Identifies ONLY missing match IDs and writes a clean JSON report.
 *
 * Usage:
 *   node scripts/sunday_backfill.js --league-id <id> --existing <json-file> [--out <report.json>] [--fixture <file>] [--dry-run]
 *
 * Note:
 *   Defaults to dry-run (read-only report). Does NOT write to LD2L's MySQL DB directly.
 */

'use strict';

const fs = require('fs');
const path = require('path');

function normalizeId(value) {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  return /^\d+$/.test(s) && s !== '0' ? s : '';
}

function findMissingMatches(openDotaMatches, existingDotaIds) {
  const recorded = new Set();
  for (const raw of (existingDotaIds || [])) {
    const id = normalizeId(raw);
    if (id) recorded.add(id);
  }

  const skipped = [];
  const missing = [];

  for (const m of (openDotaMatches || [])) {
    const matchId = normalizeId(m && (m.match_id || m.matchId));
    if (!matchId) continue;

    if (recorded.has(matchId)) {
      skipped.push(matchId);
    } else {
      missing.push({
        match_id: matchId,
        start_time: m.start_time || null,
        duration: m.duration || null,
        radiant_win: typeof m.radiant_win === 'boolean' ? m.radiant_win : null,
        radiant_team_id: m.radiant_team_id || null,
        dire_team_id: m.dire_team_id || null,
        opendota_url: `https://api.opendota.com/api/matches/${matchId}`,
        target_format: 'RESULTS_FORMAT_OPENDOTA'
      });
    }
  }

  return { skipped, missing };
}

function parseArgs(argv) {
  const opts = {
    leagueId: '',
    existingPath: '',
    fixturePath: '',
    outPath: '',
    dryRun: true
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--league-id') opts.leagueId = argv[++i] || '';
    else if (a === '--existing') opts.existingPath = argv[++i] || '';
    else if (a === '--fixture') opts.fixturePath = argv[++i] || '';
    else if (a === '--out') opts.outPath = argv[++i] || '';
    else if (a === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

async function fetchLeagueMatches(leagueId) {
  const url = `https://api.opendota.com/api/leagues/${encodeURIComponent(leagueId)}/matches`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'ld2l-sunday-backfill/1.0' }
  });
  if (!res.ok) {
    throw new Error(`OpenDota HTTP ${res.status} fetching ${url}`);
  }
  return res.json();
}

async function run(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);

  let existingIds = [];
  let existingSource = 'none (all league matches listed)';
  if (opts.existingPath) {
    if (!fs.existsSync(opts.existingPath)) {
      throw new Error(`--existing file not found: ${opts.existingPath}`);
    }
    const rawExisting = JSON.parse(fs.readFileSync(opts.existingPath, 'utf8'));
    if (Array.isArray(rawExisting)) existingIds = rawExisting;
    else if (Array.isArray(rawExisting.dotaids)) existingIds = rawExisting.dotaids;
    existingSource = `file:${path.basename(opts.existingPath)}`;
  }

  let leagueMatches;
  let source;
  if (opts.fixturePath) {
    leagueMatches = JSON.parse(fs.readFileSync(opts.fixturePath, 'utf8'));
    source = `fixture:${path.basename(opts.fixturePath)}`;
  } else if (opts.leagueId) {
    leagueMatches = await fetchLeagueMatches(opts.leagueId);
    source = `opendota:league:${opts.leagueId}`;
  } else {
    throw new Error('Provide either --league-id <id> or --fixture <file>');
  }

  const { skipped, missing } = findMissingMatches(leagueMatches, existingIds);
  const report = {
    generated_at: new Date().toISOString(),
    source,
    existing_source: existingSource,
    dry_run: opts.dryRun,
    total_seen: (leagueMatches || []).length,
    already_recorded_by_bot: skipped.length,
    skipped_match_ids: skipped,
    missing_for_backfill: missing.length,
    missing_matches: missing
  };

  if (opts.outPath) {
    const dir = path.dirname(opts.outPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2), 'utf8');
  }

  return report;
}

if (require.main === module) {
  run()
    .then(report => {
      console.log(JSON.stringify({
        source: report.source,
        dry_run: report.dry_run,
        total_seen: report.total_seen,
        already_recorded_by_bot: report.already_recorded_by_bot,
        missing_for_backfill: report.missing_for_backfill
      }, null, 2));
    })
    .catch(err => {
      console.error(`[sunday-backfill] ERROR: ${err.message}`);
      process.exit(1);
    });
}

module.exports = { findMissingMatches, normalizeId, run };
