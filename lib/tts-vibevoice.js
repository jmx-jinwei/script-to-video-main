/**
 * VibeVoice provider — local synthesis via Microsoft VibeVoice-Realtime-0.5B.
 * Uses one of the built-in preset speakers (custom voice cloning is gated;
 * contact the VibeVoice team for custom speaker embeddings).
 *
 * Prerequisites:
 *   - Python 3 with vibevoice installed:
 *       git clone https://github.com/microsoft/VibeVoice
 *       cd VibeVoice && pip install -e .[streamingtts]
 *   - Apple Silicon (MPS), CUDA GPU, or CPU (slow).
 *   - ffmpeg.
 *
 * Spawns lib/vibevoice_runner.py once per build, loads the model in that
 * process, and streams all chunks through it to avoid model reload overhead.
 */

const { spawnSync, execFileSync } = require('child_process');
const { resolveAll } = require('./deps');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');

const RUNNER_PATH = path.join(__dirname, 'vibevoice_runner.py');

function checkDeps(config) {
  const python = config.vibevoice.python || resolveAll().python || 'python3';
  try {
    execFileSync(python, ['--version'], { stdio: 'pipe', windowsHide: true });
  } catch {
    throw new Error(`Python binary "${python}" not found. Set vibevoice.python in demo.yaml.`);
  }
  const check = spawnSync(python, ['-c', 'import vibevoice, torch, transformers'], {
    stdio: 'pipe',
  });
  if (check.status !== 0) {
    throw new Error(
      'vibevoice / torch / transformers not importable in ' + python + '.\n' +
      'Install with:\n' +
      '  git clone https://github.com/microsoft/VibeVoice\n' +
      '  cd VibeVoice && pip install -e .[streamingtts]\n\n' +
      'stderr:\n' + (check.stderr?.toString() || '(none)')
    );
  }
  try {
    execFileSync(resolveAll().ffmpeg || 'ffmpeg', ['-version'], { stdio: 'pipe', windowsHide: true });
  } catch {
    throw new Error('ffmpeg not found. Install it from https://ffmpeg.org or via your package manager.');
  }
}

async function generateAllAudio(config) {
  checkDeps(config);

  const chunksDir = config.chunksDir;
  const txtFiles = fs.readdirSync(chunksDir)
    .filter(f => /^p\d+\.txt$/.test(f))
    .sort();

  const toRender = [];
  let cached = 0;
  for (const txtFile of txtFiles) {
    const base = path.basename(txtFile, '.txt');
    const txtPath = path.join(chunksDir, txtFile);
    const wavPath = path.join(chunksDir, `${base}.wav`);
    const rawPath = path.join(chunksDir, `${base}.vv.wav`);
    if (fs.existsSync(wavPath) && fs.statSync(wavPath).mtimeMs > fs.statSync(txtPath).mtimeMs) {
      console.log(chalk.dim(`  ~ ${base} (cached)`));
      cached++;
      continue;
    }
    toRender.push({ id: base, txt_path: txtPath, out_path: rawPath, wav_path: wavPath });
  }

  if (toRender.length === 0) {
    console.log(chalk.green(`  0 generated, ${cached} cached`));
    return txtFiles.length;
  }

  const payload = {
    model_path: config.vibevoice.model_path,
    speaker: config.vibevoice.speaker,
    device: config.vibevoice.device,
    cfg_scale: config.vibevoice.cfg_scale,
    chunks: toRender.map(c => ({ id: c.id, txt_path: c.txt_path, out_path: c.out_path })),
  };

  console.log(chalk.dim(`  loading VibeVoice model (first run: ~30s)…`));

  const python = config.vibevoice.python || resolveAll().python || 'python3';
  const proc = spawnSync(python, [RUNNER_PATH], {
    input: JSON.stringify(payload),
    encoding: 'utf-8',
    maxBuffer: 1024 * 1024 * 64,
  });

  if (proc.status !== 0 && !proc.stdout) {
    throw new Error(`vibevoice runner failed: ${proc.stderr || proc.error}`);
  }

  const results = proc.stdout
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);

  const byId = new Map(results.map(r => [r.id, r]));
  const initErr = byId.get('_init');
  if (initErr && !initErr.ok) {
    throw new Error(`vibevoice init failed: ${initErr.error}\n${proc.stderr || ''}`);
  }

  let generated = 0;
  for (const c of toRender) {
    const r = byId.get(c.id);
    if (!r || !r.ok) {
      throw new Error(`vibevoice failed for ${c.id}: ${r?.error || 'unknown'}`);
    }
    // Resample VibeVoice's 24 kHz output to the project's audio_sample_rate
    execFileSync(resolveAll().ffmpeg || 'ffmpeg',
      ['-y', '-i', c.out_path, '-ar', String(config.audio_sample_rate), '-ac', '1', c.wav_path],
      { stdio: 'pipe', windowsHide: true }
    );
    console.log(chalk.green(`  + ${c.id} (${r.duration.toFixed(2)}s)`));
    generated++;
  }

  console.log(chalk.green(`  ${generated} generated, ${cached} cached`));
  return txtFiles.length;
}

module.exports = { generateAllAudio, checkDeps };
