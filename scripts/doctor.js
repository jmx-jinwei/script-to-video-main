#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const deps = require('../lib/deps');
const tools = deps.init();
const status = deps.checkDeps();

function show(label, found, remedy, required = false) {
  console.log((found ? '[OK] ' : required ? '[缺少] ' : '[可选] ') +
    label + (found ? '' : '    ' + remedy));
  if (!found && required) process.exitCode = 1;
}

function probe(exe, args) {
  if (!exe) return '';
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return r.status === 0 ? r.stdout : '';
}

console.log('视频合成');
show('Node.js ' + process.versions.node, Number(process.versions.node.split('.')[0]) >= 20, '安装 Node.js 20 或以上版本。', true);
let sharpReady = false;
try { sharpReady = !!require('sharp').versions.sharp; } catch {}
show('Sharp 图像处理', sharpReady, '在项目目录运行 npm ci。', true);
show('FFmpeg', status.ffmpeg, '将 ffmpeg 加到 PATH 或设置 FFMPEG_PATH。', true);
if (status.ffmpeg) {
  const filters = probe(tools.ffmpeg, ['-hide_banner', '-filters']);
  const encoders = probe(tools.ffmpeg, ['-hide_banner', '-encoders']);
  show('H.264 与 AAC 编码器', /\blibx264\b/.test(encoders) && /\baac\b/.test(encoders), '需要含 libx264 和 aac 的 FFmpeg。', true);
  show('视频转场', /\bxfade\b/.test(filters), '需要带 xfade 的 FFmpeg。', true);
  show('字幕烧录', /\bsubtitles\b/.test(filters), '选择含 libass 的 FFmpeg 或使用外挂字幕。');
}
console.log('\n在线配音、PPTX 和 HTML 动画');
show('Python', status.python, '安装 Python 3，并配置 PYTHON_PATH。');
show('Edge TTS', status.edgeTts, '运行 python -m pip install -r requirements.txt 或在 CLI 使用 recorded。');
for (const [name, module] of [['PPTX 文本解析','pptx'], ['PDF 渲染','fitz, PIL']]) {
  show(name, !!probe(tools.python, ['-c', 'import ' + module + '; print(1)']), '运行 python -m pip install -r requirements.txt。');
}
show('LibreOffice', status.soffice, '设置 SOFFICE_PATH。Windows 也可用已安装的 PowerPoint。');
let chromium = process.env.S2V_CHROMIUM_PATH;
try { chromium ||= require('playwright-core').chromium.executablePath(); } catch {}
show('Chromium', chromium && fs.existsSync(chromium), '运行 npx playwright-core install chromium 或设置 S2V_CHROMIUM_PATH。');
console.log('\n网页工作目录  ' + path.resolve(process.env.S2V_WORKSPACE || path.join(__dirname, '..', 'web-workspace')));
console.log('检查仅验证本地依赖，不会发送讲稿或测试在线账户。');
