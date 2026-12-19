/**
 * TTS dispatcher — routes narration synthesis to a provider based on
 * config.voice_provider.
 *
 * Providers:
 *   edge-tts        lib/tts-edge.js       free public Edge endpoint (default)
 *   recorded        lib/tts-recorded.js   local per-page or per-turn WAV/MP3
 *   azure-personal  lib/tts-azure.js      Azure Personal Voice (cloned voice)
 *   vibevoice       lib/tts-vibevoice.js  local VibeVoice-Realtime (preset voices)
 *   kokoro          lib/tts-kokoro.js     local open-source Kokoro-82M (Apache-2.0, no API key)
 *
 * All providers accept the same config object and write p00.wav, p01.wav, …
 * into config.chunksDir. The dispatcher then generates tail-silence.wav so
 * every provider produces identical downstream inputs for ffmpeg-builder.js.
 *
 * 对话模式（播客）：narration.txt 含 "A: / B:" 轮次时（output/dialogue.json），
 * 按说话人音色逐轮合成 pXX-tNN.wav，再拼回页级 pXX.wav 并合并句级 srt，
 * 下游（timings/字幕/ffmpeg）完全无感知。
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { resolveAll } = require('./deps');
const { loadDialoguePlan, dialogueEnabled, resolveSpeakers, turnGap } = require('./dialogue');
const { getAudioDuration } = require('./timings');
const { parseSrt, formatSrt } = require('./subtitles');

const PROVIDERS = {
  'edge-tts': () => require('./tts-edge'),
  'recorded': () => require('./tts-recorded'),
  'index': () => require('./tts-index'),
  'azure-personal': () => require('./tts-azure'),
  'vibevoice': () => require('./tts-vibevoice'),
  'kokoro': () => require('./tts-kokoro'),
};

function runFfmpeg(args) {
  execFileSync(resolveAll().ffmpeg || 'ffmpeg', ['-nostdin', '-y', ...args],
    { stdio: 'pipe', windowsHide: true });
}

function writeSilence(config, duration, target) {
  runFfmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=' + config.audio_sample_rate + ':cl=mono',
    '-t', String(duration), '-c:a', 'pcm_s16le', target]);
}

function resolveProvider(config) {
  const name = config.voice_provider || 'edge-tts';
  const factory = PROVIDERS[name];
  if (!factory) {
    throw new Error(
      `Unknown voice_provider "${name}". Must be one of: ${Object.keys(PROVIDERS).join(', ')}`
    );
  }
  return factory();
}

/** concat 清单里的路径：正斜杠 + 单引号包裹 */
function concatPath(p) {
  return `'${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
}

/**
 * 对话模式合成：逐轮 TTS → 页级 wav 拼接 → srt 合并。
 * 同时把每轮的时间窗写入 output/dialogue-timings.json 供口型步骤复用。
 */
async function generateDialogueAudio(config) {
  const dlg = loadDialoguePlan(config);
  const speakers = resolveSpeakers(config, dlg.speakers);
  const byLabel = Object.fromEntries(speakers.map(s => [s.label, s]));
  const provider = resolveProvider(config);

  // Import all recordings before touching the dialogue cache. Recorded turns
  // must never be skipped just because a synthesized turn has a newer mtime.
  const recorded = config.voice_provider === 'recorded';
  if (recorded) {
    provider.generateAllAudio(config, dlg);
  } else if (typeof provider.generateChunkAudio !== 'function') {
    throw new Error(`对话模式暂不支持 voice_provider "${config.voice_provider}"，请使用 edge-tts`);
  }

  const gap = turnGap(config);
  const gapWav = path.join(config.chunksDir, 'turn-gap.wav');
  writeSilence(config, gap.toFixed(3), gapWav);

  const planPages = [];
  let generated = 0;
  let cached = 0;

  for (let i = 0; i < dlg.pages.length; i++) {
    const base = `p${String(i).padStart(2, '0')}`;
    const pageTurns = dlg.pages[i].turns;
    const turnMeta = [];

    // ── 逐轮合成 ──
    for (let j = 0; j < pageTurns.length; j++) {
      const spk = byLabel[pageTurns[j].speaker] || speakers[0];
      const turnBase = `${base}-t${String(j).padStart(2, '0')}`;
      const txtPath = path.join(config.chunksDir, `${turnBase}.txt`);
      const wavPath = path.join(config.chunksDir, `${turnBase}.wav`);
      const srtPath = path.join(config.chunksDir, `${turnBase}.srt`);

      if (!fs.existsSync(txtPath)) {
        throw new Error(`缺少轮次文本 ${turnBase}.txt — 请重新运行预处理（build 会自动做）`);
      }

      const txtMtime = fs.statSync(txtPath).mtimeMs;
      const ok = fs.existsSync(wavPath) && fs.existsSync(srtPath) &&
        fs.statSync(wavPath).mtimeMs > txtMtime && fs.statSync(srtPath).mtimeMs > txtMtime;
      if (recorded) {
        generated++;
      } else if (!ok) {
        await provider.generateChunkAudio(txtPath, wavPath, {
          ...config, voice: spk.voice, rate: spk.rate, pitch: spk.pitch,
        });
        console.log(chalk.green(`  + ${turnBase} [${spk.label}]`));
        generated++;
      } else {
        cached++;
      }
      turnMeta.push({ speaker: spk.label, wav: wavPath, srt: srtPath });
    }

    // ── 页级 wav：轮次 + 轮次间停顿 ──
    const pageWav = path.join(config.chunksDir, `${base}.wav`);
    let t0 = 0;
    const listLines = [];
    turnMeta.forEach((t, j) => {
      const dur = getAudioDuration(t.wav);
      turnMeta[j].start = t0;
      turnMeta[j].dur = dur;
      listLines.push(`file ${concatPath(t.wav)}`);
      t0 += dur;
      if (j < turnMeta.length - 1) {
        listLines.push(`file ${concatPath(gapWav)}`);
        t0 += gap;
      }
    });
    const listPath = path.join(config.chunksDir, `${base}.list.txt`);
    fs.writeFileSync(listPath, listLines.join('\n') + '\n');

    const stale = recorded || !fs.existsSync(pageWav) ||
      turnMeta.some(t => fs.statSync(t.wav).mtimeMs > fs.statSync(pageWav).mtimeMs);
    if (stale) {
      runFfmpeg(['-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', pageWav]);
      if (recorded) provider.markRecorded(config, base);
    }

    // ── 句级 srt 合并（轮内时间 + 轮起点偏移）──
    const cues = [];
    for (const t of turnMeta) {
      if (!fs.existsSync(t.srt)) continue;
      for (const c of parseSrt(fs.readFileSync(t.srt, 'utf-8'))) {
        cues.push({ start: t.start + c.start, end: t.start + c.end, text: c.text });
      }
    }
    if (cues.length) {
      const srtContent = cues.map((c, k) =>
        `${k + 1}\n${formatSrt(c.start)} --> ${formatSrt(c.end)}\n${c.text}\n`
      ).join('\n');
      fs.writeFileSync(path.join(config.chunksDir, `${base}.srt`), srtContent, 'utf-8');
    }

    planPages.push({
      page: i,
      dur: t0,
      turns: turnMeta.map(t => ({ speaker: t.speaker, start: t.start, end: t.start + t.dur })),
    });
  }

  fs.writeFileSync(
    path.join(config.outputDir, 'dialogue-timings.json'),
    JSON.stringify({ speakers: dlg.speakers, pages: planPages }, null, 2)
  );

  console.log(chalk.green(`  ${generated} turns generated, ${cached} cached`));
  return dlg.pages.reduce((n, p) => n + p.turns.length, 0);
}

async function generateAllAudio(config) {
  let count;
  if (dialogueEnabled(config)) {
    count = await generateDialogueAudio(config);
  } else {
    const provider = resolveProvider(config);
    count = await provider.generateAllAudio(config);
  }

  // Tail silence — always generated by the dispatcher, provider-agnostic.
  const tailPath = path.join(config.chunksDir, 'tail-silence.wav');
  writeSilence(config, config.tail_silence, tailPath);

  return count;
}

function checkDeps(config) {
  const provider = resolveProvider(config || { voice_provider: 'edge-tts' });
  if (typeof provider.checkDeps === 'function') {
    provider.checkDeps(config);
  } else if (typeof provider.checkConfig === 'function') {
    provider.checkConfig(config);
  }
}

module.exports = { generateAllAudio, checkDeps, resolveProvider, generateDialogueAudio };
