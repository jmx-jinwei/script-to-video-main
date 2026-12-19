/**
 * HTML 动画页渲染器 — Playwright(headless Chromium) 逐帧渲染 → mp4 片段。
 *
 * 每个动画页是一个自包含 HTML 文件（templates/anim/），页面约定：
 *   - 渲染前通过 addInitScript 注入 window.__ANIM__ = { data, cues, duration, width, height }
 *   - 页面定义 window.__buildAnim()：用（渲染器注入的）gsap 构建一条"以时间
 *     为唯一自变量"的动画时间轴，完成后暴露：
 *       window.__seek(t)  — 把整页画面精确设到第 t 秒（纯函数，可任意跳转）
 *       window.__ready    — 构建完成后置 true
 *   - 渲染器按 1/fps 步进调用 __seek 并逐帧截图，PNG 经 image2pipe 直通
 *     ffmpeg 编码成该页的 mp4 片段（帧数 = round(duration*fps)，交给
 *     ffmpeg-builder 的 xfade 链做页间拼接）。
 *
 * 确定性：页面所有动画必须由 __seek(t) 驱动（GSAP paused timeline 的 seek
 * 满足这一点），禁止 CSS animation/transition 自走，保证逐帧渲染与预览一致、
 * 可复现。运行时库（GSAP / Lottie / ECharts / Three.js）由渲染器从本机
 * node_modules 按需注入，模板自身零依赖 —— 见 lib/anim-runtimes.js。
 *
 * 页面加载走虚拟静态服务器（http://s2v.local）而非 file://：three 只发 ESM，
 * file:// 下 Chrome 禁止加载 ES module；fetch(Lottie JSON) 同样需要 http 语义。
 */

const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { resolveAll } = require('./deps');
const rt = require('./anim-runtimes');

// MiSans 为用户可选的本地字体。未提供 TTF 时按各模板的系统字体栈回退。
const FONTS_DIR = path.join(rt.TEMPLATE_DIR, 'fonts');
const MI_SANS_WEIGHTS = [
  ['MiSans-Regular.ttf', 400],
  ['MiSans-Medium.ttf', 500],
  ['MiSans-Demibold.ttf', 600],
  ['MiSans-Bold.ttf', 700],
  ['MiSans-Heavy.ttf', 900],
];

// 像素字体（方舟像素字体，OFL 免费商用）—— pixel 主题专用
const PIXEL_FONT_FILE = 'ark-pixel-12px-proportional-zh_hans.ttf';
const PIXEL_FONT_FAMILY = 'Ark Pixel 12px Prop zh-Hans';

function fontFaceCss() {
  const faces = MI_SANS_WEIGHTS
    .filter(([file]) => fs.existsSync(path.join(FONTS_DIR, file)))
    .map(([file, weight]) =>
      `@font-face{font-family:'MiSans';src:url('${rt.vpath(path.join(FONTS_DIR, file))}') format('truetype');font-weight:${weight};font-display:swap}`);
  const pixel = path.join(FONTS_DIR, PIXEL_FONT_FILE);
  if (fs.existsSync(pixel)) {
    faces.push(`@font-face{font-family:'${PIXEL_FONT_FAMILY}';src:url('${rt.vpath(pixel)}') format('truetype');font-weight:400;font-display:swap}`);
  }
  return faces.join('\n');
}

/** 持久层 CSS：顶部话题 HUD + 底部章节进度条（颜色跟随主题变量） */
const PERSIST_CSS = `
.s2v-hud{position:fixed;top:3.2vmin;left:3.6vmin;z-index:50;
  font-family:'MiSans','Microsoft YaHei',sans-serif;font-size:1.9vmin;font-weight:600;
  letter-spacing:.18em;color:var(--s2v-muted,#8FA3C2);
  background:var(--s2v-card,rgba(148,163,184,.08));border:1px solid var(--s2v-border,rgba(148,163,184,.16));
  border-radius:5vmin;padding:.9vmin 2.6vmin}
.s2v-pbar{position:fixed;left:0;right:0;bottom:0;height:.6vmin;z-index:50;
  background:var(--s2v-card,rgba(148,163,184,.14))}
.s2v-pbar-fill{height:100%;width:0;
  background:linear-gradient(90deg,var(--a1,#22D3EE),var(--a2,#A78BFA));
  box-shadow:0 0 1.4vmin var(--a1,#22D3EE)}
/* 环境流动层：大光斑缓慢漂移，让"静止"的背景也有呼吸感 */
.s2v-amb{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:1}
.s2v-amb i{position:absolute;display:block;border-radius:50%;
  filter:blur(9vmin);opacity:.16;will-change:transform}
`

/** 惰性加载 playwright-core（可选依赖，未安装时给出可执行的修复提示） */
function loadPlaywright() {
  let pw;
  try {
    pw = require('playwright-core');
  } catch {
    throw new Error(
      'HTML 动画渲染需要 playwright-core：npm install playwright-core'
    );
  }
  return pw;
}

/**
 * 渲染单个动画页。
 * @param {Object} opts
 *   htmlPath  模板 HTML 绝对路径
 *   data      该页场景数据（注入 window.__ANIM__.data）
 *   cues      [{start,end,text}] 页内相对秒的句级 cue（可空）
 *   duration  页时长（秒）
 *   fps/width/height  输出参数
 *   outPath   输出 mp4 路径
 *   onFrame(i,total)  进度回调（可选）
 * @returns {Promise<{frames:number, outPath:string}>}
 */
async function renderAnimPage(opts) {
  const {
    htmlPath,
    data = {},
    cues = [],
    duration,
    fps = 30,
    width = 1920,
    height = 1080,
    outPath,
    onFrame,
    crf = 16,
  } = opts;

  if (!duration || duration <= 0) throw new Error('renderAnimPage: duration 必须为正数');
  if (!fs.existsSync(htmlPath)) throw new Error(`动画模板不存在: ${htmlPath}`);

  // 按模板源码自动判断需要哪些运行时（gsap 永远注入；lottie/echarts/three 按需）
  const htmlSource = fs.readFileSync(htmlPath, 'utf-8');
  const runtimes = rt.detectRuntimes(htmlSource);
  const useWebGL = rt.needsWebGL(runtimes);

  // 模板用到 Lottie 时，把素材库按主题换色后内联进 __ANIM__：
  // 页面无需自己 fetch，也不会因素材硬编码颜色与主题打架。
  // 这里加载 manifest 全量（素材均为几 KB 的矢量，开销可忽略），
  // 模板可用 A.lottie[data.icon] 动态取用。
  const lottieData = {};
  if (runtimes.includes('lottie')) {
    const { assets } = rt.lottieManifest();
    for (const a of assets) {
      try {
        lottieData[a.name] = rt.loadLottieFor(a.name, {
          a1: (opts.theme && opts.theme.vars && opts.theme.vars['--a1']) || '#22D3EE',
          a2: (opts.theme && opts.theme.vars && opts.theme.vars['--a2']) || '#A78BFA',
        });
      } catch (e) {
        throw new Error(`Lottie 素材加载失败（${a.name}）: ${e.message}`);
      }
    }
  }

  const pw = loadPlaywright();
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const {
    pageIndex = 0, pageCount = 1, videoTitle = '', theme = require('./anim-styles').resolveTheme(), bare = false,
    template = '',
  } = opts;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  // Playwright 的 executablePath() 只返回理论路径，headless shell 也可能单独安装。
  // 在浏览器启动成功后再创建编码器，以免缺少浏览器时留下等待输入的 FFmpeg。
  const executablePath = process.env.S2V_CHROMIUM_PATH || undefined;
  const browser = await pw.chromium.launch({
    headless: true,
    executablePath,
    args: [
      '--force-color-profile=srgb',
      '--disable-lcd-text',
      '--hide-scrollbars',
      '--disable-dev-shm-usage',
      '--force-device-scale-factor=1',
      '--font-render-hinting=none',
      // three 页需要 WebGL：headless 下走 SwiftShader 软件光栅（确定性、无需 GPU）；
      // 其他页面维持 --disable-gpu 以保持既有渲染速度与像素稳定
      ...(useWebGL || runtimes.includes('handdrawn')
        ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        : ['--disable-gpu']),
    ],
  }).catch(e => {
    if (/executable doesn't exist/i.test(e.message)) {
      throw new Error(executablePath
        ? `S2V_CHROMIUM_PATH 指向的浏览器不存在：${executablePath}`
        : '缺少 Chromium。请执行 npx playwright-core install chromium 或设置 S2V_CHROMIUM_PATH。');
    }
    throw e;
  });

  let frames = 0;
  let ff;
  let ffClosed;
  const tempPath = `${outPath}.${randomUUID()}.tmp.mp4`;
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      offline: true,
      serviceWorkers: 'block',
    });

    // 虚拟静态服务器：页面以 http://s2v.local/... 加载，ES module / fetch /
    // WebGL 全部走正常 http 语义（file:// 下 ESM 与 fetch 会被 CORS 拦）
    const mounts = rt.runtimeMounts(runtimes);
    if (opts.mountDir) mounts['/__proj'] = opts.mountDir;
    // 用户自己的项目可以在仓库之外，包含空格、中文路径、独立盘符。
    const templateDir = path.dirname(path.resolve(htmlPath));
    const builtIn = templateDir === rt.TEMPLATE_DIR;
    if (!builtIn) mounts['/__template'] = templateDir;
    const templateUrl = builtIn ? rt.vurl(htmlPath) : rt.vurl(htmlPath, '/__template', templateDir);
    await rt.installVHost(context, mounts);

    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(String(e && e.message || e)));
    page.on('console', m => {
      if (m.type() === 'error') pageErrors.push('[console] ' + m.text());
      if (process.env.S2V_DBG) console.log('[console:' + m.type() + ']', m.text().slice(0, 200));
    });
    page.on('crash', () => console.log('[PAGE CRASHED]'));

    await page.addInitScript(payload => {
      window.__ANIM__ = payload;
    }, {
      data, cues, duration, width, height, pageIndex, pageCount, videoTitle, template,
      words: opts.words || [],
      // 运行时地址表 + 已换色的 Lottie 素材（页面按需取用）
      lib: rt.libTable(),
      lottie: lottieData,
      runtimes,
    });

    const DBG = !!process.env.S2V_DBG;
    const dbg = (...a) => { if (DBG) console.log('[dbg]', ...a); };
    dbg('goto', path.basename(htmlPath));
    await page.goto(templateUrl, { waitUntil: 'load' });
    dbg('loaded');

    // 按需注入运行时（页面自身不引用，保证模板文件可独立预览也可被注入）
    await rt.injectRuntimes(page, runtimes);
    dbg('runtimes injected:', runtimes.join(','));


    // 注入 MiSans/像素字体 + 主题（变量换肤 + 像素等主题的专属规则）
    // 手绘风格模板额外注入霞鹜文楷（OFL，分片 woff2，浏览器按需取用）
    const needHandFont = !process.env.S2V_NO_HANDFONT && /__HD\b|LXGW WenKai/.test(htmlSource) && rt.hasHandFont();
    await page.addStyleTag({
      content: fontFaceCss() + (needHandFont ? rt.handFontCss() : ''),
    });
    dbg('fonts css injected, hand=', needHandFont);
    if (theme) {
      const { cssVarsBlock } = require('./anim-styles');
      await page.addStyleTag({ content: cssVarsBlock(theme.vars) });
      if (theme.extraCSS) await page.addStyleTag({ content: theme.extraCSS });
    }

    await page.evaluate(async () => { await document.fonts.ready; });
    if ((await page.evaluate(() => typeof window.__buildAnim)) !== 'function') {
      throw new Error(`动画模板缺少 window.__buildAnim() 或构建失败: ${path.basename(htmlPath)}${pageErrors.length ? '\n  ' + pageErrors.join('\n  ') : ''}`);
    }
    // __buildAnim 允许 async（three 的 await import、Lottie 的 DOMLoaded 都要等）
    dbg('calling __buildAnim');
    try {
      await page.evaluate(async () => { await window.__buildAnim(); });
      dbg('__buildAnim returned');
    } catch (e) {
      throw new Error(`动画模板构建抛错: ${path.basename(htmlPath)}\n  ${e.message}${pageErrors.length ? '\n  ' + pageErrors.join('\n  ') : ''}`);
    }
    await page.waitForFunction(() => window.__ready === true, null, { timeout: useWebGL ? 45000 : 15000 })
      .catch(() => {
        throw new Error(`模板未在超时内就绪（__ready 未置 true）: ${path.basename(htmlPath)}${pageErrors.length ? '\n  ' + pageErrors.join('\n  ') : ''}`);
      });

    // 字体必须在 DOM 有文字之后再等一次：分片字体是"用到哪个字才下载哪片"，
    // __buildAnim 之前 document.fonts.ready 会立即 resolve，首帧就会拍到回退字形
    if (needHandFont) {
      // 显式按页面实际文字触发分片加载，再等全部就绪（双保险，block 模式下更稳）
      // 必须用 innerText：textContent 会把 <script> 里的代码也算进来，
      // 触发几百个字体分片的下载，直接把渲染拖死
      const pageText = await page.evaluate(() => {
        const vis = [...document.querySelectorAll('.stage *')]
          .filter(el => !/^(SCRIPT|STYLE)$/.test(el.tagName))
          .map(el => el.childElementCount === 0 ? (el.textContent || '') : '')
          .join('');
        return (vis || document.body.innerText || '').slice(0, 800);
      });
      await page.evaluate(async t => { await document.fonts.load('16px "LXGW WenKai"', t); }, pageText);
    }

    // 手绘风格要一张干净的纸：不注入光斑/HUD/进度条（深色主题的持久层
    // 压在米色纸面上非常违和），页面靠纸纹与翻页转场建立"整片感"
    const barePage = bare || runtimes.includes('handdrawn');

    if (!barePage) {
    // 持久层：底部章节进度条 + 顶部话题 HUD + 环境流动光斑（渲染器统一注入，
    // 全模板一致；__seek 打一层包装驱动进度条与光斑的逐帧状态）
    await page.addStyleTag({ content: PERSIST_CSS });
    if (theme && theme.scanlines) {
      // CRT 扫描线（像素主题）：叠在最上层，纯 CSS，不影响确定性
      await page.addStyleTag({
        content: '.s2v-scan{position:fixed;inset:0;z-index:70;pointer-events:none;' +
          'background:radial-gradient(130% 100% at 50% 45%,transparent 66%,rgba(61,42,20,.28) 100%)}',
      });
      await page.evaluate(() => {
        const scan = document.createElement('div');
        scan.className = 's2v-scan';
        document.body.appendChild(scan);
      });
    }
    if (theme && theme.decorScript) {
      // 主题图案脚本（如 pixel-decor.js）：提供 window.__installDecor
      await page.addScriptTag({ path: path.join(__dirname, '..', theme.decorScript) });
    }
    await page.evaluate(() => {
      const A = window.__ANIM__ || {};

      // 环境光斑：3 个大模糊色块沿正弦路径漂移（纯 t 函数，确定性）。
      // title 页自带同款光斑动画，跳过避免叠加
      let blobs = [];
      if ((A.pageIndex || 0) > 0) {
        const stage = document.querySelector('.stage');
        if (stage) {
          const amb = document.createElement('div');
          amb.className = 's2v-amb';
          const specs = [
            { c: 'var(--a1)', s: '46vmin', x: '72%', y: '12%' },
            { c: 'var(--a2)', s: '38vmin', x: '8%', y: '68%' },
            { c: 'var(--a2)', s: '30vmin', x: '55%', y: '80%' },
          ];
          for (const sp of specs) {
            const b = document.createElement('i');
            b.style.background = sp.c;
            b.style.width = sp.s; b.style.height = sp.s;
            b.style.left = sp.x; b.style.top = sp.y;
            amb.appendChild(b);
          }
          stage.insertBefore(amb, stage.children[1] || null);
          blobs = [...amb.querySelectorAll('i')];
        }
      }

      if ((A.pageCount || 1) > 1) {
        const bar = document.createElement('div');
        bar.className = 's2v-pbar';
        const fill = document.createElement('div');
        fill.className = 's2v-pbar-fill';
        bar.appendChild(fill);
        document.body.appendChild(bar);
        const rawSeek0 = window.__seek;
        window.__seek = (t) => {
          rawSeek0(t);
          const p = ((A.pageIndex || 0) + Math.min(Math.max(t / (A.duration || 1), 0), 1)) / A.pageCount;
          fill.style.width = (p * 100).toFixed(3) + '%';
        };
      }
      if (A.videoTitle && (A.pageIndex || 0) > 0) {
        const hud = document.createElement('div');
        hud.className = 's2v-hud';
        hud.textContent = A.videoTitle;
        document.body.appendChild(hud);
      }

      // 光斑漂移挂在 __seek 链上（每帧刷新；正弦参数互质避免周期重合）
      if (blobs.length) {
        const rawSeek = window.__seek;
        window.__seek = (t) => {
          rawSeek(t);
          blobs.forEach((b, i) => {
            const sp = 0.16 + i * 0.07;
            const ax = 6 + i * 2.6, ay = 4 + i * 1.7, ph = i * 2.1;
            b.style.transform =
              `translate(${(Math.sin(t * sp + ph) * ax).toFixed(2)}vmin,` +
              ` ${(Math.cos(t * sp * 0.83 + ph) * ay).toFixed(2)}vmin)`;
          });
        };
      }
      // 主题动态图案层（如像素精灵）：最后挂上 __seek 链，联动动画时间轴
      if (window.__installDecor) window.__installDecor();
    });

    }

    // 等待动态创建的文字和像素精灵，避免同一片段首帧与后续帧字体或素材不同。
    await page.evaluate(async () => {
      await window.__decorReady;
      await document.fonts.ready;
    });

    ff = spawn(resolveAll().ffmpeg || 'ffmpeg', [
      '-y', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf),
      '-pix_fmt', 'yuv420p', '-video_track_timescale', '90000',
      '-movflags', '+faststart', tempPath,
    ], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });

    let ffErr = '';
    let ffSpawnError;
    ff.stderr.on('data', d => { ffErr = (ffErr + d.toString()).slice(-1200); });
    ff.once('error', e => { ffSpawnError = e; });
    ff.stdin.on('error', e => { ffSpawnError ||= e; });
    ffClosed = new Promise(resolve => ff.once('close', resolve));

    dbg('start frames:', totalFrames);
    for (let i = 0; i < totalFrames; i++) {
      if (DBG && i % 5 === 0) console.log('[dbg] frame', i);
      if (ffSpawnError) throw ffSpawnError;
      const t = i / fps;
      // __seek 通常由 GSAP timeline.seek 实现；它会返回时间轴对象。
      // 不要把该对象跨 Playwright 边界返回，否则逐帧结果序列化可能挂住。
      await page.evaluate(t => { window.__seek(t); }, t);
      const buf = await page.screenshot({ type: 'png' });
      await new Promise((resolve, reject) => {
        ff.stdin.write(buf, err => err ? reject(err) : resolve());
      });
      frames++;
      if (onFrame && (i % fps === 0 || i === totalFrames - 1)) onFrame(i + 1, totalFrames);
    }

    ff.stdin.end();
    const code = await ffClosed;
    if (ffSpawnError) throw ffSpawnError;
    if (code !== 0) throw new Error(`ffmpeg 片段编码失败(${code}): ${ffErr}`);
    fs.renameSync(tempPath, outPath);
    await context.close();
  } finally {
    if (ff && ff.exitCode === null && ff.signalCode === null) {
      ff.kill('SIGKILL');
      await ffClosed;
    }
    await browser.close().catch(() => {});
    fs.rmSync(tempPath, { force: true });
  }

  return { frames, outPath };
}

/**
 * 批量渲染一个动画项目的所有页（build 管线的 Step 4b）。
 *
 * 读取 <project>/anim/scenes.json（[{template, data}]），页时长取
 * slide-timings.json 的 slide_duration（与 TTS 严格对齐），页内句级 cue
 * 从 chunks/pXX.srt 读出后一并注入页面，动画跟着旁白走。
 *
 * 输出 output/anim/pXX.mp4；mp4 比场景/模板/音频新时跳过（增量缓存）。
 */
async function renderAnimPages(config, opts = {}) {
  const scenesPath = path.join(config.projectDir, 'anim', 'scenes.json');
  if (!fs.existsSync(scenesPath)) {
    throw new Error(`animation: true 但缺少 ${scenesPath}`);
  }
  const scenes = JSON.parse(fs.readFileSync(scenesPath, 'utf-8'));
  const pages = Array.isArray(scenes.pages) ? scenes.pages : [];
  if (!pages.length) throw new Error('anim/scenes.json 的 pages 为空');

  const timingsPath = path.join(config.outputDir, 'slide-timings.json');
  if (!fs.existsSync(timingsPath)) {
    throw new Error('slide-timings.json 不存在 —— 请先完成 TTS/timings 步骤');
  }
  const timings = JSON.parse(fs.readFileSync(timingsPath, 'utf-8'));
  if (timings.length !== pages.length) {
    throw new Error(`页数不一致：scenes.json 有 ${pages.length} 页，timings 有 ${timings.length} 页。请检查 narration.txt 与 anim/scenes.json 是否同步`);
  }

  const { parseSrt } = require('./subtitles');
  const { resolveTheme } = require('./anim-styles');
  const theme = resolveTheme(config.anim_theme);
  const [width, height] = config.resolution || [1920, 1080];
  const fps = config.fps || 30;
  const outDir = path.join(config.outputDir, 'anim');
  fs.mkdirSync(outDir, { recursive: true });

  const rendered = [];
  for (let i = 0; i < pages.length; i++) {
    const base = `p${String(i).padStart(2, '0')}`;
    const page = pages[i];
    const templateFile = path.join(config.projectDir, 'anim', `${page.template}.html`);
    const htmlPath = fs.existsSync(templateFile)
      ? templateFile
      : path.join(__dirname, '..', 'templates', 'anim', `${page.template}.html`);
    if (!fs.existsSync(htmlPath)) {
      throw new Error(`未知动画模板 "${page.template}"（找不到 ${htmlPath}）。可用: ${Object.keys(require('./generate-anim').TEMPLATES).join(', ')}`);
    }

    // 页内句级 cue（相对本页音频起点），驱动"说到哪条亮哪条"
    let cues = [];
    const srtPath = path.join(config.chunksDir, `${base}.srt`);
    if (fs.existsSync(srtPath)) {
      cues = parseSrt(fs.readFileSync(srtPath, 'utf-8'));
    }

    const outPath = path.join(outDir, `${base}.mp4`);
    // 增量缓存：输出比场景/模板/音频/运行时都新就跳过
    const deps = [scenesPath, htmlPath, __filename, path.join(__dirname, 'anim-styles.js'), path.join(__dirname, 'anim-runtimes.js')];
    if (fs.existsSync(srtPath)) deps.push(srtPath);
    if (fs.existsSync(FONTS_DIR)) deps.push(FONTS_DIR);
    const wordsPath = path.join(outDir, 'words', `${base}.json`);
    if (fs.existsSync(wordsPath)) deps.push(wordsPath);
    // 模板引用 Lottie 素材时，素材改动也要触发重渲
    if (/A\.lottie/.test(fs.readFileSync(htmlPath, 'utf-8'))) {
      for (const f of fs.readdirSync(rt.LOTTIE_DIR)) {
        if (f.endsWith('.json')) deps.push(path.join(rt.LOTTIE_DIR, f));
      }
    }
    const wavPath = path.join(config.chunksDir, `${base}.wav`);
    if (theme.decorScript) deps.push(path.join(__dirname, '..', theme.decorScript));
    if (fs.existsSync(wavPath)) deps.push(wavPath);
    const newest = Math.max(...deps.map(p => fs.statSync(p).mtimeMs));
    const cached = fs.existsSync(outPath) && fs.statSync(outPath).mtimeMs > newest;
    const dur = timings[i].slide_duration;

    if (cached && !opts.force) {
      console.log(chalk.dim(`  = ${base} [${page.template}] ${dur.toFixed(1)}s (cached)`));
      rendered.push(outPath);
      continue;
    }

    process.stdout.write(chalk.green(`  + ${base} [${page.template}] ${dur.toFixed(1)}s `));
    await renderAnimPage({
      htmlPath,
      data: { ...page.data, theme: page.data?.theme || { a1: theme.vars['--a1'], a2: theme.vars['--a2'] } },
      words: fs.existsSync(wordsPath) ? JSON.parse(fs.readFileSync(wordsPath, 'utf-8')) : [],
      cues,
      duration: dur,
      fps,
      width,
      height,
      outPath,
      pageIndex: i,
      pageCount: pages.length,
      videoTitle: scenes.title || '',
      template: page.template || '',
      theme,
      mountDir: config.projectDir,
      onFrame: (f, total) => {
        process.stdout.write(`\r  + ${base} [${page.template}] ${dur.toFixed(1)}s ${f}/${total} 帧`);
      },
    });
    process.stdout.write('\n');
    rendered.push(outPath);
  }

  // 页间过场卡（stage_card：黑底 STAGE n/6，硬切衔接页与页）
  if (config.stage_card) {
    const stageTpl = path.join(__dirname, '..', 'templates', 'anim', 'stage.html');
    for (let i = 0; i < pages.length - 1; i++) {
      const outPath = path.join(outDir, `stage-${i}.mp4`);
      const nextTitle = (pages[i + 1].data && pages[i + 1].data.title) || '';
      const deps2 = [scenesPath, stageTpl];
      const newest2 = Math.max(...deps2.map(p => fs.statSync(p).mtimeMs));
      if (fs.existsSync(outPath) && fs.statSync(outPath).mtimeMs > newest2 && !opts.force) {
        console.log(chalk.dim(`  = stage-${i} (cached)`));
        continue;
      }
      process.stdout.write(chalk.green(`  + stage-${i} 过场卡 `));
      await renderStageCard(config, i, nextTitle, { force: opts.force });
      process.stdout.write('\n');
    }
  }

  return rendered;
}

/**
 * 渲染页间过场卡（黑底 STAGE n/total，0.6s）
 */
async function renderStageCard(config, index, nextTitle, opts = {}) {
  const { resolveTheme } = require('./anim-styles');
  const theme = resolveTheme(config.anim_theme);
  const [width, height] = config.resolution || [1920, 1080];
  const scenesPath = path.join(config.projectDir, 'anim', 'scenes.json');
  const total = fs.existsSync(scenesPath)
    ? (JSON.parse(fs.readFileSync(scenesPath, 'utf-8')).pages || []).length
    : (config.stage_total || 6);
  return renderAnimPage({
    htmlPath: path.join(__dirname, '..', 'templates', 'anim', 'stage.html'),
    data: {
      stageName: nextTitle,
      theme: { a1: theme.vars['--a1'], a2: theme.vars['--a2'] },
    },
    duration: config.stage_card_duration || 0.6,
    fps: config.fps || 30,
    width, height,
    bare: true,
    pageIndex: index, pageCount: total,
    theme,
    outPath: opts.outPath || path.join(config.outputDir, 'anim', `stage-${index}.mp4`),
  });
}

/**
 * 动画项目封面：从 p00.mp4 抽一帧（title 卡定格画面）。
 */
async function animThumbnail(config, opts = {}) {
  const { execFileSync } = require('child_process');
  const first = path.join(config.outputDir, 'anim', 'p00.mp4');
  if (!fs.existsSync(first)) return null;
  const out = opts.output || path.join(config.outputDir, `${config.name}-thumb.png`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const executable = resolveAll().ffmpeg || 'ffmpeg';
  execFileSync(executable, ['-y', '-ss', String(opts.at ?? 1.2), '-i', first, '-vframes', '1', out], { stdio: 'pipe' });
  return out;
}

module.exports = { renderAnimPage, renderAnimPages, renderStageCard, animThumbnail, loadPlaywright };
