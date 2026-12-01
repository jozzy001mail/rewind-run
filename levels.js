// Rewind Run — level data.
// Levels are built from placements (not hand-counted strings) so the grid is
// always well-formed. One grid is both the picture and the collision layer:
// what is drawn solid is what collides, and vice versa.
//
// Tile legend (grid cells):
//   '.' empty   '#' solid   '=' one-way platform   '^' floor spikes
//   'v' ceiling spikes   'B' bounce pad
//   'o' gem  'R' rewind orb  'C' checkpoint  'S' spawn  'G' goal
//
// Movers and saws are separate objects (they move with level time, so the
// rewind system can restore them exactly by restoring level time).
//
// World scale (see game.js): tile 32px. Player jump ~4.3 tiles high,
// horizontal jump ~5-6 tiles with a run-up. Keep gaps <= 4 tiles and
// climbs <= 3 tiles per step unless a mover or bounce pad helps.

function buildLevel(spec) {
  const w = spec.w, h = spec.h;
  const grid = [];
  for (let y = 0; y < h; y++) grid.push(new Array(w).fill('.'));
  const put = (x, y, ch) => { if (x >= 0 && x < w && y >= 0 && y < h) grid[y][x] = ch; };
  const rect = (x, y, rw, rh, ch) => {
    for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) put(x + i, y + j, ch);
  };
  (spec.solids || []).forEach(s => rect(s[0], s[1], s[2], s[3], '#'));
  (spec.oneways || []).forEach(s => rect(s[0], s[1], s[2], 1, '='));
  (spec.spikes || []).forEach(s => {
    for (let i = 0; i < s[2]; i++) put(s[0] + i, s[1], s[3] === 'down' ? 'v' : '^');
  });
  (spec.bounces || []).forEach(s => put(s[0], s[1], 'B'));
  (spec.gems || []).forEach(g => put(g[0], g[1], 'o'));
  (spec.orbs || []).forEach(g => put(g[0], g[1], 'R'));
  (spec.checkpoints || []).forEach(g => put(g[0], g[1], 'C'));
  put(spec.spawn[0], spec.spawn[1], 'S');
  put(spec.goal[0], spec.goal[1], 'G');
  return {
    name: spec.name,
    par: spec.par,
    rewinds: spec.rewinds,
    w, h,
    grid: grid.map(row => row.join('')),
    movers: spec.movers || [],
    saws: spec.saws || []
  };
}

const LEVELS = [
  // 1 — First Steps. Flat ground, one pit, one spike patch, platforms.
  buildLevel({
    name: 'First Steps', par: 35, rewinds: 3, w: 48, h: 18,
    solids: [[0, 16, 20, 2], [24, 16, 24, 2]],
    oneways: [[8, 13, 3], [14, 11, 3], [26, 12, 3]],
    spikes: [[30, 15, 3]],
    gems: [[9, 12], [15, 10], [27, 11]],
    orbs: [[38, 15]],
    spawn: [2, 15], goal: [45, 15]
  }),

  // 2 — Spike Garden. Spike pits and one-way platforms over them.
  buildLevel({
    name: 'Spike Garden', par: 45, rewinds: 3, w: 56, h: 18,
    solids: [[0, 16, 12, 2], [16, 16, 12, 2], [32, 16, 24, 2]],
    oneways: [[12, 13, 4], [28, 12, 4], [40, 13, 3]],
    spikes: [[13, 15, 3], [29, 15, 3], [44, 15, 4]],
    gems: [[13, 12], [30, 11], [41, 12], [50, 14]],
    orbs: [[22, 14]],
    checkpoints: [[32, 15]],
    spawn: [2, 15], goal: [53, 15]
  }),

  // 3 — Up and Over. A vertical climb on moving platforms and ledges.
  buildLevel({
    name: 'Up and Over', par: 60, rewinds: 3, w: 56, h: 18,
    solids: [
      [0, 16, 14, 2], [18, 16, 12, 2], [34, 16, 22, 2],
      [0, 12, 6, 1], [8, 9, 6, 1], [16, 6, 6, 1],
      [40, 12, 6, 1], [48, 9, 6, 1]
    ],
    oneways: [[24, 13, 3], [28, 10, 3]],
    spikes: [[19, 15, 3], [35, 15, 3]],
    gems: [[3, 11], [11, 8], [19, 5], [25, 12], [43, 11], [51, 8]],
    orbs: [[30, 15], [20, 5]],
    movers: [
      { tx: 14, ty: 12, w: 2, axis: 'y', range: 4, period: 4, phase: 0 },
      { tx: 34, ty: 12, w: 2, axis: 'x', range: 5, period: 5, phase: 0.5 }
    ],
    checkpoints: [[34, 15]],
    spawn: [2, 15], goal: [53, 15]
  }),

  // 4 — Saw Lane. Saws patrol the corridors; checkpoints between them.
  buildLevel({
    name: 'Saw Lane', par: 60, rewinds: 4, w: 64, h: 18,
    solids: [[0, 16, 20, 2], [24, 16, 16, 2], [44, 16, 20, 2]],
    oneways: [[20, 13, 4], [40, 13, 4], [52, 12, 3]],
    spikes: [[26, 15, 2], [46, 15, 2]],
    gems: [[10, 14], [22, 12], [32, 14], [42, 12], [53, 11], [58, 14]],
    orbs: [[14, 15], [36, 15]],
    saws: [
      { tx: 8, ty: 14, dx: 6, dy: 0, period: 3 },
      { tx: 30, ty: 14, dx: 5, dy: 0, period: 2.6 },
      { tx: 50, ty: 14, dx: 6, dy: 0, period: 3.4 }
    ],
    checkpoints: [[24, 15], [44, 15]],
    spawn: [2, 15], goal: [61, 15]
  }),

  // 5 — Bounce House. Bounce pads launch you over spike floors.
  buildLevel({
    name: 'Bounce House', par: 60, rewinds: 3, w: 64, h: 18,
    solids: [[0, 16, 16, 2], [20, 16, 12, 2], [36, 16, 12, 2], [52, 16, 12, 2]],
    spikes: [[17, 15, 3], [33, 15, 3], [49, 15, 3]],
    bounces: [[14, 15], [30, 15], [46, 15]],
    oneways: [[22, 12, 3], [38, 12, 3], [54, 12, 3]],
    gems: [[16, 12], [24, 11], [32, 12], [40, 11], [48, 12], [56, 11]],
    orbs: [[26, 15], [44, 15]],
    checkpoints: [[36, 15]],
    spawn: [2, 15], goal: [61, 15]
  }),

  // 6 — The Gauntlet. Everything mixed: spikes, saws, movers, tight jumps.
  buildLevel({
    name: 'The Gauntlet', par: 75, rewinds: 4, w: 72, h: 18,
    solids: [
      [0, 16, 12, 2], [16, 16, 10, 2], [30, 16, 12, 2],
      [46, 16, 10, 2], [60, 16, 12, 2],
      [6, 12, 4, 1], [52, 12, 4, 1]
    ],
    oneways: [[12, 13, 4], [26, 12, 4], [42, 13, 4], [56, 12, 4]],
    spikes: [[17, 15, 3], [31, 15, 3], [47, 15, 3], [61, 15, 3]],
    bounces: [[10, 15]],
    gems: [[7, 11], [14, 12], [28, 11], [35, 14], [44, 12], [53, 11], [58, 11], [66, 14]],
    orbs: [[22, 15], [50, 15]],
    movers: [{ tx: 38, ty: 13, w: 2, axis: 'y', range: 4, period: 3.6, phase: 0 }],
    saws: [
      { tx: 20, ty: 14, dx: 4, dy: 0, period: 2.4 },
      { tx: 64, ty: 14, dx: 4, dy: 0, period: 2.8 }
    ],
    checkpoints: [[30, 15], [46, 15]],
    spawn: [2, 15], goal: [69, 15]
  }),

  // 7 — Rewind Required. Long spike pits and mover rides where a mistimed
  // jump means death unless you rewind. Orbs are plentiful on purpose.
  buildLevel({
    name: 'Rewind Required', par: 75, rewinds: 5, w: 72, h: 18,
    solids: [[0, 16, 14, 2], [20, 16, 10, 2], [36, 16, 10, 2], [52, 16, 20, 2]],
    oneways: [[14, 13, 3], [30, 12, 3], [46, 13, 3]],
    spikes: [[15, 15, 5], [31, 15, 5], [47, 15, 5]],
    gems: [[8, 14], [16, 12], [25, 14], [32, 11], [41, 14], [48, 12], [58, 14], [64, 14]],
    orbs: [[12, 15], [28, 15], [44, 15], [56, 15]],
    movers: [
      { tx: 16, ty: 12, w: 2, axis: 'x', range: 4, period: 3, phase: 0 },
      { tx: 48, ty: 12, w: 2, axis: 'y', range: 4, period: 3.4, phase: 0.25 }
    ],
    saws: [{ tx: 40, ty: 14, dx: 4, dy: 0, period: 2.2 }],
    checkpoints: [[20, 15], [36, 15], [52, 15]],
    spawn: [2, 15], goal: [69, 15]
  }),

  // 8 — Final Clock. The longest level: every hazard, three checkpoints,
  // and a tight par time.
  buildLevel({
    name: 'Final Clock', par: 100, rewinds: 5, w: 96, h: 18,
    solids: [
      [0, 16, 14, 2], [18, 16, 12, 2], [34, 16, 12, 2],
      [50, 16, 12, 2], [66, 16, 12, 2], [82, 16, 14, 2],
      [10, 12, 4, 1], [58, 12, 4, 1], [74, 9, 4, 1]
    ],
    oneways: [[14, 13, 4], [30, 12, 4], [46, 13, 4], [62, 12, 4], [78, 13, 4]],
    spikes: [[15, 15, 3], [31, 15, 3], [47, 15, 3], [63, 15, 3], [79, 15, 3]],
    bounces: [[12, 15], [68, 15]],
    gems: [[11, 11], [16, 14], [24, 14], [32, 11], [40, 14], [48, 12], [56, 14], [60, 11], [72, 14], [76, 8], [84, 14], [90, 14]],
    orbs: [[20, 15], [44, 15], [70, 15], [88, 15]],
    movers: [
      { tx: 36, ty: 12, w: 2, axis: 'y', range: 4, period: 3.2, phase: 0 },
      { tx: 84, ty: 12, w: 2, axis: 'x', range: 5, period: 4, phase: 0.5 }
    ],
    saws: [
      { tx: 26, ty: 14, dx: 4, dy: 0, period: 2.4 },
      { tx: 54, ty: 14, dx: 4, dy: 0, period: 2.6 }
    ],
    checkpoints: [[34, 15], [50, 15], [66, 15]],
    spawn: [2, 15], goal: [93, 15]
  })
];

if (typeof module !== 'undefined') module.exports = { LEVELS, buildLevel };
