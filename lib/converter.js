/**
 * Unified conversion backend — used by CLI orchestrators and the web API.
 * Returns paths instead of calling process.exit on failure.
 */

const fs = require('fs');
const path = require('path');

const STEPS = {
  prepare: { progress: 10, message: '准备文件…' },
  read: { progress: 20, message: '读取幻灯片内容…' },
  narrate: { progress: 35, message: 'AI 生成讲稿…' },
  export: { progress: 50, message: '导出幻灯片图片…' },
  tts: { progress: 65, message: '生成配音…' },
  render: { progress: 85, message: '合成视频…' },
  finalize: { progress: 95, message: '整理输出文件…' },
};

function tick(onProgress, step, extra = {}) {
  if (typeof onProgress === 'function') {
    const info = STEPS[step] || { progress: 0, message: '' };
    onProgress({ step, progress: info.progress, message: extra.message || info.message, ...extra });
  }
}

function findOutputVideo(projectDir, preferredName) {
  const outputDir = path.join(projectDir, 'output');
  if (!fs.existsSync(outputDir)) return null;

  const mp4s = fs.readdirSync(outputDir).filter(f => f.endsWith('.mp4'));
  if (mp4s.length === 0) return null;

  if (preferredName) {
    const match = mp4s.find(f => f === `${preferredName}.mp4`);
    if (match) return path.join(outputDir, match);
  }

  return path.join(outputDir, mp4s[0]);
}

/**
 * Copy finished video to exports folder for stable download / archival.
 */
function exportVideo(videoPath, jobId, videoName) {
  // 懒加载避免 web-jobs ↔ converter 循环依赖
  const { getWorkspaceRoot } = require('./web-jobs');
  const exportsDir = path.join(getWorkspaceRoot(), 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });

  const safeName = (videoName || 'video.mp4').replace(/[<>:"/\\|?*]/g, '_');
  const dest = path.join(exportsDir, `${jobId}-${safeName}`);
  fs.copyFileSync(videoPath, dest);

  const stat = fs.statSync(dest);
  return { exportPath: dest, sizeBytes: stat.size, sizeMB: (stat.size / (1024 * 1024)).toFixed(2) };
}

/**
 * Convert PPTX → narrated MP4.
 */
async function convertPptx(pptxPath, opts = {}) {
  const { onProgress } = opts;
  const fileName = opts.projectName || path.basename(pptxPath, '.pptx');
  const projectDir = opts.outputDir || path.join(path.dirname(pptxPath), fileName.replace(/[<>:"/\\|?*]/g, '_'));

  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'output'), { recursive: true });

  tick(onProgress, 'prepare');

  const { readPptxContent } = require('./pptx-content');
  const { generateNarrationFile } = require('./narrate-ai');
  const { exportSlidesAsPng } = require('./pptx-to-video');

  tick(onProgress, 'read');
  const slides = readPptxContent(pptxPath);
  fs.writeFileSync(
    path.join(projectDir, 'slides-content.json'),
    JSON.stringify(slides, null, 2),
    'utf-8'
  );

  tick(onProgress, 'narrate');
  const narrationPath = path.join(projectDir, 'narration.txt');
  await generateNarrationFile(slides, narrationPath, {
    apiKey: opts.apiKey,
    provider: opts.provider,
    model: opts.model,
    fileName,
    style: opts.style,
  });

  tick(onProgress, 'export');
  exportSlidesAsPng(pptxPath, path.join(projectDir, 'output'));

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
    crf: opts.crf || 20,
    slides_source: 'directory',
    slides_dir: 'slides',
    narration: 'narration.txt',
    callouts: 'callouts.json',
    background_music: opts.music || 'calm',
    music_volume: opts.musicVolume ?? 0.10,
  };
  fs.writeFileSync(
    path.join(projectDir, 'demo.yaml'),
    yaml.dump(config, { lineWidth: 120, quotingType: '"' })
  );

  tick(onProgress, 'render');
  const { build } = require('./build');
  await build(projectDir, {
    config: 'demo.yaml',
    skipImport: true,
    skipQa: true,
    embedded: true,
  });

  tick(onProgress, 'finalize');
  const videoPath = findOutputVideo(projectDir, fileName);
  if (!videoPath) {
    throw new Error('视频生成失败：未找到 MP4 输出文件');
  }

  return {
    projectDir,
    videoPath,
    videoName: path.basename(videoPath),
    fileName,
  };
}

/**
 * Convert image folder → narrated MP4.
 */
async function convertImages(imagesDir, opts = {}) {
  const { onProgress } = opts;
  const { listImageFiles, normalizeSlidesAsync } = require('./images-to-video');
  const { generateNarrationFromImagesFile } = require('./narrate-ai');

  const projectName = opts.projectName || path.basename(imagesDir).replace(/[<>:"/\\|?*]/g, '_');
  const projectDir = opts.outputDir || path.join(path.dirname(imagesDir), projectName);

  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'output'), { recursive: true });

  tick(onProgress, 'prepare');

  const imagePaths = listImageFiles(imagesDir);
  if (imagePaths.length === 0) {
    throw new Error('未找到图片文件');
  }

  const slidesDir = path.join(projectDir, 'output', 'slides');
  tick(onProgress, 'export');
  await normalizeSlidesAsync(imagePaths, slidesDir);

  const normalizedPaths = fs.readdirSync(slidesDir)
    .filter(f => f.endsWith('.png'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map(f => path.join(slidesDir, f));

  tick(onProgress, 'narrate');
  const narrationPath = path.join(projectDir, 'narration.txt');
  await generateNarrationFromImagesFile(normalizedPaths, narrationPath, {
    apiKey: opts.apiKey,
    provider: opts.provider,
    model: opts.model,
    fileName: projectName,
    style: opts.style,
  });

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
    music_volume: opts.musicVolume ?? 0.10,
  };
  fs.writeFileSync(
    path.join(projectDir, 'demo.yaml'),
    yaml.dump(config, { lineWidth: 120, quotingType: '"' })
  );

  tick(onProgress, 'render');
  const { build } = require('./build');
  await build(projectDir, {
    config: 'demo.yaml',
    skipImport: true,
    skipQa: true,
    embedded: true,
  });

  tick(onProgress, 'finalize');
  const videoPath = findOutputVideo(projectDir, projectName);
  if (!videoPath) {
    throw new Error('视频生成失败：未找到 MP4 输出文件');
  }

  return {
    projectDir,
    videoPath,
    videoName: path.basename(videoPath),
    fileName: projectName,
  };
}

module.exports = { convertPptx, convertImages, exportVideo, findOutputVideo, STEPS };
