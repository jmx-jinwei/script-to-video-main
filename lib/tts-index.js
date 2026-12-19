/**
 * IndexTTS-2 本地语音合成 provider —— 通过 HTTP 服务对接（B站开源，
 * 中文情感配音质量目前社区第一梯队；支持 emotion 情绪控制）。
 *
 * 使用方式：
 *   1. 按上游文档安装 IndexTTS-2（https://github.com/index-tts/index-tts）
 *      并准备一个参考音色 wav（零样本克隆用）。
 *   2. 启动随附的服务脚本：python scripts/index_tts_server.py
 *      （默认 127.0.0.1:8777，可用 S2V_INDEX_TTS_URL 覆盖）。
 *   3. demo.yaml: voice_provider: index；分镜里的 emotion 会透传给服务端。
 *
 * 上游推理接口如有变动，只需调整本文件的请求体与服务脚本。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { resolveAll } = require('./deps');

function serverUrl() {
  return (process.env.S2V_INDEX_TTS_URL || 'http://127.0.0.1:8777').replace(/\/$/, '');
}

function emotionFor(config, wavPath) {
  try {
    const base = path.basename(wavPath, '.wav');
    const idx = parseInt(base.replace('p', ''), 10);
    const sp = path.join(config.projectDir, 'anim', 'scenes.json');
    if (fs.existsSync(sp)) {
      const pages = JSON.parse(fs.readFileSync(sp, 'utf-8')).pages || [];
      return pages[idx] ? (pages[idx].emotion || '') : '';
    }
  } catch { /* 可选 */ }
  return '';
}

async function generateChunkAudio(txtPath, wavPath, config) {
  const url = serverUrl();
  const text = fs.readFileSync(txtPath, 'utf-8').trim();
  const emotion = emotionFor(config, wavPath);
  let res;
  try {
    res = await fetch(url + '/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, emotion, voice: config.voice || 'default' }),
    });
  } catch (err) {
    throw new Error('无法连接 IndexTTS 服务（' + url + '）——请先启动 scripts/index_tts_server.py');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error('IndexTTS 服务错误 ' + res.status + ': ' + body.slice(0, 300));
  }
  const buf = Buffer.from(await res.arrayBuffer());
  execFileSync(resolveAll().ffmpeg || 'ffmpeg',
    ['-y', '-i', 'pipe:0', '-ar', String(config.audio_sample_rate || 44100), '-ac', '1', wavPath],
    { input: buf, stdio: 'pipe', windowsHide: true });
  // IndexTTS does not emit timed cues. Don't reuse a previous Edge voice's SRT.
  const srt = wavPath.replace(/\.wav$/, '.srt');
  if (fs.existsSync(srt)) fs.unlinkSync(srt);
  return wavPath;
}

async function generateAllAudio(config) {
  const files = fs.readdirSync(config.chunksDir).filter(f => /^p\d+\.txt$/.test(f));
  for (const file of files) {
    const txt = path.join(config.chunksDir, file);
    const wav = txt.replace(/\.txt$/, '.wav');
    await generateChunkAudio(txt, wav, config);
  }
  return files.length;
}

function checkDeps() {
  // HTTP 服务可用性在合成时才验证（启动与否由用户控制）
}

module.exports = { generateChunkAudio, generateAllAudio, checkDeps };
