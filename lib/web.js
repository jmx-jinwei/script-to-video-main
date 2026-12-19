/**
 * Web API server — backend for the PPT/image → video frontend.
 *
 * Architecture:
 *   Frontend (web/)  →  REST API (/api/*)  →  lib/converter.js  →  s2v pipeline
 *
 * Usage: node bin/s2v.js web [--port 3765]
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile, execSync } = require('child_process');
const { randomUUID } = require('crypto');
const { promisify } = require('util');
const chalk = require('chalk');
const Busboy = require('busboy');
const { RECOMMENDED } = require('./voices');
const { KOKORO_VOICES } = require('./tts-kokoro');
const { PRESETS } = require('./music');
const { TRANSITIONS } = require('./transitions');
const { PRESETS: SUBTITLE_PRESETS, FONTS: SUBTITLE_FONTS } = require('./subtitles');
const { PROVIDERS } = require('./narrate-ai');
const { createJob, getJob, runJob, jobToJson, getWorkspaceRoot, listRecentJobs } = require('./web-jobs');
const { init, checkDeps, edgeTtsSpawn } = require('./deps');
const { route: projectsRoute, providerOptions } = require('./web-projects');

const WEB_DIR = path.join(__dirname, '..', 'web');
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024; // 200 MB
const MAX_UPLOAD_FILES = 50;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.json': 'application/json; charset=utf-8',
};

const VOICES = [
  { id: 'zh-CN-YunxiNeural', label: '云希 — 男声，自然权威（推荐）' },
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 — 女声，清晰专业' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊 — 女声，温柔亲切' },
  { id: 'zh-CN-YunyangNeural', label: '云扬 — 男声，新闻播报风' },
  { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew — 美式男声，最自然（英文）' },
  { id: 'en-US-AvaMultilingualNeural', label: 'Ava — 美式女声，最自然（英文）' },
  { id: 'en-GB-RyanNeural', label: 'Ryan — 英式男声（英文）' },
  { id: 'en-US-JennyNeural', label: 'Jenny — 美式女声（英文）' },
];

const VOICE_PROVIDERS = [
  { id: 'edge-tts', label: 'Edge 云端（免费，中文/英文）' },
  { id: 'kokoro', label: 'Kokoro 本地开源（英文，含治愈系轻语声）' },
];

const KOKORO_VOICE_OPTIONS = Object.entries(KOKORO_VOICES).map(([id, v]) => ({
  id,
  label: `${id} — ${v.lang} ${v.gender === 'Female' ? '女声' : '男声'} · ${v.note}`,
}));

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function getHealthPayload() {
  const deps = checkDeps();
  return {
    ok: deps.ok,
    backend: 'script-to-video',
    deps: {
      node: process.version,
      ffmpeg: deps.ffmpeg,
      edgeTts: deps.edgeTts,
      python: deps.python,
      soffice: deps.soffice,
    },
    paths: deps.paths,
    missing: deps.missing,
    workspace: getWorkspaceRoot(),
    api: {
      convert: 'POST /api/convert',
      projects: 'POST /api/projects（上传出图）→ PUT …/scripts → POST …/render',
      jobStatus: 'GET /api/jobs/:id',
      download: 'GET /api/jobs/:id/download',
      preview: 'GET /api/jobs/:id/video',
    },
  };
}

function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    const fields = {};
    const uploads = [];
    let totalBytes = 0;

    const busboy = Busboy({
      headers: req.headers,
      defParamCharset: 'utf8',
      limits: { fileSize: MAX_UPLOAD_BYTES + 1, files: MAX_UPLOAD_FILES, fields: 50 },
    });

    busboy.on('field', (name, value) => {
      fields[name] = value;
    });

    busboy.on('filesLimit', () => reject(new Error(`一次最多上传 ${MAX_UPLOAD_FILES} 个文件`)));
    busboy.on('fieldsLimit', () => reject(new Error('表单字段过多')));
    busboy.on('file', (name, stream, info) => {
      const index = uploads.length;
      uploads.push(null);
      const chunks = [];
      stream.on('error', reject);
      stream.on('data', chunk => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_UPLOAD_BYTES) {
          reject(new Error('上传文件总大小超过 200MB 限制'));
          stream.resume();
        } else {
          chunks.push(chunk);
        }
      });
      stream.on('end', () => {
        uploads[index] = {
          name,
          filename: info.filename,
          mimeType: info.mimeType,
          buffer: Buffer.concat(chunks),
        };
      });
    });

    busboy.on('finish', () => resolve({ fields, uploads }));
    busboy.on('error', reject);
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('上传已取消')));
    req.pipe(busboy);
  });
}

function sanitizeName(name) {
  return (name || 'video').replace(/[<>:"/\\|?*]/g, '_');
}

function saveUploads(jobDir, inputType, uploads) {
  const saved = {};

  if (inputType === 'ppt') {
    const ppt = uploads.find(u => u.filename && /\.pptx$/i.test(u.filename));
    if (!ppt) throw new Error('请上传 .pptx 文件');

    const originalName = sanitizeName(path.basename(ppt.filename, path.extname(ppt.filename)));
    const pptxPath = path.join(jobDir, `${originalName}.pptx`);
    fs.writeFileSync(pptxPath, ppt.buffer);

    saved.pptx = pptxPath;
    saved.projectName = originalName;
    return saved;
  }

  const imagesDir = path.join(jobDir, 'upload-images');
  fs.mkdirSync(imagesDir, { recursive: true });

  const imageUploads = uploads.filter(u => u.filename && /\.(png|jpe?g|webp|gif|bmp)$/i.test(u.filename));
  if (imageUploads.length !== uploads.length) throw new Error('请上传支持的图片格式');

  if (imageUploads.length === 0) {
    throw new Error('请至少上传一张图片');
  }

  imageUploads.forEach((img, i) => {
    const ext = path.extname(img.filename) || '.png';
    fs.writeFileSync(
      path.join(imagesDir, `slide-${String(i).padStart(2, '0')}${ext.toLowerCase()}`),
      img.buffer
    );
  });

  saved.imagesDir = imagesDir;
  saved.projectName = 'slides-video';
  return saved;
}

function streamFile(res, filePath, opts = {}) {
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { error: '文件不存在' });
    return;
  }
  const stat = fs.statSync(filePath);
  const filename = opts.filename || path.basename(filePath);
  const disposition = opts.attachment ? 'attachment' : 'inline';

  const headers = {
    'Content-Type': opts.contentType || 'video/mp4',
    'Content-Length': stat.size,
    'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Accept-Ranges': 'bytes',
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(opts.range || '');
  let slice;
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (start >= stat.size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    headers['Content-Length'] = end - start + 1;
    slice = { start, end };
  }
  res.writeHead(slice ? 206 : 200, headers);
  const stream = fs.createReadStream(filePath, slice);
  stream.on('error', err => res.destroy(err));
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function getOptionsPayload() {
  return {
    // 内置 + 用户自定义模型（web-workspace/config/settings.json）
    providers: providerOptions(),
    voices: VOICES,
    voiceProviders: VOICE_PROVIDERS,
    kokoroVoices: KOKORO_VOICE_OPTIONS,
    kokoroSpeeds: [
      { id: '0.85', label: '很慢（治愈感）' },
      { id: '0.92', label: '慢（推荐）' },
      { id: '1.0', label: '标准' },
      { id: '1.1', label: '稍快' },
    ],
    music: Object.entries(PRESETS).map(([id, p]) => ({ id, label: p.name, description: p.description })),
    // 编辑台使用全部转场；老接口保持不变
    transitions: TRANSITIONS.map(t => ({ id: t.name, label: t.name, description: t.desc })),
    rates: [
      { id: '-15%', label: '较慢' },
      { id: '-5%', label: '标准（推荐）' },
      { id: '+0%', label: '稍快' },
      { id: '+10%', label: '快' },
    ],
    styles: [
      { id: 'brief', label: '简介', description: '每页 15–35 字，只讲核心要点' },
      { id: 'standard', label: '标准', description: '每页 30–80 字，平衡讲解' },
      { id: 'detailed', label: '详细', description: '每页 60–120 字，深度展开' },
      { id: 'douyin', label: '抖音爆款', description: '钩子开头 + 短句 + 开环，引导互动' },
    ],
    recommended: Object.keys(RECOMMENDED).slice(0, 5),
    subtitlePresets: Object.entries(SUBTITLE_PRESETS).map(([id, p]) => ({ id, label: p.label, style: p.style })),
    subtitleFonts: SUBTITLE_FONTS,
    maxUploadMB: MAX_UPLOAD_BYTES / (1024 * 1024),
    maxUploadFiles: MAX_UPLOAD_FILES,
  };
}

async function handleConvert(req, res) {
  let job;
  try {
    const depStatus = checkDeps();
    if (!depStatus.ok) {
      throw new Error(`后端缺少依赖: ${depStatus.missing.join(', ')}。请在 .env 配置 FFMPEG_PATH 等路径后重启 server.js`);
    }

    const { fields, uploads } = await parseMultipart(req);
    const inputType = fields.inputType || 'ppt';

    job = createJob({ inputType });

    const files = saveUploads(job.dir, inputType, uploads);
    const projectName = fields.projectName
      ? sanitizeName(fields.projectName)
      : (files.projectName || 'video');

    const provider = fields.provider || 'deepseek';
    const providerInfo = PROVIDERS[provider];
    if (!providerInfo) throw new Error(`未知的 AI 提供商: ${provider}`);

    const envKey = providerInfo.envKey || `${provider.toUpperCase()}_API_KEY`;
    const apiKey = (fields.apiKey && fields.apiKey.trim()) || process.env[envKey];
    if (!apiKey || !String(apiKey).trim()) {
      throw new Error(`请填写 ${providerInfo.name || provider} API Key，或在项目 .env 中设置 ${envKey}`);
    }

    if (inputType === 'images' && !providerInfo.supportsVision) {
      throw new Error('图片模式需要使用 OpenAI 或 Claude（支持视觉识别）');
    }

    const options = {
      inputType,
      apiKey,
      provider,
      model: fields.model || undefined,
      voice: fields.voice || 'zh-CN-YunxiNeural',
      music: fields.music || 'calm',
      musicVolume: parseFloat(fields.musicVolume || '0.10'),
      transition: fields.transition || 'fade',
      resolution: fields.resolution || '1920x1080',
      style: fields.style || 'standard',
      projectName,
    };

    sendJson(res, 202, jobToJson(job));
    setImmediate(() => runJob(job, files, options));
  } catch (err) {
    if (job) {
      const { updateJob } = require('./web-jobs');
      updateJob(job.id, { status: 'error', error: err.message, message: err.message });
    }
    sendJson(res, 400, { error: err.message });
  }
}

async function startWeb(opts = {}) {
  init();

  const port = opts.port ?? 3765;
  const localOnly = process.env.S2V_LOCAL_ONLY !== '0';
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口号应为 0–65535 的整数');
  fs.mkdirSync(getWorkspaceRoot(), { recursive: true });
  fs.mkdirSync(path.join(getWorkspaceRoot(), 'exports'), { recursive: true });

  const server = http.createServer(async (req, res) => {
    const host = req.headers.host || '';
    if (localOnly && !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host)) {
      sendJson(res, 403, { error: '仅允许通过本机地址访问' });
      return;
    }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`) {
      // A separately hosted UI must opt in with an exact origin, including port.
      if (origin !== process.env.S2V_ALLOWED_ORIGIN) {
        sendJson(res, 403, { error: '未允许该页面来源' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { sendJson(res, 400, { error: '请求地址不正确' }); return; }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // 交互式项目接口（上传出图 → 逐页编辑 → AI 生成 → 合成）
    if (await projectsRoute(req, res, url, { sendJson, parseMultipart, streamFile })) {
      return;
    }

    if (req.method === 'GET') {
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (url.pathname === '/api/jobs') {
        sendJson(res, 200, { jobs: listRecentJobs(15) });
        return;
      }

      if (url.pathname === '/api/health') {
        sendJson(res, 200, getHealthPayload());
        return;
      }

      if (url.pathname === '/api/options') {
        sendJson(res, 200, getOptionsPayload());
        return;
      }

      const jobVideoMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)\/(video|download)$/);
      if (jobVideoMatch) {
        const [, id, action] = jobVideoMatch;
        const job = getJob(id);
        if (!job || job.status !== 'done') {
          sendJson(res, 404, { error: '视频尚未就绪' });
          return;
        }

        const filePath = action === 'download' && job.exportPath
          ? job.exportPath
          : job.videoPath;

        if (!filePath || !fs.existsSync(filePath)) {
          sendJson(res, 404, { error: '视频文件不存在' });
          return;
        }

        streamFile(res, filePath, {
          filename: job.videoName || 'video.mp4',
          attachment: action === 'download',
          range: req.headers.range,
        });
        return;
      }

      if (url.pathname.startsWith('/api/jobs/')) {
        const id = url.pathname.split('/')[3];
        const job = getJob(id);
        if (!job) {
          sendJson(res, 404, { error: '任务不存在' });
          return;
        }
        sendJson(res, 200, jobToJson(job));
        return;
      }

      if (url.pathname === '/api/voice-preview') {
        const voice = url.searchParams.get('voice') || 'zh-CN-YunxiNeural';
        const voiceProvider = url.searchParams.get('provider') || null;
        const speed = Number(url.searchParams.get('speed')) || 1.0;
        const tmpPath = path.join(getWorkspaceRoot(), `preview-${randomUUID()}.mp3`);
        try {
          if (voiceProvider === 'kokoro' || /^(af|am|bf|bm)_[a-z]+$/.test(voice)) {
            const { synthesizePreviewMp3 } = require('./tts-kokoro');
            await synthesizePreviewMp3(
              'Hello. This is a gentle preview of this voice, so you can hear how it feels for your narration.',
              tmpPath,
              { voice, speed }
            );
          } else {
            const [cmd, args] = edgeTtsSpawn();
            const sample = /^en[-_]/i.test(voice)
              ? 'This is a preview of the voice you selected for your English narration.'
              : '这是一段中文语音试听，用于预览您选择的配音音色。';
            await promisify(execFile)(
              cmd, [...args, '--voice', voice, '--rate=-5%', '--text', sample, '--write-media', tmpPath],
              { timeout: 30000, windowsHide: true }
            );
          }
          const data = fs.readFileSync(tmpPath);
          res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
          res.end(data);
        } catch (err) {
          sendJson(res, 500, { error: err.message });
        } finally {
          try { fs.unlinkSync(tmpPath); } catch { /* best effort */ }
        }
        return;
      }

      let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
      const abs = path.join(WEB_DIR, filePath.replace(/^\//, ''));
      if (!abs.startsWith(WEB_DIR) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(abs);
      const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
      if (ext === '.js' || ext === '.css') headers['Cache-Control'] = 'no-cache';
      res.writeHead(200, headers);
      fs.createReadStream(abs).pipe(res);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/convert') {
      await handleConvert(req, res);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve, reject) => {
    server.requestTimeout = 30 * 60 * 1000;
    server.headersTimeout = 30 * 60 * 1000;
    server.keepAliveTimeout = 120000;

    server.on('error', err => {
      if (err.code === 'EADDRINUSE') {
        console.log(chalk.red(`\n  端口 ${port} 已被占用。请关闭旧进程或使用: node bin/s2v.js web --port ${port + 1}\n`));
      }
      reject(err);
    });

    server.listen(port, localOnly ? '127.0.0.1' : '0.0.0.0', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      const health = getHealthPayload();

      console.log(chalk.bold('\n  ═══════════════════════════════════════'));
      console.log(chalk.bold('  后端服务 — PPT/图片 → 讲解视频'));
      console.log(chalk.bold('  ═══════════════════════════════════════\n'));
      console.log(chalk.green(`  前端界面: ${url}`));
      console.log(chalk.green(`  后端 API: ${url}/api/health\n`));

      if (!health.ok) {
        console.log(chalk.red(`  ✗ 缺少依赖: ${health.missing.join(', ')}`));
        console.log(chalk.yellow('  请在 .env 中添加:'));
        console.log(chalk.dim('    FFMPEG_PATH=C:\\ffmpeg\\bin\\ffmpeg.exe'));
        console.log(chalk.dim('    EDGE_TTS_PATH=C:\\Python\\Scripts\\edge-tts.exe\n'));
      } else {
        console.log(chalk.green('  ✓ 依赖就绪'));
        console.log(chalk.dim(`    ffmpeg: ${health.paths.ffmpeg}`));
        console.log(chalk.dim(`    edge-tts: ${health.paths.edgeTts || 'python -m edge_tts'}\n`));
      }

      console.log(chalk.dim(`  视频输出: ${path.join(health.workspace, 'exports')}\n`));
      if (!localOnly) console.warn('  已启用局域网访问，服务未配置身份验证。请仅在可信网络中使用。');
      console.log(chalk.dim('  按 Ctrl+C 停止\n'));

      // 桌面端由 Electron 窗口承载页面，无需再弹系统浏览器
      if (!process.env.S2V_NO_BROWSER) {
        try {
          const openCmd = process.platform === 'darwin' ? 'open' :
                          process.platform === 'win32' ? 'start' : 'xdg-open';
          execSync(`${openCmd} ${url}`, { stdio: 'pipe' });
        } catch { /* ignore */ }
      }

      resolve(server);
    });
  });
}

module.exports = { startWeb };
