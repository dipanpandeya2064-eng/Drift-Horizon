// All sound is synthesised with Web Audio: engine, turbo, tyres, wind, effects and music.
import { clamp } from './util.js';

export class Audio {
  constructor(settings) { this.settings = settings; this.ctx = null; this.musicOn = false; }

  init() {
    if (this.ctx) { this.ctx.resume?.().catch(() => {}); return; }
    try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
    const c = this.ctx;
    this.master = c.createGain(); this.master.gain.value = this.settings.volume; this.master.connect(c.destination);
    this.sfx = c.createGain(); this.sfx.connect(this.master);
    this.music = c.createGain(); this.music.gain.value = 0; this.music.connect(this.master);

    const len = c.sampleRate * 2, buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    const loopNoise = (type, freq, q) => {
      const s = c.createBufferSource(); s.buffer = buf; s.loop = true;
      const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = c.createGain(); g.gain.value = 0;
      s.connect(f).connect(g).connect(this.sfx); s.start();
      return { f, g };
    };
    this.tyre = loopNoise('bandpass', 900, 0.8);
    this.wind = loopNoise('lowpass', 500, 0.4);
    this.skid = loopNoise('bandpass', 2600, 1.6);

    this.engF = c.createBiquadFilter(); this.engF.type = 'lowpass'; this.engF.frequency.value = 600; this.engF.Q.value = 2;
    this.engG = c.createGain(); this.engG.gain.value = 0;
    const shaper = c.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 2.4); }
    shaper.curve = curve;
    shaper.connect(this.engF).connect(this.engG).connect(this.sfx);
    this.osc = [['sawtooth', 1, 0.45], ['square', 0.5, 0.35], ['sawtooth', 1.507, 0.2], ['triangle', 2, 0.18]].map(([type, mul, vol]) => {
      const o = c.createOscillator(); o.type = type; o.frequency.value = 50 * mul;
      const g = c.createGain(); g.gain.value = vol; o.connect(g).connect(shaper); o.start();
      return { o, mul };
    });
    this.turbo = c.createOscillator(); this.turbo.type = 'sine';
    this.turboG = c.createGain(); this.turboG.gain.value = 0;
    this.turbo.connect(this.turboG).connect(this.sfx); this.turbo.start();
    this.startMusic();
  }

  set(p, v, t = 0.04) { p.setTargetAtTime(v, this.ctx.currentTime, t); }

  update(veh, throttle, active) {
    if (!this.ctx) return;
    this.set(this.master.gain, this.settings.volume);
    if (!active) {
      for (const g of [this.engG, this.tyre.g, this.wind.g, this.skid.g, this.turboG]) this.set(g.gain, 0, 0.1);
      return;
    }
    const sp = veh.speed, f = 34 + veh.rpm * 165;
    for (const { o, mul } of this.osc) this.set(o.frequency, f * mul, 0.025);
    this.set(this.engF.frequency, 320 + veh.rpm * 1700 + throttle * 900);
    this.set(this.engG.gain, 0.1 + throttle * 0.11 + veh.rpm * 0.05);
    this.set(this.turbo.frequency, 1400 + veh.rpm * 3200, 0.08);
    this.set(this.turboG.gain, throttle * veh.rpm * 0.018, 0.12);
    this.set(this.tyre.g.gain, veh.air ? 0 : clamp(sp / 45, 0, 1) * (veh.surf === 'ice' ? 0.05 : veh.surf === 'road' ? 0.17 : 0.45), 0.08);
    this.set(this.tyre.f.frequency, veh.surf === 'deep' || veh.surf === 'bank' ? 420 : 850 + sp * 14);
    this.set(this.wind.g.gain, clamp((sp - 8) / 50, 0, 1) * 0.3, 0.2);
    this.set(this.skid.g.gain, veh.drifting ? clamp(veh.slip - 0.15, 0, 0.6) * 0.3 : 0, 0.06);
    if (veh.shifted) { veh.shifted = false; this.burst(1800, 0.12, 0.09); }
  }

  burst(freq, dur, vol, type = 'bandpass') {
    if (!this.ctx) return;
    const c = this.ctx, s = c.createBufferSource(); s.buffer = this.noiseBuf;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = c.createGain(); g.gain.setValueAtTime(vol, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    s.connect(f).connect(g).connect(this.sfx); s.start(0, Math.random()); s.stop(c.currentTime + dur);
  }
  crash(strength) { this.burst(260, 0.35, clamp(strength / 14, 0.1, 1), 'lowpass'); this.burst(2200, 0.12, clamp(strength / 40, 0, 0.3)); }

  tone(freq, dur, vol = 0.2, type = 'sine', delay = 0, dest = null) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime + delay;
    const o = c.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(dest || this.sfx); o.start(t); o.stop(t + dur + 0.05);
  }
  click() { this.tone(660, 0.08, 0.08, 'triangle'); }
  beep(go) { this.tone(go ? 1046 : 523, go ? 0.6 : 0.2, 0.25, 'square'); }
  chime() { this.tone(784, 0.18, 0.16); this.tone(1175, 0.35, 0.16, 'sine', 0.09); }
  fanfare() { [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.6, 0.18, 'triangle', i * 0.13)); }

  // A small original synth loop: pads, bass and arpeggio in A minor.
  startMusic() {
    const chords = [[220, 261.6, 329.6], [174.6, 220, 261.6], [261.6, 329.6, 392], [196, 246.9, 293.7]];
    const beat = 60 / 104;
    let bar = 0, next = this.ctx.currentTime + 0.1;
    setInterval(() => {
      if (!this.ctx || this.ctx.state !== 'running') return;
      if (next < this.ctx.currentTime) next = this.ctx.currentTime + 0.05;
      while (next < this.ctx.currentTime + 0.4) {
        const ch = chords[bar % 4], at = next - this.ctx.currentTime;
        for (const f of ch) this.tone(f, beat * 4, 0.035, 'sawtooth', at, this.music);
        for (let i = 0; i < 8; i++) {
          this.tone(ch[0] / 4, beat * 0.45, 0.14, 'triangle', at + i * beat / 2, this.music);
          this.tone(ch[[0, 1, 2, 1, 2, 0, 2, 1][i]] * 2, beat * 0.4, 0.05, 'square', at + i * beat / 2, this.music);
        }
        next += beat * 4; bar++;
      }
    }, 120);
  }
  setMusic(inMenu) {
    if (!this.ctx) return;
    this.set(this.music.gain, this.settings.music ? (inMenu ? 0.5 : 0.16) : 0, 0.4);
  }
}
