/**
 * Main build orchestrator — runs the full pipeline:
 *   1. Import slides (from directory, PPTX, or Google Slides)
 *   2. Preprocess narration into chunks
 *   3. Generate TTS audio per chunk (edge-tts also emits per-chunk .srt)
 *   4. Calculate slide timings from audio durations
 *   5. Annotate slides with callouts (if callouts.json exists)
 *   6. Generate subtitles (if enabled — before FFmpeg so burn-in can use .ass)
 *   7. Generate and run FFmpeg build command
 *   8. Optionally generate thumbnail
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { loadConfig } = require('./config');
const { preprocess } = require('./preprocess');
const { generateAllAudio } = require('./tts');

function describeVoice(config) {
  switch (config.voice_provider) {
    case 'azure-personal':
      return `${config.azure.base_voice} + speakerProfileId=${config.azure.speaker_profile_id?.slice(0, 8) || '?'}…`;
    case 'vibevoice':
      return `VibeVoice speaker=${config.vibevoice.speaker} device=${config.vibevoice.device}`;
    case 'edge-tts':
    default:
      return `${config.voice} rate=${config.rate} pitch=${config.pitch}`;
  }
}
const { calculateTimings } = require('./timings');
const { annotateSlides } = require('./annotate');
const { generateFfmpegScript } = require('./ffmpeg-builder');
const { importSlides } = require('./import-slides');
const { qa } = require('./qa');
const { resolveAll } = require('./deps');

async function build(dir, cliOpts = {}) {
  const config = loadConfig(dir, cliOpts);

  console.log(chalk.bold('\n═══════════════════════════════════════════════'));
  console.log(chalk.bold(`  script-to-video: ${config.name}`));
  console.log(chalk.bold('═══════════════════════════════════════════════\n'));

  // Ensure output directory exists
  fs.mkdirSync(config.outputDir, { recursive: true });
  fs.mkdirSync(config.chunksDir, { recursive: true });

  // ── Step 1: Import slides ────────────────────────────────────────────────

  // 动画项目：画面由 templates/anim 场景逐帧渲染（Step 4b），无 slides
  if (config.animation) {
    console.log(chalk.dim('Step 1 — 动画模式：跳过 slides 导入'));
  } else if (!cliOpts.skipImport) {
    console.log(chalk.bold('Step 1 — Importing slides…'));
    await importSlides(dir, cliOpts);
  } else {
    console.log(chalk.dim('Step 1 — Skipped (--skip-import)'));
  }

  // Verify slides exist
  if (!config.animation &&
      (!fs.existsSync(config.slidesDir) ||
       fs.readdirSync(config.slidesDir).filter(f => f.endsWith('.png')).length === 0)) {
    const msg = 'No slides found. Import or add PNGs to slides/ first.';
    if (cliOpts.embedded) throw new Error(msg);
    console.log(chalk.red(`\n  ${msg}\n`));
    process.exit(1);
  }

  // ── Step 2: Preprocess narration ─────────────────────────────────────────

  console.log(chalk.bold('\nStep 2 — Preprocessing narration…'));
  if (!fs.existsSync(config.narrationPath)) {
    const msg = `narration.txt not found at ${config.narrationPath}`;
    if (cliOpts.embedded) throw new Error(msg);
    console.log(chalk.red(`\n  ${msg}\n`));
    process.exit(1);
  }
  const chunks = preprocess(config);
  if (!chunks.length) throw new Error('Narration is empty. Add one paragraph per slide.');

  // ── Step 3: Generate TTS audio ───────────────────────────────────────────

  console.log(chalk.bold('\nStep 3 — Generating TTS audio…'));
  const { dialogueEnabled: dlgOn, resolveSpeakers, loadDialoguePlan } = require('./dialogue');
  if (dlgOn(config)) {
    const dlg = loadDialoguePlan(config);
    const spks = resolveSpeakers(config, dlg.speakers);
    console.log(chalk.dim(`  Provider: ${config.voice_provider} | 对话模式: ${spks.map(s => `${s.label}=${s.voice}`).join(', ')}`));
  } else {
    console.log(chalk.dim(`  Provider: ${config.voice_provider} | ${describeVoice(config)}`));
  }
  await generateAllAudio(config);

  // ── Step 4: Calculate timings ────────────────────────────────────────────

  console.log(chalk.bold('\nStep 4 — Calculating slide timings…'));
  calculateTimings(config);

  // ── Step 4b: Render HTML animation pages (animation projects) ───────────

  if (config.animation) {
    console.log(chalk.bold('\nStep 4b — 渲染 HTML 动画页…'));
    const { renderAnimPages } = require('./render-html');
    await renderAnimPages(config, { force: cliOpts.forceAnim });
  }

  // ── Step 5: Annotate slides ──────────────────────────────────────────────

  if (config.animation) {
    console.log(chalk.dim('\nStep 5 — 动画模式：跳过 callouts 标注'));
  } else {
    console.log(chalk.bold('\nStep 5 — Annotating slides…'));
    await annotateSlides(config);
  }

  // ── Step 5b: Podcast avatar overlays (dialogue projects) ─────────────────

  const { dialogueEnabled } = require('./dialogue');
  if (dialogueEnabled(config) && !config.animation) {
    console.log(chalk.bold('\nStep 5b — Preparing podcast avatars…'));
    const { prepareAvatarOverlays } = require('./avatar');
    await prepareAvatarOverlays(config);
  }

  // ── Step 6: Generate subtitles (before FFmpeg so burn-in can use the .ass) ─

  const subsEnabled = !!(config.subtitles && config.subtitles.enabled) || cliOpts.subtitles;
  if (subsEnabled) {
    console.log(chalk.bold('\nStep 6 — Generating subtitles…'));
    const { subtitles } = require('./subtitles');
    await subtitles(dir, cliOpts);
  }

  // ── Step 7: QA validation ─────────────────────────────────────────────────

  if (!cliOpts.skipQa) {
    console.log(chalk.bold('\nStep 7 — Running QA checks…'));
    const passed = await qa(dir, { ...cliOpts, beforeRender: true });
    if (!passed) {
      const msg = 'QA checks failed. Use --skip-qa to build anyway.';
      if (cliOpts.embedded) throw new Error(msg);
      console.log(chalk.yellow(`\n  ${msg}\n`));
      process.exit(1);
    }
  } else {
    console.log(chalk.dim('\nStep 7 — Skipped (--skip-qa)'));
  }

  // ── Step 8: Generate and run FFmpeg ──────────────────────────────────────

  console.log(chalk.bold('\nStep 8 — Assembling video...'));
  const ffmpegArgs = generateFfmpegScript(config);
  try {
    // Pass arguments directly to FFmpeg instead of going through the Windows
    // shell. Large projects can exceed cmd.exe's command-line length limit.
    fs.mkdirSync(path.dirname(config.outputPath), { recursive: true });
    execFileSync(resolveAll().ffmpeg || 'ffmpeg', ffmpegArgs, {
      stdio: cliOpts.embedded ? 'pipe' : 'inherit',
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    const msg = `FFmpeg 合成失败: ${err.message}`;
    if (cliOpts.embedded) throw new Error(msg);
    throw err;
  }

  // ── Step 9: Extras ───────────────────────────────────────────────────────

  if (cliOpts.thumbnail) {
    console.log(chalk.bold('\nStep 9a — Generating thumbnail…'));
    if (config.animation) {
      const { animThumbnail } = require('./render-html');
      await animThumbnail(config);
    } else {
      const { thumbnail } = require('./thumbnail');
      await thumbnail(dir, cliOpts);
    }
  }

  // ── Done ─────────────────────────────────────────────────────────────────

  const stat = fs.statSync(config.outputPath);
  const sizeMB = (stat.size / (1024 * 1024)).toFixed(1);

  console.log(chalk.bold('\n═══════════════════════════════════════════════'));
  console.log(chalk.green(`  ✓ Done: ${config.outputPath}`));
  console.log(chalk.green(`  Size: ${sizeMB} MB`));
  console.log(chalk.bold('═══════════════════════════════════════════════\n'));

  // ── Watch mode ───────────────────────────────────────────────────────────

  if (cliOpts.watch) {
    console.log(chalk.blue('  Watching for changes… (Ctrl+C to stop)\n'));
    const chokidar = require('chokidar');

    const watchPaths = [
      config.narrationPath,
      config.calloutsPath,
      config.sourceDir || config.slidesDir,
    ].filter(p => fs.existsSync(p));

    let rebuilding = false;
    const watcher = chokidar.watch(watchPaths, { ignoreInitial: true });

    watcher.on('change', async (changedPath) => {
      if (rebuilding) return;
      rebuilding = true;
      console.log(chalk.blue(`\n  Changed: ${path.relative(config.projectDir, changedPath)}`));
      console.log(chalk.blue('  Rebuilding…\n'));
      try {
        await build(dir, { ...cliOpts, watch: false });
      } catch (err) {
        console.log(chalk.red(`  Rebuild failed: ${err.message}`));
      }
      rebuilding = false;
    });
  }
}

module.exports = { build };
