# Manual 2-browser verification (NETCODE.md §10, browser-only items)

Everything except the real WebRTC DataChannel is covered headless
(`npm test`: signaling contract, full-stack e2e over a real WS server,
lockstep loopback, desync/disconnect/rematch paths, 50 ms-RTT sync). The
remaining gate is the actual browser run:

## Setup

```bash
# terminal 1 — signaling server
cd server && pnpm install && npm start        # ws://localhost:8080

# terminal 2 — game (serves both "browsers" on :3000)
pnpm dev
```

Open **two browser windows** on `http://localhost:3000`
(or two machines with `?signaling=ws://<host>:8080`).

## Checklist

1. **Room code flow**: window A → select screen → mode `ONLINE` →
   `CREATE ROOM` → note the 4-char code → `★ START BATTLE ★`.
   Window B → `ONLINE` → type the code → `JOIN` → `★ START BATTLE ★`.
   Both should land in the battle (guest sees the match from the host's hello).
2. **Full match with matching checksums**: play a full match. The two peers
   exchange `checksum` messages every 60 ticks (1 s of sim); a mismatch would
   show a `DESYNC DETECTED` banner and return to menu — it must NOT appear.
   (Headless proof: `tests/e2e-online.test.mjs` + `tests/netloop.test.mjs`.)
3. **Kill one tab mid-match**: close window B's tab → window A must show
   `CONNECTION LOST` and return to the character select within ~3 s.
4. **Rematch**: press `R` (Reset button) on both sides → the match restarts
   with the same seed (both sides must press it — v1 rule).
5. **Input delay feel**: with `INPUT_DELAY_TICKS = 2` the controls should feel
   normal at ~50 ms RTT (sync under 50 ms RTT is proven headless; this step is
   the subjective latency check). If it feels laggy, tune `INPUT_DELAY_TICKS`
   (2–4) in `src/sim/constants.js` — edit `docs/NETCODE.md` §2 first.

## Debugging

- Browser console: `window.__MASCOT_FIGHTER_GAME__` is the Phaser game;
  `game.scene.getScene('BattleScene').online?.netLoop` exposes the NetLoop
  (match, tick, localHashes/remoteHashes, desynced, closed).
- Watch the DataChannel: DevTools → Network → WS (signaling) + the WebRTC
  internal; or log `netLoop.channel` traffic.
