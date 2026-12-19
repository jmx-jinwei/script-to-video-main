/**
 * Avatar overlay prep — podcast mode.
 *
 * Reads output/dialogue-timings.json (written by the TTS dialogue path),
 * analyses each turn's WAV amplitude envelope and emits:
 *   - output/avatar/mouth-pXX-<SPK>.txt  ffconcat mouth-frame timelines
 *   - output/avatar/plan.json            everything ffmpeg-builder needs to
 *                                        overlay idle art + animated mouths
 *
 * 口型三态（closed/half/open）由 40ms 窗 RMS 包络对齐语流：静音=闭口，
 * 弱音=半开，强音=全开，短抖动合并。纯 Node 实现，无需任何 ML 依赖；
 * 换 MuseTalk/Wav2Lip 只需替换 plan 的生成方式。
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { resolveSpeakers, resolvePodcastMode } = require('./dialogue');

/** 读取 PNG 尺寸（IHDR），不引入 sharp */
function pngSize(file) {
  const buf = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, buf, 0, 24, 0);
  fs.closeSync(fd);
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

/** Visual hierarchy values shared by the plan and renderer. */
function speakerVisualStyle(active) {
  return active
    ? { opacity: 1, scale: 1.06, glow: 1 }
    : { opacity: 0.74, scale: 1, glow: 0 };
}

/** Resolve a user-provided desk path without losing the project root. */
function resolveDeskFile(config, deskCfg) {
  if (typeof deskCfg === 'string' && deskCfg.trim()) {
    return path.resolve(config.projectDir, deskCfg).replace(/\\/g, '/');
  }
  return path.join(config.outputDir, 'avatar', 'desk.png');
}

/**
 * 读取单声道 PCM16 WAV → { samples: Int16Array, sampleRate }，非该格式返回 null。
 * ffmpeg 写的 wav 在 data 前常带 LIST/INFO 元数据块，不能假设 data 固定在
 * 偏移 44 —— 按 RIFF 块结构遍历找 data。
 */
function readPcmMono(wavPath) {
  const fd = fs.openSync(wavPath, 'r');
  try {
    const riff = Buffer.alloc(12);
    if (fs.readSync(fd, riff, 0, 12, 0) !== 12) return null;
    if (riff.toString('ascii', 0, 4) !== 'RIFF') return null;

    const head = Buffer.alloc(8);
    let fmt = null;
    let dataOffset = -1;
    let dataSize = 0;
    let off = 12;
    while (fs.readSync(fd, head, 0, 8, off) === 8) {
      const id = head.toString('ascii', 0, 4);
      const size = head.readUInt32LE(4);
      if (id === 'fmt ') {
        const f = Buffer.alloc(Math.min(size, 16));
        fs.readSync(fd, f, 0, f.length, off + 8);
        fmt = {
          channels: f.readUInt16LE(2),
          sampleRate: f.readUInt32LE(4),
          bits: f.readUInt16LE(14),
        };
      } else if (id === 'data') {
        dataOffset = off + 8;
        dataSize = size;
        break;
      }
      off += 8 + size + (size % 2); // 块按字对齐
    }

    if (!fmt || dataOffset < 0) return null;
    if (fmt.bits !== 16 || fmt.channels !== 1) return null;
    const data = Buffer.alloc(dataSize);
    if (fs.readSync(fd, data, 0, dataSize, dataOffset) !== dataSize) return null;
    return { samples: new Int16Array(data.buffer, data.byteOffset, dataSize >> 1), sampleRate: fmt.sampleRate };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 振幅包络 → 口型状态段 [{state, t0, t1}]（state: 0 闭口 / 1 半开 / 2 全开）。
 * 非 PCM16 单声道返回 null（该轮闭口处理）。
 */
function analyzeMouth(wavPath, opts = {}) {
  const { windowMs = 40, minHoldMs = 70, openFrac = 0.22, halfFrac = 0.08 } = opts;
  const pcm = readPcmMono(wavPath);
  if (!pcm) return null;

  const { samples, sampleRate } = pcm;
  const win = Math.max(1, Math.round(sampleRate * windowMs / 1000));
  const n = Math.floor(samples.length / win);
  if (n === 0) return [{ state: 0, t0: 0, t1: 0 }];

  const levels = new Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < win; k++) {
      const v = samples[i * win + k] / 32768;
      sum += v * v;
    }
    levels[i] = Math.sqrt(sum / win);
  }

  // 95 分位作为语音峰值基准，抗偶发爆音；下限兜底极安静的音频
  const sorted = [...levels].sort((a, b) => a - b);
  const peak = sorted[Math.floor(n * 0.95)] || 0;
  const openT = Math.max(0.03, peak * openFrac);
  const halfT = Math.max(0.012, peak * halfFrac);

  const winDur = win / sampleRate;
  const runs = [];
  let cur = null;
  for (let i = 0; i < n; i++) {
    const state = levels[i] > openT ? 2 : levels[i] > halfT ? 1 : 0;
    if (cur && cur.state === state) { cur.t1 = (i + 1) * winDur; continue; }
    cur = { state, t0: i * winDur, t1: (i + 1) * winDur };
    runs.push(cur);
  }

  // 短于 minHold 的段并入前一段（去口型抖动）；相同状态段合并
  const minHold = minHoldMs / 1000;
  const merged = [];
  for (const r of runs) {
    const prev = merged[merged.length - 1];
    if (r.t1 - r.t0 < minHold && merged.length) {
      prev.t1 = r.t1;
    } else if (prev && prev.state === r.state) {
      prev.t1 = r.t1;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

/** ffconcat 口型时间轴：三态 PNG 按状态段铺满整页时长 */
function mouthConcatContent(runs, mouthFiles, totalDur) {
  const quote = p => `'${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
  const lines = ['ffconcat version 1.0'];
  let last = 0;
  for (const r of runs) {
    if (r.t1 <= last) continue;
    lines.push(`file ${quote(mouthFiles[r.state] || mouthFiles[0])}`);
    lines.push(`duration ${(r.t1 - last).toFixed(3)}`);
    last = r.t1;
  }
  if (last < totalDur) {
    lines.push(`file ${quote(mouthFiles[0])}`);
    lines.push(`duration ${(totalDur - last).toFixed(3)}`);
    last = totalDur;
  }
  // concat demuxer 会忽略最后一条 duration —— 重复最后一帧兜底
  lines.push(`file ${quote(mouthFiles[0])}`);
  return lines.join('\n') + '\n';
}

/**
 * 某说话人在某页的整页口型时间轴：轮次内用振幅分析，轮间与首尾补闭口。
 * turns: [{ start, end, wav }]
 */
function pageMouthTimeline(turns, pageDur) {
  let runs = [{ state: 0, t0: 0, t1: pageDur }];
  const overlayRuns = (newRuns) => {
    const out = [];
    for (const base of runs) {
      let cursor = base.t0;
      for (const r of newRuns) {
        if (r.t1 <= base.t0 || r.t0 >= base.t1) continue;
        if (r.t0 > cursor) out.push({ state: base.state, t0: cursor, t1: r.t0 });
        out.push({ state: r.state, t0: Math.max(r.t0, base.t0), t1: Math.min(r.t1, base.t1) });
        cursor = Math.min(r.t1, base.t1);
      }
      if (cursor < base.t1) out.push({ state: base.state, t0: cursor, t1: base.t1 });
    }
    runs = out;
  };

  for (const turn of turns) {
    const turnRuns = analyzeMouth(turn.wav);
    if (!turnRuns) continue;
    overlayRuns(turnRuns.map(r => ({
      state: r.state, t0: turn.start + r.t0, t1: turn.start + r.t1,
    })));
  }
  return runs;
}

function mergeRuns(runs) {
  const out = [];
  for (const r of runs) {
    const prev = out[out.length - 1];
    if (prev && prev.state === r.state && Math.abs(prev.t1 - r.t0) < 1e-6) prev.t1 = r.t1;
    else out.push({ ...r });
  }
  return out;
}

// ── 确定性伪随机（眨眼/手势时间轴，seed = 说话人+页 → 构建可复现）─────────

function hashStr(str) {
  let h = 7;
  for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 2147483646 + 1;
}

function seededRand(seed) {
  let s = seed;
  return () => {
    s = s * 16807 % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/** 在说话窗口内随机铺微动作片段 [start, end] */
function scatterWindows(speakWindows, rand, { minGap, maxGap, minDur, maxDur }) {
  const out = [];
  for (const [a, b] of speakWindows) {
    let t = a + rand() * minGap;
    while (t < b - 0.15) {
      const d = minDur + rand() * (maxDur - minDur);
      const end = Math.min(b - 0.05, t + d);
      if (end - t > 0.08) out.push([Number(t.toFixed(3)), Number(end.toFixed(3))]);
      t = end + minGap + rand() * (maxGap - minGap);
    }
  }
  return out;
}

/**
 * 生成 output/avatar/plan.json + 每页每说话人的口型 ffconcat 文件。
 * duo 布局下所有说话人全程在画（没台词的页是纯听者）；同时按配置生成
 * 桌面/麦克风道具。返回 plan（无对话时返回 null）。
 */
async function prepareAvatarOverlays(config) {
  const timingsPath = path.join(config.outputDir, 'dialogue-timings.json');
  if (!fs.existsSync(timingsPath)) return null;
  const dlgTimings = JSON.parse(fs.readFileSync(timingsPath, 'utf-8'));

  const slideTimingsPath = path.join(config.outputDir, 'slide-timings.json');
  const slideTimings = fs.existsSync(slideTimingsPath)
    ? JSON.parse(fs.readFileSync(slideTimingsPath, 'utf-8'))
    : null;
  const speakers = resolveSpeakers(config, dlgTimings.speakers);
  const avatarCfg = (config.podcast && config.podcast.avatar) || {};
  const layout = resolvePodcastMode(config, dlgTimings.speakers);

  const outDir = path.join(config.outputDir, 'avatar');
  fs.mkdirSync(outDir, { recursive: true });

  const planSpeakers = [];
  for (const s of speakers) {
    if (!fs.existsSync(s.idle)) {
      throw new Error(
        `说话人 ${s.label} 缺少形象素材: ${s.idle}\n` +
        `  运行 "node bin/s2v.js init <项目名> --podcast" 可生成示例素材，\n` +
        `  或在 avatars/${s.label}/ 下放置 idle.png（透明背景）与 mouth-open/half/closed.png`
      );
    }
    if (!s.mouth) {
      console.log(chalk.yellow(`  ~ ${s.label}: 未找到 mouth-open/closed.png，形象将以静态方式出现`));
    }
    if (!s.listen) {
      console.log(chalk.dim(`  ~ ${s.label}: 无 listen.png，听者状态使用 idle 姿态`));
    }
    planSpeakers.push({
      label: s.label,
      avatar: s.idle,
      listen: s.listen,
      blink: s.blink,
      gesture: s.gesture,
      png: pngSize(s.idle),
      mouth: s.mouth ? { ...s.mouth, png: pngSize(s.mouth.open) } : null,
      pos: s.layout.pos,
      height: s.layout.height,
      accent: s.accent,
      name: s.name,
      mic: s.mic,
    });
  }

  // ── 场景道具：桌面横条 + 麦克风（podcast.avatar.desk，true/路径/false）──
  let desk = null;
  if (avatarCfg.desk !== false) {
    const res = config.resolution || [1680, 1050];
    const W = Array.isArray(res) ? res[0] : parseInt(res);
    const H = Array.isArray(res) ? res[1] : parseInt(String(res).split('x')[1]);
    const deskH = Math.max(40, Math.round(H * Number(avatarCfg.desk_height ?? 0.10)));
    const deskFile = resolveDeskFile(config, avatarCfg.desk);
    const micFile = path.join(outDir, 'mic.png');
    try {
      const { generateDesk, generateMic } = require('./avatar-assets');
      if (!fs.existsSync(deskFile)) await generateDesk(deskFile, W, deskH);
      if (!fs.existsSync(micFile)) await generateMic(micFile);
      const micDims = pngSize(micFile);
      desk = { file: deskFile, height: deskH / H, mic: micFile, micW: micDims.w, micH: micDims.h };
    } catch (err) {
      console.log(chalk.yellow(`  ~ 桌面道具生成失败（忽略）: ${err.message}`));
    }
  }

  const byLabel = Object.fromEntries(planSpeakers.map(s => [s.label, s]));
  const planPages = [];

  for (const page of dlgTimings.pages) {
    const t = slideTimings && slideTimings[page.page];
    const pageDur = t ? t.slide_duration : page.dur;
    const pageEntry = { page: page.page, dur: pageDur, active: [] };

    const turnWavs = page.turns.map((x, j) => ({
      ...x,
      wav: path.join(config.chunksDir,
        `p${String(page.page).padStart(2, '0')}-t${String(j).padStart(2, '0')}.wav`),
    }));

    // duo：全员在画（没台词 = 纯听者）；switch：仅说话人出场
    const activeLabels = layout === 'duo'
      ? planSpeakers.map(s => s.label)
      : [...new Set(page.turns.map(x => x.speaker))];

    for (const label of activeLabels) {
      const spk = byLabel[label];
      if (!spk) continue;

      const windows = turnWavs
        .filter(x => x.speaker === label)
        .map(x => [Number(x.start.toFixed(3)), Number(x.end.toFixed(3))]);

      // 眨眼/手势：确定性伪随机铺进说话窗口（素材存在才生成）
      if (windows.length && (spk.blink || spk.gesture)) {
        const rand = seededRand(hashStr(`${label}-${page.page}`));
        if (spk.blink) {
          pageEntry.blinkWindows = pageEntry.blinkWindows || {};
          pageEntry.blinkWindows[label] = scatterWindows(windows, rand,
            { minGap: 2.2, maxGap: 4.5, minDur: 0.12, maxDur: 0.16 });
        }
        if (spk.gesture) {
          pageEntry.gestureWindows = pageEntry.gestureWindows || {};
          pageEntry.gestureWindows[label] = scatterWindows(windows, rand,
            { minGap: 2.5, maxGap: 5.0, minDur: 1.2, maxDur: 2.2 });
        }
      }

      // 口型时间轴：duo 下每位在画的角色都要有（没台词 = 全程闭口），
      // 因为形象帧不再自带嘴 —— 口型叠加层是唯一的嘴
      if (spk.mouth) {
        const runs = mergeRuns(pageMouthTimeline(
          turnWavs.filter(x => x.speaker === label), pageDur
        ));
        const mouthFiles = {
          0: spk.mouth.closed,
          1: spk.mouth.half || spk.mouth.open,
          2: spk.mouth.open,
        };
        const concatFile = path.join(outDir, `mouth-p${String(page.page).padStart(2, '0')}-${label}.txt`);
        fs.writeFileSync(concatFile, mouthConcatContent(runs, mouthFiles, pageDur));
        pageEntry.mouthFiles = pageEntry.mouthFiles || {};
        pageEntry.mouthFiles[label] = concatFile;
      }

      pageEntry.active.push({ speaker: label, windows });
    }
    planPages.push(pageEntry);
  }

  const plan = {
    layout,
    motion: {
      lift: 8,          // 说话时的抬升（前倾感）px
      speakAmp: 9,      // 说话摆动幅度 px
      speakPeriod: 1.7, // 说话摆动周期 s
      listenAmp: 2,     // 听者摆动幅度 px
      listenPeriod: 3.4,
    },
    visual: {
      active: speakerVisualStyle(true),
      listener: speakerVisualStyle(false),
      label: true,
    },
    desk,
    speakers: planSpeakers,
    pages: planPages,
  };
  fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify(plan, null, 2));

  const talkers = planSpeakers.map(s => s.label).join(' / ');
  console.log(chalk.green(`  ${planPages.length} pages, speakers: ${talkers} (${layout}${desk ? ', desk' : ''})`));
  return plan;
}

module.exports = {
  prepareAvatarOverlays,
  analyzeMouth,
  pngSize,
  mouthConcatContent,
  speakerVisualStyle,
  resolveDeskFile,
};
