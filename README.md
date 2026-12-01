# Rewind Run

A precision platformer for the OpenGame Game Jam #1 (Platformer track).
Vanilla JS + Canvas 2D. Static files only — open `index.html` and play.

## The game

Run, jump and rewind. Hold **R** to rewind the last 3 seconds — the world
rewinds with you: moving platforms, saws and collected gems all go back.
Each rewind costs one charge; grab purple orbs for extra charges. Reach the
gold goal to clear a level. Spikes, saws and long falls kill you; you restart
at the last checkpoint. 8 levels, gems to collect, par times to beat, best
times saved in your browser.

## Controls

| Action | Keys |
| --- | --- |
| Move | Arrow keys or A / D |
| Jump | Space, W or Up |
| Rewind time | Hold R or Shift |
| Drop through a platform | Down + Jump |
| Pause | Esc or P |
| Mute | M |

## Play locally

```bash
python3 -m http.server 8000
# open http://localhost:8000/
```

Or serve with the OpenGame CLI: `opengame dev .`

## Deploy to OpenGame

```bash
opengame check . --build --json
opengame deploy . --json   # parent agent runs this; needs sign-in
```

## Files

- `index.html` — page, menus (DOM) and canvas
- `style.css` — interface styling
- `levels.js` — the 8 levels (grid data + movers + saws)
- `audio.js` — synthesized Web Audio sound effects
- `game.js` — engine: fixed-step physics, rewind ring buffer, rendering, HUD

## Licence

MIT — see `LICENSE`.
