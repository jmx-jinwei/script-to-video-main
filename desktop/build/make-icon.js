/**
 * 生成应用图标：SVG → 多尺寸 PNG → ICO（内嵌 PNG 的 Vista+ 格式）。
 * 运行：node desktop/build/make-icon.js
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const SIZES = [256, 128, 64, 48, 32, 16];

const SVG = `
<svg width="256" height="256" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#5b8def"/>
      <stop offset="1" stop-color="#8b5cf6"/>
    </linearGradient>
  </defs>
  <rect width="256" height="256" rx="56" fill="url(#g)"/>
  <rect x="10" y="10" width="236" height="236" rx="48" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="6"/>
  <circle cx="128" cy="128" r="72" fill="rgba(255,255,255,0.14)"/>
  <path d="M104 84 L180 128 L104 172 Z" fill="#ffffff"/>
</svg>`;

function pngToIco(images) {
  // images: [{ size, data(Buffer) }] — ICO 头 + 目录项 + PNG 数据
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  const blobs = [];
  let offset = 6 + 16 * images.length;

  for (const { size, data } of images) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    blobs.push(data);
    offset += data.length;
  }

  return Buffer.concat([header, ...entries, ...blobs]);
}

(async () => {
  const outDir = __dirname;
  const images = [];
  for (const size of SIZES) {
    const data = await sharp(Buffer.from(SVG), { density: 384 })
      .resize(size, size)
      .png()
      .toBuffer();
    images.push({ size, data });
    if (size === 256) fs.writeFileSync(path.join(outDir, 'icon.png'), data);
  }
  fs.writeFileSync(path.join(outDir, 'icon.ico'), pngToIco(images));
  console.log('icon.ico + icon.png written:', images.map(i => i.size).join('/'));
})();
