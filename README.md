# LD2L Drop-In KBaaS (KaedeBot) Contract Server

Zero-dependency Node.js 18+ contract server, plug-and-play Docker host package, and dry-run Sunday OpenDota backfill for `gmalysa/ld2l`.

## Plug-and-Play Deploy (3 Steps)
1. Copy `.env.example` to `.env` and set a strong `KB_API_KEY`.
2. Start the persistent container: `docker compose up -d --build` (binds to `127.0.0.1:8200`, persists `/data/state.json`).
3. Copy `config.example.json` fields into `ld2l`'s `config.json`, then verify:
   `node scripts/smoke_test.js http://127.0.0.1:8200 <your-key>`

## Switching to Live Dota 2 Lobbies (`drivers/dota_gc.js`)
Already staged and unit-tested offline:
- `drivers/account_pool.js` — multi-account pool (1 active lobby per Steam account)
- `drivers/normalize_gc.js` — converts Valve `snake_case` protobuf match data into exact `RESULTS_FORMAT_KAEDEBOT` `camelCase` (including `heroPickOrder`, all 13 stats, `item0..item8`, `additionalUnitsInventory`)
- `.env.example` — `STEAM_ACCOUNTS_JSON` slot for throwaway bot credentials (never commit secrets)

Still needed at go-time: free throwaway Steam account(s) + wiring `steam-user` & maintained Dota 2 protobufs inside `drivers/dota_gc.js` (currently returns an honest `501`).

## Sunday-Night Safety Net (`scripts/sunday_backfill.js`)
Runs via `.github/workflows/sunday-backfill.yml` (Sunday 10 PM PST, dry-run, safely disabled until `LD2L_LEAGUE_ID` is set). Skips every `dotaid` already recorded by the bot and flags only missed OpenDota league matches.

## Run All Tests
```bash
node --test test.js drivers/plug_and_play.test.js scripts/sunday_backfill.test.js
```
