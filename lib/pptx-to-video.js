/**
 * PPTX-to-video orchestrator — full pipeline for converting a .pptx file
 * into a narrated video.
 *
 * Flow:
 *   1. Read PPTX content (python-pptx)
 *   2. Generate narration (AI API)
 *   3. Export slides as PNGs (LibreOffice + PyMuPDF)
 *   4. Build video (s2v pipeline)
 */

const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { readPptxContent } = require('./pptx-content');
const { generateNarrationFile } = require('./narrate-ai');
const { resolveAll } = require('./deps');

const PDF_TO_PNG_SCRIPT = path.join(__dirname, '..', 'scripts', 'pdf_to_png.py');
const PPT_EXPORT_PS1 = path.join(__dirname, '..', 'scripts', 'ppt_export_png.ps1');

// Each job gets a private export directory and LibreOffice profile. This lets
// parallel workers run without conflicting with an open desktop presentation.
function exportSlidesAsPng(pptxPath, outputDir) {
  if (!fs.existsSync(pptxPath)) throw new Error('PowerPoint file not found: ' + pptxPath);
  const slidesDir = path.join(outputDir, 'slides');
  fs.mkdirSync(slidesDir, { recursive: true });
  const temp = fs.mkdtempSync(path.join(outputDir, '_pptx-export-'));
  const { soffice, python } = resolveAll();
  const opts = { stdio: 'pipe', windowsHide: true, timeout: 300000, maxBuffer: 10 * 1024 * 1024 };
  try {
    if (soffice) {
      const profile = pathToFileURL(path.join(temp, 'lo-profile')).href;
      execFileSync(soffice, [
        '-env:UserInstallation=' + profile, '--headless', '--convert-to', 'pdf',
        '--outdir', path.resolve(temp), path.resolve(pptxPath),
      ], opts);
      const pdf = fs.readdirSync(temp).find(f => /\.pdf$/i.test(f));
      if (!pdf) throw new Error('LibreOffice failed to export PDF from PPTX.');
      execFileSync(python || (process.platform === 'win32' ? 'python' : 'python3'),
        [PDF_TO_PNG_SCRIPT, path.join(temp, pdf), temp, '200'], opts);
    } else if (process.platform === 'win32') {
      console.log(chalk.blue('  LibreOffice 不可用，改用本机 PowerPoint 导出…'));
      try {
        execFileSync('powershell.exe', [
          '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PPT_EXPORT_PS1,
          '-PptxPath', path.resolve(pptxPath), '-OutDir', path.resolve(temp),
        ], opts);
      } catch (err) {
        throw new Error('PowerPoint 导出失败，请确认已安装 PowerPoint 或 LibreOffice。' + err.message);
      }
    } else {
      throw new Error('LibreOffice (soffice) not found. Install LibreOffice or set SOFFICE_PATH.');
    }

    // PowerPoint uses localized names (Slide1.PNG / 幻灯片1.PNG).
    const pages = fs.readdirSync(temp).filter(f => /\.png$/i.test(f))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (!pages.length) throw new Error('No PNG slides were exported from the presentation.');
    pages.forEach((file, i) => {
      const name = 'slide-' + String(i).padStart(2, '0') + '.png';
      fs.renameSync(path.join(temp, file), path.join(slidesDir, name));
    });
    console.log(chalk.green('  ' + pages.length + ' slides exported'));
    return pages.length;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
    // A few Windows Node builds silently leave deep LibreOffice profile
    // folders behind on synchronous removal. Retry using the async walker.
    if (fs.existsSync(temp)) {
      fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 2 })
        .catch(err => console.warn('Temporary export directory could not be removed:', err.message));
    }
  }
}

/**
 * Convert a single PPTX file to a narrated video.
 */
async function pptxToVideo(pptxPath, opts = {}) {
  const startTime = Date.now();
  const fileName = path.basename(pptxPath, '.pptx');

  // Create project directory
  const projectDir = opts.outputDir || path.join(
    opts.parentDir || path.dirname(pptxPath),
    fileName.replace(/[<>:"/\\|?*]/g, '_')
  );

  console.log(chalk.bold('\n=========================================='));
  console.log(chalk.bold(`  PPTX -> Video: ${fileName}`));
  console.log(chalk.bold('==========================================\n'));

  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'output'), { recursive: true });

  // Step 1: Read PPTX content
  console.log(chalk.bold('Step 1 — Reading PPTX content...'));
  const slides = readPptxContent(pptxPath);

  fs.writeFileSync(
    path.join(projectDir, 'slides-content.json'),
    JSON.stringify(slides, null, 2),
    'utf-8'
  );

  // Step 2: Generate narration
  console.log(chalk.bold('\nStep 2 — Generating narration...'));
  const narrationPath = path.join(projectDir, 'narration.txt');

  if (fs.existsSync(narrationPath) && !opts.force) {
    console.log(chalk.dim('  narration.txt exists — skipping (use --force to regenerate)'));
  } else {
    await generateNarrationFile(slides, narrationPath, {
      apiKey: opts.apiKey,
      provider: opts.provider,
      model: opts.model,
      fileName,
      style: opts.style,
    });
  }

  // Step 3: Export slides as PNG (into output/slides/ where build expects them)
  console.log(chalk.bold('\nStep 3 — Exporting slides as PNG...'));
  const slidesDir = path.join(projectDir, 'output', 'slides');
  if (fs.existsSync(slidesDir) && fs.readdirSync(slidesDir).some(f => f.endsWith('.png')) && !opts.force) {
    console.log(chalk.dim('  slides/ has PNGs — skipping (use --force to re-export)'));
  } else {
    exportSlidesAsPng(pptxPath, path.join(projectDir, 'output'));
  }

  // Step 4: Write demo.yaml
  const configPath = path.join(projectDir, 'demo.yaml');
  if (!fs.existsSync(configPath) || opts.force) {
    const yaml = require('js-yaml');
    const config = {
      name: fileName,
      resolution: opts.resolution || '1920x1080',
      voice: opts.voice || 'zh-CN-YunxiNeural',
      rate: opts.rate || '-5%',
      pitch: opts.pitch || '+0Hz',
      transition: opts.transition || 'fade',
      transition_duration: opts.transitionDuration || 0.4,
      tail_silence: 3.0,
      crf: opts.crf ?? 20,
      slides_source: 'directory',
      slides_dir: 'slides',
      narration: 'narration.txt',
      callouts: 'callouts.json',
      background_music: opts.music || 'calm',
      music_volume: opts.musicVolume ?? 0.10,
    };
    fs.writeFileSync(configPath, yaml.dump(config, { lineWidth: 120, quotingType: '"' }));
  }

  // Step 5: Build video
  console.log(chalk.bold('\nStep 4 — Building video...'));
  const { build } = require('./build');
  await build(projectDir, {
    config: 'demo.yaml',
    skipImport: true,
    skipQa: true,
    embedded: true,
  });

  // Done
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(chalk.bold('\n=========================================='));
  console.log(chalk.green(`  Done: ${fileName} (${elapsed}s)`));
  console.log(chalk.dim(`  Output: ${projectDir}/output/${fileName}.mp4`));
  console.log(chalk.bold('==========================================\n'));

  return projectDir;
}

/**
 * Batch process all PPTX files in a directory.
 */
async function batchPptxToVideo(dir, opts = {}) {
  const { listPptxFiles } = require('./pptx-content');
  const files = listPptxFiles(dir);

  if (files.length === 0) {
    console.log(chalk.yellow('  No PPTX files found in directory'));
    return;
  }

  console.log(chalk.bold(`\n  Found ${files.length} PPTX files\n`));

  const results = [];
  for (let i = 0; i < files.length; i++) {
    console.log(chalk.bold(`\n[${i + 1}/${files.length}] Processing: ${path.basename(files[i])}`));
    try {
      const projectDir = await pptxToVideo(files[i], {
        ...opts,
        outputDir: undefined,
        parentDir: opts.outputDir || path.join(dir, '_videos'),
      });
      results.push({ file: files[i], status: 'ok', projectDir });
    } catch (err) {
      console.log(chalk.red(`  Failed: ${err.message}`));
      results.push({ file: files[i], status: 'error', error: err.message });
    }
  }

  const ok = results.filter(r => r.status === 'ok').length;
  const fail = results.filter(r => r.status === 'error').length;
  console.log(chalk.bold(`\n  Batch complete: ${ok} succeeded, ${fail} failed of ${files.length}\n`));

  return results;
}

module.exports = { pptxToVideo, batchPptxToVideo, exportSlidesAsPng };
