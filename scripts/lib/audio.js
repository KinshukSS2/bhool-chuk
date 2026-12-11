// A tiny offline synthesizer: an original lo-fi backing track plus UI sound effects,
// rendered sample by sample and written as a 16-bit stereo WAV. No dependencies.
import { writeFileSync } from 'node:fs';

export const SR = 44100;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const midi = (n) => 440 * 2 ** ((n - 69) / 12);

export class Mix {
  constructor(seconds) {
    this.n = Math.ceil(seconds * SR);
    this.L = new Float32Array(this.n);
    this.R = new Float32Array(this.n);
    this.rand = rng(1337);
  }

  /** Add a mono generator fn(tLocal, i) over [t0, t0+dur) with panning (-1..1). */
  add(t0, dur, fn, gain = 1, pan = 0) {
    const s0 = Math.max(0, Math.floor(t0 * SR));
    const s1 = Math.min(this.n, Math.floor((t0 + dur) * SR));
    const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4);
    const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4);
    for (let i = s0; i < s1; i++) {
      const v = fn((i - s0) / SR, i - s0);
      this.L[i] += v * gl;
      this.R[i] += v * gr;
    }
  }

  // ─── instruments ───────────────────────────────────────────────────────────

  pad(t0, dur, notes, gain = 0.05) {
    const attack = 0.35;
    const release = 0.6;
    for (const n of notes) {
      for (const [detune, pan] of [[-0.12, -0.5], [0.12, 0.5]]) {
        const f = midi(n + detune);
        let phase = this.rand();
        let lp = 0;
        let lp2 = 0;
        this.add(t0, dur + release, (t) => {
          phase += f / SR;
          phase -= Math.floor(phase);
          const saw = 2 * phase - 1;
          lp += 0.06 * (saw - lp);
          lp2 += 0.06 * (lp - lp2);
          const env = Math.min(1, t / attack) * (t > dur ? Math.max(0, 1 - (t - dur) / release) : 1);
          const wobble = 1 + 0.08 * Math.sin(2 * Math.PI * 0.4 * t);
          return lp2 * env * wobble;
        }, gain, pan);
      }
    }
  }

  bass(t0, dur, note, gain = 0.22) {
    const f = midi(note);
    this.add(t0, dur, (t) => {
      const env = Math.min(1, t / 0.01) * Math.exp(-t * 2.2) * Math.min(1, (dur - t) / 0.05);
      const s = Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t);
      return Math.tanh(1.5 * s) * env;
    }, gain);
  }

  kick(t0, gain = 0.55) {
    let phase = 0;
    this.add(t0, 0.45, (t) => {
      const f = 48 + 110 * Math.exp(-t * 28);
      phase += f / SR;
      return Math.sin(2 * Math.PI * phase) * Math.exp(-t * 7.5);
    }, gain);
  }

  snare(t0, gain = 0.16) {
    let hp = 0;
    let prev = 0;
    this.add(t0, 0.25, (t) => {
      const w = this.rand() * 2 - 1;
      hp = 0.85 * (hp + w - prev);
      prev = w;
      const body = Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 30) * 0.5;
      return (hp * Math.exp(-t * 18) + body) * 0.9;
    }, gain, 0.05);
  }

  hat(t0, gain = 0.05, pan = 0.3) {
    let prev = 0;
    this.add(t0, 0.06, (t) => {
      const w = this.rand() * 2 - 1;
      const hp = w - prev;
      prev = w;
      return hp * Math.exp(-t * 70);
    }, gain, pan);
  }

  pluck(t0, note, gain = 0.09, pan = 0) {
    const f = midi(note);
    this.add(t0, 0.9, (t) => {
      const env = Math.min(1, t / 0.004) * Math.exp(-t * 5);
      const tri = (2 / Math.PI) * Math.asin(Math.sin(2 * Math.PI * f * t));
      return (tri * 0.8 + 0.2 * Math.sin(4 * Math.PI * f * t)) * env;
    }, gain, pan);
  }

  // ─── sound effects ─────────────────────────────────────────────────────────

  key(t0, gain = 0.22) {
    const pan = (this.rand() - 0.5) * 0.5;
    const tone = 1800 + this.rand() * 900;
    const g = gain * (0.7 + this.rand() * 0.3);
    let prev = 0;
    this.add(t0, 0.035, (t) => {
      const w = this.rand() * 2 - 1;
      const hp = w - prev;
      prev = w;
      return (hp * 0.7 + 0.5 * Math.sin(2 * Math.PI * tone * t)) * Math.exp(-t * 160);
    }, g, pan);
  }

  enter(t0, gain = 0.35) {
    this.add(t0, 0.12, (t) => {
      const w = this.rand() * 2 - 1;
      return (w * 0.35 * Math.exp(-t * 90) + Math.sin(2 * Math.PI * 160 * t) * Math.exp(-t * 35));
    }, gain);
  }

  error(t0, gain = 0.32) {
    const tone = (start, f) => {
      let lp = 0;
      this.add(t0 + start, 0.22, (t) => {
        const sq = Math.sign(Math.sin(2 * Math.PI * f * t));
        lp += 0.12 * (sq - lp);
        return lp * Math.min(1, t / 0.008) * Math.exp(-t * 9);
      }, gain);
    };
    tone(0, 311.13);
    tone(0.13, 233.08);
    this.add(t0, 0.5, (t) => Math.sin(2 * Math.PI * (70 - 20 * t) * t) * Math.exp(-t * 7), gain * 1.2);
  }

  success(t0, gain = 0.2) {
    [72, 76, 79, 84].forEach((n, i) => {
      const f = midi(n);
      this.add(t0 + i * 0.075, 1.4, (t) => {
        const env = Math.min(1, t / 0.003) * Math.exp(-t * 3.2);
        return (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(2 * Math.PI * f * 2.76 * t) * Math.exp(-t * 6)) * env;
      }, gain, (i - 1.5) * 0.25);
    });
  }

  whoosh(t0, dur = 0.55, gain = 0.22) {
    let lp = 0;
    let lp2 = 0;
    this.add(t0, dur, (t) => {
      const x = t / dur;
      const cutoff = 0.02 + 0.25 * Math.sin(Math.PI * x);
      lp += cutoff * (this.rand() * 2 - 1 - lp);
      lp2 += cutoff * (lp - lp2);
      return lp2 * Math.sin(Math.PI * x) ** 2 * 3;
    }, gain);
  }

  boom(t0, gain = 0.5) {
    let phase = 0;
    this.add(t0, 1.6, (t) => {
      phase += (38 + 60 * Math.exp(-t * 6)) / SR;
      return Math.sin(2 * Math.PI * phase) * Math.exp(-t * 2.4);
    }, gain);
  }

  // ─── master ────────────────────────────────────────────────────────────────

  applyGain(envelope) {
    for (let i = 0; i < this.n; i++) {
      const g = envelope(i / SR);
      this.L[i] *= g;
      this.R[i] *= g;
    }
  }

  writeWav(file) {
    let peak = 1e-9;
    for (let i = 0; i < this.n; i++) {
      this.L[i] = Math.tanh(this.L[i] * 1.1);
      this.R[i] = Math.tanh(this.R[i] * 1.1);
      peak = Math.max(peak, Math.abs(this.L[i]), Math.abs(this.R[i]));
    }
    const norm = 0.89 / peak;
    const buf = Buffer.alloc(44 + this.n * 4);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + this.n * 4, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(2, 22);
    buf.writeUInt32LE(SR, 24);
    buf.writeUInt32LE(SR * 4, 28);
    buf.writeUInt16LE(4, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(this.n * 4, 40);
    for (let i = 0; i < this.n; i++) {
      buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, this.L[i] * norm)) * 32767), 44 + i * 4);
      buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, this.R[i] * norm)) * 32767), 46 + i * 4);
    }
    writeFileSync(file, buf);
  }
}

/**
 * Compose the soundtrack for a timeline.
 * events: [{ t, type: 'key'|'enter'|'error'|'success'|'whoosh'|'boom' }]
 * marks: { beatStart, beatEnd } — where drums play.
 */
export function soundtrack(file, duration, events, { beatStart = 2, beatEnd = duration - 3 } = {}) {
  const music = new Mix(duration + 1);
  const bpm = 96;
  const beat = 60 / bpm;
  const bar = beat * 4;
  // Fmaj7 – G6 – Em7 – Am7 (IV – V – iii – vi in C)
  const chords = [
    { pad: [53, 57, 60, 64], root: 41 },
    { pad: [55, 59, 62, 64], root: 43 },
    { pad: [52, 55, 59, 62], root: 40 },
    { pad: [57, 60, 64, 67], root: 45 },
  ];
  const scale = [72, 74, 76, 79, 81, 84];
  const r = rng(7);
  const bars = Math.ceil(duration / bar) + 1;
  for (let b = 0; b < bars; b++) {
    const t = b * bar;
    const ch = chords[b % chords.length];
    music.pad(t, bar, ch.pad);
    if (t >= beatStart - 0.01 && t < beatEnd) {
      music.bass(t, beat * 1.5, ch.root);
      music.bass(t + beat * 2.5, beat * 1.2, ch.root);
      for (let k = 0; k < 4; k++) {
        const tb = t + k * beat;
        if (k === 0 || k === 2) music.kick(tb);
        if (k === 1 || k === 3) music.snare(tb);
        music.hat(tb + beat / 2, 0.045, 0.35);
        music.hat(tb, 0.02, -0.35);
      }
      for (let k = 0; k < 8; k++) {
        if (r() < 0.38) music.pluck(t + (k * beat) / 2, scale[Math.floor(r() * scale.length)], 0.07, (r() - 0.5) * 0.8);
      }
    }
  }
  const ducks = events.filter((e) => e.type === 'error').map((e) => e.t);
  music.applyGain((t) => {
    let g = Math.min(1, t / 0.8) * Math.min(1, Math.max(0, (duration - t) / 2));
    for (const d of ducks) if (t > d - 0.05 && t < d + 1.2) g *= 0.35 + 0.65 * Math.min(1, Math.abs(t - d - 0.6) / 0.6);
    return g * 0.55;
  });

  for (const e of events) {
    if (typeof music[e.type] === 'function') music[e.type](e.t);
  }
  music.writeWav(file);
}
