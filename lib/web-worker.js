/**
 * Worker thread bootstrap for web project tasks.
 *
 * PPTX → PNG（execSync 调用 LibreOffice / python）和视频合成（ffmpeg）都是
 * 同步阻塞的重活，放到 worker 线程执行，保证主线程的 HTTP 服务（轮询等
 * 接口）不被卡死。Worker 只通过 postMessage 汇报进度与结果，job.json 由
 * 主线程统一写入，避免双方竞争。
 *
 * Modes (workerData.mode):
 *   prepare — 上传后出图：PPT/图片 → output/slides/slide-XX.png，并返回逐页文字
 *   render  — 讲稿与配置已就绪 → 跑 s2v 管线合成 MP4
 */

const { workerData, parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const { init } = require('./deps');

init();

function emit(payload) {
  if (parentPort) parentPort.postMessage(payload);
}

/**
 * 出图：无论 PPT 还是图片，最终都产出 output/slides/slide-XX.png，
 * 并把逐页文字写入 slides-content.json。
 */
async function prepare(data) {
  const { jobDir, inputType, pptxPath, imagesDir } = data;
  const outputDir = path.join(jobDir, 'output');
  fs.mkdirSync(outputDir, { recursive: true });

  let slideTexts = [];
  let slideCount = 0;

  if (inputType === 'ppt') {
    emit({ type: 'progress', progress: 15, message: '读取 PPT 文字内容…' });

    const { readPptxContent } = require('./pptx-content');
    const slides = readPptxContent(pptxPath);
    fs.writeFileSync(
      path.join(jobDir, 'slides-content.json'),
      JSON.stringify(slides, null, 2),
      'utf-8'
    );
    slideTexts = slides.map(s => (s.joined || (s.texts || []).join('\n') || '').trim());

    emit({ type: 'progress', progress: 40, message: '正在把 PPT 转换为图片（页数多时约需 1–2 分钟）…' });
    const { exportSlidesAsPng } = require('./pptx-to-video');
    slideCount = exportSlidesAsPng(pptxPath, outputDir);
  } else {
    emit({ type: 'progress', progress: 40, message: '正在标准化图片…' });
    const { listImageFiles, normalizeSlidesAsync } = require('./images-to-video');
    const imagePaths = listImageFiles(imagesDir);
    if (imagePaths.length === 0) throw new Error('未找到图片文件');
    const slidesDir = path.join(outputDir, 'slides');
    await normalizeSlidesAsync(imagePaths, slidesDir);
    slideCount = fs.readdirSync(slidesDir).filter(f => f.endsWith('.png')).length;
    // 图片模式没有文字层，slides-content.json 留空数组
    fs.writeFileSync(
      path.join(jobDir, 'slides-content.json'),
      JSON.stringify([], null, 2),
      'utf-8'
    );
  }

  // 以实际导出的图片数为准对齐文字数组
  slideTexts = Array.from({ length: slideCount }, (_, i) => slideTexts[i] || '');

  emit({ type: 'progress', progress: 95, message: '幻灯片图片导出完成' });
  return { slideCount, slideTexts };
}

/**
 * 合成：narration.txt 与 demo.yaml 已由主线程写好，直接跑管线。
 */
async function render(data) {
  const { jobDir, projectName } = data;

  emit({ type: 'progress', progress: 20, message: '开始合成（配音 → 转场 → 渲染）…' });
  const { build } = require('./build');
  await build(jobDir, {
    config: 'demo.yaml',
    skipImport: true,
    skipQa: true,
    embedded: true,
  });

  emit({ type: 'progress', progress: 92, message: '整理输出文件…' });
  const { findOutputVideo } = require('./converter');
  const videoPath = findOutputVideo(jobDir, projectName);
  if (!videoPath) throw new Error('视频生成失败：未找到 MP4 输出文件');

  return { videoPath, videoName: path.basename(videoPath) };
}

Promise.resolve()
  .then(() => (workerData.mode === 'render' ? render(workerData) : prepare(workerData)))
  .then(result => emit({ type: 'done', result }))
  .catch(err => emit({ type: 'error', error: err.message || String(err) }));
