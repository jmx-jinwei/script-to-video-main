'use strict';

// No network, paid API, real voice, presentation or browser required.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');
const yaml = require('js-yaml');
const { resolveAll } = require('../lib/deps');
const { loadConfig } = require('../lib/config');
const { importSlides } = require('../lib/import-slides');
const { getAudioDuration } = require('../lib/timings');
const cli = path.resolve(__dirname, '../bin/s2v.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's2v 测试-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 2 }));
  return root;
}

test('discovery accepts a directory or installation root and supports python -m edge_tts', t => {
  const root = fixture(t);
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const exe = name => path.join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
  for (const name of ['ffmpeg', 'ffprobe']) fs.writeFileSync(exe(name), '');
  const script = "const d=require('./lib/deps'); console.log(JSON.stringify([d.resolveAll(), d.edgeTtsSpawn()]))";
  for (const dir of [root, bin, exe('ffmpeg')]) {
    const env = { ...process.env, FFMPEG_BIN: dir, FFMPEG_PATH: '', FFPROBE_PATH: '',
      PYTHON_PATH: process.execPath, EDGE_TTS_MODULE: '1' };
    const [tools, spawn] = JSON.parse(execFileSync(process.execPath, ['-e', script],
      { env, cwd: path.dirname(__dirname), encoding: 'utf8' }));
    assert.equal(tools.ffmpeg, exe('ffmpeg'));
    assert.equal(tools.ffprobe, exe('ffprobe'));
    assert.deepEqual(spawn, [process.execPath, ['-m', 'edge_tts']]);
  }
});

test('absolute config paths, natural image order, awaited conversions and Windows line endings', async t => {
  const root = fixture(t);
  const cfg = path.join(root, 'custom.yaml');
  const slides = path.join(root, 'source images');
  fs.mkdirSync(slides);
  fs.writeFileSync(cfg, yaml.dump({ slides_dir: slides, resolution: '320X180' }));
  fs.writeFileSync(path.join(root, 'narration.txt'), 'First slide.\r\n\r\nSecond slide.\r\n');
  const image = width => sharp({ create: { width, height: 360, channels: 3, background: '#126bb1' } });
  await image(640).webp().toFile(path.join(slides, '10.webp'));
  await image(620).jpeg().toFile(path.join(slides, '2.jpg'));
  const config = loadConfig(root, { config: cfg });
  assert.deepEqual(config.resolution, [320, 180]);
  assert.throws(() => loadConfig(root, { resolution: 'bad' }), /resolution/);
  assert.equal(await importSlides(root, { config: cfg }), 2);
  for (const [index, width] of [620, 640].entries()) {
    const info = await sharp(fs.readFileSync(path.join(config.slidesDir, 'slide-0' + index + '.png'))).metadata();
    assert.equal(info.format, 'png');
    assert.equal(info.width, width);
  }
  const log = execFileSync(process.execPath, [cli, 'qa', root, '--config', cfg], { encoding: 'utf8' });
  assert.match(log, /2 slides match 2 narration chunks/);
});

test('IndexTTS mock, three-page render, transition times and custom output folder', async t => {
  const ffmpeg = resolveAll().ffmpeg;
  if (!ffmpeg) return t.skip('FFmpeg unavailable');
  const root = fixture(t);
  const slides = path.join(root, 'slides');
  fs.mkdirSync(slides);
  fs.writeFileSync(path.join(root, 'narration.txt'), 'One.\r\n\r\nTwo.\r\n\r\nThree.');
  fs.writeFileSync(path.join(root, 'demo.yaml'), yaml.dump({
    name: 'demo-clip', voice_provider: 'index', resolution: [320, 180], kenburns: false,
    transition_duration: 0.2, tail_silence: 0.2, background_music: 'calm', loudnorm: false,
  }));
  const tone = execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-f', 'wav', 'pipe:1']);
  const spoken = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    spoken.push(JSON.parse(init.body).text);
    return new Response(tone, { headers: { 'Content-Type': 'audio/wav' } });
  });
  for (const [index, background] of ['#127ea1', '#276318', '#d64e34'].entries()) {
    await sharp({ create: { width: 640, height: 360, channels: 3, background } })
      .png().toFile(path.join(slides, index + '.png'));
  }
  const output = path.join(root, 'custom output', 'video.mp4');
  await require('../lib/build').build(root, { embedded: true, subtitles: true, output });
  assert.deepEqual(spoken, ['One.', 'Two.', 'Three.']);
  assert.equal(getAudioDuration(path.join(root, 'output/chunks/p01.wav')), 1);
  const graph = fs.readFileSync(path.join(root, 'output/filter.txt'), 'utf8');
  assert.match(graph, /adelay=1000:all=1/);
  assert.match(graph, /adelay=2000:all=1/);
  assert.ok(fs.statSync(output).size > 0);
  execFileSync(ffmpeg, ['-v', 'error', '-xerror', '-i', output, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-']);
});
