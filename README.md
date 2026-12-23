# LD2L Drop-In KBaaS (KaedeBot) Replacement

Zero-dependency Node.js 18+ drop-in replacement for the dead `api.kaedebot.com` service (`502 Bad Gateway`).

## What It Powers in `gmalysa/ld2l`
Both **regular league game lobbies (`prelobby`)** AND **inhouse queue lobbies**:
- `lib/prelobbies.js` -> calls `POST /lobbies/create`, receives status & match results at `POST /lobbies/results`
- `lib/MatchConfig.js` (inhouses) -> calls `POST /lobbies/create`, receives results at `POST /seasons/:id/inhouses/results`
- `routes/lobbies.js` -> calls `GET /lobbies?key=<key>` and `POST /lobbies/remove`

## Exact Endpoints Implemented
- `GET /health` — status + driver mode + active lobby count
- `GET /lobbies?key=<key>` — returns `{ lobbies: [...] }` (also tolerates unpatched upstream stray space)
- `POST /lobbies/create` — validates 2 teams x 5 players + captains; parses raw JSON bodies too (handles upstream `lib/lobbies.js` missing `headers:`)
- `POST /lobbies/remove` — cancels lobby and fires `state=3` webhook
- `POST /mock/complete` — mock mode only: fires exact `RESULTS_FORMAT_KAEDEBOT` `state=5` webhook back to LD2L

## Run Locally (Mock Mode)
```bash
KB_API_KEY=your-shared-secret KB_PORT=8200 node server.js
```
Then point LD2L's `config.json`:
```json
{
  "kbaas_url": "http://127.0.0.1:8200",
  "kbaas_key": "your-shared-secret"
}
```

## Live Dota 2 GC Mode (Next Step With Greg)
To host real in-client Dota 2 lobbies, run with `KB_DRIVER=dota-gc` backed by:
1. A dedicated throwaway Steam account (no Steam Guard mobile lockouts)
2. A Dota 2 Game Coordinator client library (`steam-user` + `dota2-gc` / node-dota2) wired into the `create`/`remove` hooks
3. An always-on host (Greg's existing server or a free/low-cost container)

## Run Tests
```bash
node --test test.js
```
