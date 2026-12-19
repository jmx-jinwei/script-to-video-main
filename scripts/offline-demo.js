#!/usr/bin/env node
'use strict';

// A network-free build with a local three-note soundtrack. All data stays under
// output/, separate from the user's slide decks, scripts and web workspace.
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');
const yaml = require('js-yaml');
const deps = require('../lib/deps');
const { build } = require('../lib/build');

const pages = [
  ['01', 'Import your slides', 'Choose a presentation or a folder of images.', '#70ead5', 523],
  ['02', 'Record or narrate', 'Match one paragraph of narration to each slide.', '#ffbf7c', 659],
  ['03', 'Export your video', 'Check the captions and save a finished MP4.', '#a9bafe', 784],
];

function slide([number, heading, line, accent], index) {
  const bars = Array.from({ length: 30 }, (_, i) => {
    const h = Math.round(14 + 64 * (1 + Math.sin(i * .57 + index)) * (.28 + .72 * Math.sin(i * .24) ** 2));
    return '<rect x="' + (735 + i * 16) + '" y="' + (295 - h / 2) + '" width="7" height="' + h + '" rx="3.5" opacity="' + (i < 10 * (index + 1) ? 1 : .25) + '"/>';
  }).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
    <rect width="1280" height="720" fill="#101d30"/>
    <g font-family="Arial, sans-serif" fill="${accent}">
      <text x="76" y="88" font-size="21" font-weight="bold" letter-spacing="3">SCRIPT TO VIDEO</text>
      <text x="1192" y="88" font-size="21" text-anchor="end">${number} / 03</text>
      <text x="72" y="316" font-size="58" fill="#f4f8ff" font-weight="bold">${heading}</text>
      <text x="76" y="394" font-size="25" fill="#b9cce3">${line}</text>
      ${bars}
      <rect x="76" y="528" width="1128" height="5" opacity=".2"/>
      <rect x="76" y="528" width="${376 * (index + 1)}" height="5"/>
    </g></svg>`);
}

async function demo() {
  const { ffmpeg } = deps.init();
  if (!ffmpeg) throw new Error('请先安装 FFmpeg，或在 .env 中设置 FFMPEG_PATH。');
  const dir = path.resolve('output', 'offline-demo');
  for (const part of ['slides', 'audio']) fs.mkdirSync(path.join(dir, part), { recursive: true });
  fs.writeFileSync(path.join(dir, 'narration.txt'), pages.map(p => p[2]).join('\n\n') + '\n');
  fs.writeFileSync(path.join(dir, 'demo.yaml'), yaml.dump({
    name: 'quickstart', resolution: [1280, 720], fps: 24, preset: 'veryfast',
    voice_provider: 'recorded', transition: 'fade', transition_duration: 0.35,
    tail_silence: 0.6, kenburns: false, multi_shot: false, sfx: true,
    subtitles: { enabled: true, burn_in: true, max_chars_per_line: 56, style: { size: 32, font: 'Arial' } },
  }));
  for (const [i, p] of pages.entries()) {
    await sharp(slide(p, i)).png().toFile(path.join(dir, 'slides', 'slide-0' + i + '.png'));
    execFileSync(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i',
      'sine=frequency=' + p[4] + ':duration=3.2:sample_rate=44100',
      '-af', 'afade=t=in:d=0.04,afade=t=out:st=0.1:d=1.5,volume=0.42',
      path.join(dir, 'audio', 'p0' + i + '.wav')], { windowsHide: true });
  }
  const video = path.join(dir, 'output', 'quickstart.mp4');
  await build(dir, { embedded: true });
  execFileSync(ffmpeg, ['-v', 'error', '-xerror', '-i', video, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'], { windowsHide: true });
  console.log('音视频解码检查通过。演示音轨为合成提示音。');
}

demo().catch(error => {
  console.error(error.stderr?.toString() || error.message);
  process.exitCode = 1;
});
