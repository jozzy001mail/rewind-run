// Rewind Run — synthesized sound effects (Web Audio, no audio files).
// The AudioContext is created lazily on the first user gesture, so the
// game never fights the browser autoplay policy.
const RR_Audio = (() => {
  let ctx = null;
  let muted = false;
  try { muted = localStorage.getItem('rr-muted') === '1'; } catch (e) { /* storage blocked */ }

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone(freq, dur, type, vol, slideTo) {
    if (muted) return;
    const c = ensure();
    if (!c) return;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type || 'square';
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t + dur);
    gain.gain.setValueAtTime(vol || 0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  function noise(dur, vol, filterFreq) {
    if (muted) return;
    const c = ensure();
    if (!c) return;
    const t = c.currentTime;
    const len = Math.max(1, Math.floor(c.sampleRate * dur));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = c.createBufferSource();
    src.buffer = buf;
    const gain = c.createGain();
    gain.gain.setValueAtTime(vol || 0.15, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = filterFreq || 1200;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(c.destination);
    src.start(t);
  }

  return {
    get muted() { return muted; },
    unlock() { ensure(); },
    setMuted(m) {
      muted = !!m;
      try { localStorage.setItem('rr-muted', muted ? '1' : '0'); } catch (e) { /* storage blocked */ }
    },
    click() { tone(660, 0.06, 'square', 0.08); },
    jump() { tone(300, 0.14, 'square', 0.10, 620); },
    land() { noise(0.06, 0.08, 500); },
    gem() { tone(880, 0.09, 'sine', 0.12); setTimeout(() => tone(1320, 0.12, 'sine', 0.10), 60); },
    orb() { tone(520, 0.12, 'triangle', 0.12, 1040); },
    checkpoint() { tone(523, 0.12, 'triangle', 0.12); setTimeout(() => tone(784, 0.18, 'triangle', 0.12), 100); },
    bounce() { tone(220, 0.18, 'sine', 0.14, 880); },
    death() { noise(0.25, 0.20, 900); tone(160, 0.3, 'sawtooth', 0.12, 40); },
    goal() {
      [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.18, 'triangle', 0.13), i * 110));
    },
    rewindStart() { tone(900, 0.35, 'sawtooth', 0.07, 180); },
    rewindLoop() { tone(440, 0.08, 'sine', 0.05, 330); },
    win() {
      [523, 659, 784, 1047, 1319].forEach((f, i) => setTimeout(() => tone(f, 0.25, 'triangle', 0.13), i * 130));
    }
  };
})();
