#!/usr/bin/env node

/**
 * s2v — CLI for building narrated videos from a script + slides.
 *
 * Slides can come from a directory of PNGs, a PowerPoint file, or Google Slides.
 * Narration is generated via Edge TTS from a plain-text script.
 *
 * Usage:
 *   s2v build [dir]                   Full pipeline: import → TTS → annotate → render
 *   s2v import [dir]                  Import slides from PPTX / Google Slides → PNGs
 *   s2v narrate [dir]                 Generate TTS audio from narration.txt
 *   s2v gen-images [dir]              Generate slide images from narration (blog videos)
 *   s2v qa [dir]                      Run QA validation checks
 *   s2v voices [--lang <code>] [--provider edge-tts|kokoro]
 *                                     List available TTS voices
 *   s2v init [name]                   Scaffold a new project directory
 *   s2v thumbnail [dir]               Extract poster frame from slide 1
 *   s2v subtitles [dir]               Generate .srt/.vtt from narration
 *   s2v transitions                   List available xfade transition types
 */

const { Command } = require('commander');
const chalk = require('chalk');
const fs = require('fs');
const path = require('path');
const pkg = require('../package.json');

// Load environment and tool paths
require('../lib/deps').init();

const program = new Command();

program
  .name('s2v')
  .description('Turn a narration script + slides into a polished narrated video')
  .version(pkg.version);

// ── anim ────────────────────────────────────────────────────────────────────

program
  .command('anim <topic>')
  .description('Topic → AI storyboard → HTML animation teaching video (one command, MP4 out)')
  .option('-o, --out <dir>', 'Project directory (default: derived from topic)')
  .option('--pages <n>', 'Number of pages (default 6)', parseInt)
  .option('--lang <code>', 'Narration language: zh (default) | en')
  .option('--duration <seconds>', 'Target video length in seconds', parseInt)
  .option('--portrait', 'Vertical 1080x1920 (Douyin/Reels) instead of 1920x1080')
  .option('--style <name>', 'Narration/subtitle style: douyin (default) | standard')
  .option('--theme <name>', 'Visual theme skin: midnight | mono | daylight | sunset | aurora | pixel')
  .option('--ai-provider <name>', 'Storyboard LLM: xiaomi | deepseek | openai | claude (env keys)')
  .option('--model <name>', 'LLM model name override')
  .option('--api-key <key>', 'LLM API key override (else env DEEPSEEK_API_KEY etc.)')
  .option('-v, --voice <name>', 'TTS voice override')
  .option('-m, --music <preset>', 'BGM preset: ambient/upbeat/corporate/lofi/minimal/calm')
  .option('--skip-build', 'Only generate the project (narration.txt + anim/scenes.json + demo.yaml)')
  .option('--force', 'Re-render animation pages even if cached')
  .action(async (topic, opts) => {
    const { generateAnimVideo } = require('../lib/generate-anim');
    await generateAnimVideo(topic, opts);
  });

// ── build ────────────────────────────────────────────────────────────────────

program
  .command('build [dir]')
  .description('Build video (full pipeline: import → TTS → annotate → render)')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('--voice-provider <name>', 'TTS provider: edge-tts | azure-personal | vibevoice | kokoro | index | recorded')
  .option('-v, --voice <name>', 'Edge TTS voice override')
  .option('-r, --rate <rate>', 'Speech rate adjustment (e.g. "-5%")')
  .option('-p, --pitch <pitch>', 'Pitch adjustment (e.g. "-2Hz")')
  .option('--speaker-profile-id <guid>', 'Azure Personal Voice speaker profile ID')
  .option('--azure-region <region>', 'Azure Speech region (e.g. "eastus")')
  .option('--vv-speaker <name>', 'VibeVoice preset speaker name (e.g. "Carter")')
  .option('--kokoro-voice <name>', 'Kokoro voice code (e.g. "af_heart")')
  .option('--kokoro-speed <n>', 'Kokoro speech speed 0.5–2.0', parseFloat)
  .option('--resolution <WxH>', 'Video resolution (e.g. "1920x1080")')
  .option('-t, --transition <type>', 'xfade transition type (e.g. "fade", "wipeleft")')
  .option('--transition-duration <seconds>', 'Transition duration in seconds', parseFloat)
  .option('--crf <number>', 'Video quality 0–51 (lower = better)', parseInt)
  .option('--skip-import', 'Skip slide import, use existing PNGs')
  .option('--skip-qa', 'Skip QA validation before build')
  .option('--force-anim', 'Re-render HTML animation pages even if cached')
  .option('--subtitles', 'Generate .srt/.vtt alongside video')
  .option('--burn-subtitles', 'Burn styled subtitles into the video (uses subtitles.style from config)')
  .option('--thumbnail', 'Extract poster frame from slide 1')
  .option('-m, --music <path>', 'Background music file (mp3/wav)')
  .option('--music-volume <number>', 'Background music volume 0.0–1.0 (default: 0.15)', parseFloat)
  .option('-o, --output <path>', 'Output file path')
  .option('-w, --watch', 'Watch for changes and rebuild automatically')
  .action(async (dir, opts) => {
    const { build } = require('../lib/build');
    await build(dir, opts);
  });

// ── import ───────────────────────────────────────────────────────────────────

program
  .command('import [dir]')
  .description('Import slides from PowerPoint (.pptx) or Google Slides → PNGs')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('--resolution <WxH>', 'Export resolution (e.g. "1920x1080")')
  .action(async (dir, opts) => {
    const { importSlides } = require('../lib/import-slides');
    await importSlides(dir, opts);
  });

// ── narrate ──────────────────────────────────────────────────────────────────

program
  .command('narrate [dir]')
  .description('Generate TTS audio from narration.txt')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('--voice-provider <name>', 'TTS provider: edge-tts | azure-personal | vibevoice | kokoro | index | recorded')
  .option('-v, --voice <name>', 'Edge TTS voice override')
  .option('-r, --rate <rate>', 'Speech rate adjustment')
  .option('-p, --pitch <pitch>', 'Pitch adjustment')
  .option('--speaker-profile-id <guid>', 'Azure Personal Voice speaker profile ID')
  .option('--azure-region <region>', 'Azure Speech region')
  .option('--vv-speaker <name>', 'VibeVoice preset speaker name')
  .option('--kokoro-voice <name>', 'Kokoro voice code (e.g. "af_heart")')
  .option('--kokoro-speed <n>', 'Kokoro speech speed 0.5–2.0', parseFloat)
  .action(async (dir, opts) => {
    const { narrate } = require('../lib/narrate');
    await narrate(dir, opts);
  });

// ── gen-images ──────────────────────────────────────────────────────────────

program
  .command('gen-images [dir]')
  .description('Generate slide images from narration.txt via text-to-image APIs (blog-style videos without pre-made slides)')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('--image-provider <name>', 'Image provider: siliconflow (needs SILICONFLOW_API_KEY) | pollinations (keyless)')
  .option('--image-model <name>', 'Image model (default per provider)')
  .option('--image-style <text>', 'Global style prefix for all pages')
  .option('--image-size <WxH>', 'Generation size for siliconflow (e.g. "1344x768")')
  .option('--image-seed <n>', 'Fixed seed for reproducible decks', parseInt)
  .option('--image-api-key <key>', 'Image API key override (or env SILICONFLOW_API_KEY)')
  .option('--ai-provider <name>', 'LLM used to rewrite narration into image prompts (deepseek/xiaomi/openai/claude)')
  .option('--model <name>', 'LLM model name')
  .option('--api-key <key>', 'LLM API key override')
  .option('--no-ai', 'Use narration text directly as the image prompt (skip the LLM)')
  .option('--force', 'Regenerate pages whose slide PNG already exists')
  .action(async (dir, opts) => {
    const { generateImagesForProject } = require('../lib/generate-images');
    await generateImagesForProject(dir, opts);
  });

// ── qa ───────────────────────────────────────────────────────────────────────

program
  .command('qa [dir]')
  .description('Run QA validation checks on slides, narration, and output')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('--internal', 'Enable internal-language checks (flag "your" usage)')
  .option('--strict', 'Treat warnings as failures')
  .option('--custom-rules <path>', 'Path to custom QA rules JSON')
  .action(async (dir, opts) => {
    const { qa } = require('../lib/qa');
    await qa(dir, opts);
  });

// ── voices ───────────────────────────────────────────────────────────────────

program
  .command('voices')
  .description('List available TTS voices (Edge TTS cloud, or local Kokoro)')
  .option('--provider <name>', 'Voice provider: edge-tts (default) | kokoro', 'edge-tts')
  .option('--lang <code>', 'Filter by language code (e.g. "en", "fr", "de")')
  .option('--gender <gender>', 'Filter by gender (Male/Female)')
  .option('--json', 'Output as JSON')
  .action(async (opts) => {
    const { listVoices } = require('../lib/voices');
    await listVoices(opts);
  });

// ── avatars ──────────────────────────────────────────────────────────────────

program
  .command('avatars [dir]')
  .description('Generate/replace placeholder podcast avatar sets (choose a style)')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('--style <spec>', 'Style for all speakers, or per-speaker "A:cat,B:panda"')
  .option('--list', 'List available avatar styles')
  .option('--force', 'Overwrite existing avatar PNGs')
  .action(async (dir, opts) => {
    const { avatarsCommand } = require('../lib/avatar-assets');
    await avatarsCommand(dir, opts);
  });

// ── init ─────────────────────────────────────────────────────────────────────

program
  .command('init [name]')
  .description('Scaffold a new project directory with template files')
  .option('--podcast', 'Scaffold a dialogue/podcast project (A:/B: script, avatar assets, dual voices)')
  .option('--voice <name>', 'Default voice for demo.yaml')
  .option('--resolution <WxH>', 'Default resolution (default: 1080x1920 for --podcast, else 1680x1050)')
  .option('--source <type>', 'Slide source: directory, pptx, google-slides', 'directory')
  .action(async (name, opts) => {
    const { init } = require('../lib/init');
    await init(name, opts);
  });

// ── thumbnail ────────────────────────────────────────────────────────────────

program
  .command('thumbnail [dir]')
  .description('Extract poster frame / thumbnail from slide 1')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('-o, --output <path>', 'Output thumbnail path')
  .option('--width <number>', 'Thumbnail width in pixels', parseInt)
  .action(async (dir, opts) => {
    const { thumbnail } = require('../lib/thumbnail');
    await thumbnail(dir, opts);
  });

// ── subtitles ────────────────────────────────────────────────────────────────

program
  .command('subtitles [dir]')
  .description('Generate .srt and .vtt subtitle files from narration + timings')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('--format <type>', 'Output format: srt, vtt, or both', 'both')
  .action(async (dir, opts) => {
    const { subtitles } = require('../lib/subtitles');
    await subtitles(dir, opts);
  });

// ── transitions ──────────────────────────────────────────────────────────────

program
  .command('transitions')
  .description('List all available FFmpeg xfade transition types with descriptions')
  .action(() => {
    const { listTransitions } = require('../lib/transitions');
    listTransitions();
  });

// ── music ────────────────────────────────────────────────────────────────────

program
  .command('music [action] [preset]')
  .description('List, preview, or generate built-in background music tracks')
  .option('-d, --duration <seconds>', 'Duration in seconds', parseInt)
  .option('-o, --output <path>', 'Output file path')
  .action(async (action, preset, opts) => {
    const { music } = require('../lib/music');
    await music(action, preset, opts);
  });

// ── browse ───────────────────────────────────────────────────────────────────

program
  .command('browse')
  .description('Open a local web UI to preview voices, music, and transitions')
  .option('--port <number>', 'Server port', parseInt)
  .action(async (opts) => {
    const { browse } = require('../lib/browse');
    await browse(opts);
  });

// ── from-doc ─────────────────────────────────────────────────────────────────

program
  .command('from-doc [url]')
  .description('Create a video project from a Google Doc URL (narration) + optional slides')
  .option('--name <name>', 'Project directory name', 'from-doc-video')
  .option('--slides <path-or-url>', 'Local folder or Google Drive folder URL for slide images')
  .option('-v, --voice <name>', 'Edge TTS voice')
  .option('-t, --transition <type>', 'Transition type')
  .option('-m, --music <preset>', 'Background music preset or file')
  .option('--music-volume <number>', 'Music volume 0.0-1.0', parseFloat)
  .action(async (url, opts) => {
    const { fromDoc } = require('../lib/from-doc');
    await fromDoc(url, opts);
  });

// ── translate ────────────────────────────────────────────────────────────────

program
  .command('translate [dir]')
  .description('Translate narration.txt → narration.en.txt via AI (for the bilingual English subtitle layer)')
  .option('-c, --config <path>', 'Path to demo.yaml', 'demo.yaml')
  .option('--provider <name>', 'deepseek | openai | xiaomi | claude', 'deepseek')
  .option('--api-key <key>', 'API key override (or env: DEEPSEEK_API_KEY etc.)')
  .option('--model <name>', 'Model override')
  .option('--force', 'Re-translate even if narration.en.txt exists')
  .action(async (dir, opts) => {
    const { translate } = require('../lib/translate');
    await translate(dir, opts);
  });

// ── web ──────────────────────────────────────────────────────────────────────

program
  .command('web')
  .description('Launch web UI to upload PPT/images and convert to narrated video')
  .option('--port <number>', 'Server port', '3765')
  .action(async (opts) => {
    const { startWeb } = require('../lib/web');
    await startWeb({ port: parseInt(opts.port, 10) || 3765 });
  });

// ── from-images ─────────────────────────────────────────────────────────────

program
  .command('from-images <path>')
  .description('Convert a folder of slide images to narrated video using AI vision narration')
  .option('--name <name>', 'Project directory name (default: folder basename)')
  .option('--provider <name>', 'AI provider: openai | claude (vision required)', 'openai')
  .option('--api-key <key>', 'AI API key (or set env var: OPENAI_API_KEY / ANTHROPIC_API_KEY)')
  .option('--model <name>', 'AI model to use')
  .option('-v, --voice <name>', 'TTS voice (default: zh-CN-YunxiNeural)')
  .option('-o, --output-dir <path>', 'Output directory for project and video')
  .option('--resolution <WxH>', 'Video resolution', '1920x1080')
  .option('-t, --transition <type>', 'Transition type', 'fade')
  .option('--transition-duration <seconds>', 'Transition duration', parseFloat, 0.4)
  .option('--crf <number>', 'Video quality 0-51', parseInt, 20)
  .option('-m, --music <preset>', 'Background music preset', 'calm')
  .option('--music-volume <number>', 'Music volume 0.0-1.0', parseFloat, 0.10)
  .option('--force', 'Regenerate narration even if narration.txt exists')
  .action(async (imagesDir, opts) => {
    const { imagesToVideo } = require('../lib/images-to-video');
    await imagesToVideo(imagesDir, opts);
  });

// ── from-pptx ───────────────────────────────────────────────────────────────

program
  .command('from-pptx <path>')
  .description('Convert PPTX file(s) to narrated video(s) using AI-generated narration')
  .option('--batch', 'Process all PPTX files in directory')
  .option('--provider <name>', 'AI provider: deepseek | claude | openai | xiaomi', 'deepseek')
  .option('--api-key <key>', 'AI API key (or set env var: DEEPSEEK_API_KEY / ANTHROPIC_API_KEY)')
  .option('--model <name>', 'AI model to use')
  .option('-v, --voice <name>', 'TTS voice (default: zh-CN-YunxiNeural)')
  .option('-o, --output-dir <path>', 'Output directory for videos')
  .option('--resolution <WxH>', 'Video resolution', '1920x1080')
  .option('-t, --transition <type>', 'Transition type', 'fade')
  .option('--transition-duration <seconds>', 'Transition duration', parseFloat, 0.4)
  .option('--crf <number>', 'Video quality 0-51', parseInt, 20)
  .option('-m, --music <preset>', 'Background music preset', 'calm')
  .option('--music-volume <number>', 'Music volume 0.0-1.0', parseFloat, 0.10)
  .option('--force', 'Regenerate narration and re-export slides even if they exist')
  .action(async (pptxPath, opts) => {
    const { pptxToVideo, batchPptxToVideo } = require('../lib/pptx-to-video');
    if (opts.batch) {
      const results = await batchPptxToVideo(pptxPath, opts);
      if (results?.some(result => result.status === 'error')) process.exitCode = 1;
    } else {
      await pptxToVideo(pptxPath, opts);
    }
  });

program.parseAsync(process.argv).catch(err => {
  console.error(chalk.red(`s2v: ${err.message || err}`));
  process.exitCode = 1;
});
