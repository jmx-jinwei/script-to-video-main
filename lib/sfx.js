/**
 * Procedural sound effects — no asset files needed.
 * generateWhoosh: a soft filtered-noise swell used at page transitions
 * (subtle by design; the final mix is loudness-normalized anyway).
 * generatePop / generateDing: element-level accents mixed at sentence cues
 * in animation projects (要点出现配 pop、数字落定配 ding) — deliberately
 * quiet, they sit under the narration, never on top of it.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { resolveAll } = require('./deps');

function synthesize(outPath, source, filter) {
  if (fs.existsSync(outPath)) return outPath;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(resolveAll().ffmpeg || 'ffmpeg', [
    '-nostdin', '-y', '-f', 'lavfi', '-i', source, '-af', filter, '-c:a', 'pcm_s16le', outPath,
  ], { stdio: 'pipe', windowsHide: true });
  return outPath;
}

function generateWhoosh(outPath, duration = 0.5) {
  const d = Number(duration) || 0.5;
  return synthesize(outPath, 'anoisesrc=color=brown:r=44100:a=0.9:d=' + d,
    `lowpass=f=650,afade=t=in:d=${(d * 0.3).toFixed(2)},afade=t=out:st=${(d * 0.35).toFixed(2)}:d=${(d * 0.6).toFixed(2)},volume=0.9`);
}

function generatePop(outPath) {
  return synthesize(outPath, 'aevalsrc=0.6*sin(2*PI*(620-3400*t)*t)*exp(-30*t):d=0.14:s=44100', 'volume=0.85');
}

function generateDing(outPath) {
  return synthesize(outPath, 'aevalsrc=(0.35*sin(2*PI*880*t)+0.22*sin(2*PI*1318.51*t))*exp(-6.5*t):d=0.6:s=44100', 'volume=0.7');
}

function generatePencil(outPath) {
  return synthesize(outPath, 'anoisesrc=color=white:r=44100:a=0.7:d=0.26',
    'highpass=f=1800,lowpass=f=7000,tremolo=f=26:d=0.55,afade=t=in:d=0.015,afade=t=out:st=0.05:d=0.21,volume=0.42');
}

function generateMarker(outPath) {
  return synthesize(outPath, 'aevalsrc=0.28*sin(2*PI*(2600+700*sin(2*PI*14*t))*t)*exp(-9*t):d=0.22:s=44100', 'volume=0.5');
}

function generatePaperTap(outPath) {
  return synthesize(outPath, 'aevalsrc=0.55*sin(2*PI*130*t)*exp(-45*t):d=0.16:s=44100', 'volume=0.62');
}

module.exports = {
  generateWhoosh, generatePop, generateDing,
  generatePencil, generateMarker, generatePaperTap,
};
