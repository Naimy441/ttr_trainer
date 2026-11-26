// Procedural sound effects. Everything is synthesized with WebAudio — no assets, zero latency.

type Wave = OscillatorType;

interface ToneOpts {
  freq: number;
  to?: number;
  type?: Wave;
  dur: number;
  gain: number;
  attack?: number;
  delay?: number;
  rev?: number;
  pan?: number;
  lp?: number;
}

const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28];

class Sfx {
  ctx: AudioContext | null = null;
  master!: GainNode;
  dry!: GainNode;
  wet!: GainNode;
  private noiseBuf!: AudioBuffer;
  private last: Record<string, number> = {};
  private volume = 0.7;

  ensure() {
    if (typeof window === "undefined") return;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC({ latencyHint: "interactive" });
      this.ctx = ctx;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 12;
      comp.ratio.value = 4;
      comp.attack.value = 0.002;
      comp.release.value = 0.15;
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      comp.connect(this.master);
      this.master.connect(ctx.destination);
      this.dry = ctx.createGain();
      this.dry.connect(comp);
      // tiny algorithmic reverb
      const conv = ctx.createConvolver();
      conv.buffer = this.impulse(1.6, 3.2);
      this.wet = ctx.createGain();
      this.wet.gain.value = 0.9;
      this.wet.connect(conv);
      const rg = ctx.createGain();
      rg.gain.value = 0.35;
      conv.connect(rg);
      rg.connect(comp);
      const len = ctx.sampleRate * 1;
      this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  private impulse(seconds: number, decay: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }

  private ok(name: string, gapMs: number): boolean {
    if (!this.ctx || this.volume <= 0) return false;
    const now = performance.now();
    if (now - (this.last[name] ?? 0) < gapMs) return false;
    this.last[name] = now;
    return true;
  }

  private out(node: AudioNode, rev = 0, pan = 0) {
    const ctx = this.ctx!;
    let n: AudioNode = node;
    if (pan) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      n.connect(p);
      n = p;
    }
    n.connect(this.dry);
    if (rev > 0) {
      const g = ctx.createGain();
      g.gain.value = rev;
      n.connect(g);
      g.connect(this.wet);
    }
  }

  private tone(o: ToneOpts) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + (o.delay ?? 0);
    const osc = ctx.createOscillator();
    osc.type = o.type ?? "sine";
    osc.frequency.setValueAtTime(o.freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + o.dur);
    const g = ctx.createGain();
    const a = o.attack ?? 0.004;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    let node: AudioNode = g;
    osc.connect(g);
    if (o.lp) {
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = o.lp;
      g.connect(f);
      node = f;
    }
    this.out(node, o.rev ?? 0, o.pan ?? 0);
    osc.start(t);
    osc.stop(t + o.dur + 0.05);
  }

  private bell(freq: number, gain: number, dur: number, delay = 0, rev = 0.5, pan = 0) {
    const partials: [number, number][] = [
      [1, 1],
      [2.0, 0.35],
      [3.01, 0.18],
      [4.2, 0.08],
    ];
    for (const [m, a] of partials) this.tone({ freq: freq * m, dur: dur / Math.sqrt(m), gain: gain * a, delay, rev, pan, attack: 0.003 });
  }

  private noise(o: { dur: number; gain: number; freq: number; q?: number; type?: BiquadFilterType; to?: number; delay?: number; rev?: number; pan?: number; attack?: number }) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + (o.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = o.type ?? "bandpass";
    f.frequency.setValueAtTime(o.freq, t);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + o.dur);
    f.Q.value = o.q ?? 1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain, t + (o.attack ?? 0.002));
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    src.connect(f);
    f.connect(g);
    this.out(g, o.rev ?? 0, o.pan ?? 0);
    src.start(t, Math.random() * 0.5);
    src.stop(t + o.dur + 0.05);
  }

  // ---------------- game sounds ----------------
  move(x = 0) {
    if (!this.ok("move", 22)) return;
    this.noise({ dur: 0.028, gain: 0.16, freq: 3400, q: 3, pan: x * 0.3 });
    this.tone({ freq: 1500, dur: 0.02, gain: 0.03, type: "triangle", pan: x * 0.3 });
  }
  wall(dir: number) {
    if (!this.ok("wall", 30)) return;
    this.noise({ dur: 0.05, gain: 0.12, freq: 900, q: 1.5, pan: dir * 0.5 });
    this.tone({ freq: 220, to: 160, dur: 0.05, gain: 0.08, pan: dir * 0.5 });
  }
  rotate(spin = false) {
    if (!this.ok("rotate", 20)) return;
    this.tone({ freq: 680, to: 980, dur: 0.05, gain: 0.07, type: "triangle" });
    this.noise({ dur: 0.035, gain: 0.07, freq: 5200, q: 2 });
    if (spin) this.tone({ freq: 1320, to: 1760, dur: 0.12, gain: 0.06, type: "sine", rev: 0.4 });
  }
  rotateFail() {
    if (!this.ok("rfail", 40)) return;
    this.tone({ freq: 300, to: 260, dur: 0.05, gain: 0.04, type: "square", lp: 1200 });
  }
  hold() {
    if (!this.ok("hold", 30)) return;
    this.noise({ dur: 0.12, gain: 0.12, freq: 900, to: 3800, q: 2.5, rev: 0.2 });
    this.tone({ freq: 520, to: 780, dur: 0.09, gain: 0.05, type: "sine" });
  }
  softdrop() {
    if (!this.ok("sd", 40)) return;
    this.noise({ dur: 0.04, gain: 0.07, freq: 1800, to: 600, q: 2 });
  }
  harddrop(dist: number, x = 0) {
    if (!this.ok("hd", 15)) return;
    const k = Math.min(1, 0.45 + dist / 20);
    this.tone({ freq: 150, to: 48, dur: 0.16, gain: 0.42 * k, type: "sine", pan: x * 0.25 });
    this.noise({ dur: 0.07, gain: 0.26 * k, freq: 2400, to: 500, q: 0.9, pan: x * 0.25 });
    this.noise({ dur: 0.018, gain: 0.2, freq: 7000, q: 1, type: "highpass" });
  }
  lock() {
    if (!this.ok("lock", 30)) return;
    this.noise({ dur: 0.05, gain: 0.1, freq: 1200, q: 2 });
  }
  clear(lines: number, spin: string, b2b: number, combo: number, pc: boolean) {
    if (!this.ctx) return;
    const base = 392 * Math.pow(2, Math.min(combo, 10) / 12); // G4 rising with combo
    const step = PENTA;
    if (spin !== "none") {
      this.noise({ dur: 0.28, gain: 0.14, freq: 600, to: 5200, q: 4, rev: 0.4 });
      const notes = [0, 3, 7, 10, 14].slice(0, lines + 2);
      notes.forEach((n, i) => this.bell(base * Math.pow(2, n / 12), 0.12, 0.7, i * 0.045, 0.7, (i - 2) * 0.2));
    } else if (lines >= 4) {
      const notes = [0, 4, 7, 12, 16];
      notes.forEach((n, i) => this.bell(base * Math.pow(2, n / 12), 0.13, 0.9, i * 0.035, 0.7, (i - 2) * 0.25));
      this.noise({ dur: 0.5, gain: 0.08, freq: 8000, q: 0.7, type: "highpass", rev: 0.6, attack: 0.05 });
      this.tone({ freq: 98, to: 70, dur: 0.35, gain: 0.25 });
    } else {
      for (let i = 0; i < lines; i++) this.bell(base * Math.pow(2, step[i * 2] / 12), 0.12, 0.45, i * 0.04, 0.45);
    }
    if (b2b > 0) this.bell(base * 4, 0.05, 0.6, 0.12, 0.8);
    if (combo > 0) this.tone({ freq: base * 2 * Math.pow(2, step[Math.min(combo, step.length - 1)] / 12), dur: 0.2, gain: 0.06, type: "triangle", delay: 0.03, rev: 0.4 });
    if (pc) {
      [0, 4, 7, 12, 16, 19, 24].forEach((n, i) => this.bell(523 * Math.pow(2, n / 12), 0.1, 1.2, 0.08 + i * 0.06, 0.9, (i - 3) * 0.2));
    }
  }
  levelup() {
    if (!this.ctx) return;
    [0, 7, 12].forEach((n, i) => this.bell(660 * Math.pow(2, n / 12), 0.08, 0.5, i * 0.06, 0.6));
  }
  countdown(n: number) {
    if (!this.ctx) return;
    if (n > 0) this.bell(n === 1 ? 880 : 660, 0.12, 0.35, 0, 0.3);
    else {
      this.bell(1320, 0.14, 0.7, 0, 0.5);
      this.bell(1760, 0.08, 0.7, 0.02, 0.5);
    }
  }
  finish() {
    if (!this.ctx) return;
    [0, 4, 7, 11, 12, 16, 19, 24].forEach((n, i) => this.bell(392 * Math.pow(2, n / 12), 0.1, 1.4, i * 0.07, 0.9, Math.sin(i) * 0.4));
  }
  topout() {
    if (!this.ctx) return;
    this.tone({ freq: 330, to: 70, dur: 0.9, gain: 0.25, type: "sawtooth", lp: 900, rev: 0.4 });
    this.noise({ dur: 0.8, gain: 0.15, freq: 1200, to: 120, q: 0.8, rev: 0.4 });
  }
  coachWrong() {
    if (!this.ctx) return;
    this.tone({ freq: 140, dur: 0.18, gain: 0.14, type: "square", lp: 900 });
    this.tone({ freq: 132, dur: 0.22, gain: 0.12, type: "square", lp: 700, delay: 0.09 });
  }
  coachRight() {
    if (!this.ok("cright", 40)) return;
    this.tone({ freq: 1760, dur: 0.09, gain: 0.025, type: "sine", rev: 0.3 });
  }
  hint() {
    if (!this.ctx) return;
    this.bell(988, 0.06, 0.4, 0, 0.6);
    this.bell(1319, 0.05, 0.4, 0.06, 0.6);
  }
  undo() {
    if (!this.ok("undo", 40)) return;
    this.noise({ dur: 0.12, gain: 0.1, freq: 3500, to: 700, q: 2.5 });
    this.tone({ freq: 880, to: 520, dur: 0.1, gain: 0.05, type: "triangle" });
  }
  uiHover() {
    if (!this.ok("hover", 40)) return;
    this.tone({ freq: 2200, dur: 0.025, gain: 0.015, type: "sine" });
  }
  uiClick() {
    if (!this.ok("click", 30)) return;
    this.tone({ freq: 1100, to: 1500, dur: 0.05, gain: 0.05, type: "triangle" });
    this.noise({ dur: 0.02, gain: 0.04, freq: 4000, q: 2 });
  }
  personalBest() {
    if (!this.ctx) return;
    [0, 4, 7, 12, 7, 12, 16, 19, 24].forEach((n, i) => this.bell(523 * Math.pow(2, n / 12), 0.07, 1.2, 0.5 + i * 0.08, 0.9));
  }
}

export const sfx = new Sfx();
