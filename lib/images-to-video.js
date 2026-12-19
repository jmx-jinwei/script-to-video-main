/**
 * Images-to-video orchestrator — full pipeline for converting a folder of
 * slide images into a narrated video.
 *
 * Flow:
 *   1. Normalize images → output/slides/slide-XX.png
 *   2. Generate narration (vision-capable AI API)
 *   3. Build video (s2v pipeline)
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const sharp = require('sharp');
const { generateNarrationFromImagesFile } = require('./narrate-ai');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

/**
 * Natural sort for filenames (slide-2 before slide-10).
 */
function naturalCompare(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * List image files in a directory, sorted in presentation order.
 */
function listImageFiles(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`Image directory not found: ${dir}`);
  }

  return fs.readdirSync(dir)
    .filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase()))
    .sort(naturalCompare)
    .map(f => path.join(dir, f));
}

/**
 * Copy/rename images to slide-00.png, slide-01.png, … (sync, legacy).
 */
function normalizeSlides(imagePaths, slidesDir) {
  fs.mkdirSync(slidesDir, { recursive: true });

  for (const f of fs.readdirSync(slidesDir)) {
    if (f.startsWith('slide-') && f.endsWith('.png')) {
      fs.unlinkSync(path.join(slidesDir, f));
    }
  }

  imagePaths.forEach((src, i) => {
    const dest = path.join(slidesDir, `slide-${String(i).padStart(2, '0')}.png`);
    fs.copyFileSync(src, dest);
  });

  return imagePaths.length;
}

/**
 * Normalize images to PNG via sharp (handles JPG/WebP correctly).
 */
async function normalizeSlidesAsync(imagePaths, slidesDir) {
  fs.mkdirSync(slidesDir, { recursive: true });

  for (const f of fs.readdirSync(slidesDir)) {
    if (f.startsWith('slide-') && f.endsWith('.png')) {
      fs.unlinkSync(path.join(slidesDir, f));
    }
  }

  for (let i = 0; i < imagePaths.length; i++) {
    const dest = path.join(slidesDir, `slide-${String(i).padStart(2, '0')}.png`);
    await sharp(imagePaths[i]).png().toFile(dest);
  }

  return imagePaths.length;
}

/**
 * Convert a folder of images to a narrated video.
 */
async function imagesToVideo(imagesDir, opts = {}) {
  const startTime = Date.now();
  const absDir = path.resolve(imagesDir);
  const projectName = opts.name || path.basename(absDir).replace(/[<>:"/\\|?*]/g, '_');

  const projectDir = opts.outputDir || path.join(
    opts.parentDir || path.dirname(absDir),
    projectName
  );

  console.log(chalk.bold('\n=========================================='));
  console.log(chalk.bold(`  Images → Video: ${projectName}`));
  console.log(chalk.bold('==========================================\n'));

  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'output'), { recursive: true });

  const imagePaths = listImageFiles(absDir);
  if (imagePaths.length === 0) {
    throw new Error(`No image files found in: ${absDir}`);
  }

  console.log(chalk.blue(`  Found ${imagePaths.length} images`));

  // Step 1: Normalize slides
  console.log(chalk.bold('\nStep 1 — Preparing slide images...'));
  const slidesDir = path.join(projectDir, 'output', 'slides');
  await normalizeSlidesAsync(imagePaths, slidesDir);

  const normalizedPaths = fs.readdirSync(slidesDir)
    .filter(f => f.endsWith('.png'))
    .sort(naturalCompare)
    .map(f => path.join(slidesDir, f));

  // Step 2: Generate narration via vision API
  console.log(chalk.bold('\nStep 2 — Generating narration (vision AI)...'));
  const narrationPath = path.join(projectDir, 'narration.txt');

  if (fs.existsSync(narrationPath) && !opts.force) {
    console.log(chalk.dim('  narration.txt exists — skipping (use --force to regenerate)'));
  } else {
    await generateNarrationFromImagesFile(normalizedPaths, narrationPath, {
      apiKey: opts.apiKey,
      provider: opts.provider,
      model: opts.model,
      fileName: projectName,
      style: opts.style,
    });
  }

  // Step 3: Write demo.yaml
  const configPath = path.join(projectDir, 'demo.yaml');
  if (!fs.existsSync(configPath) || opts.force) {
    const yaml = require('js-yaml');
    const config = {
      name: projectName,
      resolution: opts.resolution || '1920x1080',
      voice: opts.voice || 'zh-CN-YunxiNeural',
      rate: opts.rate || '-5%',
      pitch: opts.pitch || '+0Hz',
      transition: opts.transition || 'fade',
      transition_duration: opts.transitionDuration || 0.4,
      tail_silence: 3.0,
      crf: opts.crf || 20,
      slides_source: 'directory',
      slides_dir: 'slides',
      narration: 'narration.txt',
      callouts: 'callouts.json',
      background_music: opts.music || 'calm',
      music_volume: opts.musicVolume || 0.10,
    };
    fs.writeFileSync(configPath, yaml.dump(config, { lineWidth: 120, quotingType: '"' }));
  }

  // Step 4: Build video
  console.log(chalk.bold('\nStep 3 — Building video...'));
  const { build } = require('./build');
  await build(projectDir, {
    config: 'demo.yaml',
    skipImport: true,
    skipQa: true,
    embedded: true,
  });

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(chalk.bold('\n=========================================='));
  console.log(chalk.green(`  Done: ${projectName} (${elapsed}s)`));
  console.log(chalk.dim(`  Output: ${projectDir}/output/${projectName}.mp4`));
  console.log(chalk.bold('==========================================\n'));

  return projectDir;
}

module.exports = { imagesToVideo, listImageFiles, normalizeSlides, normalizeSlidesAsync };
