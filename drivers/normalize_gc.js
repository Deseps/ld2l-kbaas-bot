'use strict';

/**
 * Normalizes a raw Dota 2 Game Coordinator match protobuf object (snake_case)
 * into the exact camelCase RESULTS_FORMAT_KAEDEBOT structure expected by
 * gmalysa/ld2l lib/lobbies.js (_propHandlers + isSwapNeeded).
 */

function normalizeMatchOutcome(outcome) {
  if (outcome === 'k_EMatchOutcome_RadiantVictory' || outcome === 2) {
    return 'k_EMatchOutcome_RadiantVictory';
  }
  if (outcome === 'k_EMatchOutcome_DireVictory' || outcome === 3) {
    return 'k_EMatchOutcome_DireVictory';
  }
  return String(outcome || 'k_EMatchOutcome_Unknown');
}

function normalizeGcMatch(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('raw match object is required');
  }
  const matchId = String(raw.match_id || raw.matchId || '');
  if (!matchId) {
    throw new Error('raw match is missing match_id');
  }

  const rawPicks = Array.isArray(raw.picks_bans)
    ? raw.picks_bans
    : (Array.isArray(raw.picksBans) ? raw.picksBans : []);

  const picksBans = rawPicks.map((pb, idx) => ({
    isPick: pb.is_pick !== undefined ? Boolean(pb.is_pick) : Boolean(pb.isPick),
    heroId: Number(pb.hero_id !== undefined ? pb.hero_id : pb.heroId) || 0,
    team: Number(pb.team) || 0,
    order: pb.order !== undefined ? Number(pb.order) : idx
  }));

  const rawPlayers = Array.isArray(raw.players) ? raw.players : [];
  const players = rawPlayers.map((p, idx) => {
    const heroId = Number(p.hero_id !== undefined ? p.hero_id : p.heroId) || 0;
    const rawUnits = Array.isArray(p.additional_units)
      ? p.additional_units
      : (Array.isArray(p.additionalUnitsInventory) ? p.additionalUnitsInventory : []);
    const additionalUnitsInventory = rawUnits.map(u => ({
      items: Array.isArray(u.items)
        ? u.items.map(v => Number(v) || 0)
        : [u.item_0, u.item_1, u.item_2, u.item_3, u.item_4, u.item_5, u.backpack_0, u.backpack_1, u.backpack_2].map(v => Number(v) || 0)
    }));

    return {
      accountId: Number(p.account_id !== undefined ? p.account_id : p.accountId) || 0,
      heroId,
      heroPickOrder: p.hero_pick_order !== undefined
        ? Number(p.hero_pick_order)
        : (p.heroPickOrder !== undefined ? Number(p.heroPickOrder) : idx),
      kills: Number(p.kills) || 0,
      deaths: Number(p.deaths) || 0,
      assists: Number(p.assists) || 0,
      lastHits: Number(p.last_hits !== undefined ? p.last_hits : p.lastHits) || 0,
      denies: Number(p.denies) || 0,
      level: Number(p.level) || 0,
      XPPerMin: Number(p.xp_per_min !== undefined ? p.xp_per_min : p.XPPerMin) || 0,
      goldPerMin: Number(p.gold_per_min !== undefined ? p.gold_per_min : p.goldPerMin) || 0,
      netWorth: Number(p.net_worth !== undefined ? p.net_worth : (p.netWorth !== undefined ? p.netWorth : p.total_gold)) || 0,
      heroDamage: Number(p.hero_damage !== undefined ? p.hero_damage : p.heroDamage) || 0,
      heroHealing: Number(p.hero_healing !== undefined ? p.hero_healing : p.heroHealing) || 0,
      towerDamage: Number(p.tower_damage !== undefined ? p.tower_damage : p.towerDamage) || 0,
      item0: Number(p.item_0 !== undefined ? p.item_0 : p.item0) || 0,
      item1: Number(p.item_1 !== undefined ? p.item_1 : p.item1) || 0,
      item2: Number(p.item_2 !== undefined ? p.item_2 : p.item2) || 0,
      item3: Number(p.item_3 !== undefined ? p.item_3 : p.item3) || 0,
      item4: Number(p.item_4 !== undefined ? p.item_4 : p.item4) || 0,
      item5: Number(p.item_5 !== undefined ? p.item_5 : p.item5) || 0,
      item6: Number(p.item_6 !== undefined ? p.item_6 : p.item6) || 0,
      item7: Number(p.item_7 !== undefined ? p.item_7 : p.item7) || 0,
      item8: Number(p.item_8 !== undefined ? p.item_8 : p.item8) || 0,
      additionalUnitsInventory
    };
  });

  return {
    match: {
      matchId,
      matchOutcome: normalizeMatchOutcome(raw.match_outcome !== undefined ? raw.match_outcome : raw.matchOutcome),
      picksBans,
      players
    }
  };
}

module.exports = { normalizeGcMatch, normalizeMatchOutcome };
