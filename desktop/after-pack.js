'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { bundledTools } = require('./runtime');

const repo = path.resolve(__dirname, '..');

// Only ship application code. Never copy a developer's .env, npm config,
// workspace, model cache, videos, or the legacy desktop/resources/app snapshot.
function copyBackend(backend) {
  fs.mkdirSync(backend);
  for (const file of ['package.json', 'package-lock.json', 'server.js', 'LICENSE',
    'scripts/read_pptx.py', 'scripts/pdf_to_png.py', 'scripts/ppt_export_png.ps1', 'scripts/align_words.py']) {
    fs.cpSync(path.join(repo, file), path.join(backend, file));
  }
  const extensions = {
    lib: /\.(?:js|py)$/,
    web: /\.(?:html|js|css|png|svg|woff2?)$/,
    templates: /\.(?:html|js|css|png|svg|json|ttf|woff2?|txt)$/,
  };
  for (const [folder, allowed] of Object.entries(extensions)) {
    fs.cpSync(path.join(repo, folder), path.join(backend, folder), {
      recursive: true,
      filter: file => {
        const entry = fs.lstatSync(file);
        const name = path.basename(file);
        // Local MiSans files may be present for a developer's own renders.
        if (/^MiSans(?:.*\.ttf|-LICENSE\.txt)$/i.test(name)) return false;
        return !name.startsWith('.') &&
          (entry.isDirectory() || (entry.isFile() && allowed.test(file)));
      },
    });
  }
}

function copyRuntime(resources, runtime) {
  const tools = bundledTools(runtime);
  const directories = [];
  if (tools.ffmpeg) directories.push('ffmpeg');
  if (tools.python) directories.push('python');
  for (const folder of directories) {
    fs.cpSync(path.join(runtime, folder), path.join(resources, 'runtime', folder), {
      recursive: true,
      filter: file => !fs.lstatSync(file).isSymbolicLink() &&
        !/^(?:\.env(?:\..*)?|\.git|__pycache__|\.npmrc)$/i.test(path.basename(file)),
    });
  }
}

async function afterPack({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== 'win32' || process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('请在 Windows 上使用 x64 Node.js 构建 Windows x64 桌面版。');
  }
  const resources = path.join(appOutDir, 'resources');
  const backend = path.join(resources, 'backend');
  copyRuntime(resources, path.join(__dirname, 'resources', 'runtime'));
  copyBackend(backend);

  // Install into the fresh output only. The normal node_modules tree is
  // needed for dynamic imports and the animation renderer's browser assets.
  const npm = process.env.npm_execpath ||
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  execFileSync(process.execPath, [npm, '--prefix', backend, 'ci', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: backend, stdio: 'inherit', windowsHide: true,
  });

  // Catch missing native dependencies before producing an installer.
  execFileSync(process.execPath, ['-e', "require('./node_modules/sharp'); require('./lib/web')"], {
    cwd: backend, stdio: 'inherit', windowsHide: true,
  });
}

module.exports = afterPack;
module.exports.copyBackend = copyBackend;
module.exports.copyRuntime = copyRuntime;
