// Rewind Run — a precision platformer with a 3-second rewind.
// Vanilla JS + Canvas 2D. Static files only: no network, no fonts fetched,
// first frame draws from local code alone.
//
// World spec (see opengame-world-physics):
//   tile 32px; player body 22 x 30; move 280 px/s; jump -800 px/s;
//   gravity 2100 px/s^2 (jump height ~4.7 tiles); max fall 950 px/s.
//   Fixed step 1/60 s; coyote 0.09 s; jump buffer 0.12 s.
//   Movement is sub-stepped so no sub-step exceeds 8 px: nothing tunnels
//   through a 32 px tile at any frame rate the game can run at.
//   Collision and picture come from the same tile grid (levels.js).
'use strict';

const TILE = 32;
const GRAVITY = 2100;
const MOVE_SPEED = 280;
const JUMP_VEL = -800;
const BOUNCE_VEL = -1050;
const MAX_FALL = 950;
const STEP = 1 / 60;
const COYOTE = 0.09;
const JUMP_BUFFER = 0.12;
const REWIND_SECONDS = 3;
const REWIND_MAX = 180; // 3 s at 60 Hz
const REWIND_MIN = 15; // need at least 0.25 s of history to start

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

// ---------- persistent progress ----------
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : JSON.parse(v);
    } catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage blocked */ }
  }
};
let unlocked = Math.max(0, Math.min(LEVELS.length - 1, store.get('rr-unlocked', 0) | 0));
let bestTimes = store.get('rr-best', {});
let totalDeaths = store.get('rr-deaths', 0) | 0;

// ---------- game state ----------
const Game = {
  state: 'title', // title | playing | paused | complete | win
  levelIndex: 0,
  level: null,
  grid: null,
  w: 0, h: 0,
  worldTime: 0, // drives movers/saws; rewound with the player
  playTime: 0, // the timer the player sees; never rewound
  deaths: 0,
  gems: 0,
  gemsTotal: 0,
  charges: 0,
  maxCharges: 5,
  checkpoint: null, // {x, y} tile
  collectedGems: new Set(),
  collectedOrbs: new Set(),
  snapshots: [],
  rewinding: false,
  rewindCooldown: 0,
  shake: 0,
  flash: 0,
  hintUntil: 0,
  levelStartWorld: 0
};

const player = {
  x: 0, y: 0, w: 22, h: 30,
  vx: 0, vy: 0,
  grounded: false,
  face: 1,
  coyote: 0,
  buffer: 0,
  dropTimer: 0, // drop through one-way platforms
  squash: 0, // squash & stretch timer
  mover: null // mover the player is standing on
};

const camera = { x: 0, y: 0, scale: 1 };
let particles = [];
let ghosts = [];
let attractT = 0;

// ---------- input ----------
const keys = {};
const pressed = {}; // edge-triggered, consumed by the loop
const INPUT_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'KeyA', 'KeyD', 'KeyW', 'KeyS', 'KeyR', 'ShiftLeft', 'ShiftRight', 'Enter', 'Escape', 'KeyP', 'KeyM'];

window.addEventListener('keydown', (e) => {
  if (INPUT_KEYS.includes(e.code)) e.preventDefault();
  if (!e.repeat) {
    keys[e.code] = true;
    pressed[e.code] = true;
    RR_Audio.unlock();
  }
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => {
  for (const k in keys) keys[k] = false;
  if (Game.state === 'playing') pauseGame();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && Game.state === 'playing') pauseGame();
});
// Releases are heard wherever the pointer is, so a held button never sticks.
window.addEventListener('pointerup', () => { /* DOM buttons handle their own clicks */ });
window.addEventListener('pointercancel', () => {
  for (const k in keys) keys[k] = false;
});

function moveInput() {
  let d = 0;
  if (keys.ArrowLeft || keys.KeyA) d -= 1;
  if (keys.ArrowRight || keys.KeyD) d += 1;
  return d;
}
function jumpHeld() { return keys.ArrowUp || keys.KeyW || keys.Space; }
function rewindHeld() { return keys.KeyR || keys.ShiftLeft || keys.ShiftRight; }

// ---------- level loading ----------
function tileAt(tx, ty) {
  if (tx < 0 || tx >= Game.w) return '#'; // side walls
  if (ty < 0) return '#'; // ceiling
  if (ty >= Game.h) return '.'; // below the world: fall and die (no invisible floor)
  return Game.grid[ty][tx];
}
function isSolid(tx, ty) { return tileAt(tx, ty) === '#'; }
function isOneWay(tx, ty) { return tileAt(tx, ty) === '='; }

function findTile(ch) {
  for (let y = 0; y < Game.h; y++)
    for (let x = 0; x < Game.w; x++)
      if (Game.grid[y][x] === ch) return { x, y };
  return null;
}

function loadLevel(index) {
  const lv = LEVELS[index];
  Game.levelIndex = index;
  Game.level = lv;
  Game.grid = lv.grid.map(r => r.split(''));
  Game.w = lv.w;
  Game.h = lv.h;
  Game.worldTime = 0;
  Game.playTime = 0;
  Game.deaths = 0;
  Game.charges = lv.rewinds;
  Game.snapshots = [];
  Game.rewinding = false;
  Game.rewindCooldown = 0;
  Game.shake = 0;
  Game.flash = 0;
  Game.gemsTotal = 0;
  Game.gems = 0;
  Game.collectedGems = new Set();
  Game.collectedOrbs = new Set();
  Game.checkpoint = null;
  particles = [];
  ghosts = [];
  for (let y = 0; y < Game.h; y++)
    for (let x = 0; x < Game.w; x++)
      if (Game.grid[y][x] === 'o') Game.gemsTotal++;
  const spawn = findTile('S');
  respawnAt(spawn.x, spawn.y);
  Game.hintUntil = (index === 0) ? 9 : 0; // first-run controls hint, closes itself
  updateHUD();
}

function respawnAt(tx, ty) {
  player.x = tx * TILE + (TILE - player.w) / 2;
  player.y = ty * TILE + (TILE - player.h);
  player.vx = 0;
  player.vy = 0;
  player.grounded = false;
  player.mover = null;
  player.squash = 0;
  Game.snapshots = []; // death costs the rewind history: no rewinding past it
  snapCamera(true);
}

// ---------- movers and saws (pure functions of worldTime) ----------
function moverPos(m) {
  const t = (Game.worldTime / m.period + (m.phase || 0)) % 1;
  const s = Math.sin(t * Math.PI * 2);
  const range = m.range * TILE;
  const x = m.tx * TILE + (m.axis === 'x' ? s * range : 0);
  const y = m.ty * TILE + (m.axis === 'y' ? s * range : 0);
  return { x, y, w: m.w * TILE, h: TILE / 2 };
}
function moverDelta(m, dt) {
  const a = moverPosAt(m, Game.worldTime);
  const b = moverPosAt(m, Game.worldTime + dt);
  return { dx: b.x - a.x, dy: b.y - a.y };
}
function moverPosAt(m, t) {
  const u = (t / m.period + (m.phase || 0)) % 1;
  const s = Math.sin(u * Math.PI * 2);
  const range = m.range * TILE;
  return {
    x: m.tx * TILE + (m.axis === 'x' ? s * range : 0),
    y: m.ty * TILE + (m.axis === 'y' ? s * range : 0),
    w: m.w * TILE, h: TILE / 2
  };
}
function sawPos(s) {
  const u = ((Game.worldTime / s.period) % 1 + 1) % 1;
  const tri = u < 0.5 ? u * 2 : 2 - u * 2;
  return {
    x: (s.tx + 0.5) * TILE + tri * s.dx * TILE,
    y: (s.ty + 0.5) * TILE + tri * s.dy * TILE,
    r: 14,
    angle: Game.worldTime * 9
  };
}

// ---------- physics ----------
function collideAxis(dx, dy) {
  // Move one axis and resolve against solid tiles. Returns true on impact.
  if (dx !== 0) {
    player.x += dx;
    const top = Math.floor(player.y / TILE);
    const bottom = Math.floor((player.y + player.h - 0.01) / TILE);
    if (dx > 0) {
      const tx = Math.floor((player.x + player.w) / TILE);
      for (let ty = top; ty <= bottom; ty++) {
        if (isSolid(tx, ty)) { player.x = tx * TILE - player.w - 0.01; player.vx = 0; return true; }
      }
    } else {
      const tx = Math.floor(player.x / TILE);
      for (let ty = top; ty <= bottom; ty++) {
        if (isSolid(tx, ty)) { player.x = (tx + 1) * TILE + 0.01; player.vx = 0; return true; }
      }
    }
  }
  if (dy !== 0) {
    player.y += dy;
    const left = Math.floor(player.x / TILE);
    const right = Math.floor((player.x + player.w - 0.01) / TILE);
    if (dy > 0) {
      const ty = Math.floor((player.y + player.h) / TILE);
      for (let tx = left; tx <= right; tx++) {
        if (isSolid(tx, ty) || (isOneWay(tx, ty) && player.dropTimer <= 0 && player.vy >= 0)) {
          // one-way: only land if the feet were above the platform top
          if (isOneWay(tx, ty) && (player.y + player.h - dy) > ty * TILE + 6) continue;
          player.y = ty * TILE - player.h;
          if (!player.grounded && player.vy > 300) landDust();
          player.vy = 0;
          player.grounded = true;
          return true;
        }
      }
    } else {
      const ty = Math.floor(player.y / TILE);
      for (let tx = left; tx <= right; tx++) {
        if (isSolid(tx, ty)) { player.y = (ty + 1) * TILE + 0.01; player.vy = 0; return true; }
      }
    }
  }
  return false;
}

function stepPhysics(dt) {
  const wasGrounded = player.grounded;
  const dir = moveInput();
  const target = dir * MOVE_SPEED;
  const accel = player.grounded ? 2600 : 2600 * 0.85;
  if (player.vx < target) player.vx = Math.min(target, player.vx + accel * dt);
  else if (player.vx > target) player.vx = Math.max(target, player.vx - accel * dt);
  if (dir !== 0) player.face = dir;

  if (pressed.ArrowUp || pressed.KeyW || pressed.Space) player.buffer = JUMP_BUFFER;
  else player.buffer -= dt;
  if (player.grounded) player.coyote = COYOTE; else player.coyote -= dt;

  // drop through a one-way platform: Down + Jump
  if ((keys.ArrowDown || keys.KeyS) && (pressed.ArrowUp || pressed.KeyW || pressed.Space) && player.grounded) {
    player.dropTimer = 0.25;
    player.grounded = false;
    player.y += 2;
  }
  if (player.dropTimer > 0) player.dropTimer -= dt;

  if (player.buffer > 0 && player.coyote > 0) {
    player.vy = JUMP_VEL;
    player.grounded = false;
    player.coyote = 0;
    player.buffer = 0;
    player.squash = -0.12; // stretch on jump
    RR_Audio.jump();
    spawnParticles(player.x + player.w / 2, player.y + player.h, 6, '#cfd8ff', 60);
  }
  // variable jump height: releasing jump early cuts the rise
  if (!jumpHeld() && player.vy < -260) player.vy = -260;

  player.vy = Math.min(MAX_FALL, player.vy + GRAVITY * dt);
  player.grounded = false;

  // carry the player on a moving platform
  let standingMover = null;
  if (player.mover) {
    const d = moverDelta(player.mover, dt);
    player.x += d.dx;
    player.y += d.dy;
  }

  // sub-step so no step exceeds 8 px: nothing tunnels
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(player.vx), Math.abs(player.vy)) * dt / 8));
  const sdt = dt / steps;
  for (let i = 0; i < steps; i++) {
    collideAxis(player.vx * sdt, 0);
    collideAxis(0, player.vy * sdt);
    if (player.grounded) break;
  }

  // standing on a mover?
  if (player.grounded) {
    for (const m of Game.level.movers) {
      const p = moverPos(m);
      const feet = player.y + player.h;
      if (Math.abs(feet - p.y) < 3 && player.x + player.w > p.x + 2 && player.x < p.x + p.w - 2) {
        standingMover = m;
        break;
      }
    }
  }
  player.mover = standingMover;
  if (player.grounded && !wasGrounded) { player.squash = 0.12; RR_Audio.land(); }
  if (player.squash > 0) player.squash = Math.max(0, player.squash - dt);
  if (player.squash < 0) player.squash = Math.min(0, player.squash + dt);

  checkTiles();
  checkHazards();
}

// ---------- pickups, checkpoints, goal ----------
function overlap(ax, ay, aw, ah, bx, by, bw, bh) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

function checkTiles() {
  const x0 = Math.floor(player.x / TILE), x1 = Math.floor((player.x + player.w) / TILE);
  const y0 = Math.floor(player.y / TILE), y1 = Math.floor((player.y + player.h) / TILE);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const ch = tileAt(tx, ty);
      const cx = tx * TILE, cy = ty * TILE;
      if (ch === 'o' && !Game.collectedGems.has(tx + ',' + ty)) {
        if (overlap(player.x, player.y, player.w, player.h, cx + 6, cy + 6, 20, 20)) {
          Game.collectedGems.add(tx + ',' + ty);
          Game.gems++;
          RR_Audio.gem();
          spawnParticles(cx + 16, cy + 16, 10, '#5ff2e0', 90);
          updateHUD();
        }
      } else if (ch === 'R' && !Game.collectedOrbs.has(tx + ',' + ty)) {
        if (overlap(player.x, player.y, player.w, player.h, cx + 4, cy + 4, 24, 24)) {
          Game.collectedOrbs.add(tx + ',' + ty);
          Game.charges = Math.min(Game.maxCharges, Game.charges + 1);
          RR_Audio.orb();
          spawnParticles(cx + 16, cy + 16, 10, '#c77dff', 90);
          updateHUD();
        }
      } else if (ch === 'C') {
        if (overlap(player.x, player.y, player.w, player.h, cx, cy, TILE, TILE)) {
          if (!Game.checkpoint || Game.checkpoint.x !== tx || Game.checkpoint.y !== ty) {
            Game.checkpoint = { x: tx, y: ty };
            RR_Audio.checkpoint();
            spawnParticles(cx + 16, cy + 8, 12, '#7dff8a', 80);
          }
        }
      } else if (ch === 'B') {
        if (player.vy >= 0 && overlap(player.x, player.y + player.h - 4, player.w, 4, cx, cy, TILE, 10)) {
          player.vy = BOUNCE_VEL;
          player.grounded = false;
          player.squash = -0.16;
          RR_Audio.bounce();
          spawnParticles(cx + 16, cy, 8, '#ffd166', 110);
        }
      } else if (ch === 'G') {
        if (overlap(player.x, player.y, player.w, player.h, cx + 4, cy, 24, TILE)) {
          levelComplete();
        }
      }
    }
  }
}

function checkHazards() {
  // spikes: forgiving hitbox, inset from the drawn triangles
  const x0 = Math.floor(player.x / TILE), x1 = Math.floor((player.x + player.w) / TILE);
  const y0 = Math.floor(player.y / TILE), y1 = Math.floor((player.y + player.h) / TILE);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const ch = tileAt(tx, ty);
      if (ch === '^') {
        if (overlap(player.x + 4, player.y, player.w - 8, player.h, tx * TILE + 7, ty * TILE + 14, 18, 18)) return die();
      } else if (ch === 'v') {
        if (overlap(player.x + 4, player.y, player.w - 8, player.h, tx * TILE + 7, ty * TILE, 18, 18)) return die();
      }
    }
  }
  // saws
  for (const s of Game.level.saws) {
    const p = sawPos(s);
    const cx = player.x + player.w / 2, cy = player.y + player.h / 2;
    const dx = cx - p.x, dy = cy - p.y;
    if (dx * dx + dy * dy < (p.r + 9) * (p.r + 9)) return die();
  }
  // fell out of the world
  if (player.y > (Game.h + 3) * TILE) return die();
}

function die() {
  if (Game.state !== 'playing') return;
  Game.deaths++;
  totalDeaths++;
  store.set('rr-deaths', totalDeaths);
  RR_Audio.death();
  Game.shake = 0.5;
  spawnParticles(player.x + player.w / 2, player.y + player.h / 2, 26, '#ff5d5d', 220);
  spawnParticles(player.x + player.w / 2, player.y + player.h / 2, 14, '#ffffff', 160);
  const cp = Game.checkpoint || findTile('S');
  respawnAt(cp.x, cp.y);
  updateHUD();
}

// ---------- rewind ----------
function snapshot() {
  Game.snapshots.push({
    x: player.x, y: player.y, vx: player.vx, vy: player.vy,
    g: player.grounded, f: player.face,
    lt: Game.worldTime,
    gems: Array.from(Game.collectedGems),
    orbs: Array.from(Game.collectedOrbs)
  });
  if (Game.snapshots.length > REWIND_MAX) Game.snapshots.shift();
}

function applySnapshot(s) {
  player.x = s.x; player.y = s.y; player.vx = s.vx; player.vy = s.vy;
  player.grounded = s.g; player.face = s.f;
  Game.worldTime = s.lt;
  Game.collectedGems = new Set(s.gems);
  Game.collectedOrbs = new Set(s.orbs);
  Game.gems = Game.collectedGems.size;
  ghosts.push({ x: player.x, y: player.y, life: 0.5 });
  updateHUD();
}

function tryStartRewind() {
  if (Game.charges <= 0) return;
  if (Game.snapshots.length < REWIND_MIN) return;
  if (Game.rewindCooldown > 0) return;
  Game.charges--;
  Game.rewinding = true;
  RR_Audio.rewindStart();
  updateHUD();
}

function stepRewind() {
  // 2x speed: consume two snapshots per fixed step
  for (let i = 0; i < 2; i++) {
    const s = Game.snapshots.pop();
    if (!s) { stopRewind(); return; }
    applySnapshot(s);
  }
  if (Math.random() < 0.5) RR_Audio.rewindLoop();
}

function stopRewind() {
  if (!Game.rewinding) return;
  Game.rewinding = false;
  Game.rewindCooldown = 0.5;
  player.vx = 0;
  player.vy = Math.min(player.vy, 0);
}

// ---------- camera ----------
function snapCamera(snap) {
  const vw = canvas.width / camera.scale;
  const vh = canvas.height / camera.scale;
  let tx = player.x + player.w / 2 - vw / 2 + player.face * 40;
  let ty = player.y + player.h / 2 - vh / 2;
  tx = Math.max(0, Math.min(Game.w * TILE - vw, tx));
  ty = Math.max(0, Math.min(Game.h * TILE - vh, ty));
  if (snap || Game.w * TILE <= vw) camera.x = tx; else camera.x += (tx - camera.x) * (1 - Math.exp(-8 * STEP));
  if (snap || Game.h * TILE <= vh) camera.y = ty; else camera.y += (ty - camera.y) * (1 - Math.exp(-8 * STEP));
}

// ---------- particles ----------
function spawnParticles(x, y, n, color, speed) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = (0.3 + Math.random() * 0.7) * speed;
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 40, life: 0.5 + Math.random() * 0.4, max: 0.9, color, size: 2 + Math.random() * 3 });
  }
  if (particles.length > 300) particles.splice(0, particles.length - 300);
}
function landDust() {
  spawnParticles(player.x + player.w / 2, player.y + player.h, 8, '#8a93b8', 70);
}

// ---------- level flow ----------
function levelComplete() {
  if (Game.state !== 'playing') return;
  Game.state = 'complete';
  RR_Audio.goal();
  const ms = Math.round(Game.playTime * 1000);
  const prev = bestTimes[Game.levelIndex];
  const isBest = !prev || ms < prev;
  if (isBest) { bestTimes[Game.levelIndex] = ms; store.set('rr-best', bestTimes); }
  if (Game.levelIndex + 1 > unlocked && Game.levelIndex + 1 < LEVELS.length) {
    unlocked = Game.levelIndex + 1;
    store.set('rr-unlocked', unlocked);
  }
  spawnParticles(player.x + player.w / 2, player.y, 40, '#ffd166', 200);
  document.getElementById('complete-title').textContent = Game.level.name + ' clear!';
  document.getElementById('complete-stats').textContent =
    `Time ${fmtTime(ms)}${isBest ? ' — new best!' : ' (best ' + fmtTime(prev) + ')'}  •  Gems ${Game.gems}/${Game.gemsTotal}  •  Deaths ${Game.deaths}  •  Par ${Game.level.par}s`;
  document.getElementById('complete-next').style.display =
    Game.levelIndex + 1 < LEVELS.length ? '' : 'none';
  showScreen('complete');
}

function gameWin() {
  Game.state = 'win';
  RR_Audio.win();
  let totalMs = 0;
  for (let i = 0; i < LEVELS.length; i++) totalMs += bestTimes[i] || 0;
  document.getElementById('win-stats').textContent =
    `All 8 levels clear! Total best time ${fmtTime(totalMs)} • Total deaths ${totalDeaths}`;
  showScreen('win');
}

function pauseGame() {
  if (Game.state !== 'playing') return;
  Game.state = 'paused';
  showScreen('pause');
}
function resumeGame() {
  if (Game.state !== 'paused') return;
  Game.state = 'playing';
  showScreen(null);
  lastT = performance.now();
}
function quitToTitle() {
  Game.state = 'title';
  Game.level = LEVELS[0];
  Game.grid = LEVELS[0].grid.map(r => r.split(''));
  Game.w = LEVELS[0].w;
  Game.h = LEVELS[0].h;
  Game.worldTime = 0;
  attractT = 0;
  buildLevelList();
  showScreen('title');
}

function fmtTime(ms) {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  const ds = Math.floor((ms % 1000) / 100);
  return (m > 0 ? m + ':' + String(s).padStart(2, '0') : s) + '.' + ds;
}

// ---------- rendering ----------
function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
  canvas.style.width = window.innerWidth + 'px';
  canvas.style.height = window.innerHeight + 'px';
  camera.scale = (canvas.height / dpr) / (15 * TILE) * dpr;
  camera.scale = Math.max(0.75, Math.min(2.5, camera.scale));
  snapCamera(true);
}
window.addEventListener('resize', resize);

function drawBackground() {
  const w = canvas.width, h = canvas.height;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#171233');
  g.addColorStop(0.55, '#2b1d4e');
  g.addColorStop(0.8, '#57294f');
  g.addColorStop(1, '#8a3b46');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // stars
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  for (let i = 0; i < 70; i++) {
    const sx = (i * 137.5 + camera.x * 0.05) % w;
    const sy = (i * 89.3) % (h * 0.45);
    ctx.fillRect(sx, sy, 2, 2);
  }
  // parallax hills (two layers, drawn from the camera)
  drawHills(0.25, '#241a44', 0.55);
  drawHills(0.5, '#1c1436', 0.75);
  // drifting clouds
  ctx.fillStyle = 'rgba(255,214,180,0.10)';
  for (let i = 0; i < 6; i++) {
    const cx = ((i * 397 + Game.worldTime * 12) % (w + 320)) - 160;
    const cy = 40 + i * 46;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 90, 18, 0, 0, Math.PI * 2);
    ctx.ellipse(cx + 50, cy + 8, 60, 14, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}
function drawHills(par, color, baseFrac) {
  const w = canvas.width, h = canvas.height;
  const off = camera.x * par;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let x = 0; x <= w; x += 40) {
    const wx = x + off;
    const y = h * baseFrac + Math.sin(wx * 0.004) * 60 + Math.sin(wx * 0.011) * 30;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();
}

function drawTiles() {
  const x0 = Math.max(0, Math.floor(camera.x / TILE) - 1);
  const x1 = Math.min(Game.w - 1, Math.ceil((camera.x + canvas.width / camera.scale) / TILE) + 1);
  const y0 = Math.max(0, Math.floor(camera.y / TILE) - 1);
  const y1 = Math.min(Game.h - 1, Math.ceil((camera.y + canvas.height / camera.scale) / TILE) + 1);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const ch = Game.grid[ty][tx];
      const px = tx * TILE, py = ty * TILE;
      if (ch === '#') {
        ctx.fillStyle = '#2e3350';
        ctx.fillRect(px, py, TILE, TILE);
        ctx.fillStyle = '#454b73';
        ctx.fillRect(px, py, TILE, 5);
        ctx.fillStyle = '#232742';
        ctx.fillRect(px, py + TILE - 4, TILE, 4);
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fillRect(px + 6, py + 10, 8, 3);
        ctx.fillRect(px + 18, py + 20, 8, 3);
      } else if (ch === '=') {
        ctx.fillStyle = '#8a5a33';
        ctx.fillRect(px, py, TILE, 9);
        ctx.fillStyle = '#b07a45';
        ctx.fillRect(px, py, TILE, 3);
        ctx.fillStyle = '#5d3a1e';
        ctx.fillRect(px + 4, py + 4, 3, 3);
        ctx.fillRect(px + 20, py + 4, 3, 3);
      } else if (ch === '^') {
        ctx.fillStyle = '#c8ccd8';
        for (let i = 0; i < 4; i++) {
          const sx = px + i * 8;
          ctx.beginPath();
          ctx.moveTo(sx, py + TILE);
          ctx.lineTo(sx + 4, py + 8);
          ctx.lineTo(sx + 8, py + TILE);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = '#6d7286';
        ctx.fillRect(px, py + TILE - 3, TILE, 3);
      } else if (ch === 'v') {
        ctx.fillStyle = '#c8ccd8';
        for (let i = 0; i < 4; i++) {
          const sx = px + i * 8;
          ctx.beginPath();
          ctx.moveTo(sx, py);
          ctx.lineTo(sx + 4, py + TILE - 8);
          ctx.lineTo(sx + 8, py);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = '#6d7286';
        ctx.fillRect(px, py, TILE, 3);
      } else if (ch === 'B') {
        const squish = 1;
        ctx.fillStyle = '#ffd166';
        ctx.fillRect(px + 2, py + TILE - 10 * squish, TILE - 4, 10 * squish);
        ctx.fillStyle = '#e09f3e';
        ctx.fillRect(px + 2, py + TILE - 4, TILE - 4, 4);
        ctx.fillStyle = '#2e3350';
        ctx.fillRect(px, py + TILE - 3, TILE, 3);
      } else if (ch === 'o') {
        if (Game.collectedGems.has(tx + ',' + ty)) continue;
        const bob = Math.sin(Game.worldTime * 3 + tx) * 3;
        const cx = px + 16, cy = py + 16 + bob;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(Math.sin(Game.worldTime * 2 + tx) * 0.3);
        ctx.fillStyle = '#5ff2e0';
        ctx.beginPath();
        ctx.moveTo(0, -9); ctx.lineTo(7, 0); ctx.lineTo(0, 9); ctx.lineTo(-7, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.moveTo(0, -9); ctx.lineTo(7, 0); ctx.lineTo(0, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else if (ch === 'R') {
        if (Game.collectedOrbs.has(tx + ',' + ty)) continue;
        const cx = px + 16, cy = py + 16;
        const pulse = 1 + Math.sin(Game.worldTime * 4) * 0.15;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(pulse, pulse);
        ctx.strokeStyle = '#c77dff';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, 9, Game.worldTime * 2, Game.worldTime * 2 + Math.PI * 1.4);
        ctx.stroke();
        ctx.fillStyle = '#c77dff';
        ctx.beginPath();
        ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (ch === 'C') {
        const active = Game.checkpoint && Game.checkpoint.x === tx && Game.checkpoint.y === ty;
        ctx.fillStyle = '#8a93b8';
        ctx.fillRect(px + 15, py + 4, 2, 28);
        ctx.fillStyle = active ? '#7dff8a' : '#5a6285';
        ctx.beginPath();
        ctx.moveTo(px + 17, py + 4);
        ctx.lineTo(px + 30, py + 9);
        ctx.lineTo(px + 17, py + 14);
        ctx.closePath();
        ctx.fill();
      } else if (ch === 'G') {
        const cx = px + 16, cy = py + 16;
        const pulse = 1 + Math.sin(Game.worldTime * 3) * 0.12;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(pulse, pulse);
        ctx.fillStyle = '#ffd166';
        ctx.beginPath();
        ctx.arc(0, 0, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff3c4';
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = '#ffd166';
        ctx.fillRect(px + 15, py - 2, 2, 6);
      }
    }
  }
  // moving platforms
  for (const m of Game.level.movers) {
    const p = moverPos(m);
    ctx.fillStyle = '#7c5a3a';
    ctx.fillRect(p.x, p.y, p.w, p.h);
    ctx.fillStyle = '#a87c4f';
    ctx.fillRect(p.x, p.y, p.w, 4);
    ctx.fillStyle = '#5d3a1e';
    ctx.fillRect(p.x + 4, p.y + p.h - 4, p.w - 8, 4);
  }
  // saws
  for (const s of Game.level.saws) {
    const p = sawPos(s);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.fillStyle = '#d7dae2';
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const a2 = a + Math.PI / 8;
      ctx.lineTo(Math.cos(a) * 15, Math.sin(a) * 15);
      ctx.lineTo(Math.cos(a2) * 9, Math.sin(a2) * 9);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#3a3f58';
    ctx.beginPath();
    ctx.arc(0, 0, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawPlayer() {
  const squash = player.squash;
  const w = player.w * (1 + squash * 0.6);
  const h = player.h * (1 - squash * 0.6);
  const x = player.x + (player.w - w) / 2;
  const y = player.y + (player.h - h);
  // rewind ghosts
  for (const g of ghosts) {
    ctx.globalAlpha = g.life * 0.5;
    ctx.fillStyle = '#c77dff';
    ctx.fillRect(g.x, g.y, player.w, player.h);
  }
  ctx.globalAlpha = 1;
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath();
  ctx.ellipse(player.x + player.w / 2, player.y + player.h + 3, 11, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  // body
  ctx.fillStyle = '#ff6b6b';
  roundRect(x, y, w, h, 6);
  ctx.fill();
  ctx.fillStyle = '#e05252';
  ctx.fillRect(x, y + h - 7, w, 7);
  // face: eyes look where the player faces
  const ex = player.face > 0 ? x + w - 9 : x + 3;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(ex, y + 8, 6, 7);
  ctx.fillRect(ex + (player.face > 0 ? -7 : 7), y + 8, 6, 7);
  ctx.fillStyle = '#1c1c28';
  ctx.fillRect(ex + (player.face > 0 ? 3 : 0), y + 10, 3, 4);
  ctx.fillRect(ex + (player.face > 0 ? -4 : 3), y + 10, 3, 4);
  // rewind tint while rewinding
  if (Game.rewinding) {
    ctx.fillStyle = 'rgba(199,125,255,0.25)';
    ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
  }
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += 300 * dt;
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x, p.y, p.size, p.size);
  }
  ctx.globalAlpha = 1;
  for (let i = ghosts.length - 1; i >= 0; i--) {
    ghosts[i].life -= dt;
    if (ghosts[i].life <= 0) ghosts.splice(i, 1);
  }
}

function drawHUD() {
  const u = Math.max(14, Math.min(22, canvas.height / 45));
  ctx.save();
  ctx.font = 'bold ' + u + 'px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  // top-left: level + timer
  ctx.fillStyle = 'rgba(10,8,24,0.55)';
  ctx.fillRect(10, 10, 250, 64);
  ctx.fillStyle = '#ece7d8';
  ctx.fillText(Game.level.name + '  •  Level ' + (Game.levelIndex + 1) + '/8', 20, 16);
  ctx.fillStyle = '#ffd166';
  ctx.fillText(fmtTime(Game.playTime * 1000) + '  (par ' + Game.level.par + 's)', 20, 16 + u + 6);
  // top-right: gems, rewinds, deaths
  const right = canvas.width - 20;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#5ff2e0';
  ctx.fillText('◆ ' + Game.gems + '/' + Game.gemsTotal, right, 16);
  ctx.fillStyle = Game.charges > 0 ? '#c77dff' : '#8a93b8';
  ctx.fillText('⟲ ' + Game.charges + (Game.rewinding ? '  REWINDING' : ''), right, 16 + u + 6);
  ctx.fillStyle = '#ff8a8a';
  ctx.fillText('✕ ' + Game.deaths, right, 16 + 2 * (u + 6));
  ctx.textAlign = 'left';
  // rewind history bar (bottom centre) — how far back you can go
  if (Game.state === 'playing') {
    const bw = 180, bh = 8;
    const bx = (canvas.width - bw) / 2, by = canvas.height - 24;
    ctx.fillStyle = 'rgba(10,8,24,0.55)';
    ctx.fillRect(bx - 6, by - 6, bw + 12, bh + 12);
    ctx.fillStyle = '#3a3f58';
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = Game.rewinding ? '#c77dff' : '#7c6bb0';
    ctx.fillRect(bx, by, bw * (Game.snapshots.length / REWIND_MAX), bh);
    ctx.fillStyle = '#ece7d8';
    ctx.font = u * 0.7 + 'px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('REWIND  [R]', bx + bw / 2, by - 22);
    ctx.textAlign = 'left';
  }
  // first-run hint, closes itself
  if (Game.hintUntil > 0 && Game.state === 'playing') {
    ctx.fillStyle = 'rgba(10,8,24,0.65)';
    const msg = 'Move: ← → or A/D   •   Jump: Space / W   •   Rewind time: hold R   •   Pause: Esc';
    ctx.font = 'bold ' + Math.round(u * 0.85) + 'px system-ui, sans-serif';
    const tw = ctx.measureText(msg).width;
    ctx.fillRect((canvas.width - tw) / 2 - 12, canvas.height - 64, tw + 24, 30);
    ctx.fillStyle = '#ece7d8';
    ctx.textAlign = 'center';
    ctx.fillText(msg, canvas.width / 2, canvas.height - 58);
    ctx.textAlign = 'left';
  }
  ctx.restore();
}

function drawRewindOverlay() {
  if (!Game.rewinding) return;
  ctx.fillStyle = 'rgba(120,60,200,0.18)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = 'rgba(199,125,255,0.5)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 5; i++) {
    const y = (i * 137 + Game.worldTime * 400) % canvas.height;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(canvas.width, y);
    ctx.stroke();
  }
}

function render(dt) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawBackground();
  const shx = Game.shake > 0 ? (Math.random() - 0.5) * Game.shake * 14 : 0;
  const shy = Game.shake > 0 ? (Math.random() - 0.5) * Game.shake * 14 : 0;
  ctx.setTransform(camera.scale, 0, 0, camera.scale, -camera.x * camera.scale + shx, -camera.y * camera.scale + shy);
  drawTiles();
  drawPlayer();
  drawParticles(dt);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawRewindOverlay();
  if (Game.state === 'playing' || Game.state === 'paused') drawHUD();
  if (Game.flash > 0) {
    ctx.fillStyle = 'rgba(255,255,255,' + Math.min(0.6, Game.flash) + ')';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
}

// ---------- HUD (DOM bits) ----------
function updateHUD() { /* canvas HUD reads Game directly each frame */ }

// ---------- menus ----------
function showScreen(name) {
  for (const id of ['title', 'levels', 'howto', 'settings', 'pause', 'complete', 'win']) {
    const el = document.getElementById('screen-' + id);
    if (el) el.classList.toggle('hidden', id !== name);
  }
  document.getElementById('hud-note').classList.toggle('hidden', name !== null);
}

function buildLevelList() {
  const list = document.getElementById('level-list');
  list.innerHTML = '';
  LEVELS.forEach((lv, i) => {
    const b = document.createElement('button');
    b.className = 'level-btn' + (i > unlocked ? ' locked' : '');
    const best = bestTimes[i];
    b.innerHTML = '<span class="lv-num">' + (i + 1) + '</span> ' +
      '<span class="lv-name">' + lv.name + '</span>' +
      '<span class="lv-meta">' + (best ? 'best ' + fmtTime(best) : (i > unlocked ? 'locked' : 'par ' + lv.par + 's')) + '</span>';
    b.disabled = i > unlocked;
    b.addEventListener('click', () => { RR_Audio.click(); startLevel(i); });
    list.appendChild(b);
  });
}

function startLevel(i) {
  loadLevel(i);
  Game.state = 'playing';
  showScreen(null);
  lastT = performance.now();
}

function bindMenus() {
  const on = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', () => { RR_Audio.unlock(); RR_Audio.click(); fn(); });
  };
  on('btn-play', () => startLevel(Math.min(unlocked, LEVELS.length - 1)));
  on('btn-levels', () => { buildLevelList(); showScreen('levels'); });
  on('btn-howto', () => showScreen('howto'));
  on('btn-settings', () => showScreen('settings'));
  on('btn-back-title', () => showScreen('title'));
  on('btn-back-title-2', () => showScreen('title'));
  on('btn-back-title-3', () => showScreen('title'));
  on('btn-resume', resumeGame);
  on('btn-restart', () => { loadLevel(Game.levelIndex); Game.state = 'playing'; showScreen(null); lastT = performance.now(); });
  on('btn-quit', quitToTitle);
  on('btn-next', () => {
    if (Game.levelIndex + 1 < LEVELS.length) startLevel(Game.levelIndex + 1);
    else gameWin();
  });
  on('btn-replay', () => startLevel(Game.levelIndex));
  on('btn-complete-title', quitToTitle);
  on('btn-win-title', quitToTitle);
  on('btn-win-replay', () => startLevel(0));
  const muteBtn = document.getElementById('btn-mute');
  const syncMute = () => { muteBtn.textContent = RR_Audio.muted ? 'Sound: Off' : 'Sound: On'; };
  muteBtn.addEventListener('click', () => {
    RR_Audio.setMuted(!RR_Audio.muted);
    syncMute();
  });
  syncMute();
  document.getElementById('mute-label').textContent = RR_Audio.muted ? 'Sound: Off (M)' : 'Sound: On (M)';
}

// ---------- main loop ----------
let lastT = performance.now();
let accumulator = 0;

function frame(now) {
  requestAnimationFrame(frame);
  let dt = (now - lastT) / 1000;
  lastT = now;
  if (dt > 0.25) dt = 0.25; // fresh baseline after a hitch or hidden tab

  if (Game.state === 'title') {
    attractT += dt;
    Game.worldTime += dt;
    // slow camera pan across level 1 behind the title
    const vw = canvas.width / camera.scale;
    const maxX = Math.max(0, Game.w * TILE - vw);
    camera.x = (Math.sin(attractT * 0.08) * 0.5 + 0.5) * maxX;
    camera.y = Math.max(0, Game.h * TILE - canvas.height / camera.scale);
    render(dt);
    return;
  }

  if (Game.state === 'playing') {
    if (pressed.Escape || pressed.KeyP) { pauseGame(); }
    if (pressed.KeyM) {
      RR_Audio.setMuted(!RR_Audio.muted);
      document.getElementById('mute-label').textContent = RR_Audio.muted ? 'Sound: Off (M)' : 'Sound: On (M)';
    }
    if (Game.hintUntil > 0) Game.hintUntil -= dt;
    if (Game.rewindCooldown > 0) Game.rewindCooldown -= dt;
    if (Game.shake > 0) Game.shake = Math.max(0, Game.shake - dt * 1.8);
    if (Game.flash > 0) Game.flash = Math.max(0, Game.flash - dt * 2);

    accumulator += dt;
    let steps = 0;
    while (accumulator >= STEP && steps < 5) {
      accumulator -= STEP;
      steps++;
      Game.worldTime += STEP;
      if (!Game.rewinding) Game.playTime += STEP;
      if (rewindHeld() && !Game.rewinding) tryStartRewind();
      if (Game.rewinding && !rewindHeld()) stopRewind();
      if (Game.rewinding) stepRewind();
      else {
        stepPhysics(STEP);
        snapshot();
      }
      if (Game.state !== 'playing') break; // level complete / death handled
    }
    if (steps >= 5) accumulator = 0; // drop backlog after a hitch
    snapCamera(false);
    render(dt);
  } else if (Game.state === 'paused' || Game.state === 'complete' || Game.state === 'win') {
    render(dt);
  }
  for (const k in pressed) pressed[k] = false;
}

// ---------- boot ----------
function boot() {
  resize();
  bindMenus();
  buildLevelList();
  // title shows level 1 behind it
  Game.level = LEVELS[0];
  Game.grid = LEVELS[0].grid.map(r => r.split(''));
  Game.w = LEVELS[0].w;
  Game.h = LEVELS[0].h;
  Game.worldTime = 0;
  const spawn = findTile('S');
  player.x = spawn.x * TILE;
  player.y = spawn.y * TILE;
  snapCamera(true);
  showScreen('title');
  requestAnimationFrame(frame);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
