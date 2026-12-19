/**
 * Podcast mouth-sync audit — samples frames at timestamps where the mouth
 * timeline says OPEN vs CLOSED and detects the red mouth art in the mouth
 * region. Prints a per-page accuracy report.
 *
 * Usage: node scripts/audit-podcast-sync.js <projectDir>
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ffmpegCmd } = require('../lib/deps');
const { analyzeMouth } = require('../lib/avatar');

const projectDir = path.resolve(process.argv[2] || 'examples/podcast');
const outputDir = path.join(projectDir, 'output');
const cfg = require('js-yaml').load(fs.readFileSync(path.join(projectDir, 'demo.yaml'), 'utf-8'));
const videoPath = path.join(outputDir, `${cfg.name || path.basename(projectDir)}.mp4`);
const plan = JSON.parse(fs.readFileSync(path.join(outputDir, 'avatar', 'plan.json'), 'utf-8'));
const slideTimings = JSON.parse(fs.readFileSync(path.join(outputDir, 'slide-timings.json'), 'utf-8'));
const dlgTimings = JSON.parse(fs.readFileSync(path.join(outputDir, 'dialogue-timings.json'), 'utf-8'));
const xfade = cfg.transition_duration || 0.4;
const res = cfg.resolution || [1680, 1050];
const W = Array.isArray(res) ? res[0] : parseInt(res);
const H = Array.isArray(res) ? res[1] : parseInt(String(res).split('x')[1]);
const evenInt = v => Math.max(2, Math.round(v / 2) * 2);

// 页面在最终时间轴上的起点（与 ffmpeg-builder 的 xfade 累积一致）
let pageStart = 0;
const pageStarts = slideTimings.map(t => {
  const s = pageStart;
  pageStart += t.slide_duration - xfade;
  return s;
});

const tmpDir = path.join(outputDir, 'audit');
fs.mkdirSync(tmpDir, { recursive: true });

function grabFrame(absT, outFile, crop) {
  const vf = crop ? `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}` : null;
  const args = ['-y', '-ss', absT.toFixed(3), '-i', videoPath, '-frames:v', '1'];
  if (vf) args.push('-vf', vf);
  args.push(outFile);
  execFileSync(ffmpegCmd(), args, { stdio: 'pipe' });
}

// 用 sharp 读像素，统计嘴部区域内的“红”像素数（open 口腔 #8F3D2C）
const sharp = require('sharp');
async function redPixels(pngPath) {
  const { data, info } = await sharp(pngPath).raw().toBuffer({ resolveWithObject: true });
  let red = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r > 120 && g < 105 && r - g > 60 && r - b > 60) red++;
  }
  return red;
}

(async () => {
  let hit = 0, miss = 0, falsePos = 0, okClosed = 0;
  const problems = [];

  for (const page of plan.pages) {
    const i = page.page;
    const pageOff = pageStarts[i];
    const meta = dlgTimings.pages[i];
    const turnWavs = meta.turns.map((x, j) => ({
      ...x,
      wav: path.join(outputDir, 'chunks',
        `p${String(i).padStart(2, '0')}-t${String(j).padStart(2, '0')}.wav`),
    }));

    for (const a of page.active) {
      const s = plan.speakers.find(x => x.label === a.speaker);
      if (!s || !s.mouth) continue;
      const avH = evenInt(H * s.height);
      const avW = evenInt(avH * s.png.w / s.png.h);
      const x = Math.round(s.pos[0] * W - avW / 2);
      const y = Math.round(s.pos[1] * H - avH);
      const mw = evenInt(avW * s.mouth.rel.w);
      const mh = Math.max(2, Math.round(mw * s.mouth.png.h / s.mouth.png.w));
      const mx = Math.round(x + s.mouth.rel.x * avW - mw / 2);
      const my = Math.round(y + s.mouth.rel.y * avH - mh / 2);
      // 口型随说话姿态有抬升+摆动（±9px），采样框留足纵向余量
      const crop = { x: Math.max(0, mx - 6), y: Math.max(0, my - 18), w: mw + 12, h: mh + 36 };

      const myTurns = turnWavs.filter(t => t.speaker === s.label);
      const runs = [];
      for (const t of myTurns) {
        const rr = analyzeMouth(t.wav) || [];
        for (const r of rr) runs.push({ state: r.state, t0: t.start + r.t0, t1: t.start + r.t1 });
      }
      // 合并相邻同状态
      const merged = [];
      for (const r of runs) {
        const p = merged[merged.length - 1];
        if (p && p.state === r.state && Math.abs(p.t1 - r.t0) < 1e-6) p.t1 = r.t1;
        else merged.push({ ...r });
      }

      const samples = [];
      for (const r of merged) {
        const dur = r.t1 - r.t0;
        if (r.state === 2 && dur > 0.3) samples.push({ expect: 'open', t: r.t0 + Math.min(0.2, dur / 2) });
        if (r.state === 0 && dur > 0.5) samples.push({ expect: 'closed', t: r.t0 + Math.min(0.2, dur / 2) });
      }
      const picked = samples.filter((_, k) => k % 2 === 0).slice(0, 14);
      if (!picked.length) continue;

      for (const [k, smp] of picked.entries()) {
        const absT = pageOff + smp.t;
        const frame = path.join(tmpDir, `sync-${i}-${s.label}-${k}.png`);
        try {
          grabFrame(absT, frame, crop);
          const red = await redPixels(frame);
          const isOpen = red > (mw * mh * 0.03);
          if (smp.expect === 'open') {
            if (isOpen) hit++; else { miss++; problems.push(`p${i}/${s.label}@${absT.toFixed(1)}s 期望张嘴(红像素${red})`); }
          } else {
            if (isOpen) { falsePos++; problems.push(`p${i}/${s.label}@${absT.toFixed(1)}s 期望闭口(红像素${red})`); }
            else okClosed++;
          }
        } catch (e) {
          problems.push(`p${i}/${s.label}@${absT.toFixed(1)}s 抽帧失败: ${e.message.slice(0, 60)}`);
        }
      }
    }
  }

  const total = hit + miss + falsePos + okClosed;
  console.log(`开口命中: ${hit}/${hit + miss}   闭口正确: ${okClosed}/${okClosed + falsePos}`);
  console.log(`综合口型状态准确率: ${total ? ((hit + okClosed) / total * 100).toFixed(1) : '?'}%  (样本 ${total})`);
  if (problems.length) {
    console.log('问题样本:');
    for (const p of problems.slice(0, 12)) console.log('  - ' + p);
  }
})();
