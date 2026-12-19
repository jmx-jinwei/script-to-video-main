/**
 * 动画运行时接入层 —— GSAP / Lottie / ECharts / Three.js。
 *
 * 设计目标：让 templates/anim/ 下的页面在**确定性逐帧渲染**前提下使用四个
 * 运行时，且模板自身保持零依赖（库由渲染器注入，不写死在 HTML 里）。
 *
 * 三个必须解决的工程问题：
 *
 * 1) ESM 加载。three r150+ 只发 ESM（three.module.js → ./three.core.js），
 *    file:// 协议下 Chrome 禁止加载 ES module（CORS）。因此渲染器不再用
 *    file:// 打开页面，而是用一个 **虚拟静态服务器**（ctx.route 拦截
 *    http://s2v.local/**，从本地磁盘读文件回填）。这样 ESM、fetch(JSON)、
 *    WebGL 全部走正常 http 语义，模板也能用 fetch 读 Lottie 素材。
 *
 * 2) WebGL。headless Chromium 默认禁 GPU，需显式开启 SwiftShader 软件渲染
 *    （--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader），
 *    否则 WebGLRenderer 构造即失败。
 *
 * 3) 确定性 seek。三个库的默认行为都是"自走"（rAF 驱动），与 __seek(t)
 *    冲突，必须各自降级为纯函数：
 *      GSAP    → paused timeline + timeline.seek(t)（已是既有约定）
 *      Lottie  → autoplay:false + anim.goToAndStop(frame, true)（同步写 SVG）
 *      ECharts → animation:false + setOption(逐帧插值) + zr.refreshImmediately()
 *      Three   → 每帧设置物体/相机状态后 renderer.render()（天然纯函数）
 *    验证方式：同一 t 渲染两次，截图字节完全一致。
 *
 * Lottie 额外问题：素材颜色硬编码在 JSON 的 fill/stroke 里，不会跟随
 * anim_theme 换肤，深色素材在深色主题上几乎不可见。因此提供 recolor()：
 * 按 manifest 声明的 tint 策略（mono/duotone/keep）把素材颜色重映射到主题色。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VHOST = 'http://s2v.local';
const TEMPLATE_DIR = path.join(ROOT, 'templates', 'anim');

// npm 可能将依赖提升至父项目，Electron 也可以通过 NODE_PATH 提供依赖。
// 只在模板实际用到某个库时解析它。
function runtimeFile(specifier) {
  try {
    return require.resolve(specifier);
  } catch {
    throw new Error(`缺少动画运行时 ${specifier}，请执行 npm install ${specifier.split('/')[0]}`);
  }
}

function inside(base, file) {
  const rel = path.relative(base, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

/* ------------------------------------------------------------------ *
 * 虚拟静态服务器
 * ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.hdr': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
};

/**
 * 给 Playwright context 装虚拟服务器。
 * @param {import('playwright-core').BrowserContext} context
 * @param {Object} mounts  URL 前缀 → 磁盘目录，如 { '/__proj': projectDir }
 *                         默认只挂载动画模板；按需挂载字体、库与本地项目。
 */
async function installVHost(context, mounts = {}) {
  const table = { '/templates/anim': TEMPLATE_DIR, ...mounts };
  // 长前缀优先，避免 '/__proj' 被 '/' 先匹配
  const prefixes = Object.keys(table).sort((a, b) => b.length - a.length);

  await context.route(VHOST + '/**', async route => {
    const url = new URL(route.request().url());
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return route.fulfill({ status: 400, body: 'invalid path' });
    }

    let base = null;
    let rest = null;
    for (const p of prefixes) {
      const prefix = p === '/' ? '/' : p.replace(/\/+$/, '');
      if (prefix === '/') {
        // 根挂载：任意路径都命中，剩余部分为去掉前导斜杠的 pathname
        base = table[p];
        rest = pathname.replace(/^\/+/, '');
        break;
      }
      if (pathname === prefix || pathname.startsWith(prefix + '/')) {
        base = table[p];
        rest = pathname.slice(prefix.length).replace(/^\/+/, '');
        break;
      }
    }
    if (base === null) {
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'no mount: ' + pathname });
    }

    const file = path.resolve(base, rest || 'index.html');
    // 目录穿越防护：解析后必须仍在挂载点内
    if (!inside(base, file)) {
      return route.fulfill({ status: 403, contentType: 'text/plain', body: 'forbidden' });
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found: ' + rest });
    }

    if (!inside(fs.realpathSync(base), fs.realpathSync(file))) {
      return route.fulfill({ status: 403, contentType: 'text/plain', body: 'forbidden' });
    }
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
      },
      body: fs.readFileSync(file),
    });
  });
}

/** 磁盘绝对路径 → 虚拟 URL（用于 page.goto） */
function vurl(absPath, mount = '/', base = ROOT) {
  const rel = path.relative(base, absPath).replace(/\\/g, '/');
  const prefix = mount === '/' ? '' : mount.replace(/\/+$/, '');
  return VHOST + prefix + '/' + rel.split('/').map(encodeURIComponent).join('/');
}

/** 磁盘绝对路径 → 页面内可 fetch 的 URL */
const vpath = vurl;

/* ------------------------------------------------------------------ *
 * 运行时注册表
 * ------------------------------------------------------------------ */

/**
 * 每个运行时的注入方式：
 *   classic — addScriptTag 注入 UMD，挂到 window.<global>
 *   esm     — 不给全局，模板用 await import(A.lib.three) 拿命名空间
 * detect  — 源码关键字，用于自动判断该页需要哪些运行时
 */
const RUNTIMES = {
  gsap: {
    kind: 'classic',
    global: 'gsap',
    files: () => [
      runtimeFile('gsap/dist/gsap.min.js'),
      ...(process.env.S2V_MIN_PLUGINS
        ? ['DrawSVGPlugin.min.js']
        : ['SplitText.min.js', 'DrawSVGPlugin.min.js', 'MorphSVGPlugin.min.js',
          'MotionPathPlugin.min.js', 'CustomEase.min.js'])
        .map(f => runtimeFile('gsap/dist/' + f)),
    ],
    detect: /gsap\.|SplitText|DrawSVG|MorphSVG|MotionPath|CustomEase/,
  },
  lottie: {
    kind: 'classic',
    global: 'lottie',
    files: () => [runtimeFile('lottie-web/build/player/lottie.min.js')],
    detect: /\blottie\s*\.\s*loadAnimation/,
  },
  echarts: {
    kind: 'classic',
    global: 'echarts',
    files: () => [runtimeFile('echarts/dist/echarts.min.js')],
    detect: /\becharts\s*\.\s*init/,
  },
  three: {
    kind: 'esm',
    global: null,
    url: '/node_modules/three/build/three.module.js',
    dir: () => path.dirname(runtimeFile('three')),
    detect: /A\.lib\.three|['"]three['"]\s*\)|import\(\s*['"]three['"]/,
  },
  /**
   * 手绘草图引擎：rough.js（MIT，生成带手抖的路径）+ handdrawn-kit.js（本项目的
   * 纸面语法与物件库）。模板源码里出现 __HD 即自动注入，两个文件按序加载。
   */
  handdrawn: {
    kind: 'classic',
    global: 'rough',
    files: () => [
      runtimeFile('roughjs/bundled/rough.js'),
      path.join(ROOT, 'templates', 'anim', 'handdrawn-kit.js'),
    ],
    detect: /window\.__HD|__HD\.|\bHD\.(box|circle|gear|pipe|gauge|tank|arrow)\b/,
  },
};

/** 该页需要哪些运行时（模板源码关键字探测，gsap 永远注入） */
function detectRuntimes(htmlSource) {
  const names = new Set(['gsap']);
  for (const [name, rt] of Object.entries(RUNTIMES)) {
    if (name === 'gsap') continue;
    if (rt.detect.test(htmlSource)) names.add(name);
  }
  return [...names];
}

/** 该页是否需要 WebGL（决定 chromium 启动参数） */
function needsWebGL(runtimeNames) {
  return runtimeNames.includes('three');
}

/** 注入运行时库；返回实际注入的清单（供日志） */
async function injectRuntimes(page, runtimeNames) {
  const injected = [];
  for (const name of runtimeNames) {
    const rt = RUNTIMES[name];
    if (!rt) continue;
    if (rt.kind === 'classic') {
      for (const file of rt.files()) {
        if (!fs.existsSync(file)) {
          throw new Error(`运行时 ${name} 缺少文件: ${path.relative(ROOT, file)}（npm install ${name === 'gsap' ? 'gsap' : name}）`);
        }
        await page.addScriptTag({ path: file });
      }
      injected.push(name);
    } else if (rt.kind === 'esm') {
      // ESM 不注入全局，模板按需 await import(A.lib.three)；这里只做可达性检查
      const abs = path.join(rt.dir(), path.posix.basename(rt.url));
      if (!fs.existsSync(abs)) {
        throw new Error(`运行时 ${name} 缺少文件: ${path.relative(ROOT, abs)}（npm install three）`);
      }
      injected.push(name);
    }
  }
  return injected;
}

/** 传给页面的库地址表（__ANIM__.lib） */
function libTable() {
  return { three: RUNTIMES.three.url };
}

/* ------------------------------------------------------------------ *
 * 手写字体（霞鹜文楷，SIL OFL 1.1，可商用）
 * ------------------------------------------------------------------ */

const LXGW_DIR = (() => {
  try { return path.dirname(require.resolve('lxgw-wenkai-webfont/lxgwwenkai-regular.css')); }
  catch { return null; }
})();

function runtimeMounts(runtimeNames) {
  const mounts = {};
  if (runtimeNames.includes('three')) {
    mounts[path.posix.dirname(RUNTIMES.three.url)] = RUNTIMES.three.dir();
  }
  if (LXGW_DIR) mounts['/fonts/lxgw'] = path.join(LXGW_DIR, 'files');
  return mounts;
}

/**
 * 手绘风格需要手写字。字体包是 unicode-range 分片 woff2（582 片），
 * 直接把它的 CSS 内联进来、把 ./files/ 重写成虚拟服务器绝对路径即可 ——
 * 浏览器只会下载页面实际用到的那几片，不会真的拉 30MB。
 */
function handFontCss() {
  if (!LXGW_DIR) return '';
  const out = [];
  for (const f of ['lxgwwenkai-regular.css', 'lxgwwenkai-bold.css']) {
    const p = path.join(LXGW_DIR, f);
    if (!fs.existsSync(p)) continue;
    out.push(
      fs.readFileSync(p, 'utf-8')
        .replace(/url\((['"]?)\.\/files\//g, 'url($1/fonts/lxgw/')
      // 保留 font-display: swap —— 改成 block 会让浏览器在字体没到位时每帧最多
      // 阻塞 3s 等字形，逐帧渲染直接假死。正确做法是 swap + 出帧前显式等待
      // （见 render-html.js 里 __buildAnim 之后的 document.fonts.load/ready）
    );
  }
  return out.join('\n');
}

/** 该字体是否可用（未安装时模板会使用本地字体） */
function hasHandFont() {
  return !!LXGW_DIR && fs.existsSync(path.join(LXGW_DIR, 'files'));
}

/* ------------------------------------------------------------------ *
 * Lottie 素材库
 * ------------------------------------------------------------------ */

const LOTTIE_DIR = path.join(ROOT, 'templates', 'anim', 'assets', 'lottie');

/** 读 manifest.json（素材清单：尺寸/帧数/许可/tint 策略/标签） */
function lottieManifest() {
  const p = path.join(LOTTIE_DIR, 'manifest.json');
  if (!fs.existsSync(p)) return { assets: [] };
  try {
    const m = JSON.parse(fs.readFileSync(p, 'utf-8'));
    return { assets: Array.isArray(m.assets) ? m.assets : [] };
  } catch {
    return { assets: [] };
  }
}

/** 按名字找素材条目 */
function lottieAsset(name) {
  return lottieManifest().assets.find(a => a.name === name) || null;
}

/** 读素材原始 JSON */
function readLottie(name) {
  const file = path.join(LOTTIE_DIR, `${name}.json`);
  if (!fs.existsSync(file)) throw new Error(`Lottie 素材不存在: ${name}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

/* -------------------------- 颜色重映射 -------------------------- */

function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '').trim();
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [1, 1, 1];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function rgbToHex(rgb) {
  return '#' + rgb.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
}

function luminance(rgb) {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function lerp(a, b, t) {
  return a.map((v, i) => v + (b[i] - v) * t);
}

/**
 * 递归把所有 fill / stroke 颜色重映射到主题色。
 *
 * 策略（manifest 的 tint 字段）：
 *   mono    — 所有颜色按亮度映射到单色（亮→a1，暗→a1 的暗化版），适合线性图标
 *   duotone — 亮度做 a2→a1 渐变，适合双色插画
 *   keep    — 原样保留（多色品牌素材）
 *
 * Lottie 颜色节点结构：{ "ty": "fl"|"st", "c": { "a": 0|1, "k": [r,g,b,a] | [{t,s:[...]}] } }
 * 动画颜色（a:1）只改关键帧的 s 值，保留时间轴。
 */
function recolor(json, { tint = 'mono', a1 = '#22D3EE', a2 = '#A78BFA' } = {}) {
  if (tint === 'keep') return json;

  const c1 = hexToRgb(a1);
  const c2 = hexToRgb(a2);

  const mapColor = rgb => {
    const l = luminance(rgb);
    if (tint === 'duotone') {
      // 暗 → a2，亮 → a1；保留一点亮度层次，避免糊成一片
      return lerp(c2, c1, Math.pow(l, 0.75));
    }
    // mono：以 a1 为基色，按亮度做 0.55~1.0 的明度缩放
    const k = 0.55 + 0.45 * Math.pow(l, 0.6);
    return c1.map(v => v * k);
  };

  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }

    const ty = node.ty;
    if ((ty === 'fl' || ty === 'st' || ty === 'gf') && node.c && node.c.k != null) {
      const k = node.c.k;
      if (Array.isArray(k) && typeof k[0] === 'number' && k.length >= 3) {
        const next = mapColor([k[0], k[1], k[2]]);
        node.c.k = [next[0], next[1], next[2], k[3] != null ? k[3] : 1];
      } else if (Array.isArray(k)) {
        // 关键帧颜色动画：[{ t, s: [r,g,b,a] }, ...]
        for (const kf of k) {
          if (kf && Array.isArray(kf.s) && kf.s.length >= 3) {
            const next = mapColor([kf.s[0], kf.s[1], kf.s[2]]);
            kf.s = [next[0], next[1], next[2], kf.s[3] != null ? kf.s[3] : 1];
          }
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'c' && (ty === 'fl' || ty === 'st' || ty === 'gf')) continue;
      visit(node[key]);
    }
  };

  visit(json.layers || []);
  return json;
}

/**
 * 取一个可直接喂给 lottie.loadAnimation 的素材数据（已按主题换色）。
 * @param {string} name  素材名（不含 .json）
 * @param {Object} opts  { a1, a2, tint? }  tint 缺省取 manifest 声明
 */
function loadLottieFor(name, opts = {}) {
  const meta = lottieAsset(name);
  const json = readLottie(name);
  const tint = opts.tint || (meta && meta.tint) || 'mono';
  return recolor(json, { tint, a1: opts.a1, a2: opts.a2 });
}

module.exports = {
  VHOST,
  TEMPLATE_DIR,
  runtimeMounts,
  installVHost,
  vurl,
  vpath,
  RUNTIMES,
  detectRuntimes,
  needsWebGL,
  injectRuntimes,
  libTable,
  LOTTIE_DIR,
  LXGW_DIR,
  handFontCss,
  hasHandFont,
  lottieManifest,
  lottieAsset,
  readLottie,
  loadLottieFor,
  recolor,
  hexToRgb,
  rgbToHex,
  luminance,
};
