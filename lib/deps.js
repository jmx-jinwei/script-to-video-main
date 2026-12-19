/**
 * System dependency resolver — finds ffmpeg, edge-tts, python, soffice on Windows/macOS/Linux.
 * Reads paths from .env and common install locations, prepends to PATH for child processes.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const match = line.match(/^\s*([^#=]+?)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, '').trim();
    }
  }
}

function existsFile(p) {
  if (!p) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function tryRun(cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: 'pipe', timeout: 20000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function quoteCmd(p) {
  if (!p) return p;
  return p.includes(' ') ? `"${p}"` : p;
}

function findInPath(name) {
  const exts = process.platform === 'win32' ? ['.exe', ''] : [''];
  const dirs = (process.env.PATH || '').split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = path.resolve(dir.replace(/^"|"$/g, ''), name + ext);
      if (existsFile(full)) return full;
    }
  }
  return null;
}

function resolveTool(envKeys, candidates, pathName) {
  for (const key of envKeys) {
    const val = process.env[key];
    if (!val) continue;
    if (existsFile(val)) return path.resolve(val);
    const withExe = process.platform === 'win32' && !val.endsWith('.exe') ? `${val}.exe` : val;
    if (existsFile(withExe)) return path.resolve(withExe);
    const exe = process.platform === 'win32' ? pathName + '.exe' : pathName;
    for (const subdir of ['', 'bin']) {
      const inDir = path.resolve(val, subdir, exe);
      if (existsFile(inDir)) return inDir;
    }
  }

  for (const c of candidates) {
    if (existsFile(c)) return c;
  }

  return findInPath(pathName);
}

const FFMPEG_CANDIDATES = [
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
  '/c/ffmpeg/bin/ffmpeg.exe',
];

// Respect the active virtual environment without assuming a particular drive
// or Conda environment name. Never look for executables in an empty prefix.
function pythonCandidates(tool) {
  return [process.env.VIRTUAL_ENV, process.env.CONDA_PREFIX].filter(Boolean).map(prefix => {
    if (process.platform !== 'win32') return path.join(prefix, 'bin', tool);
    return path.join(prefix, tool === 'python' && prefix === process.env.CONDA_PREFIX ? '' : 'Scripts', tool + '.exe');
  });
}

const SOFFICE_CANDIDATES = [
  'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
  '/Applications/LibreOffice.app/Contents/MacOS/soffice',
];

let _cache = null;

function resolveAll() {
  if (_cache) return _cache;

  const ffmpeg = resolveTool(
    ['FFMPEG_PATH', 'FFMPEG_BIN'],
    FFMPEG_CANDIDATES,
    'ffmpeg'
  );

  const ffprobe = resolveTool(
    ['FFPROBE_PATH'],
    ffmpeg ? [path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')] : [],
    'ffprobe'
  );

  const edgeTts = resolveTool(
    ['EDGE_TTS_PATH'],
    pythonCandidates('edge-tts'),
    'edge-tts'
  );

  const python = resolveTool(
    ['PYTHON_PATH'],
    pythonCandidates('python'),
    process.platform === 'win32' ? 'python' : 'python3'
  ) || findInPath('python') || findInPath('python3');

  let soffice = resolveTool(
    ['SOFFICE_PATH', 'LIBREOFFICE_PATH'],
    SOFFICE_CANDIDATES,
    'soffice'
  );
  // On Windows soffice.exe is the GUI launcher. Its --version opens a modal
  // dialog, whereas the adjacent .com launcher writes to the console.
  if (process.platform === 'win32' && soffice && /soffice\.exe$/i.test(soffice)) {
    const consoleLauncher = soffice.replace(/\.exe$/i, '.com');
    if (existsFile(consoleLauncher)) soffice = consoleLauncher;
  }

  _cache = { ffmpeg, ffprobe, edgeTts, python, soffice };
  return _cache;
}

/** Call once at process startup — loads .env and prepends tool dirs to PATH */
function init() {
  loadEnv();
  const tools = resolveAll();
  const prepend = new Set();

  for (const tool of [tools.ffmpeg, tools.ffprobe, tools.edgeTts, tools.python, tools.soffice]) {
    if (tool) prepend.add(path.dirname(tool));
  }

  if (prepend.size) {
    process.env.PATH = [...prepend, process.env.PATH || ''].filter(Boolean).join(path.delimiter);
  }

  return tools;
}

function ffmpegCmd() {
  const p = resolveAll().ffmpeg;
  if (p) return quoteCmd(p);
  return 'ffmpeg';
}

function ffprobeCmd() {
  const p = resolveAll().ffprobe;
  if (p) return quoteCmd(p);
  return 'ffprobe';
}

function edgeTtsCmd() {
  const [cmd, args] = edgeTtsSpawn();
  return [quoteCmd(cmd), ...args].join(' ');
}

/**
 * execFile 用的 edge-tts 调用参数：返回 [命令, 前置参数]。
 * 模块模式返回 [python.exe, ['-m', 'edge_tts']]，普通模式返回 [edge-tts.exe, []]。
 */
function edgeTtsSpawn() {
  const { python, edgeTts } = resolveAll();
  if (edgeTts && process.env.EDGE_TTS_MODULE !== '1') return [edgeTts, []];
  // Also supports pip --user installs whose Scripts/bin directory is not on PATH.
  if (python) return [python, ['-m', 'edge_tts']];
  throw new Error(
    'edge-tts 未找到。请安装: pip install edge-tts\n或在 .env 中设置 EDGE_TTS_PATH'
  );
}

function pythonCmd() {
  const p = resolveAll().python;
  if (p) return quoteCmd(p);
  return process.platform === 'win32' ? 'python' : 'python3';
}

function sofficeCmd() {
  const p = resolveAll().soffice;
  if (p) return quoteCmd(p);
  return 'soffice';
}

// checkDeps 结果缓存：工具可用性是静态事实，成功后不再反复试跑。
// 渲染在 worker 线程里做，机器高负载时 ffmpeg -version 这类试跑可能超时，
// 造成"缺少依赖"的误报，中断本来健康的渲染任务。
let _depCache = null;

function checkDeps() {
  if (_depCache && _depCache.ok) return _depCache;

  const tools = resolveAll();
  const status = {
    ffmpeg: !!(tools.ffmpeg && tryRun(tools.ffmpeg, ['-version'])),
    edgeTts: false,
    python: !!(tools.python && tryRun(tools.python, ['--version'])),
    soffice: !!(tools.soffice && tryRun(tools.soffice, ['--headless', '--version'])),
    paths: {
      ffmpeg: tools.ffmpeg,
      ffprobe: tools.ffprobe,
      edgeTts: tools.edgeTts,
      python: tools.python,
      soffice: tools.soffice,
    },
  };

  try {
    const [command, args] = edgeTtsSpawn();
    status.edgeTts = tryRun(command, [...args, '--version']);
  } catch {
    status.edgeTts = false;
  }

  status.ok = status.ffmpeg && status.edgeTts && status.python;
  status.missing = [];
  if (!status.ffmpeg) status.missing.push('ffmpeg');
  if (!status.edgeTts) status.missing.push('edge-tts');
  if (!status.python) status.missing.push('python');

  if (status.ok) _depCache = status;
  return status;
}

function assertDeps(required = ['ffmpeg', 'edgeTts', 'python']) {
  const status = checkDeps();
  const labels = { ffmpeg: 'FFmpeg', edgeTts: 'edge-tts', python: 'Python', soffice: 'LibreOffice' };
  const missing = required.filter(k => !status[k]);
  if (missing.length) {
    // A custom workspace alone does not indicate a bundled runtime.
    if (process.env.S2V_BUNDLED_RUNTIME === '1' && !missing.includes('soffice')) {
      throw new Error(`应用内置组件异常（${missing.map(k => labels[k]).join('、')}），可能是被杀毒软件拦截或安装不完整，请重新安装应用。`);
    }
    const hints = missing.map(k => {
      const envHint = {
        ffmpeg: 'FFMPEG_PATH=C:\\ffmpeg\\bin\\ffmpeg.exe',
        edgeTts: 'EDGE_TTS_PATH=...\\edge-tts.exe',
        python: 'PYTHON_PATH=...\\python.exe',
        soffice: 'SOFFICE_PATH=...\\soffice.exe',
      };
      return `${labels[k]}（${envHint[k] || k}）`;
    });
    throw new Error(`缺少依赖: ${hints.join('、')}。请在 .env 中配置路径后重启后端。`);
  }
  return status;
}

module.exports = {
  init,
  loadEnv,
  resolveAll,
  ffmpegCmd,
  ffprobeCmd,
  edgeTtsCmd,
  edgeTtsSpawn,
  pythonCmd,
  sofficeCmd,
  checkDeps,
  assertDeps,
  quoteCmd,
};
