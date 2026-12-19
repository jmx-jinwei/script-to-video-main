/**
 * Background music generator — creates royalty-free background tracks
 * using FFmpeg's audio synthesis filters. No external files needed.
 *
 * Available presets:
 *   - ambient      Soft, warm pad — ideal for professional demos
 *   - upbeat       Bright, rhythmic pulse — good for product launches
 *   - corporate    Clean, neutral tone — safe for any corporate video
 *   - lofi         Warm, mellow vibe — casual walkthroughs
 *   - minimal      Very subtle drone — barely-there background texture
 *   - calm         Gentle, slow-moving pad — onboarding, training
 *
 * All tracks are generated at build time and cached in output/music/.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { resolveAll } = require('./deps');

// Give FFmpeg individual arguments so filters, paths and non-ASCII file names
// don't depend on shell quoting or cmd.exe being installed.
function synth(frequencies, graph, fadeSeconds) {
  return (outPath, duration) => {
    const fade = Math.min(duration / 2, fadeSeconds);
    const sources = frequencies.flatMap(frequency => [
      '-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=44100:duration=${duration}`,
    ]);
    const filter = `${graph},afade=t=in:d=${fade},afade=t=out:st=${duration - fade}:d=${fade}[out]`;
    execFileSync(resolveAll().ffmpeg || 'ffmpeg', [
      '-nostdin', '-y', ...sources, '-filter_complex', filter,
      '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '44100', outPath,
    ], { stdio: 'pipe', windowsHide: true });
  };
}

const PRESETS = {
  chiptune: {
    name: 'Chiptune 8-bit',
    description: 'FC 游戏机风格芯片音乐（方波主旋律+三角波贝斯+噪声鼓组，纯 JS 合成）',
    build: (outPath, duration) => require('./chiptune').generateBgm(outPath, duration),
  },
  ambient: {
    name: 'Ambient Pad',
    description: 'Soft, warm synthesiser pad — ideal for professional demos and walkthroughs',
    build: synth([220, 329.63, 440],
      '[0:a]volume=0.25[a1];[1:a]volume=0.18[a2];[2:a]volume=0.12[a3];' +
      '[a1][a2][a3]amix=inputs=3:normalize=0,lowpass=f=800', 3),
  },
  upbeat: {
    name: 'Upbeat Pulse',
    description: 'Bright, rhythmic energy — great for product launches and announcements',
    build: synth([293.66, 369.99, 4],
      '[0:a]volume=0.3[bass];[1:a]volume=0.2[mid];[2:a]volume=0.5,aformat=sample_fmts=flt[lfo];' +
      '[bass][lfo]amultiply[pulse];[pulse][mid]amix=inputs=2:normalize=0,lowpass=f=1200', 2),
  },
  corporate: {
    name: 'Corporate Clean',
    description: 'Neutral, professional tone — safe for any corporate video',
    build: synth([261.63, 392],
      '[0:a]volume=0.2[a1];[1:a]volume=0.15[a2];[a1][a2]amix=inputs=2:normalize=0,lowpass=f=600,highpass=f=100', 4),
  },
  lofi: {
    name: 'Lo-fi Warm',
    description: 'Warm, mellow vibe with gentle movement — casual tutorials and walkthroughs',
    build: synth([196, 261.63, 0.5],
      '[0:a]volume=0.25[bass];[1:a]volume=0.15[tone];[2:a]volume=0.3,aformat=sample_fmts=flt[wobble];' +
      '[tone][wobble]amultiply[warped];[bass][warped]amix=inputs=2:normalize=0,lowpass=f=500', 3),
  },
  minimal: {
    name: 'Minimal Drone',
    description: 'Very subtle drone for quiet background texture',
    build: synth([110], '[0:a]volume=0.15,lowpass=f=300', 5),
  },
  calm: {
    name: 'Calm Pad',
    description: 'Gentle, slow-moving pad — ideal for onboarding, training, and educational content',
    build: synth([174.61, 261.63, 349.23],
      '[0:a]volume=0.2[a1];[1:a]volume=0.15[a2];[2:a]volume=0.1[a3];' +
      '[a1][a2][a3]amix=inputs=3:normalize=0,lowpass=f=500,highpass=f=80', 5),
  },
};

/**
 * Generate a background music track from a preset.
 */
function generateMusic(preset, outputPath, duration = 180) {
  if (!Object.hasOwn(PRESETS, preset)) {
    throw new Error(`Unknown music preset: "${preset}". Available: ${Object.keys(PRESETS).join(', ')}`);
  }

  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Music duration must be positive.');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  PRESETS[preset].build(outputPath, duration);

  const stat = fs.statSync(outputPath);
  const sizeMB = (stat.size / (1024 * 1024)).toFixed(1);
  console.log(chalk.green(`  + ${path.basename(outputPath)} (${preset}, ${duration}s, ${sizeMB} MB)`));

  return outputPath;
}

/**
 * List available music presets.
 */
function listMusic() {
  console.log(chalk.bold('\n  Built-in background music presets\n'));
  console.log(chalk.dim('  Generated using FFmpeg — no external files or licences needed.\n'));

  for (const [key, preset] of Object.entries(PRESETS)) {
    console.log(`  ${chalk.green(key.padEnd(16))} ${preset.name}`);
    console.log(`  ${' '.repeat(16)} ${chalk.dim(preset.description)}\n`);
  }

  console.log(chalk.bold('  Usage\n'));
  console.log(chalk.dim('  In demo.yaml:'));
  console.log(chalk.dim('    background_music: ambient       # preset name'));
  console.log(chalk.dim('    music_volume: 0.15              # 0.0–1.0\n'));
  console.log(chalk.dim('  Or via CLI:'));
  console.log(chalk.dim('    s2v build --music ambient --music-volume 0.2\n'));
  console.log(chalk.dim('  Or bring your own:'));
  console.log(chalk.dim('    s2v build --music ~/music/track.mp3\n'));
  console.log(chalk.dim('  Preview a preset:'));
  console.log(chalk.dim('    s2v music preview ambient'));
  console.log(chalk.dim('    s2v music preview upbeat --duration 10\n'));
}

/**
 * Preview a music preset by generating a short sample and playing it.
 */
function previewMusic(preset, opts = {}) {
  const duration = opts.duration || 15;
  const tmpPath = path.join(require('os').tmpdir(), `s2v-preview-${preset}.wav`);

  console.log(chalk.blue(`\n  Generating ${duration}s preview of "${preset}"…\n`));
  generateMusic(preset, tmpPath, duration);

  // Try to play the file
  const playCmd = process.platform === 'darwin' ? 'afplay' :
                  process.platform === 'win32' ? 'powershell.exe' : 'aplay';

  try {
    console.log(chalk.dim(`  Playing with ${playCmd}… (Ctrl+C to stop)\n`));
    if (process.platform === 'win32') {
      execFileSync(playCmd, ['-NoProfile', '-Command', '(New-Object System.Media.SoundPlayer $env:S2V_PREVIEW_WAV).PlaySync()'],
        { stdio: 'inherit', windowsHide: true, env: { ...process.env, S2V_PREVIEW_WAV: tmpPath } });
    } else {
      execFileSync(playCmd, [tmpPath], { stdio: 'inherit' });
    }
  } catch {
    console.log(chalk.dim(`  Could not auto-play. File saved at: ${tmpPath}\n`));
  }
}

/**
 * CLI handler for the music command.
 */
async function music(action, preset, opts = {}) {
  if (!action || action === 'list') {
    listMusic();
  } else if (action === 'preview' && preset) {
    previewMusic(preset, opts);
  } else if (action === 'generate' && preset) {
    const outPath = opts.output || `${preset}.wav`;
    const duration = opts.duration || 180;
    generateMusic(preset, outPath, duration);
  } else {
    listMusic();
  }
}

module.exports = { music, generateMusic, listMusic, previewMusic, PRESETS };
