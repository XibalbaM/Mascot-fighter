# Mascot Fighter — signaling server

Dumb WebSocket relay for online play (design: `../docs/NETCODE.md` §8). It only
manages rooms (4-char codes, max 2 peers) and relays SDP/ICE between them — it
never sees game state. No auth in v1; the room code is the shared secret.

## Run

```bash
cd server
npm install
npm start            # listens on ws://localhost:8080
PORT=9000 npm start  # custom port
```

The game client connects to `import.meta.env.VITE_SIGNALING_URL` (build-time),
defaulting to `ws://localhost:8080`; override per-page with `?signaling=ws://host:8080`.

## Test

From the repo root: `npm test` runs `tests/signaling.test.mjs` and
`tests/e2e-online.test.mjs`, which spin this server up on an ephemeral port.

## Protocol (client ↔ server)

```jsonc
// C→S
{"t":"create"}                          →  {"t":"created","code":"ABCD"}
{"t":"join","code":"ABCD"}              →  {"t":"joined","code":"ABCD","you":"p2","host":"p1"}
                                            (host also gets {"t":"peer-joined","peer":"p2"})
{"t":"relay","to":"p2","data":{...}}    →  forwarded as {"t":"relay","from":"p1","data":{...}}
{"t":"leave","code":"ABCD"}
// S→C errors: {"t":"error","msg":"no-room"|"room-full"|"bad-message"|"bad-data"|"bad-target"|"not-in-room"|"already-in-room"}
// S→C on peer disconnect / room expiry: {"t":"peer-left"}
```

All messages are JSON objects, capped at 16384 bytes (`MAX_MESSAGE_BYTES`).
Rooms idle for 10 minutes are deleted. Dependencies: `ws` only.
