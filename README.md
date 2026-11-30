# 🥊 Mascot Fighter - 2D Street Fighter-Style Engine in Phaser

A responsive 2D Street Fighter-style arcade fighting game built for the browser using **Phaser 4** and **Vite**.

---

## 🎮 Features

- **Classic Fighting Game Mechanics**:
  - **Auto-Facing**: Grounded fighters automatically face each other.
  - **High / Mid / Low Guards**: 
    - Hold **Back** to block High & Mid strikes.
    - Hold **Down-Back** to block Low strikes & sweeps.
    - Overheads (jump attacks) beat crouch guards; Low sweeps beat standing guards.
    - Chip damage & blockstun on successful guard with deflect sparks (chip damage can still K.O.).
  - **Hitstop (Impact Freeze)**: Micro-freeze frames on hits and blocks for punchy contact impact.
  - **Combos & Canceling**: Normal attacks can be canceled into Special Moves (Hadouken / Shoryuken) or Super Moves upon connecting!
  - **Juggle & Knockdown**: Heavy sweeps and Dragon Uppercuts knock down the opponent, with ground bounces, prone state, and invincible wakeups.
  - **Projectiles & Clashes**: Hadouken energy spheres (round hitboxes) travel across the screen and clash/neutralize when meeting opposing fireballs. Damage is nerfed at point-blank and grows with distance travelled.
  - **Super Meter / EX Gauge**: Meter builds by attacking and guarding. Reaching 100% unleashes a cinematic screen-flash Super Move!
  - **Hitbox & Hurtbox Visualizer**: Press `P` to toggle live collision wireframes (Green = Hurtboxes, Red = Hitboxes, Yellow = Pushboxes).

- **Character Selector & Fighter Stats**:
  - Full arcade character selection scene before battle with real-time animated previews.
  - Interactive stat gauges and radar values for each fighter:
    - **HP**: Fighter's maximum health pool.
    - **DEFENSE**: Damage mitigation and block effectiveness.
    - **OFFENSE**: Attack damage output and combo damage scaling.
    - **SPEED**: Movement speed and footsies walk pace.
    - **ATTACK SPEED**: Frame startup speed and recovery snappiness.
  - Easily extensible roster configured in `src/data/characters.js`.
  - Press <kbd>ESC</kbd> during battle to return to the Character Selection screen.

- **Fighters (Roster of 8 mascots)**: PHÉNIKTARACE (phoenix), DEWAELION (lion), PALMITO (palm tree), PIGROS (pig), POULPY (squid), ISO (husky), DRAGONIX (dragon), HYPOLITE (hippo) — stats in `src/data/characters.js`.

- **Game Modes**:
  - **Player 1 vs CPU**: Intelligent AI that spaces, pokes, jumps, blocks, anti-airs, and unleashes super attacks.
  - **2 Players Local**: Play head-to-head on the same keyboard.
  - **Training Dummy**: Practice combos with configurable dummy (Stand, Crouch, Auto-Block).

- **Retro Arcade Presentation**:
  - Parallax scrolling twilight cityscape & pagoda arena.
  - Street Fighter-style HUD with trailing yellow damage recovery bars, 99s timer, round win gems, and combo counter.
  - Announcer banners: *ROUND 1*, *FIGHT!*, *K.O.!*, *PERFECT!*, *CHAMPION!*.
  - Procedural 16-bit Web Audio synthesizer (punches, kicks, energy whooshes, metallic blocks, and booming KO impact).
  - CRT arcade scanline filter overlay (toggleable).
  - Virtual On-Screen Arcade Pad for touch and mobile testing.

---

## 🕹️ Controls

### Player 1 (Rex)
| Action | Key |
|---|---|
| **Move / Block** | <kbd>A</kbd> / <kbd>D</kbd> (Hold away from opponent to Guard) |
| **Jump** | <kbd>W</kbd> |
| **Crouch** | <kbd>S</kbd> (Hold <kbd>S</kbd> + Back for Low Guard) |
| **Light Punch** | <kbd>J</kbd> |
| **Heavy Punch** | <kbd>U</kbd> |
| **Light Kick** | <kbd>K</kbd> |
| **Heavy Kick / Sweep** | <kbd>I</kbd> |
| **Special: Fireball (Hadouken)** | <kbd>O</kbd> *(or motion: `↓ ↘ → + Punch`)* |
| **Special: Uppercut (Shoryuken)** | <kbd>L</kbd> *(or motion: `→ ↓ ↘ + Punch`)* |
| **SUPER MOVE (100% EX)** | <kbd>Space</kbd> |

### Player 2 / Local PVP (Sparky)
| Action | Key / Numpad | Secondary Key |
|---|---|---|
| **Move / Block** | <kbd>←</kbd> / <kbd>→</kbd> | — |
| **Jump** | <kbd>↑</kbd> | — |
| **Crouch** | <kbd>↓</kbd> | — |
| **Light Punch** | <kbd>Num 1</kbd> | <kbd>B</kbd> |
| **Heavy Punch** | <kbd>Num 4</kbd> | <kbd>G</kbd> |
| **Light Kick** | <kbd>Num 2</kbd> | <kbd>N</kbd> |
| **Heavy Kick / Sweep** | <kbd>Num 5</kbd> | <kbd>H</kbd> |
| **Special: Spark Ball** | <kbd>Num 6</kbd> | <kbd>Y</kbd> |
| **Special: Somersault Kick** | <kbd>Num 3</kbd> | <kbd>T</kbd> |
| **SUPER MOVE** | <kbd>Enter</kbd> | — |

### Global Shortcuts
- <kbd>P</kbd> : Toggle Hitbox / Hurtbox Debug Viewer (projectiles are drawn as their round hitbox)
- <kbd>R</kbd> : Instant Match Reset / online rematch request
- <kbd>ESC</kbd> : Back to character select

### Remapping & help
- **Controls** button (below the game): click any key binding, then press the new key. Saved to `localStorage`, applied from the next battle. **Reset to defaults** restores the stock layout.
- **How to Play** button: quick tutorial overlay (moves, motions, super, modes).
- All keys also work on the virtual pad on touch devices (auto-enabled on mobile, scales up on small screens).

---

## ⚙️ Match options (character select screen)

- **Game mode** pills (P1 vs CPU / 2 Players Local / Training Dummy / Online) — only on the select screen; the mid-battle mode switcher was removed.
- **Best-of length**: BO3 (first to 2) or BO5 (first to 3) pills next to START — the HUD round dots and FINAL ROUND logic follow it.
- **Stage theme**: SUNSET or NEON (generated at boot as `stage_<theme>_*`).
- **Skins**: every fighter has a second palette — press <kbd>Q</kbd> / <kbd>E</kbd> on the select screen to toggle P1 / P2 skin.
- **ELO ladder**: local ratings (start 1200, K=32) shown top-right on the select screen, updated after each local match; the HUD shows matches won per player during a battle session.

---

## 🚀 Running Locally

```bash
# Install dependencies
pnpm install

# Start the Vite development server
pnpm dev

# Run the headless test suite (sim determinism, input model, protocol, loop)
npm test        # node --test "tests/*.test.mjs"

# Or build and preview production bundle
pnpm build
pnpm preview
```

## 🌐 Online play

Play 1v1 over WebRTC: deterministic lockstep sim (fixed 60 Hz ticks, seeded RNG,
per-tick 11-bit input bitfields, FNV-1a state checksums every second —
desync = banner + back to menu). Pick **ONLINE** on the select screen, CREATE a
room (you are P1, you pick the matchup, you get a 4-char code) or JOIN with the
code (you are P2; both the P2 layout and the P1 layout work on your keyboard).
Run the signaling server first (`server/`, see `server/README.md`), default
`ws://localhost:8080` (override with `?signaling=ws://host:8080`). Covered by
`tests/e2e-online.test.mjs` on a real server. Design pinned in
[`docs/NETCODE.md`](docs/NETCODE.md); manual 2-browser checklist in
[`docs/VERIFY-ONLINE.md`](docs/VERIFY-ONLINE.md).

---

## 🏗️ Project Architecture

```
Mascot-fighter/
├── index.html                   # Arcade cabinet shell, control layout, CRT overlay
├── package.json                 # Dependencies (phaser, vite) + npm test script
├── vite.config.js               # Vite configuration
├── docs/
│   └── NETCODE.md               # Pinned design for online play (WebRTC lockstep)
├── tests/                       # node --test: determinism, input model, protocol, loop
└── src/
    ├── main.js                  # Phaser.Game initialization
    ├── config.js                # Game balance, speeds, and key bindings
    ├── sim/                     # PURE deterministic simulation (no Phaser/DOM/clock)
    │   ├── constants.js         #   tick rate, input delay, buffer/motion windows, caps
    │   ├── rng.js               #   seeded mulberry32 (state lives in the match state)
    │   ├── input.js             #   11-bit bitfield codec + sim-side edges/press buffer
    │   ├── motion.js            #   numpad history, QCF/DP detection in ticks
    │   ├── fighter.js           #   FighterState + stepFighter: state machine, physics, damage
    │   ├── projectile.js        #   ProjectileState + step
    │   ├── combat.js            #   pushboxes, melee/projectile hits, hitstop (all in ticks)
    │   ├── match.js             #   MatchState + stepMatch: phases, rounds, timer, KO flow
    │   ├── loop.js              #   LocalLoop: fixed-tick (60 Hz) accumulator driver
    │   └── serialize.js         #   snapshot (structuredClone) + canonical hash (FNV-1a)
    ├── input/
    │   └── LocalInputSource.js  # Keyboard/virtual pad → per-tick bitfields (owns listeners)
    ├── ai/
    │   └── AISource.js          # CPU opponent as an input source (seeded by match RNG)
    ├── net/
    │   └── protocol.js          # Wire protocol v1: message schemas + validation
    ├── view/                    # Phaser presentation of sim state (no gameplay logic)
    │   ├── FighterView.js       #   sprite + shadow + blink, synced from FighterState
    │   └── ProjectileView.js    #   one sprite per live projectile
    ├── scenes/
    │   ├── BootScene.js         #   Texture generation and game startup
    │   ├── CharacterSelectScene.js  # Roster grid, previews, mode selection
    │   └── BattleScene.js       #   Thin driver: loop.update → stepMatch → drain events → views
    ├── systems/
    │   └── CameraController.js  # Midpoint tracking, smooth lerping, dynamic zoom
    ├── entities/
    │   └── ParticleManager.js   # Hit sparks, block shields, dust puffs, super aura (FX only)
    ├── audio/
    │   └── SoundManager.js      # Procedural 16-bit Web Audio sound synthesizer
    ├── gfx/
    │   └── SpriteGenerator.js   # Procedural canvas sprite generation for fighters & stage
    ├── ui/
    │   ├── HUD.js               # Street Fighter-style health bars, EX meter, timer, banners
    │   ├── DebugOverlay.js      # Hitbox / hurtbox visualizer with frame telemetry
    │   └── VirtualControls.js   # Virtual on-screen arcade buttons for touch/mouse
    └── data/
        ├── characters.js        # Roster: palettes, stats, specials per mascot
        └── animations.js        # Shared animation timing table (frame counts, hitFrames)
```
