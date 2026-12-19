/**
 * Timing calculator — uses ffmpeg to measure each audio chunk's duration
 * and writes slide-timings.json for the FFmpeg build step.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { resolveAll } = require('./deps');

/**
 * Get the duration of a WAV file in seconds.
 * Reads the WAV header directly (no external tools needed), falls back to ffmpeg.
 */
function getAudioDuration(filePath) {
  // Fast path: read WAV header directly
  try {
    const duration = getWavDuration(filePath);
    if (duration > 0) return duration;
  } catch { /* not a WAV or header parse failed */ }

  // Fallback: use ffmpeg to probe duration
  try {
    const { stderr: raw } = spawnSync(resolveAll().ffmpeg || 'ffmpeg',
      ['-nostdin', '-i', filePath], { encoding: 'utf-8', windowsHide: true, timeout: 15000 });
    const match = raw.match(/Duration:\s*(\d+):(\d+):(\d+)\.(\d+)/);
    if (match) {
      const h = parseInt(match[1]);
      const m = parseInt(match[2]);
      const s = parseInt(match[3]);
      const ms = parseInt(match[4].padEnd(3, '0'));
      return h * 3600 + m * 60 + s + ms / 1000;
    }
  } catch { /* ffmpeg not available */ }

  return 0;
}

/**
 * Read WAV file duration from its header (no external tools needed).
 * 按 RIFF 块结构遍历找 data 块 —— ffmpeg 写的 wav 常在 data 前带
 * LIST/INFO 元数据块，data 不在固定偏移 44（readUInt32 旧别名在
 * Node ≥22 也已移除，此处一并修正）。
 */
function getWavDuration(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const riff = Buffer.alloc(12);
    if (fs.readSync(fd, riff, 0, 12, 0) !== 12) return 0;
    if (riff.toString('ascii', 0, 4) !== 'RIFF') return 0;

    const head = Buffer.alloc(8);
    let fmt = null;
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
        dataSize = size;
        break;
      }
      off += 8 + size + (size % 2); // 块按字对齐
    }

    if (!fmt || !dataSize) return 0;
    const { sampleRate, numChannels, bitsPerSample } = {
      sampleRate: fmt.sampleRate,
      numChannels: fmt.channels,
      bitsPerSample: fmt.bits,
    };
    if (sampleRate === 0 || numChannels === 0 || bitsPerSample === 0) return 0;
    return dataSize / (sampleRate * numChannels * (bitsPerSample / 8));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Calculate timings for all slides based on audio chunk durations.
 * Each slide's display duration = audio duration + transition overlap + tail buffer (last slide).
 */
function calculateTimings(config) {
  const chunksDir = config.chunksDir;
  const xfade = config.transition_duration;
  const tailBuffer = config.tail_silence;

  const chunks = fs.readdirSync(chunksDir)
    .filter(f => /^p\d+\.wav$/.test(f))
    .sort((a, b) => Number.parseInt(a.slice(1), 10) - Number.parseInt(b.slice(1), 10));

  const timings = chunks.map((file, i) => {
    const audio = getAudioDuration(path.join(chunksDir, file));
    const isLast = i === chunks.length - 1;
    return {
      slide: i,
      chunk: file,
      audio_duration: audio,
      slide_duration: audio + xfade + (isLast ? tailBuffer : 0),
    };
  });

  const timingsPath = path.join(config.outputDir, 'slide-timings.json');
  fs.writeFileSync(timingsPath, JSON.stringify(timings, null, 2));

  const total = timings.reduce((s, t) => s + t.audio_duration, 0);
  const mins = Math.floor(total / 60);
  const secs = Math.round(total % 60);
  console.log(chalk.green(`  ${timings.length} slides, total narration: ${mins}m ${secs}s`));

  return timings;
}

module.exports = { calculateTimings, getAudioDuration };
