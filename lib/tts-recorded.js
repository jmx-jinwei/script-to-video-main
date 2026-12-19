'use strict';

/** Offline input. Each paragraph maps to audio/p00.wav or audio/p00.mp3.
 * Podcasts use one file per turn, e.g. audio/p00-t00.wav. */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { resolveAll } = require('./deps');
const { getAudioDuration } = require('./timings');
const { parseSrt, formatSrt } = require('./subtitles');

function checkDeps() {
  const { ffmpeg } = resolveAll();
  if (!ffmpeg) throw new Error('导入录音需要 FFmpeg，请安装或设置 FFMPEG_PATH。');
  return ffmpeg;
}

// The synthesizers share output/chunks and only reuse WAVs newer than their
// chunk text. Keep recorded WAVs out of this cache. For animations keep the
// fresh WAV timestamp (it invalidates the rendered page) and touch only the
// generated text in output/chunks. Never change narration.txt or audio/.
function markRecorded(config, base) {
  const txt = path.join(config.chunksDir, base + '.txt');
  const wav = path.join(config.chunksDir, base + '.wav');
  const textStat = fs.statSync(txt);
  const audioStat = fs.statSync(wav);
  if (config.animation) {
    fs.utimesSync(txt, textStat.atime, new Date(Math.ceil(audioStat.mtimeMs) + 1));
  } else {
    fs.utimesSync(wav, audioStat.atime, new Date(Math.floor(textStat.mtimeMs) - 1000));
  }
}

function prepareInput(audioDir, base) {
  const candidates = ['wav', 'mp3'].map(ext => path.join(audioDir, base + '.' + ext))
    .filter(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  if (!candidates.length) {
    throw new Error(`缺少录音，请提供 audio/${base}.wav 或 audio/${base}.mp3。`);
  }
  if (candidates.length > 1) {
    throw new Error(`录音重复，audio/${base}.wav 和 audio/${base}.mp3 只能保留一种。`);
  }
  const srt = path.join(audioDir, base + '.srt');
  let captions;
  if (fs.existsSync(srt)) {
    captions = fs.readFileSync(srt, 'utf8');
    const cues = parseSrt(captions);
    if (!cues.length || cues.some(c => c.end <= c.start)) {
      throw new Error(`字幕无效，请检查 audio/${base}.srt 中的时间和文本。`);
    }
  }
  return { base, source: candidates[0], captions };
}

function generateAllAudio(config, dialogue) {
  const { chunksDir, projectDir } = config;
  const audioDir = path.join(projectDir, 'audio');
  const pad = n => String(n).padStart(2, '0');
  const bases = dialogue
    ? dialogue.pages.flatMap((page, i) => page.turns.map((_, j) => `p${pad(i)}-t${pad(j)}`))
    : fs.readdirSync(chunksDir).filter(f => /^p\d+\.txt$/.test(f))
      .map(f => path.basename(f, '.txt')).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  if (!bases.length) throw new Error('没有可配音的页面，请先预处理 narration.txt。');
  if (fs.existsSync(audioDir) && fs.realpathSync(audioDir) === fs.realpathSync(chunksDir)) {
    throw new Error('audio 不能指向 output/chunks，请将录音与生成文件分开。');
  }
  const inputs = bases.map(base => prepareInput(audioDir, base));
  const ffmpeg = checkDeps();
  // Stage every page first so a missing or damaged recording cannot destroy
  // a usable previous build. Use a private directory on the same filesystem.
  const stage = fs.mkdtempSync(path.join(chunksDir, '.recorded-'));
  try {
    for (const { base, source, captions } of inputs) {
      const wav = path.join(stage, base + '.wav');
      const srt = path.join(stage, base + '.srt');
      try {
        execFileSync(ffmpeg, [
          '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file',
          '-f', path.extname(source).slice(1), '-i', source,
          '-map', '0:a:0', '-map_metadata', '-1', '-ac', '1', '-ar', String(config.audio_sample_rate),
          '-c:a', 'pcm_s16le', wav,
        ], { stdio: 'pipe', windowsHide: true });
        const duration = getAudioDuration(wav);
        if (!(duration > 0)) throw new Error('文件没有可播放的音频。');
        if (captions) {
          fs.writeFileSync(srt, captions);
        } else if (dialogue) {
          // Keep uncaptained turns when merging mixed SRT / plain-text turns.
          const text = fs.readFileSync(path.join(chunksDir, base + '.txt'), 'utf8').trim();
          fs.writeFileSync(srt, `1\n00:00:00,000 --> ${formatSrt(duration)}\n${text}\n`);
        }
      } catch (err) {
        throw new Error(`录音导入失败：${source}\n${err.message}`, { cause: err });
      }
    }
    for (const base of bases) {
      const oldSrt = path.join(chunksDir, base + '.srt');
      const stagedSrt = path.join(stage, base + '.srt');
      fs.renameSync(path.join(stage, base + '.wav'), path.join(chunksDir, base + '.wav'));
      markRecorded(config, base);
      if (fs.existsSync(stagedSrt)) fs.renameSync(stagedSrt, oldSrt);
      else if (fs.existsSync(oldSrt)) fs.unlinkSync(oldSrt); // Use the text fallback.
    }
  } finally {
    for (const file of fs.readdirSync(stage)) fs.unlinkSync(path.join(stage, file));
    fs.rmdirSync(stage);
  }
  return bases.length;
}

module.exports = { generateAllAudio, checkDeps, markRecorded };
