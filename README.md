# LD2L Drop-In KBaaS (KaedeBot) Contract Server

Zero-dependency Node.js 18+ contract server & mock replacement for the dead `api.kaedebot.com` service (`502 Bad Gateway`).

## What It Powers in `gmalysa/ld2l`
Both **regular league game lobbies (`prelobby`)** AND **inhouse queue lobbies**:
- `lib/prelobbies.js` -> calls `POST /lobbies/create`, receives status & match results at `POST /lobbies/results`
- `lib/MatchConfig.js` (inhouses) -> calls `POST /lobbies/create`, receives results at `POST /seasons/:id/inhouses/results`
- `routes/lobbies.js` -> calls `GET /lobbies?key=<key>` and `POST /lobbies/remove`

## Exact Endpoints Implemented
- `GET /health` — status, driver mode, persistence flag, active lobby & outbox counts
- `GET /lobbies?key=<key>` — returns active (`CREATED`/`CREATING`/`STARTED`) lobbies only (hides `FAILED`, `REMOVED`, `COMPLETE`); tolerates unpatched upstream stray space in `?key= `
- `GET /outbox?key=<key>` — authenticated view of pending/dead-letter webhook deliveries
- `POST /lobbies/create` — validates 2 teams x 5 players + captains, preserves `config` & `tournament`, rejects duplicate active `ident` with `409 Conflict`, tolerates missing `Content-Type: application/json`
- `POST /lobbies/remove` — rejects removing `STARTED`/`COMPLETE` lobbies with `409 Conflict`, fires `state=3` webhook
- `POST /mock/state` — mock mode only: transition state (e.g. `FAILED=2`, `STARTED=4`)
- `POST /mock/complete` — mock mode only: fires full `RESULTS_FORMAT_KAEDEBOT` `state=5` webhook with `heroPickOrder`, all 13 stat fields, `item0..item8`, `additionalUnitsInventory`, and complete `picksBans`

## Run Locally (Mock Mode with Persistence)
```bash
KB_API_KEY=your-shared-secret KB_PORT=8200 KB_STATE_FILE=./state.json node server.js
```
Then point LD2L's `config.json`:
```json
{
  "kbaas_url": "http://127.0.0.1:8200",
  "kbaas_key": "your-shared-secret"
}
```

## Live Dota 2 GC Mode (`drivers/dota_gc.js`)
Currently returns an honest `501` across all 3 endpoints until backed by:
1. A dedicated throwaway Steam account **pool** (1 active lobby per account at a time)
2. Steam Guard / `shared_secret` 2FA handling
3. `steam-user` + maintained Dota 2 GC protobufs (`node-dota2` drifts on Valve patches)
4. An always-on stateful host with `KB_STATE_FILE` persistence and webhook retry outbox

## Recommended Hybrid Architecture
Keep the bot as primary source for lobby creation and live webhooks, and pair it with a `$0` Sunday-night GitHub Actions cron using LD2L's existing `RESULTS_FORMAT_OPENDOTA` parser to backfill any `dotaid` not already recorded in `matches`.

## Run Tests
```bash
node --test test.js
```
