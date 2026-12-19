/**
 * 8-bit chiptune 合成器 —— 纯 JS 采样级合成，无 ffmpeg、无外部素材、无版权问题。
 *
 * 两类产出：
 *   1. generateBgm(outPath, duration) — FC 声道风格的循环背景音乐：
 *      方波主旋律（五声音阶随机游走，种子确定可复现）+ 12.5% 方波琶音 +
 *      三角波贝斯 + 噪声鼓组，I-V-vi-IV 和弦进行，按小节无缝循环。
 *   2. sfxBlip/sfxCoin/sfxPowerup — 芯片音效（音高递进 blip / 金币双音 /
 *      成就琶音），供 ffmpeg-builder 在动画 cue 上混音。
 *
 * 一切输出都是 16bit 44.1kHz 单声道 WAV；波形是 t 的纯函数（种子确定），
 * 与逐帧渲染的确定性契约一致。
 */

const fs = require('fs');
const path = require('path');

const SR = 44100;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 写 16bit 单声道 WAV（44.1kHz） */
function writeWav(samples, outPath) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
  return outPath;
}

/** 音名（如 'C5'、'F#3'）→ 频率 */
function hz(note) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(note);
  if (!m) return Number(note) || 440;
  const semi = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]]
    + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  const midi = (Number(m[3]) + 1) * 12 + semi;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

class Synth {
  constructor(durSec) {
    this.n = Math.max(1, Math.ceil(durSec * SR));
    this.buf = new Float32Array(this.n);
  }
  /**
   * 音符：type = square | triangle | sine；包络 = 5ms 起音 + 指数衰减到
   * 25% 延音 + 末段 release 线性收尾。
   */
  note(t0, dur, freq, vol = 0.3, type = 'square', duty = 0.5, release = 0.02) {
    const i0 = Math.max(0, Math.floor(t0 * SR));
    const i1 = Math.min(this.n, Math.floor((t0 + dur) * SR));
    let ph = (t0 * freq) % 1;
    for (let i = i0; i < i1; i++) {
      const tt = (i - i0) / SR;
      ph += freq / SR; if (ph >= 1) ph -= 1;
      let s;
      if (type === 'square') s = ph < duty ? 1 : -1;
      else if (type === 'triangle') s = 4 * Math.abs(ph - 0.5) - 1;
      else s = Math.sin(2 * Math.PI * freq * (i / SR));
      const env = tt < 0.005 ? tt / 0.005 : Math.exp(-(tt - 0.005) * 4) * 0.72 + 0.28;
      const rel = tt > dur - release ? Math.max(0, (dur - tt) / release) : 1;
      this.buf[i] += s * vol * env * rel;
    }
  }
  noise(t0, dur, vol = 0.2, decay = 30) {
    const rnd = mulberry32(Math.floor(t0 * 1e6) ^ 0x9E37);
    const i0 = Math.max(0, Math.floor(t0 * SR));
    const i1 = Math.min(this.n, Math.floor((t0 + dur) * SR));
    for (let i = i0; i < i1; i++) {
      const tt = (i - i0) / SR;
      this.buf[i] += (rnd() * 2 - 1) * vol * Math.exp(-tt * decay);
    }
  }
  kick(t0, vol = 0.55) {
    const i0 = Math.floor(t0 * SR);
    const i1 = Math.min(this.n, i0 + Math.floor(0.12 * SR));
    let ph = 0;
    for (let i = i0; i < i1; i++) {
      const tt = (i - i0) / SR;
      const f = 45 + 95 * Math.exp(-tt * 26);
      ph += f / SR;
      this.buf[i] += Math.sin(ph * 2 * Math.PI) * vol * Math.exp(-tt * 22);
    }
  }
  fadeOut(t0, dur) {
    const i0 = Math.max(0, Math.floor(t0 * SR));
    for (let i = i0; i < this.n; i++) {
      this.buf[i] *= Math.min(1, Math.max(0, (this.n - i) / (dur * SR)));
    }
  }
  normalize(peak = 0.88) {
    let m = 0;
    for (let i = 0; i < this.n; i++) m = Math.max(m, Math.abs(this.buf[i]));
    if (m > 0) for (let i = 0; i < this.n; i++) this.buf[i] = this.buf[i] / m * peak;
  }
}

// ── BGM 音序器 ───────────────────────────────────────────────────────────────
// I-V-vi-IV 进行（C 大调），主旋律用 C 大调五声音阶随机游走（覆盖全部和弦、
// 永不刺耳），两种节奏型交替 + 8 小节一轮，种子确定可复现。

const CHORDS = [
  { bass: 'C2', tones: ['C4', 'E4', 'G4'] },
  { bass: 'G2', tones: ['B3', 'D4', 'G4'] },
  { bass: 'A2', tones: ['A3', 'C4', 'E4'] },
  { bass: 'F2', tones: ['A3', 'C4', 'F4'] },
];
const SCALE = ['C5', 'D5', 'E5', 'G5', 'A5', 'C6'];
const RHYTHMS = [
  [0, 3, 6, 8, 11, 14],
  [0, 2, 4, 7, 10, 12],
  [0, 4, 6, 8, 12, 14],
  [0, 2, 5, 8, 10, 13],
];

function generateBgm(outPath, duration, opts = {}) {
  const total = Math.max(4, duration);
  const bpm = opts.bpm || 112, beat = 60 / bpm, stepD = beat / 4, barD = beat * 4;
  const bars = Math.ceil(total / barD);
  const syn = new Synth(total + 0.3);
  const rnd = mulberry32(opts.seed || 20261025);

  for (let b = 0; b < bars; b++) {
    const ch = CHORDS[b % CHORDS.length];
    const t0 = b * barD;
    // 贝斯：三角波，1/3 拍根音 + 3 拍五度
    syn.note(t0, beat * 1.7, hz(ch.bass), 0.30, 'triangle');
    syn.note(t0 + beat * 2, beat * 1.7, hz(ch.bass) * 1.5, 0.22, 'triangle');
    // 鼓组：kick 1/3 拍，snare 2/4 拍，hat 偶数 16 分
    syn.kick(t0); syn.kick(t0 + beat * 2);
    syn.noise(t0 + beat, 0.09, 0.16, 26); syn.noise(t0 + beat * 3, 0.09, 0.16, 26);
    for (let s = 0; s < 16; s += 2) syn.noise(t0 + s * stepD, 0.03, 0.055, 90);
    // 琶音：12.5% 方波，8 分音符轮换和弦音
    for (let s = 0; s < 16; s += 2) {
      const tone = ch.tones[(s / 2) % ch.tones.length];
      syn.note(t0 + s * stepD, stepD * 1.7, hz(tone), 0.085, 'square', 0.125);
    }
    // 主旋律：五声音阶随机游走（B 段换节奏型，避免 8 小节就听腻）
    const r = RHYTHMS[(b + (b % 8 >= 4 ? 1 : 0)) % RHYTHMS.length];
    let mi = (b * 3) % SCALE.length;
    for (const s of r) {
      const step = (rnd() < 0.7 ? 1 : -1) * (1 + Math.floor(rnd() * 2));
      mi = Math.max(0, Math.min(SCALE.length - 1, mi + step));
      syn.note(t0 + s * stepD, stepD * 2.1, hz(SCALE[mi]), 0.15, 'square', 0.5);
    }
  }

  syn.fadeOut(Math.max(0, total - 2), 2);
  syn.normalize(0.88);
  return writeWav(syn.buf, outPath);
}

// ── 芯片音效 ────────────────────────────────────────────────────────────────
/** 短方波 blip（freq 决定音高；配合音高递进数组形成"收集连击"） */
function sfxBlip(outPath, freq = 659.25) {
  const s = new Synth(0.1);
  s.note(0, 0.085, freq, 0.8, 'square', 0.5);
  s.normalize(0.85);
  return writeWav(s.buf, outPath);
}
/** 金币双音（B5 → E6 马里奥经典） */
function sfxCoin(outPath) {
  const s = new Synth(0.5);
  s.note(0, 0.085, hz('B5'), 0.7, 'square', 0.5);
  s.note(0.085, 0.32, hz('E6'), 0.7, 'square', 0.5, 0.06);
  s.normalize(0.85);
  return writeWav(s.buf, outPath);
}
/** 关卡过场音效（G5 → C6 上行两音） */
function sfxJingle(outPath) {
  const s = new Synth(0.45);
  s.note(0, 0.07, hz('G5'), 0.55, 'square', 0.5);
  s.note(0.07, 0.3, hz('C6'), 0.55, 'square', 0.5, 0.05);
  s.normalize(0.8);
  return writeWav(s.buf, outPath);
}
/** 成就琶音（C5-E5-G5-C6 快速上行） */
function sfxPowerup(outPath) {
  const s = new Synth(0.55);
  ['C5', 'E5', 'G5', 'C6'].forEach((n, i) => {
    s.note(i * 0.085, 0.14, hz(n), 0.62, 'square', 0.5);
  });
  s.normalize(0.85);
  return writeWav(s.buf, outPath);
}

module.exports = { generateBgm, sfxBlip, sfxCoin, sfxPowerup, sfxJingle, writeWav, hz, Synth, SR };
