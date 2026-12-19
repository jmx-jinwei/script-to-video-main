/**
 * 桌面端入口 — Electron 壳。
 *
 * 职责：
 *   1. 挑一个空闲端口，把后端（server.js）作为子进程拉起。
 *      打包模式下用 ELECTRON_RUN_AS_NODE 让 Electron 自带的 Node 运行后端，
 *      优先使用可选的内置工具，默认把数据写到 %APPDATA%。
 *   2. 等后端健康检查通过后，开一个桌面窗口加载前端页面。
 *   3. 退出时把后端一起带走。
 */

const { app, BrowserWindow, session, dialog } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const { applyBundledTools } = require('./runtime');

let serverProc = null;
let mainWindow = null;
let quitting = false;
let PORT = 3765;

// 开发时使用根目录源码和 .env。安装版使用打包时同步到 backend 的源码和依赖。
const PACKAGED = app.isPackaged;
const APP_DIR = PACKAGED ? path.join(process.resourcesPath, 'backend') : path.join(__dirname, '..');
const WORKSPACE_DIR = process.env.S2V_WORKSPACE
  ? path.resolve(process.env.S2V_WORKSPACE)
  : path.join(app.getPath('userData'), 'workspace');

function log(msg) {
  process.stdout.write(`[desktop] ${msg}\n`);
  // Windows GUI 程序的 stdout 重定向不可靠，同时落一份文件
  try {
    fs.appendFileSync(path.join(logDir(), 'desktop.log'), `${new Date().toISOString()} ${msg}\n`);
  } catch { /* ignore */ }
}

function logDir() {
  try {
    return app.getPath('userData');
  } catch {
    return __dirname;
  }
}

function findFreePort(preferred, depth = 0) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', err => {
      if (depth >= 20) return reject(err);
      resolve(findFreePort(preferred + 1, depth + 1));
    });
    srv.listen(preferred, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function startServer(port) {
  const env = {
    ...process.env,
    PORT: String(port),
    WEB_PORT: String(port),
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '',
    // Electron 窗口本身就是前端，后端不再弹系统浏览器；桌面模式只监听本机
    S2V_NO_BROWSER: '1',
    S2V_LOCAL_ONLY: '1',
  };

  if (PACKAGED) {
    env.S2V_WORKSPACE = WORKSPACE_DIR;
    applyBundledTools(env, path.join(process.resourcesPath, 'runtime'));
  }

  const serverEntry = path.join(APP_DIR, 'server.js');
  if (!fs.existsSync(serverEntry)) throw new Error('找不到后端入口 ' + serverEntry);
  log(`starting backend (mode=${PACKAGED ? "packaged" : "dev"}): ${serverEntry} (port ${port})`);
  serverProc = spawn(process.execPath, [serverEntry], {
    env,
    cwd: APP_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  serverProc.stdout.on('data', d => {
    process.stdout.write(`[server] ${d}`);
    try { fs.appendFileSync(path.join(logDir(), 'server.log'), d); } catch { /* ignore */ }
  });
  serverProc.stderr.on('data', d => {
    process.stderr.write(`[server] ${d}`);
    try { fs.appendFileSync(path.join(logDir(), 'server.log'), d); } catch { /* ignore */ }
  });
  serverProc.once('error', err => {
    dialog.showErrorBox('后端启动失败', err.message);
    app.quit();
  });
  serverProc.on('exit', code => {
    serverProc = null;
    log(`backend exited (code ${code})`);
    if (!quitting) {
      dialog.showErrorBox('后端意外退出', '请检查依赖安装及后端日志。\n' + path.join(logDir(), 'server.log'));
      app.quit();
    }
  });
}

function waitForHealth(port, timeoutMs = 60000) {
  const started = Date.now();
  return new Promise(resolve => {
    const attempt = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 2000 }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', piece => { body += piece; });
        res.on('end', () => {
          try {
            if (res.statusCode === 200 && JSON.parse(body).backend === 'script-to-video') {
              return resolve(true);
            }
          } catch { /* 端口上的服务不符合预期 */ }
          retry();
        });
        res.on('error', retry);
      });
      req.on('error', retry);
      req.on('timeout', () => req.destroy());
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) return resolve(false);
      setTimeout(attempt, 400);
    };
    attempt();
  });
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    title: '讲解视频生成器',
    autoHideMenuBar: true,
    backgroundColor: '#0b0f19',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // 处理「保存视频到本地」等下载：弹系统保存对话框
  session.defaultSession.on('will-download', (event, item) => {
    const savePath = dialog.showSaveDialogSync({
      title: '保存视频',
      defaultPath: item.getFilename(),
    });
    if (savePath) {
      item.setSavePath(savePath);
    } else {
      event.preventDefault();
    }
  });

  // 仅允许同源页面在应用内打开，其他网页交给系统浏览器。
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!URL.canParse(target)) return { action: 'deny' };
    const link = new URL(target);
    if (link.origin === new URL(url).origin) return { action: 'allow' };
    if (['http:', 'https:'].includes(link.protocol)) {
      require('electron').shell.openExternal(link.href).catch(err => log(err.message));
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(url);
  mainWindow.on('closed', () => { mainWindow = null; });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  process.on('uncaughtException', err => {
    log(`uncaughtException: ${err.stack || err.message}`);
    try {
      dialog.showErrorBox('发生错误', String(err.stack || err.message).slice(0, 800));
    } catch { /* ignore */ }
  });

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    PORT = await findFreePort(3765);

    if (PACKAGED) {
      fs.mkdirSync(path.join(WORKSPACE_DIR, 'exports'), { recursive: true });
      log(`workspace: ${WORKSPACE_DIR}`);
    }

    startServer(PORT);
    const ok = await waitForHealth(PORT);
    if (!ok) {
      dialog.showErrorBox('启动失败', '后端服务未能启动，请重新安装或联系开发者。\n（常见原因：缺少依赖或端口被占用）');
      app.quit();
      return;
    }
    log(`backend healthy on http://127.0.0.1:${PORT}`);
    createWindow(`http://127.0.0.1:${PORT}/`);
  }).catch(err => {
    log(err.message);
    dialog.showErrorBox('启动失败', err.message);
    app.quit();
  });

  app.on('window-all-closed', () => {
    quitting = true;
    app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    if (serverProc) {
      try { serverProc.kill(); } catch { /* ignore */ }
    }
  });
}
