'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Bundles can provide FFmpeg, Python, both, or neither. Do not override a
// user's working PATH with a reference to a binary that isn't included.
function bundledTools(root) {
  const ffmpeg = path.join(root, 'ffmpeg', 'ffmpeg.exe');
  const ffprobe = path.join(root, 'ffmpeg', 'ffprobe.exe');
  const python = path.join(root, 'python', 'python.exe');
  const hasFFmpeg = fs.existsSync(path.dirname(ffmpeg));
  const hasPython = fs.existsSync(path.dirname(python));
  const binary = file => fs.statSync(file, { throwIfNoEntry: false })?.isFile();
  if (hasFFmpeg && !(binary(ffmpeg) && binary(ffprobe))) {
    throw new Error('内置 ffmpeg 目录必须同时提供 ffmpeg.exe 和 ffprobe.exe');
  }
  if (hasPython && !binary(python)) {
    throw new Error('内置 python 目录缺少 python.exe');
  }
  return {
    ffmpeg: hasFFmpeg && ffmpeg,
    ffprobe: hasFFmpeg && ffprobe,
    python: hasPython && python,
  };
}

function applyBundledTools(env, root) {
  const { ffmpeg, ffprobe, python } = bundledTools(root);
  if (ffmpeg) {
    env.FFMPEG_PATH = ffmpeg;
    env.FFPROBE_PATH = ffprobe;
  }
  if (python) {
    env.PYTHON_PATH = python;
    env.EDGE_TTS_MODULE = '1';
    delete env.EDGE_TTS_PATH;
  }
  if (ffmpeg && python) env.S2V_BUNDLED_RUNTIME = '1';
}

module.exports = { applyBundledTools, bundledTools };
