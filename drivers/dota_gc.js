/**
 * Placeholder adapter for a live Dota 2 Game Coordinator (dota-gc) driver.
 *
 * Intentionally returns 501 until a real Steam account pool and GC client
 * (steam-user + maintained SteamTracking/GameTracking-Dota2 protobufs) are
 * wired up by the league admins.
 */

'use strict';

function notImplementedResult(action) {
  return {
    status: 501,
    body: {
      error: `dota-gc driver is not wired for "${action}" yet.`,
      requires: [
        'Dedicated Steam bot account pool (1 active lobby per account at a time)',
        'Steam Guard / shared_secret 2FA automation or manual re-auth',
        'steam-user + maintained Dota 2 GC protobuf definitions (node-dota2 drifts on Valve patches)',
        'Always-on stateful host with KB_STATE_FILE persistence and webhook retry outbox'
      ],
      hint: 'Use KB_DRIVER=mock for local contract testing.'
    }
  };
}

module.exports = {
  createLobby: () => notImplementedResult('create'),
  removeLobby: () => notImplementedResult('remove'),
  listLobbies: () => notImplementedResult('list')
};
