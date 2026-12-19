'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { applyBundledTools } = require('../runtime');
const { copyBackend, copyRuntime } = require('../after-pack');

function fixture(t) {
  const tmp = fs.realpathSync(os.tmpdir());
  const folder = fs.mkdtempSync(path.join(tmp, 's2v-desktop-'));
  t.after(() => {
    if (path.dirname(fs.realpathSync(folder)) !== tmp) throw new Error('Unexpected test path');
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

test('package current server, templates and scripts without workspace or secrets', t => {
  const backend = path.join(fixture(t), 'backend');
  copyBackend(backend);
  const root = path.resolve(__dirname, '../..');
  for (const name of ['server.js', 'package.json', 'package-lock.json', 'lib/web.js', 'lib/web-worker.js',
    'lib/anim-runtimes.js', 'web/index.html', 'templates/anim/title.html', 'templates/anim/assets/lottie/manifest.json',
    'scripts/ppt_export_png.ps1', 'scripts/pdf_to_png.py', 'scripts/read_pptx.py', 'scripts/align_words.py']) {
    assert.deepEqual(fs.readFileSync(path.join(backend, name)), fs.readFileSync(path.join(root, name)), name);
  }
  for (const name of ['.env', '.npmrc', 'web-workspace', 'desktop', 'output', 'node_modules',
    'templates/anim/MiSans-LICENSE.txt']) {
    assert.equal(fs.existsSync(path.join(backend, name)), false, name);
  }
  assert.equal(fs.readdirSync(path.join(backend, 'templates/anim/fonts'))
    .some(file => /^MiSans.*\.ttf$/i.test(file)), false);
});

test('no runtime leaves system dependencies intact, incomplete bundles are rejected', t => {
  const root = fixture(t);
  const overrides = { EDGE_TTS_PATH: 'edge-tts', SOFFICE_PATH: 'soffice', PYTHON_PATH: 'python3' };
  const env = { ...overrides };
  applyBundledTools(env, root);
  assert.deepEqual(env, overrides);
  fs.mkdirSync(path.join(root, 'ffmpeg'));
  fs.writeFileSync(path.join(root, 'ffmpeg', 'ffmpeg.exe'), '');
  assert.throws(() => applyBundledTools(env, root), /ffprobe/);
  fs.writeFileSync(path.join(root, 'ffmpeg', 'ffprobe.exe'), '');
  applyBundledTools(env, root);
  assert.equal(env.FFMPEG_PATH, path.join(root, 'ffmpeg', 'ffmpeg.exe'));
  assert.equal(env.PYTHON_PATH, overrides.PYTHON_PATH);
  assert.equal(env.S2V_BUNDLED_RUNTIME, undefined);
});

test('embedded Python uses module mode and only selected runtime directories are staged', t => {
  const root = fixture(t);
  const resources = path.join(root, 'output');
  for (const name of ['ffmpeg/ffmpeg.exe', 'ffmpeg/ffprobe.exe', 'python/python.exe', 'python/.env', 'secret.txt']) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  copyRuntime(resources, root);
  const runtime = path.join(resources, 'runtime');
  const env = { EDGE_TTS_PATH: 'edge-tts', SOFFICE_PATH: 'soffice' };
  applyBundledTools(env, runtime);
  assert.equal(env.S2V_BUNDLED_RUNTIME, '1');
  assert.equal(env.EDGE_TTS_MODULE, '1');
  assert.equal(env.EDGE_TTS_PATH, undefined);
  assert.equal(env.SOFFICE_PATH, 'soffice');
  assert.equal(env.PYTHON_PATH, path.join(runtime, 'python', 'python.exe'));
  assert.equal(fs.existsSync(path.join(runtime, 'python', '.env')), false);
  assert.equal(fs.existsSync(path.join(runtime, 'secret.txt')), false);
});
