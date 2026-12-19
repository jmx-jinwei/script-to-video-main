/**
 * Edge TTS provider — uses lib/deps.js for tool paths.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { edgeTtsCmd, edgeTtsSpawn, resolveAll, assertDeps } = require('./deps');

function sleepMs(ms) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(signal, 0, 0, ms);
}

function checkDeps() {
  assertDeps(['ffmpeg', 'edgeTts']);
}

function generateChunkAudio(txtPath, wavPath, config) {
  const mp3Path = wavPath.replace(/\.wav$/, '.mp3');
  const srtPath = wavPath.replace(/\.wav$/, '.srt');
  const [cmd, prefix] = edgeTtsSpawn();
  const maxRetries = 3;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      execFileSync(cmd, [
        ...prefix, '--voice', config.voice, '--rate=' + config.rate, '--pitch=' + config.pitch,
        '--file', txtPath, '--write-media', mp3Path, '--write-subtitles', srtPath,
      ], { stdio: 'pipe', windowsHide: true });
      break;
    } catch (err) {
      if (attempt < maxRetries) {
        console.log(chalk.yellow(`  ~ retry ${attempt}/${maxRetries} for ${path.basename(txtPath)}`));
        sleepMs(2000);
      } else {
        throw err;
      }
    }
  }

  execFileSync(resolveAll().ffmpeg || 'ffmpeg',
    ['-y', '-i', mp3Path, '-ar', String(config.audio_sample_rate), '-ac', '1', wavPath],
    { stdio: 'pipe', windowsHide: true }
  );

  return wavPath;
}

function generateAllAudio(config) {
  const chunksDir = config.chunksDir;
  const txtFiles = fs.readdirSync(chunksDir)
    .filter(f => /^p\d+\.txt$/.test(f))
    .sort();

  // 动画项目：按分镜 emotion 微调每页语速/音调（兴奋↑ 悬念↓ 温暖↓ 严肃↓）
  let emotions = null;
  let scenesMtime = 0;
  if (config.animation) {
    try {
      const sp = path.join(config.projectDir, 'anim', 'scenes.json');
      if (fs.existsSync(sp)) {
        scenesMtime = fs.statSync(sp).mtimeMs;
        emotions = (JSON.parse(fs.readFileSync(sp, 'utf-8')).pages || []).map(p => p.emotion || '');
      }
    } catch { /* 情绪标注可选 */ }
  }
  const adjust = (value, delta, unit) => {
    const n = (Number.parseInt(value, 10) || 0) + delta;
    return (n >= 0 ? '+' : '') + n + unit;
  };
  const emoMod = (emo, cfg) => {
    const mod = { '兴奋': { r: 6, p: 3 }, '悬念': { r: -7, p: -2 }, '温暖': { r: -3, p: 1 }, '严肃': { r: -4, p: 0 } }[emo];
    if (!mod) return cfg;
    return { ...cfg, rate: adjust(cfg.rate, mod.r, '%'), pitch: adjust(cfg.pitch, mod.p, 'Hz') };
  };

  let generated = 0;
  let cached = 0;

  for (const txtFile of txtFiles) {
    const base = path.basename(txtFile, '.txt');
    const txtPath = path.join(chunksDir, txtFile);
    const wavPath = path.join(chunksDir, `${base}.wav`);
    const srtPath = path.join(chunksDir, `${base}.srt`);
    const metaPath = path.join(chunksDir, `${base}.edge.json`);
    const page = Number.parseInt(base.slice(1), 10);
    const settings = emoMod(emotions?.[page], config);
    const signature = JSON.stringify([settings.voice, settings.rate, settings.pitch, settings.audio_sample_rate]);

    // Cache is valid only when the audio AND its sentence-level .srt are both
    // newer than the text source (chunks synthesized before the subtitles
    // feature have no .srt and are re-synthesized once).
    const txtMtime = Math.max(fs.statSync(txtPath).mtimeMs, scenesMtime);
    const audioCached = fs.existsSync(wavPath) && fs.statSync(wavPath).mtimeMs > txtMtime;
    const subsCached = fs.existsSync(srtPath) && fs.statSync(srtPath).mtimeMs > txtMtime;

    // A different voice, rate, pitch or sample rate requires a fresh rendering
    // even if the source text has not changed.
    if (audioCached && subsCached && fs.existsSync(metaPath) &&
        fs.readFileSync(metaPath, 'utf8') === signature &&
        fs.statSync(metaPath).mtimeMs >= fs.statSync(wavPath).mtimeMs) {
      console.log(chalk.dim(`  ~ ${base} (cached)`));
      cached++;
      continue;
    }

    if (!generated) checkDeps();
    generateChunkAudio(txtPath, wavPath, settings);
    fs.writeFileSync(metaPath, signature);
    console.log(chalk.green(`  + ${base}`));
    generated++;
  }

  console.log(chalk.green(`  ${generated} generated, ${cached} cached`));
  return txtFiles.length;
}

module.exports = { generateAllAudio, generateChunkAudio, checkDeps, edgeTtsCmd };
