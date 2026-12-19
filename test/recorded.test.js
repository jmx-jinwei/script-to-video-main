'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { loadConfig } = require('../lib/config');
const { resolveAll } = require('../lib/deps');
const { preprocess } = require('../lib/preprocess');
const { generateAllAudio } = require('../lib/tts');
const { calculateTimings, getAudioDuration } = require('../lib/timings');
const { buildCues, parseSrt } = require('../lib/subtitles');

const { ffmpeg } = resolveAll();
const hasFfmpeg = ffmpeg && spawnSync(ffmpeg, ['-version'], { windowsHide: true }).status === 0;
const withFfmpeg = { skip: hasFfmpeg ? false : 'FFmpeg is unavailable' };
const cue = '1\n00:00:00,010 --> 00:00:00,180\n字幕内容\n';

function project(t, text = '第一页。\n\n第二页。') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's2v 录音 & '));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const source = file => path.join(root, 'audio', file);
  const chunk = file => path.join(root, 'output', 'chunks', file);
  fs.mkdirSync(source(''));
  fs.writeFileSync(path.join(root, 'narration.txt'), text);
  fs.writeFileSync(path.join(root, 'demo.yaml'), 'voice_provider: recorded\naudio_sample_rate: 16000\ntail_silence: 0.1\n');
  const config = loadConfig(root);
  preprocess(config);
  return { config, source, chunk };
}

function tone(file, duration = 0.25) {
  execFileSync(ffmpeg, [
    '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i',
    'sine=frequency=550:sample_rate=44100', '-ac', '2', '-t', String(duration), file,
  ], { windowsHide: true });
}

test('recorded preflights missing pages, duplicates and malformed subtitles before touching old audio', async t => {
  const { config, source, chunk } = project(t);
  fs.writeFileSync(chunk('p00.wav'), 'cached');
  fs.writeFileSync(source('p00.wav'), 'placeholder');
  await assert.rejects(generateAllAudio(config), /audio\/p01\.wav.*audio\/p01\.mp3/);
  fs.writeFileSync(source('p00.mp3'), 'duplicate');
  await assert.rejects(generateAllAudio(config), /录音重复/);
  fs.unlinkSync(source('p00.mp3'));
  fs.writeFileSync(source('p00.srt'), 'invalid');
  await assert.rejects(generateAllAudio(config), /p00\.srt/);
  assert.equal(fs.readFileSync(chunk('p00.wav'), 'utf8'), 'cached');
});

test('recorded imports WAV, MP3 and optional per-page SRT without reusing TTS data', withFfmpeg, async t => {
  const { config, source, chunk } = project(t);
  tone(source('p00.wav'));
  tone(source('p01.mp3'), 0.4);
  fs.writeFileSync(source('p00.srt'), cue);
  const original = fs.readFileSync(source('p00.wav'));
  const originalTime = fs.statSync(source('p00.wav')).mtimeMs;
  for (const base of ['p00', 'p01']) {
    fs.writeFileSync(chunk(base + '.wav'), 'old TTS');
    fs.writeFileSync(chunk(base + '.srt'), 'old captions');
  }
  assert.equal(await generateAllAudio(config), 2);
  const timings = calculateTimings(config);
  assert.ok(Math.abs(timings[0].audio_duration - 0.25) < 0.01);
  assert.ok(Math.abs(timings[1].audio_duration - 0.4) < 0.04);
  const wav = fs.readFileSync(chunk('p00.wav'));
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.deepEqual(fs.readFileSync(source('p00.wav')), original);
  assert.equal(fs.statSync(source('p00.wav')).mtimeMs, originalTime);
  assert.equal(fs.readFileSync(source('p00.srt'), 'utf8'), cue);
  assert.equal(fs.readFileSync(chunk('p00.srt'), 'utf8'), cue);
  assert.ok(!fs.existsSync(chunk('p01.srt')));
  assert.deepEqual(buildCues(config).map(c => c.text), ['字幕内容', '第二页。']);
  assert.ok(fs.statSync(chunk('p00.wav')).mtimeMs <= fs.statSync(chunk('p00.txt')).mtimeMs);
  assert.ok(getAudioDuration(chunk('tail-silence.wav')) > 0);
  tone(source('p00.wav'), 0.6);
  fs.unlinkSync(source('p00.srt'));
  await generateAllAudio(config);
  assert.equal(getAudioDuration(chunk('p00.wav')), 0.6);
  assert.ok(!fs.existsSync(chunk('p00.srt')));
});

test('a damaged later recording leaves earlier cached audio intact', withFfmpeg, async t => {
  const { config, source, chunk } = project(t);
  tone(source('p00.wav'));
  fs.writeFileSync(source('p01.wav'), 'not a WAV');
  fs.writeFileSync(chunk('p00.wav'), 'old TTS');
  await assert.rejects(generateAllAudio(config), /录音导入失败.*p01\.wav/);
  assert.equal(fs.readFileSync(chunk('p00.wav'), 'utf8'), 'old TTS');
  assert.ok(!fs.readdirSync(config.chunksDir).some(name => name.startsWith('.recorded-')));
});

test('recorded podcast merges turns, the gap and fallback text at the correct time', withFfmpeg, async t => {
  const { config, source, chunk } = project(t, 'A: 你好。\nB: 再见。');
  config.podcast = { gap_ms: 100 };
  tone(source('p00-t00.wav'));
  tone(source('p00-t01.wav'));
  fs.writeFileSync(source('p00-t00.srt'), cue);
  assert.equal(await generateAllAudio(config), 2);
  assert.ok(Math.abs(getAudioDuration(chunk('p00.wav')) - 0.6) < 0.001);
  const cues = parseSrt(fs.readFileSync(chunk('p00.srt'), 'utf8'));
  assert.deepEqual(cues.map(c => c.text), ['字幕内容', '再见。']);
  assert.equal(cues[1].start, 0.35);
  for (const base of ['p00', 'p00-t00', 'p00-t01']) {
    assert.ok(fs.statSync(chunk(base + '.wav')).mtimeMs <= fs.statSync(chunk(base + '.txt')).mtimeMs);
  }
});
