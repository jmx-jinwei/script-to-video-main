/**
 * Interactive project API — the "editing desk" between upload and render.
 *
 * Flow:
 *   POST   /api/projects                     上传 PPT/图片 → worker 出图 → status: uploaded
 *   GET    /api/projects                     项目列表（复用 job 存储）
 *   GET    /api/projects/:id                 项目详情（幻灯片列表 + 逐页草稿）
 *   GET    /api/projects/:id/slides/:n       幻灯片图片（?thumb=1 缩略图）
 *   PUT    /api/projects/:id/scripts         保存逐页讲解词与合成选项（草稿）
 *   POST   /api/projects/:id/generate        AI 生成讲解词（全部页或单页）
 *   POST   /api/projects/:id/preview-audio   单页 TTS 试听（带缓存）
 *   POST   /api/projects/:id/render          写入 narration.txt/demo.yaml → 合成视频
 *
 * 项目状态机：preparing → uploaded → running → done / error
 * （uploaded 之后用户可反复编辑、反复合成。）
 */

const { Worker } = require('worker_threads');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const { createJob, getJob, updateJob, jobToJson, getWorkspaceRoot, listRecentJobs } = require('./web-jobs');
const { exportVideo } = require('./converter');
const { PROVIDERS } = require('./narrate-ai');
const { assertDeps, edgeTtsSpawn } = require('./deps');
const settings = require('./web-settings');

const WORKER_PATH = path.join(__dirname, 'web-worker.js');
const GENERATE_STYLES = ['brief', 'standard', 'detailed', 'douyin'];

// 防止 worker 被 GC 提前回收，并在退出时清理
const activeWorkers = new Set();
// AI 生成进行中的项目（一个项目同时只跑一个生成任务）
const generating = new Set();

// 全局渲染串行队列：ffmpeg 合成很吃 CPU，多项目同时渲染只会互相拖慢
const renderQueue = [];
let renderActive = false;

function enqueueRender(task) {
  renderQueue.push(task);
  pumpRenderQueue();
}

function pumpRenderQueue() {
  if (renderActive || renderQueue.length === 0) return;
  renderActive = true;
  const task = renderQueue.shift();
  task(() => {
    renderActive = false;
    pumpRenderQueue();
  });
}

function defaultOptions() {
  const { PRESETS } = require('./subtitles');
  return {
    voice: 'zh-CN-YunxiNeural',
    rate: '-5%',
    transition: 'fade',
    transitionDuration: 0.4,
    resolution: '1920x1080',
    music: 'calm',
    musicVolume: 0.10,
    style: 'standard',
    kenburns: true,
    subtitles: {
      enabled: false,
      preset: 'classic',
      style: { ...PRESETS.classic.style },
      position: { x: 0.5, y: 0.88 },
      width: 0.8,
    },
  };
}

function sanitizeName(name) {
  return (name || 'video').replace(/[<>:"/\\|?*]/g, '_').trim() || 'video';
}

function slidesDirOf(job) {
  return path.join(job.dir, 'output', 'slides');
}

function countSlides(job) {
  const dir = slidesDirOf(job);
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter(f => /^slide-\d+\.png$/i.test(f)).length;
}

/**
 * 读取 slides-content.json（PPT 模式下由 worker 写入的逐页文字）。
 */
function loadSlideTexts(job) {
  try {
    const contentPath = path.join(job.dir, 'slides-content.json');
    if (!fs.existsSync(contentPath)) return [];
    const slides = JSON.parse(fs.readFileSync(contentPath, 'utf-8'));
    return slides.map(s => (s.joined || (s.texts || []).join('\n') || '').trim());
  } catch {
    return [];
  }
}

/**
 * 对齐脚本数组：长度以幻灯片数为准；页内空行压成单换行（保证一段 = 一页）。
 */
function normalizeScripts(scripts, slideCount) {
  return Array.from({ length: slideCount }, (_, i) =>
    String(scripts[i] ?? '')
      .replace(/\r\n/g, '\n')
      .replace(/\n[ \t]*\n+/g, '\n')
      .trim()
  );
}

function projectPayload(job) {
  const base = jobToJson(job);
  const slideCount = countSlides(job);
  const texts = loadSlideTexts(job);

  base.slideCount = slideCount;
  base.slides = Array.from({ length: slideCount }, (_, i) => ({
    index: i,
    url: `/api/projects/${job.id}/slides/${i}`,
    thumbUrl: `/api/projects/${job.id}/slides/${i}?thumb=1`,
    text: texts[i] || '',
  }));

  const edit = job.edit || {};
  base.scripts = edit.scripts || [];
  base.scriptsZh = edit.scriptsZh || [];
  base.options = edit.options || null;
  return base;
}

/**
 * AI 配图项目：无需上传素材。按页数生成占位图（进入编辑台即可见），
 * 讲解词写好/生成后用 POST /generate-images 逐页把占位图换成 AI 配图。
 */
async function handleCreateAiImages(req, res, fields, mode, helpers) {
  const { sendJson } = helpers;
  if (mode === 'auto') {
    throw new Error('AI 配图项目请选择「上传并进入编辑台」：先填写讲解词 → 生成配图 → 再合成');
  }

  const pageCount = Math.min(20, Math.max(1, parseInt(fields.pageCount, 10) || 5));
  const topic = (fields.topic || fields.projectName || '').trim();
  const projectName = sanitizeName(fields.projectName || topic || 'AI 配图视频');

  const job = createJob({
    inputType: 'ai-images',
    mode: 'edit',
    status: 'preparing',
    progress: 30,
    message: '正在生成占位页…',
  });
  updateJob(job.id, { projectName, pageCount });

  try {
    await writePlaceholderSlides(job, pageCount);
    writeTopicSlideTexts(job.dir, pageCount, topic);
  } catch (err) {
    updateJob(job.id, { status: 'error', error: err.message, message: '创建项目失败', finishedAt: Date.now() });
    throw err;
  }

  sendJson(res, 202, jobToJson(job));
  updateJob(job.id, {
    status: 'uploaded',
    progress: 100,
    message: '占位页已就绪：填写或 AI 生成讲解词，然后点「AI 配图」',
    edit: {
      scripts: Array.from({ length: pageCount }, () => ''),
      options: defaultOptions(),
      savedAt: Date.now(),
    },
  });
}

const PLACEHOLDER_BG = [
  ['#1f2a44', '#3a4f7d'], ['#3d2b1f', '#6b4a33'], ['#1f3d2b', '#336b4a'],
  ['#3d1f38', '#6b3360'], ['#2b2b3d', '#4a4a6b'],
];

async function writePlaceholderSlides(job, count) {
  const sharp = require('sharp');
  const dir = slidesDirOf(job);
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < count; i++) {
    const [c1, c2] = PLACEHOLDER_BG[i % PLACEHOLDER_BG.length];
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/>` +
      `</linearGradient></defs>` +
      `<rect width="1920" height="1080" fill="url(#g)"/>` +
      `<text x="960" y="560" font-size="180" fill="#ffffff" opacity="0.92" text-anchor="middle" font-family="sans-serif">${i + 1}</text>` +
      `<text x="960" y="680" font-size="44" fill="#ffffff" opacity="0.65" text-anchor="middle" font-family="sans-serif">AI 配图占位 · 填写讲解词后生成画面</text>` +
      `</svg>`
    );
    await sharp(svg).png().toFile(path.join(dir, `slide-${String(i).padStart(2, '0')}.png`));
  }
}

/** slides-content.json：让文本 LLM（非看图）能按主题+页序生成各页讲解词。 */
function writeTopicSlideTexts(jobDir, count, topic) {
  const theme = topic || '自定义主题';
  const slides = Array.from({ length: count }, (_, i) => {
    const t = `视频主题：${theme}。本页是第 ${i + 1} 页（共 ${count} 页）的配图讲解位，` +
      `目前还没有具体画面。请直接为这一页写一段口语化讲解词：紧扣主题、各页内容递进不重复，` +
      `整体按「开场引入 → 展开论述 → 举例说明 → 总结收尾」的节奏分配。`;
    return { slide: i + 1, texts: [t], joined: t };
  });
  fs.writeFileSync(path.join(jobDir, 'slides-content.json'), JSON.stringify(slides, null, 2), 'utf-8');
}

/**
 * 启动 worker 线程。onDone 保证只回调一次。
 */
function startWorker(job, workerData, onDone) {
  let settled = false;
  const finish = (err, result) => {
    if (settled) return;
    settled = true;
    onDone(err, result);
  };

  let worker;
  try {
    worker = new Worker(WORKER_PATH, { workerData });
  } catch (err) {
    finish(err);
    return;
  }

  activeWorkers.add(worker);
  worker.on('message', msg => {
    if (msg.type === 'progress') {
      updateJob(job.id, { progress: msg.progress, message: msg.message });
    } else if (msg.type === 'done') {
      finish(null, msg.result);
    } else if (msg.type === 'error') {
      finish(new Error(msg.error));
    }
  });
  worker.on('error', err => finish(err));
  worker.on('exit', code => {
    activeWorkers.delete(worker);
    if (!settled) finish(new Error(`后台任务异常退出（code ${code}）`));
  });
}

// ── AI 提供商解析（内置 + 用户自定义模型） ──────────────────────────────────

/**
 * 把 providerId 解析为生成函数可用的选项。
 * - 内置 id（xiaomi/deepseek/openai/claude）：apiKey 取界面传入或 .env
 * - 自定义模型 id（settings 中的 custom-*）：baseUrl/model/key 全部来自设置
 * 抛错时消息面向最终用户。
 */
function resolveProviderForGen(providerId, uiApiKey) {
  const custom = settings.getCustomProvider(providerId);
  if (custom) {
    const apiKey = (uiApiKey && String(uiApiKey).trim()) || custom.apiKey;
    if (!apiKey) throw new Error(`自定义模型「${custom.label}」还没有配置 API Key，请在右上角「设置」中补充`);
    return {
      providerObj: {
        name: custom.label,
        baseUrl: custom.baseUrl,
        defaultModel: custom.model,
        visionModel: custom.model,
        supportsVision: !!custom.supportsVision,
        envKey: null,
      },
      apiKey,
    };
  }

  const builtin = Object.hasOwn(PROVIDERS, providerId) && PROVIDERS[providerId];
  if (!builtin) throw new Error(`未知的模型: ${providerId}，请在右上角「设置」中添加自定义模型`);

  // Key 优先级：界面传入 → 设置里保存的覆盖值 → .env
  const apiKey = (uiApiKey && String(uiApiKey).trim())
    || settings.getBuiltinKeys()[providerId]
    || process.env[builtin.envKey];
  if (!apiKey) throw new Error(`模型「${builtin.name}」还没有配置 API Key，请在右上角「设置」中填写`);

  return { provider: providerId, apiKey };
}

/**
 * /api/options 用的模型列表 = 内置 + 自定义。
 */
function providerOptions() {
  const builtinKeys = settings.getBuiltinKeys();
  const builtin = [
    providerEntry('xiaomi', '小米 MiMo（PPT 文字，推荐）', false, builtinKeys),
    providerEntry('deepseek', 'DeepSeek（PPT 文字）', false, builtinKeys),
    providerEntry('openai', 'OpenAI GPT-4o（支持图片）', true, builtinKeys),
    providerEntry('claude', 'Claude（支持图片）', true, builtinKeys),
  ];
  const custom = settings.listCustomProviders().map(p => ({
    id: p.id,
    label: `${p.label}（自定义${p.supportsVision ? ' · 支持图片' : ''}）`,
    vision: !!p.supportsVision,
    envConfigured: !!p.apiKey,
    custom: true,
  }));
  return builtin.concat(custom);
}

function providerEntry(id, label, vision, builtinKeys = {}) {
  const configured = !!(builtinKeys[id] || process.env[PROVIDERS[id].envKey]);
  return {
    id,
    label,
    vision,
    envKey: PROVIDERS[id].envKey,
    envConfigured: configured,
    keySource: builtinKeys[id] ? '设置' : (process.env[PROVIDERS[id].envKey] ? '.env' : null),
  };
}

// ── POST /api/projects ─ 上传素材，创建项目并出图 ────────────────────────────

async function handleCreate(req, res, helpers) {
  const { sendJson, parseMultipart } = helpers;

  const { fields, uploads } = await parseMultipart(req);
  const inputType = fields.inputType === 'images' ? 'images'
    : fields.inputType === 'ai-images' ? 'ai-images' : 'ppt';
  const mode = fields.mode === 'auto' ? 'auto' : 'edit';

  if (inputType === 'ai-images') {
    return handleCreateAiImages(req, res, fields, mode, helpers);
  }

  // Manual image editing only needs sharp; TTS and FFmpeg are checked by the
  // selected renderer. Auto mode will immediately use the default Edge voice.
  if (inputType === 'ppt') assertDeps(['python']);

  // 一键生成模式：提交时就解析模型与 Key，配置不对直接 400，不浪费上传
  let autoGen = null;
  if (mode === 'auto') {
    assertDeps(['ffmpeg', 'edgeTts']);
    autoGen = {
      ...resolveProviderForGen(fields.provider || 'xiaomi', fields.apiKey),
      style: GENERATE_STYLES.includes(fields.style) ? fields.style : 'standard',
    };
    if (inputType === 'images') {
      const p = autoGen.providerObj || PROVIDERS[autoGen.provider];
      if (p && !p.supportsVision) {
        throw new Error(`图片项目需要支持看图的模型：${p.name} 不支持。请改用 OpenAI / Claude，或在「设置」中添加勾选「支持看图」的自定义模型`);
      }
    }
  }

  // PPT 出图优先 LibreOffice，Windows 下缺 soffice 会自动改用本机 PowerPoint，
  // 因此这里不做 soffice 硬检查，转换失败的原因由 worker 带回。

  const job = createJob({
    inputType,
    mode,
    status: 'preparing',
    progress: 5,
    message: '上传完成，正在转换幻灯片图片…',
  });

  // 注意：workerData 必须声明在 try 外 —— startWorker 在 try 之后调用
  let workerData = { mode: 'prepare', jobDir: job.dir, inputType };

  try {

    if (inputType === 'ppt') {
      const ppt = uploads.find(u => u.filename && /\.pptx$/i.test(u.filename));
      if (!ppt) throw new Error('请上传 .pptx 文件');

      const projectName = sanitizeName(
        fields.projectName || path.basename(ppt.filename, path.extname(ppt.filename))
      );
      const pptxPath = path.join(job.dir, `${projectName}.pptx`);
      fs.writeFileSync(pptxPath, ppt.buffer);
      updateJob(job.id, { projectName });
      workerData.pptxPath = pptxPath;
    } else {
      const imageUploads = uploads.filter(u => u.filename && /\.(png|jpe?g|webp|gif|bmp)$/i.test(u.filename));
      if (imageUploads.length !== uploads.length) throw new Error('请上传支持的图片格式');
      if (imageUploads.length === 0) throw new Error('请至少上传一张图片');

      const imagesDir = path.join(job.dir, 'upload-images');
      fs.mkdirSync(imagesDir, { recursive: true });
      // The UI has already sorted each batch and allows manual reordering.
      imageUploads.forEach((img, i) => {
        const ext = path.extname(img.filename);
        fs.writeFileSync(path.join(imagesDir, `src-${String(i).padStart(3, '0')}${ext.toLowerCase()}`), img.buffer);
      });
      const projectName = sanitizeName(fields.projectName || 'slides-video');
      updateJob(job.id, { projectName });
      workerData.imagesDir = imagesDir;
    }

    sendJson(res, 202, jobToJson(job));
  } catch (err) {
    updateJob(job.id, { status: 'error', error: err.message, message: '创建项目失败', finishedAt: Date.now() });
    throw err;
  }

  // 出图放到 worker 线程：LibreOffice/python 的 execSync 不会卡住主线程
  startWorker(job, workerData, (err, result) => {
    if (err) {
      updateJob(job.id, {
        status: 'error',
        progress: 0,
        message: '幻灯片转换失败',
        error: err.message,
        finishedAt: Date.now(),
      });
      return;
    }

    if (mode === 'auto') {
      // 一键模式：出图完成 → AI 生成全部讲解词 → 自动排队合成
      updateJob(job.id, {
        status: 'generating',
        progress: 100,
        message: '幻灯片就绪，AI 正在生成全部讲解词…',
        edit: {
          scripts: Array.from({ length: result.slideCount }, () => ''),
          options: defaultOptions(),
          savedAt: Date.now(),
        },
      });
      runAutoPipeline(getJob(job.id), result, autoGen).catch(err => {
        updateJob(job.id, {
          status: 'error',
          message: '一键生成失败，可进入编辑台手动填写讲解词后重新合成',
          error: err.message,
          finishedAt: Date.now(),
        });
      });
      return;
    }

    updateJob(job.id, {
      status: 'uploaded',
      progress: 100,
      message: '幻灯片图片就绪，开始编辑讲解词',
      edit: {
        // PPT 模式用提取到的原文预填草稿（可改可清空），图片模式留空
        scripts: result.slideTexts,
        options: defaultOptions(),
        savedAt: Date.now(),
      },
    });
  });
}

/**
 * 一键模式收尾：AI 生成全部讲稿 → 写渲染输入 → 排队合成。
 * 个别页生成失败时用兜底词占位，保证一键能出片。
 */
async function runAutoPipeline(job, prepareResult, autoGen) {
  const slideCount = prepareResult.slideCount;
  const genOpts = {
    ...autoGen,
    fileName: job.projectName || 'video',
  };

  const edit = { scripts: Array.from({ length: slideCount }, () => ''), options: defaultOptions(), savedAt: Date.now() };
  updateJob(job.id, { edit });

  const paras = await generateAllSlides(job, slideCount, genOpts);
  edit.scripts = paras.map(s => s || '');
  edit.scripts = edit.scripts.map((s, i) => (s.trim() ? s : `这是第 ${i + 1} 页的内容讲解。`));
  updateJob(job.id, { edit });

  writeRenderInputs(job, edit.scripts, { ...defaultOptions(), ...edit.options });
  updateJob(job.id, { status: 'running', progress: 5, message: '讲解词生成完成，开始合成视频…', error: null });
  enqueueRender(done => {
    const current = getJob(job.id);
    if (!current) { done(); return; }
    runRenderWorker(current, done);
  });
}

// ── PUT /api/projects/:id/scripts ─ 保存草稿 ────────────────────────────────

async function handleSaveScripts(req, res, id, helpers) {
  const { sendJson } = helpers;
  const job = getJob(id);
  if (!job) { sendJson(res, 404, { error: '项目不存在' }); return; }
  if (job.status === 'preparing') { sendJson(res, 409, { error: '幻灯片还在转换中，请稍候' }); return; }

  const body = await readJsonBody(req);
  const slideCount = countSlides(job);
  const scripts = normalizeScripts(Array.isArray(body.scripts) ? body.scripts : [], slideCount);
  const options = { ...defaultOptions(), ...(job.edit?.options || {}), ...(body.options || {}) };
  const projectName = body.projectName !== undefined ? sanitizeName(body.projectName) : (job.projectName || 'video');
  const savedAt = Date.now();

  updateJob(id, { edit: { scripts, scriptsZh: job.edit?.scriptsZh || [], options, savedAt }, projectName });
  sendJson(res, 200, {
    ok: true,
    savedAt,
    slideCount,
    filledCount: scripts.filter(s => s).length,
  });
}

// ── POST /api/projects/:id/generate ─ AI 生成讲解词 ─────────────────────────

async function handleGenerate(req, res, id, helpers) {
  const { sendJson } = helpers;
  const job = getJob(id);
  if (!job) { sendJson(res, 404, { error: '项目不存在' }); return; }
  if (job.status === 'preparing') { sendJson(res, 409, { error: '幻灯片还在转换中，请稍候' }); return; }
  if (generating.has(id)) { sendJson(res, 409, { error: '该项目正在生成讲解词，请稍候' }); return; }

  const body = await readJsonBody(req);
  const providerId = body.provider || 'xiaomi';

  let resolved;
  try {
    resolved = resolveProviderForGen(providerId, body.apiKey);
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }

  const slideCount = countSlides(job);
  if (slideCount === 0) { sendJson(res, 400, { error: '幻灯片图片缺失，无法生成' }); return; }

  const genOpts = {
    ...resolved,
    model: body.model || undefined,
    style: GENERATE_STYLES.includes(body.style) ? body.style : 'standard',
    targetSeconds: Number(body.targetSeconds) || 0,
    fileName: job.projectName || 'video',
  };

  generating.add(id);
  try {
    const edit = job.edit || {};
    const scripts = normalizeScripts(edit.scripts || [], slideCount);
    const index = typeof body.index === 'number' ? body.index : null;

    if (index !== null) {
      if (index < 0 || index >= slideCount) {
        sendJson(res, 400, { error: `页码超出范围（共 ${slideCount} 页）` });
        return;
      }
      scripts[index] = await generateOneSlide(job, index, genOpts);
    } else {
      const paras = await generateAllSlides(job, slideCount, genOpts);
      for (let i = 0; i < slideCount; i++) scripts[i] = paras[i] || '';
    }

    updateJob(id, { edit: { scripts, scriptsZh: [], options: edit.options || defaultOptions(), savedAt: Date.now() } });
    sendJson(res, 200, projectPayload(getJob(id)));
  } catch (err) {
    sendJson(res, 502, { error: err.message || 'AI 生成失败' });
  } finally {
    generating.delete(id);
  }
}

async function generateAllSlides(job, slideCount, genOpts) {
  if (job.inputType !== 'images') {   // ppt / ai-images：走文字 LLM 路径
    const slides = loadSlideTextsRaw(job);
    const { generateNarration } = require('./narrate-ai');
    const chalk = require('chalk');

    // 先尝试一次性生成（快）；段落与页数对不上时退回逐页生成（准）
    let paras = [];
    try {
      const narration = await generateNarration(slides, genOpts);
      paras = narration.split(/\n\n+/).map(p => p.replace(/\n+/g, ' ').trim()).filter(Boolean);
    } catch (err) {
      console.log(chalk.yellow(`  一次性生成失败（${err.message}），改为逐页生成…`));
      paras = [];
    }
    if (paras.length !== slideCount) {
      console.log(chalk.yellow(`  段落数(${paras.length})与页数(${slideCount})不符，改为逐页生成…`));
      paras = [];
      for (let i = 0; i < slideCount; i++) {
        try {
          paras.push(await generateOneSlide(job, i, genOpts));
        } catch {
          paras.push('');  // 单页无文字等内容时留空，由用户手填
        }
      }
    }
    return paras;
  }

  assertVisionProvider(genOpts);
  const imagePaths = listSlideImages(job, slideCount);
  const { generateNarrationFromImages } = require('./narrate-ai');
  const narration = await generateNarrationFromImages(imagePaths, genOpts);
  return narration.split(/\n\n+/).map(p => p.replace(/\n+/g, ' ').trim());
}

async function generateOneSlide(job, index, genOpts) {
  if (job.inputType !== 'images') {   // ppt / ai-images：走文字 LLM 路径
    const slides = loadSlideTextsRaw(job);
    const one = slides[index]
      ? [{ slide: 1, texts: slides[index].texts, joined: slides[index].joined }]
      : [];
    const { generateNarration } = require('./narrate-ai');
    if (one.length === 0) {
      throw new Error(`第 ${index + 1} 页没有可用的文字内容，请改用支持图片的 AI（OpenAI/Claude）或手动填写`);
    }
    const text = await generateNarration(one, genOpts);
    return text.split(/\n\n+/).map(p => p.replace(/\n+/g, ' ').trim()).filter(Boolean)[0] || '';
  }

  assertVisionProvider(genOpts);
  const imagePaths = listSlideImages(job, countSlides(job));
  const { generateNarrationFromImages } = require('./narrate-ai');
  const text = await generateNarrationFromImages([imagePaths[index]], genOpts);
  return text.split(/\n\n+/).map(p => p.replace(/\n+/g, ' ').trim()).filter(Boolean)[0] || '';
}

function assertVisionProvider(genOpts) {
  const provider = genOpts.providerObj || PROVIDERS[genOpts.provider];
  if (provider && !provider.supportsVision) {
    throw new Error(`${provider.name} 不支持看图生成。图片项目请使用 OpenAI、Claude 或其他支持图片的自定义模型`);
  }
}

// ── POST /api/projects/:id/generate-images ─ AI 配图 ────────────────────────

const generatingImages = new Set();

/**
 * 按每页讲解词生成/替换幻灯片图片。body:
 *   index          只配这一页（0-based）；缺省 = 所有已填写讲解词的页
 *   imageProvider  siliconflow | pollinations（缺省自动：有 SILICONFLOW_API_KEY
 *                  用 siliconflow，否则 pollinations）
 *   style          风格前缀（缺省用 generate-images.DEFAULT_STYLE）
 *   provider/apiKey  提示词改写用的文本 LLM（与讲解词生成同一套选择）
 *   useAiPrompts   false 时直接拿讲解词原文当提示词
 */
async function handleGenerateImages(req, res, id, helpers) {
  const { sendJson } = helpers;
  const job = getJob(id);
  if (!job) { sendJson(res, 404, { error: '项目不存在' }); return; }
  if (job.status === 'preparing') { sendJson(res, 409, { error: '幻灯片还在转换中，请稍候' }); return; }
  if (generatingImages.has(id)) { sendJson(res, 409, { error: '该项目正在生成配图，请稍候' }); return; }

  const body = await readJsonBody(req);
  const slideCount = countSlides(job);
  if (slideCount === 0) { sendJson(res, 400, { error: '项目还没有幻灯片图片，无法生成配图' }); return; }

  const edit = job.edit || {};
  const scripts = normalizeScripts(edit.scripts || [], slideCount);
  const index = typeof body.index === 'number' ? body.index : null;
  if (index !== null && (index < 0 || index >= slideCount)) {
    sendJson(res, 400, { error: `页码超出范围（共 ${slideCount} 页）` });
    return;
  }
  const pages = index !== null
    ? [index]
    : scripts.map((s, i) => (s && s.trim() ? i : null)).filter(v => v !== null);
  if (pages.length === 0) {
    sendJson(res, 400, {
      error: '没有已填写讲解词的页面。AI 配图按每页讲解词生成画面，请先填写或用 AI 生成讲解词。',
    });
    return;
  }

  let llm = null;
  if (body.useAiPrompts !== false) {
    try {
      llm = resolveProviderForGen(body.provider || 'xiaomi', body.apiKey);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return;
    }
  }

  generatingImages.add(id);
  try {
    const { generateSlideImages } = require('./generate-images');
    const optsResolution = (edit.options && edit.options.resolution) || '1920x1080';
    const [w, h] = String(optsResolution).split('x').map(Number);

    updateJob(id, { message: `AI 配图生成中（${pages.length} 页，免费通道每页约 5–20 秒）…`, progress: 10 });
    const written = await generateSlideImages({
      paragraphs: scripts,
      pages,
      force: true,                       // 明确点按钮的页面总是重新生成
      outDir: slidesDirOf(job),
      resolution: [w || 1920, h || 1080],
      provider: body.imageProvider,
      model: body.imageModel,
      style: body.style,
      apiKey: body.imageApiKey,
      useAiPrompts: body.useAiPrompts !== false,
      llmProviderObj: llm ? llm.providerObj : undefined,
      llmProvider: llm ? llm.provider : undefined,
      llmApiKey: llm ? llm.apiKey : undefined,
    });
    updateJob(id, { message: `配图完成：${written.length} 页已生成`, progress: 100 });
    sendJson(res, 200, projectPayload(getJob(id)));
  } catch (err) {
    updateJob(id, { message: 'AI 配图失败' });
    sendJson(res, 502, { error: err.message || 'AI 配图生成失败' });
  } finally {
    generatingImages.delete(id);
  }
}

function loadSlideTextsRaw(job) {
  const contentPath = path.join(job.dir, 'slides-content.json');
  if (!fs.existsSync(contentPath)) return [];
  try {
    return JSON.parse(fs.readFileSync(contentPath, 'utf-8'));
  } catch {
    return [];
  }
}

function listSlideImages(job, slideCount) {
  const dir = slidesDirOf(job);
  return Array.from({ length: slideCount }, (_, i) =>
    path.join(dir, `slide-${String(i).padStart(2, '0')}.png`)
  ).filter(p => fs.existsSync(p));
}

// ── POST /api/projects/:id/render ─ 合成视频 ────────────────────────────────

async function handleRender(req, res, id, helpers) {
  const { sendJson } = helpers;
  const job = getJob(id);
  if (!job) { sendJson(res, 404, { error: '项目不存在' }); return; }
  if (job.status === 'preparing') { sendJson(res, 409, { error: '幻灯片还在转换中，请稍候' }); return; }
  if (job.status === 'running') { sendJson(res, 409, { error: '该项目已在合成中，请等待完成' }); return; }

  const slideCount = countSlides(job);
  if (slideCount === 0) { sendJson(res, 400, { error: '幻灯片图片缺失，无法合成' }); return; }

  const edit = job.edit || {};
  const scripts = normalizeScripts(edit.scripts || [], slideCount);
  const emptyPages = scripts
    .map((s, i) => (s ? null : i + 1))
    .filter(Boolean);
  if (emptyPages.length > 0) {
    sendJson(res, 400, {
      error: `以下页还没有讲解词：第 ${emptyPages.join('、')} 页。请填写后再合成（也可以用 AI 生成）。`,
    });
    return;
  }

  const options = { ...defaultOptions(), ...(edit.options || {}) };
  writeRenderInputs(job, scripts, options);

  const queued = renderActive || renderQueue.length > 0;
  updateJob(job.id, {
    status: 'running',
    progress: 3,
    message: queued ? '排队等待其他渲染任务…' : '准备渲染…',
    error: null,
  });
  sendJson(res, 202, jobToJson(getJob(id)));

  enqueueRender(done => {
    const current = getJob(id);
    if (!current) { done(); return; }
    runRenderWorker(current, done);
  });
}

function writeRenderInputs(job, scripts, options) {
  const projectName = sanitizeName(job.projectName || 'video');

  // 每页一段（页内空行已在 normalizeScripts 压掉）
  const narration = scripts.join('\n\n');
  fs.writeFileSync(path.join(job.dir, 'narration.txt'), narration + '\n', 'utf-8');

  // 中文原稿 → narration.zh.txt（字幕双语对照层；无原稿时清掉旧文件）
  const scriptsZh = ((job.edit && job.edit.scriptsZh) || []).map(s => (s || '').trim()).filter(Boolean);
  const zhPath = path.join(job.dir, 'narration.zh.txt');
  if (scriptsZh.length) {
    fs.writeFileSync(zhPath, scriptsZh.join('\n\n') + '\n', 'utf-8');
  } else if (fs.existsSync(zhPath)) {
    try { fs.unlinkSync(zhPath); } catch { /* best effort */ }
  }

  const yaml = require('js-yaml');
  const { PRESETS } = require('./subtitles');

  const config = {
    name: projectName,
    resolution: options.resolution || '1920x1080',
    voice: options.voice || 'zh-CN-YunxiNeural',
    rate: options.rate || '-5%',
    pitch: '+0Hz',
    transition: options.transition || 'fade',
    transition_duration: Number(options.transitionDuration) || 0.4,
    tail_silence: 3.0,
    crf: 20,
    slides_source: 'directory',
    slides_dir: 'slides',
    narration: 'narration.txt',
    callouts: 'callouts.json',
    background_music: options.music || null,
    music_volume: options.musicVolume ?? 0.10,
  };

  // 编辑台选择本地配音时，保留 Kokoro 的音色及语速。
  if (options.voiceProvider) config.voice_provider = options.voiceProvider;
  if (options.kokoro) config.kokoro = options.kokoro;
  if (options.kenburns !== undefined) config.kenburns = !!options.kenburns;

  // Workbench subtitles: enabled → generate + burn into the video. The saved
  // options carry the full style/position edited in the UI.
  const sub = options.subtitles || {};
  const subPreset = PRESETS[sub.preset] ? sub.preset : 'classic';
  config.subtitles = {
    enabled: !!sub.enabled,
    burn_in: !!sub.enabled,
    preset: subPreset,
    style: { ...PRESETS[subPreset].style, ...(sub.style || {}) },
    position: { x: 0.5, y: 0.88, ...(sub.position || {}) },
    width: Math.min(1, Math.max(0.2, Number(sub.width) || 0.8)),
  };

  fs.writeFileSync(
    path.join(job.dir, 'demo.yaml'),
    yaml.dump(config, { lineWidth: 120, quotingType: '"' }),
    'utf-8'
  );
}

function runRenderWorker(job, done) {
  updateJob(job.id, { progress: 10, message: '生成配音并合成视频…' });
  startWorker(
    job,
    {
      mode: 'render',
      jobDir: job.dir,
      projectName: sanitizeName(job.projectName || 'video'),
    },
    (err, result) => {
      try {
        if (err) throw err;
        const exported = exportVideo(result.videoPath, job.id, result.videoName);
        updateJob(job.id, {
          status: 'done',
          progress: 100,
          message: '合成完成，可预览下载，或返回继续调整讲解词',
          videoPath: result.videoPath,
          exportPath: exported.exportPath,
          videoName: result.videoName,
          sizeBytes: exported.sizeBytes,
          sizeMB: exported.sizeMB,
          finishedAt: Date.now(),
        });
      } catch (failure) {
        updateJob(job.id, {
          status: 'error',
          progress: 0,
          message: '合成或导出失败，可调整后重试',
          error: failure.message,
          finishedAt: Date.now(),
        });
      } finally {
        done();
      }
    }
  );
}

// ── GET /api/projects/:id/slides/:n ─ 幻灯片图片 ────────────────────────────

async function handleSlideImage(req, res, id, n, url, helpers) {
  const { sendJson } = helpers;
  const job = getJob(id);
  if (!job) { sendJson(res, 404, { error: '项目不存在' }); return; }

  const file = path.join(slidesDirOf(job), `slide-${String(n).padStart(2, '0')}.png`);
  if (!fs.existsSync(file)) { sendJson(res, 404, { error: '幻灯片图片不存在' }); return; }

  if (url.searchParams.get('thumb')) {
    try {
      const sharp = require('sharp');
      const buf = await sharp(file).resize({ width: 480 }).jpeg({ quality: 82 }).toBuffer();
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(buf);
    } catch {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      fs.createReadStream(file).pipe(res);
    }
    return;
  }

  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
  fs.createReadStream(file).pipe(res);
}

// ── POST /api/projects/:id/preview-audio ─ 单页试听 ─────────────────────────

/**
 * 试听 TTS：按 voice|rate|text 哈希缓存，音频与句级字幕（edge-tts
 * --write-subtitles）一起生成，供 /preview-cues 做逐句同步。
 */
function previewCachePaths(text, voice, rate) {
  const hash = crypto.createHash('sha1').update(`${voice}|${rate}|${text}`).digest('hex');
  const dir = path.join(getWorkspaceRoot(), 'preview-cache');
  return {
    hash,
    dir,
    audioPath: path.join(dir, `${hash}.mp3`),
    srtPath: path.join(dir, `${hash}.srt`),
  };
}

/** af_heart / am_michael / bf_emma… 等 Kokoro 声音代码 */
function isKokoroVoice(voice) {
  return /^(af|am|bf|bm)_[a-z]+$/.test(voice || '');
}

/** 按标点切句 + 字符数比例分配时间轴，写一个简易 srt（kokoro 无逐字时间戳）。 */
function writeProportionalSrt(text, durationSec, srtPath) {
  const sentences = text.replace(/\s+/g, ' ').match(/[^.!?。！？]+[.!?。！？]*\s*/g)
    ?.map(s => s.trim()).filter(Boolean) || [text];
  const totalChars = sentences.reduce((n, s) => n + s.length, 0) || 1;
  const fmt = (t) => {
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
    const ms = Math.round((t - Math.floor(t)) * 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  };
  let at = 0;
  const blocks = sentences.map((s, i) => {
    const dur = (s.length / totalChars) * durationSec;
    const block = `${i + 1}\n${fmt(at)} --> ${fmt(Math.min(durationSec, at + dur))}\n${s}`;
    at += dur;
    return block;
  });
  fs.writeFileSync(srtPath, blocks.join('\n\n') + '\n', 'utf-8');
}

/**
 * 确保试听音频 + 句级字幕存在。edge-tts 走云端（自带 srt）；
 * kokoro 声音走本地合成，srt 用比例时间轴近似。
 */
const pendingPreviews = new Map();
async function ensurePreviewTts(text, voice, rate, opts = {}) {
  const paths = previewCachePaths(text, voice, rate);
  // The page requests audio and captions concurrently. Produce both once.
  if (pendingPreviews.has(paths.hash)) return pendingPreviews.get(paths.hash);
  const task = renderPreviewTts(text, voice, rate, opts, paths)
    .finally(() => pendingPreviews.delete(paths.hash));
  pendingPreviews.set(paths.hash, task);
  return task;
}

async function renderPreviewTts(text, voice, rate, opts, { audioPath, srtPath }) {
  if (fs.existsSync(audioPath) && fs.existsSync(srtPath)) return true;
  fs.mkdirSync(path.dirname(audioPath), { recursive: true });

  if (opts.voiceProvider === 'kokoro' || isKokoroVoice(voice)) {
    const { synthesizePreviewMp3 } = require('./tts-kokoro');
    const seconds = await synthesizePreviewMp3(text, audioPath, {
      voice,
      speed: Number(opts.kokoroSpeed) || 1.0,
    });
    writeProportionalSrt(text, seconds, srtPath);
    return true;
  }

  const [exe, baseArgs] = edgeTtsSpawn();
  if (!exe) throw new Error('未找到 edge-tts，请检查 .env 中的 EDGE_TTS_PATH');
  await new Promise((resolve, reject) => {
    execFile(
      exe,
      [
        ...baseArgs,
        '--voice', voice,
        `--rate=${rate}`,
        '--text', text,
        '--write-media', audioPath,
        '--write-subtitles', srtPath,
      ],
      { timeout: 30000, windowsHide: true },
      err => (err ? reject(new Error('TTS 试听失败: ' + err.message)) : resolve())
    );
  });
  return true;
}

async function handlePreviewAudio(req, res, id, helpers) {
  const { sendJson } = helpers;
  const job = getJob(id);
  if (!job) { sendJson(res, 404, { error: '项目不存在' }); return; }

  const body = await readJsonBody(req);
  const edit = job.edit || {};
  const options = { ...defaultOptions(), ...(edit.options || {}) };

  // 优先试听编辑框里的实时内容（body.text），否则取已保存草稿
  const idx = Number.isInteger(body.index) ? body.index : -1;
  const text = (typeof body.text === 'string' && body.text.trim())
    ? body.text.trim()
    : normalizeScripts(edit.scripts || [], idx + 1)[idx] || '';
  if (!text) { sendJson(res, 400, { error: '该页还没有讲解词，先写点内容再试听' }); return; }

  const voice = body.voice || options.voice || 'zh-CN-YunxiNeural';
  const rate = body.rate || options.rate || '-5%';
  const voiceProvider = body.voiceProvider || options.voiceProvider || null;
  const kokoroSpeed = body.kokoroSpeed || (options.kokoro && options.kokoro.speed) || 1.0;
  const isKokoro = voiceProvider === 'kokoro' || isKokoroVoice(voice);
  // 缓存 key：kokoro 用 speed（不同语速区分缓存），edge 用 rate
  const rateKey = isKokoro ? `speed:${kokoroSpeed}` : rate;

  try {
    await ensurePreviewTts(text, voice, rateKey, { voiceProvider, kokoroSpeed });
  } catch (err) {
    sendJson(res, 500, { error: err.message }); return;
  }

  const { audioPath } = previewCachePaths(text, voice, rateKey);
  const data = fs.readFileSync(audioPath);
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
  res.end(data);
}

/**
 * POST /api/projects/:id/preview-cues — 返回试听音频的句级字幕
 * （与 /preview-audio 同一哈希缓存，时间轴天然对齐）。
 */
async function handlePreviewCues(req, res, id, helpers) {
  const { sendJson } = helpers;
  const job = getJob(id);
  if (!job) { sendJson(res, 404, { error: '项目不存在' }); return; }

  const body = await readJsonBody(req);
  const edit = job.edit || {};
  const options = { ...defaultOptions(), ...(edit.options || {}) };

  const idx = Number.isInteger(body.index) ? body.index : -1;
  const text = (typeof body.text === 'string' && body.text.trim())
    ? body.text.trim()
    : normalizeScripts(edit.scripts || [], idx + 1)[idx] || '';
  if (!text) { sendJson(res, 400, { error: '该页还没有讲解词' }); return; }

  const voice = body.voice || options.voice || 'zh-CN-YunxiNeural';
  const rate = body.rate || options.rate || '-5%';
  const voiceProvider = body.voiceProvider || options.voiceProvider || null;
  const kokoroSpeed = body.kokoroSpeed || (options.kokoro && options.kokoro.speed) || 1.0;
  const isKokoro = voiceProvider === 'kokoro' || isKokoroVoice(voice);
  // 缓存 key：kokoro 用 speed（不同语速区分缓存），edge 用 rate
  const rateKey = isKokoro ? `speed:${kokoroSpeed}` : rate;

  try {
    await ensurePreviewTts(text, voice, rateKey, { voiceProvider, kokoroSpeed });
  } catch (err) {
    sendJson(res, 500, { error: err.message }); return;
  }

  const { srtPath } = previewCachePaths(text, voice, rateKey);
  let cues = [];
  try {
    const { parseSrt } = require('./subtitles');
    cues = parseSrt(fs.readFileSync(srtPath, 'utf-8'))
      .map(c => ({ start: Math.round(c.start * 100) / 100, end: Math.round(c.end * 100) / 100, text: c.text }));
  } catch { /* no cues → 前端回退静态预览 */ }

  sendJson(res, 200, { cues });
}

// ── POST /api/projects/:id/translate ─ 中文讲稿 → 英文配音稿 ────────────────

const translating = new Set();

/**
 * 把讲稿（通常是中文）翻译成适合 TTS 的口语化英文。body:
 *   index        只翻译这一页（0-based）；缺省 = 所有已填写的页
 *   provider     文本 LLM（与讲解词生成同一套选择，默认 xiaomi）
 *   model/apiKey 覆盖模型或 Key
 */
async function handleTranslate(req, res, id, helpers) {
  const { sendJson } = helpers;
  const job = getJob(id);
  if (!job) { sendJson(res, 404, { error: '项目不存在' }); return; }
  if (translating.has(id)) { sendJson(res, 409, { error: '该项目正在翻译，请稍候' }); return; }

  const body = await readJsonBody(req);
  const slideCount = countSlides(job);
  const edit = job.edit || {};
  const scripts = normalizeScripts(edit.scripts || [], slideCount || Math.max(slideCount, (edit.scripts || []).length));

  const index = typeof body.index === 'number' ? body.index : null;
  const pages = index !== null
    ? [index]
    : scripts.map((s, i) => (s && s.trim() ? i : null)).filter(v => v !== null);
  if (pages.length === 0) {
    sendJson(res, 400, { error: '没有可翻译的讲稿：请先填写讲解词（中文即可）' });
    return;
  }

  let llm;
  try {
    llm = resolveProviderForGen(body.provider || 'xiaomi', body.apiKey);
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }

  translating.add(id);
  try {
    const { translateToEnglish } = require('./narrate-ai');
    const texts = pages.map(i => scripts[i]);
    const translated = await translateToEnglish(texts, {
      providerObj: llm.providerObj,
      provider: llm.provider,
      apiKey: llm.apiKey,
      model: body.model,
    });
    // 中文原稿留在 scriptsZh：双语字幕（narration.zh.txt）与编辑台对照用
    const scriptsZh = Array.isArray(edit.scriptsZh) ? edit.scriptsZh.slice() : [];
    pages.forEach((pageIdx, k) => {
      const original = scripts[pageIdx];
      if (translated[k] && translated[k] !== original) scriptsZh[pageIdx] = original;
      scripts[pageIdx] = translated[k] || original;
    });
    while (scriptsZh.length < scripts.length) scriptsZh.push('');

    updateJob(id, { edit: { scripts, scriptsZh, options: edit.options || defaultOptions(), savedAt: Date.now() } });
    sendJson(res, 200, projectPayload(getJob(id)));
  } catch (err) {
    sendJson(res, 502, { error: err.message || '翻译失败' });
  } finally {
    translating.delete(id);
  }
}

// ── 通用 ────────────────────────────────────────────────────────────────────

function readJsonBody(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) { resolve({}); return; }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
      } catch {
        reject(new Error('请求数据不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * /api/projects* 路由分发。返回 true 表示已处理。
 * helpers: { sendJson, parseMultipart, streamFile } 由 web.js 注入。
 */
async function route(req, res, url, helpers) {
  const { sendJson } = helpers;
  const pathname = url.pathname;
  if (!pathname.startsWith('/api/projects') && !pathname.startsWith('/api/settings')) return false;

  try {
    if (req.method === 'POST' && pathname === '/api/projects') {
      await handleCreate(req, res, helpers);
      return true;
    }
    if (req.method === 'GET' && pathname === '/api/projects') {
      sendJson(res, 200, { projects: listRecentJobs(30) });
      return true;
    }

    // ── 设置：自定义模型管理 ──
    if (req.method === 'GET' && pathname === '/api/settings') {
      sendJson(res, 200, {
        custom: settings.listCustomProviders().map(settings.publicProvider),
        builtin: providerOptions().filter(p => !p.custom),
      });
      return true;
    }
    if (req.method === 'POST' && pathname === '/api/settings/builtin-keys') {
      const body = await readJsonBody(req);
      if (!Object.hasOwn(PROVIDERS, body.providerId)) {
        sendJson(res, 400, { error: '未知的内置模型' });
        return true;
      }
      const configured = settings.saveBuiltinKey(body.providerId, body.apiKey);
      sendJson(res, 200, { ok: true, configured });
      return true;
    }
    if (req.method === 'POST' && pathname === '/api/settings/providers') {
      const body = await readJsonBody(req);
      const invalid = settings.validateCustomProvider(body);
      if (invalid) { sendJson(res, 400, { error: invalid }); return true; }
      const entry = settings.upsertCustomProvider(body);
      sendJson(res, 200, { ok: true, provider: settings.publicProvider(entry) });
      return true;
    }
    const delProvider = pathname.match(/^\/api\/settings\/providers\/([^/]+)$/);
    if (req.method === 'DELETE' && delProvider) {
      const removed = settings.deleteCustomProvider(delProvider[1]);
      if (!removed) { sendJson(res, 404, { error: '模型不存在' }); return true; }
      sendJson(res, 200, { ok: true });
      return true;
    }

    const m = pathname.match(/^\/api\/projects\/([^/]+)(?:\/(.*))?$/);
    if (m) {
      const [, id, rest] = m;

      if (req.method === 'GET' && !rest) {
        const job = getJob(id);
        if (!job) { sendJson(res, 404, { error: '项目不存在' }); return true; }
        sendJson(res, 200, projectPayload(job));
        return true;
      }
      if (req.method === 'PUT' && rest === 'scripts') {
        await handleSaveScripts(req, res, id, helpers);
        return true;
      }
      if (req.method === 'POST' && rest === 'generate') {
        await handleGenerate(req, res, id, helpers);
        return true;
      }
      if (req.method === 'POST' && rest === 'generate-images') {
        await handleGenerateImages(req, res, id, helpers);
        return true;
      }
      if (req.method === 'POST' && rest === 'translate') {
        await handleTranslate(req, res, id, helpers);
        return true;
      }
      if (req.method === 'POST' && rest === 'render') {
        await handleRender(req, res, id, helpers);
        return true;
      }
      if (req.method === 'POST' && rest === 'preview-audio') {
        await handlePreviewAudio(req, res, id, helpers);
        return true;
      }
      if (req.method === 'POST' && rest === 'preview-cues') {
        await handlePreviewCues(req, res, id, helpers);
        return true;
      }
      const sm = rest && rest.match(/^slides\/(\d+)$/);
      if (req.method === 'GET' && sm) {
        await handleSlideImage(req, res, id, parseInt(sm[1], 10), url, helpers);
        return true;
      }
    }

    sendJson(res, 404, { error: '未知的项目接口' });
    return true;
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 400, { error: err.message || '请求处理失败' });
    }
    return true;
  }
}

module.exports = { route, projectPayload, providerOptions };
