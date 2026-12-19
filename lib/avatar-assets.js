/**
 * Podcast placeholder asset generator — draws flat cartoon host avatars in
 * selectable styles (classic / cat / panda / robot / bunny), each with the
 * four pose frames (idle / listen / blink / gesture), plus desk bar, mic and
 * slide backdrops, via sharp's SVG renderer.
 *
 * 嘴部约定（重要）：所有姿态帧都【不画嘴】—— 口型叠加层
 * (mouth-open/half/closed.png, 240x140 画布、嘴部居中) 是唯一的嘴，
 * 默认 rel {x:0.5, y:0.405, w:0.21} 正对 800x1000 形象的 (400,405)。
 * 自定义风格也必须把嘴区留在 (400,405) 附近。
 *
 * Used by `s2v init --podcast` and `s2v avatars --style ...`.
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const chalk = require('chalk');

const PALETTES = [
  { name: '小蓝', body: '#4E9DD4', dark: '#2F6E9E', bg1: '#EAF4FB', bg2: '#CBE3F4' },
  { name: '小橘', body: '#F2846B', dark: '#C65A44', bg1: '#FDF1EC', bg2: '#F9DACD' },
  { name: '小绿', body: '#5BB98C', dark: '#3C8F68', bg1: '#EDF8F1', bg2: '#D2ECDD' },
  { name: '小紫', body: '#9B7EDE', dark: '#6F56AE', bg1: '#F3EFFB', bg2: '#E0D6F5' },
  { name: '小粉', body: '#E27D9A', dark: '#B95576', bg1: '#FCF0F4', bg2: '#F6D7E2' },
];

const STROKE = '#232B3A';

// ── 共享部件 ─────────────────────────────────────────────────────────────────

const shadow = `<ellipse cx="400" cy="972" rx="260" ry="26" fill="#1F2937" opacity="0.18"/>`;

function bodyBlock(color, { metal = false } = {}) {
  const fill = metal ? '#AEBBD0' : color;
  const chest = metal
    ? `<circle cx="400" cy="700" r="34" fill="${color}" stroke="${STROKE}" stroke-width="10"/>
  <rect x="392" y="545" width="16" height="110" rx="8" fill="#8B99B3"/>`
    : `<path d="M 315 566 Q 400 652 485 566 L 476 553 Q 400 618 324 553 Z" fill="#EAF0F7" stroke="${STROKE}" stroke-width="10"/>`;
  return `<rect x="350" y="468" width="100" height="102" fill="${fill}" stroke="${STROKE}" stroke-width="14"/>
  <rect x="135" y="545" width="530" height="455" rx="230" fill="${fill}" stroke="${STROKE}" stroke-width="14"/>
  ${chest}`;
}

function headset() {
  return `<path d="M 208 300 A 196 196 0 0 1 592 300" fill="none" stroke="#2A3242" stroke-width="30" stroke-linecap="round"/>
  <rect x="158" y="252" width="84" height="150" rx="34" fill="#2A3242"/>
  <rect x="558" y="252" width="84" height="150" rx="34" fill="#2A3242"/>
  <path d="M 208 348 Q 232 428 292 444" fill="none" stroke="#2A3242" stroke-width="13" stroke-linecap="round"/>
  <ellipse cx="306" cy="447" rx="19" ry="14" fill="#2A3242" transform="rotate(-18 306 447)"/>
  <ellipse cx="302" cy="443" rx="7" ry="5" fill="#4A5570" transform="rotate(-18 302 443)"/>`;
}

function blush() {
  return `<circle cx="272" cy="372" r="27" fill="#FFFFFF" opacity="0.22"/>
  <circle cx="528" cy="372" r="27" fill="#FFFFFF" opacity="0.22"/>`;
}

function armRaised(color) {
  return `<g transform="rotate(-14 686 712)">
  <rect x="642" y="430" width="94" height="290" rx="47" fill="${color}" stroke="${STROKE}" stroke-width="14"/>
  <circle cx="689" cy="438" r="50" fill="${color}" stroke="${STROKE}" stroke-width="14"/>
  </g>`;
}

/** 眼睛三态：睁眼 / 眨眼（下垂弧）/ 听者（上弯笑眼） */
function eyesPair(kind, drawOpen) {
  if (kind === 'blink') {
    return `<path d="M 296 304 Q 315 316 334 304" fill="none" stroke="${STROKE}" stroke-width="14" stroke-linecap="round"/>
  <path d="M 466 304 Q 485 316 504 304" fill="none" stroke="${STROKE}" stroke-width="14" stroke-linecap="round"/>`;
  }
  if (kind === 'listen') {
    return `<path d="M 296 302 Q 315 284 334 302" fill="none" stroke="${STROKE}" stroke-width="15" stroke-linecap="round"/>
  <path d="M 466 302 Q 485 284 504 302" fill="none" stroke="${STROKE}" stroke-width="15" stroke-linecap="round"/>`;
  }
  return drawOpen;
}

const brows = `<path d="M 290 260 Q 315 248 340 260" fill="none" stroke="${STROKE}" stroke-width="11" stroke-linecap="round"/>
  <path d="M 460 260 Q 485 248 510 260" fill="none" stroke="${STROKE}" stroke-width="11" stroke-linecap="round"/>`;

function glassesOrLashes({ glasses, lashes }) {
  if (glasses) {
    return `<circle cx="315" cy="300" r="37" fill="none" stroke="${STROKE}" stroke-width="9"/>
  <circle cx="485" cy="300" r="37" fill="none" stroke="${STROKE}" stroke-width="9"/>
  <path d="M 352 296 Q 400 288 448 296" fill="none" stroke="${STROKE}" stroke-width="9"/>`;
  }
  if (lashes) {
    return `<path d="M 288 284 L 274 272" stroke="${STROKE}" stroke-width="8" stroke-linecap="round"/>
  <path d="M 281 298 L 265 294" stroke="${STROKE}" stroke-width="8" stroke-linecap="round"/>
  <path d="M 288 314 L 275 324" stroke="${STROKE}" stroke-width="8" stroke-linecap="round"/>
  <path d="M 512 284 L 526 272" stroke="${STROKE}" stroke-width="8" stroke-linecap="round"/>
  <path d="M 519 298 L 535 294" stroke="${STROKE}" stroke-width="8" stroke-linecap="round"/>
  <path d="M 512 314 L 525 324" stroke="${STROKE}" stroke-width="8" stroke-linecap="round"/>`;
  }
  return '';
}

function wrapPose(inner, { listening }) {
  return listening ? `<g transform="rotate(-3 400 520)">\n${inner}\n  </g>` : inner;
}

// ── 各风格的头部/五官 ────────────────────────────────────────────────────────

function classicHead(palette, pose, opts) {
  const openEyes = `<circle cx="315" cy="300" r="21" fill="${STROKE}"/>
  <circle cx="485" cy="300" r="21" fill="${STROKE}"/>
  <circle cx="322" cy="291" r="7" fill="#FFFFFF"/>
  <circle cx="492" cy="291" r="7" fill="#FFFFFF"/>
  <circle cx="309" cy="307" r="4" fill="#FFFFFF" opacity="0.7"/>
  <circle cx="479" cy="307" r="4" fill="#FFFFFF" opacity="0.7"/>`;
  const face = `${headset()}
  ${eyesPair(pose, openEyes)}
  ${brows}
  ${glassesOrLashes(opts)}
  ${blush()}`;
  return { behind: '', face: wrapPose(face, { listening: pose === 'listen' }), bodyOpts: {} };
}

function catHead(palette, pose) {
  const ears = `<path d="M 252 208 L 272 62 L 386 152 Z" fill="${palette.body}" stroke="${STROKE}" stroke-width="14"/>
  <path d="M 548 208 L 528 62 L 414 152 Z" fill="${palette.body}" stroke="${STROKE}" stroke-width="14"/>
  <path d="M 288 178 L 297 106 L 356 156 Z" fill="#F6C6CF" stroke="none"/>
  <path d="M 512 178 L 503 106 L 444 156 Z" fill="#F6C6CF" stroke="none"/>`;
  const openEyes = `<circle cx="315" cy="298" r="22" fill="${STROKE}"/>
  <circle cx="485" cy="298" r="22" fill="${STROKE}"/>
  <circle cx="323" cy="289" r="8" fill="#FFFFFF"/>
  <circle cx="493" cy="289" r="8" fill="#FFFFFF"/>
  <ellipse cx="315" cy="305" rx="7" ry="10" fill="#7DE8FF" opacity="0.85"/>
  <ellipse cx="485" cy="305" rx="7" ry="10" fill="#7DE8FF" opacity="0.85"/>`;
  const whiskers = `<path d="M 268 352 L 182 340" stroke="${STROKE}" stroke-width="9" stroke-linecap="round"/>
  <path d="M 266 374 L 176 374" stroke="${STROKE}" stroke-width="9" stroke-linecap="round"/>
  <path d="M 268 396 L 184 408" stroke="${STROKE}" stroke-width="9" stroke-linecap="round"/>
  <path d="M 532 352 L 618 340" stroke="${STROKE}" stroke-width="9" stroke-linecap="round"/>
  <path d="M 534 374 L 624 374" stroke="${STROKE}" stroke-width="9" stroke-linecap="round"/>
  <path d="M 532 396 L 616 408" stroke="${STROKE}" stroke-width="9" stroke-linecap="round"/>`;
  const nose = `<path d="M 384 350 L 416 350 L 400 372 Z" fill="#E27D9A" stroke="${STROKE}" stroke-width="8"/>`;
  const face = `${headset()}
  ${eyesPair(pose, openEyes)}
  ${nose}
  ${whiskers}
  ${blush()}`;
  return { behind: ears, face: wrapPose(face, { listening: pose === 'listen' }), bodyOpts: {} };
}

function pandaHead(palette, pose) {
  const ears = `<circle cx="252" cy="172" r="58" fill="#2A3242" stroke="${STROKE}" stroke-width="12"/>
  <circle cx="548" cy="172" r="58" fill="#2A3242" stroke="${STROKE}" stroke-width="12"/>`;
  const patch = `<ellipse cx="315" cy="300" rx="52" ry="62" fill="#2A3242" transform="rotate(-14 315 300)"/>
  <ellipse cx="485" cy="300" rx="52" ry="62" fill="#2A3242" transform="rotate(14 485 300)"/>`;
  const openEyes = `${patch}
  <circle cx="318" cy="298" r="17" fill="#FFFFFF"/>
  <circle cx="482" cy="298" r="17" fill="#FFFFFF"/>
  <circle cx="320" cy="300" r="9" fill="${STROKE}"/>
  <circle cx="480" cy="300" r="9" fill="${STROKE}"/>
  <circle cx="323" cy="295" r="4" fill="#FFFFFF"/>
  <circle cx="483" cy="295" r="4" fill="#FFFFFF"/>`;
  const blinkEyes = `${patch}
  <path d="M 300 300 Q 318 312 336 300" fill="none" stroke="#FFFFFF" stroke-width="11" stroke-linecap="round"/>
  <path d="M 464 300 Q 482 312 500 300" fill="none" stroke="#FFFFFF" stroke-width="11" stroke-linecap="round"/>`;
  const listenEyes = `${patch}
  <path d="M 300 302 Q 318 288 336 302" fill="none" stroke="#FFFFFF" stroke-width="11" stroke-linecap="round"/>
  <path d="M 464 302 Q 482 288 500 302" fill="none" stroke="#FFFFFF" stroke-width="11" stroke-linecap="round"/>`;
  const eyes = pose === 'blink' ? blinkEyes : pose === 'listen' ? listenEyes : openEyes;
  const nose = `<path d="M 384 352 L 416 352 L 400 374 Z" fill="#2A3242"/>`;
  const face = `${headset()}
  ${eyes}
  ${nose}`;
  return { behind: ears, face: wrapPose(face, { listening: pose === 'listen' }), bodyOpts: {} };
}

function robotHead(palette, pose) {
  const head = `<rect x="235" y="135" width="330" height="330" rx="64" fill="#C3CEDF" stroke="${STROKE}" stroke-width="14"/>
  <path d="M 262 205 L 538 205" stroke="#9AA7BF" stroke-width="8"/>
  <line x1="400" y1="135" x2="400" y2="70" stroke="${STROKE}" stroke-width="12"/>
  <circle cx="400" cy="58" r="16" fill="${palette.body}" stroke="${STROKE}" stroke-width="10"/>`;
  const led = '#7DE8FF';
  const openEyes = `<rect x="272" y="268" width="86" height="52" rx="16" fill="${led}" stroke="${STROKE}" stroke-width="10"/>
  <rect x="442" y="268" width="86" height="52" rx="16" fill="${led}" stroke="${STROKE}" stroke-width="10"/>
  <circle cx="298" cy="286" r="7" fill="#FFFFFF" opacity="0.9"/>
  <circle cx="468" cy="286" r="7" fill="#FFFFFF" opacity="0.9"/>`;
  const blinkEyes = `<rect x="272" y="290" width="86" height="12" rx="6" fill="${led}" stroke="${STROKE}" stroke-width="8"/>
  <rect x="442" y="290" width="86" height="12" rx="6" fill="${led}" stroke="${STROKE}" stroke-width="8"/>`;
  const listenEyes = `<path d="M 280 300 Q 315 272 350 300" fill="none" stroke="${led}" stroke-width="16" stroke-linecap="round"/>
  <path d="M 450 300 Q 485 272 520 300" fill="none" stroke="${led}" stroke-width="16" stroke-linecap="round"/>`;
  const eyes = pose === 'blink' ? blinkEyes : pose === 'listen' ? listenEyes : openEyes;
  const face = `${headset()}
  ${head}
  ${eyes}`;
  return { behind: '', face: wrapPose(face, { listening: pose === 'listen' }), bodyOpts: { metal: true } };
}

function bunnyHead(palette, pose) {
  const ears = `<g transform="rotate(-8 318 240)"><ellipse cx="318" cy="130" rx="44" ry="135" fill="${palette.body}" stroke="${STROKE}" stroke-width="14"/>
  <ellipse cx="318" cy="140" rx="21" ry="95" fill="#F6C6CF"/></g>
  <g transform="rotate(8 482 240)"><ellipse cx="482" cy="130" rx="44" ry="135" fill="${palette.body}" stroke="${STROKE}" stroke-width="14"/>
  <ellipse cx="482" cy="140" rx="21" ry="95" fill="#F6C6CF"/></g>`;
  const openEyes = `<circle cx="315" cy="300" r="21" fill="${STROKE}"/>
  <circle cx="485" cy="300" r="21" fill="${STROKE}"/>
  <circle cx="322" cy="291" r="7" fill="#FFFFFF"/>
  <circle cx="492" cy="291" r="7" fill="#FFFFFF"/>`;
  const nose = `<path d="M 386 352 L 414 352 L 400 372 Z" fill="#F6C6CF" stroke="${STROKE}" stroke-width="8"/>`;
  const face = `${headset()}
  ${eyesPair(pose, openEyes)}
  ${brows}
  ${nose}
  ${blush()}`;
  return { behind: ears, face: wrapPose(face, { listening: pose === 'listen' }), bodyOpts: {} };
}

const STYLES = {
  classic: { label: '经典主持（耳机 + Boom麦，眼镜/睫毛区分角色）', draw: classicHead },
  cat: { label: '猫咪主播（三角耳 + 胡须）', draw: catHead },
  panda: { label: '熊猫主播（黑耳 + 眼斑）', draw: pandaHead },
  robot: { label: '机器人主播（方头 + LED眼 + 天线）', draw: robotHead },
  bunny: { label: '兔子主播（长耳）', draw: bunnyHead },
};

function characterSvg(styleKey, palette, pose, opts = {}) {
  const style = STYLES[styleKey] || STYLES.classic;
  const { behind, face, bodyOpts } = style.draw(palette, pose, opts);
  const arm = pose === 'gesture' ? armRaised(bodyOpts.metal ? '#AEBBD0' : palette.body) : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000">
  ${shadow}
  ${behind}
  ${bodyBlock(palette.body, bodyOpts)}
  <circle cx="400" cy="330" r="200" fill="${styleKey === 'panda' ? '#F5F7FA' : bodyOpts.metal ? '#C3CEDF' : palette.body}" stroke="${STROKE}" stroke-width="14" ${styleKey === 'robot' ? 'opacity="0"' : ''}/>
  ${face}
  ${arm}
</svg>`;
}

/** 口型三态：240x140 画布，嘴部居中 (120,70)——形象帧不画嘴，口型层是唯一的嘴 */
function mouthSvg(kind) {
  if (kind === 'open') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140">
  <ellipse cx="120" cy="70" rx="56" ry="38" fill="#8F3D2C" stroke="${STROKE}" stroke-width="10"/>
  <ellipse cx="120" cy="86" rx="28" ry="14" fill="#CE7261"/>
</svg>`;
  }
  if (kind === 'half') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140">
  <ellipse cx="120" cy="70" rx="56" ry="20" fill="#8F3D2C" stroke="${STROKE}" stroke-width="10"/>
</svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140">
  <path d="M 58 66 Q 120 86 182 66" fill="none" stroke="${STROKE}" stroke-width="16" stroke-linecap="round"/>
</svg>`;
}

/**
 * 生成一位说话人的形象素材（指定风格）：
 * dir/idle.png + listen.png + blink.png + gesture.png + mouth-{open,half,closed}.png
 * 偶数 paletteIndex 在 classic 风格下戴眼镜，奇数位有睫毛
 */
async function generateAvatarAssets(dir, paletteIndex = 0, style = 'classic') {
  const palette = PALETTES[paletteIndex % PALETTES.length];
  fs.mkdirSync(dir, { recursive: true });
  const opts = { glasses: style === 'classic' && paletteIndex % 2 === 0, lashes: style === 'classic' && paletteIndex % 2 === 1 };

  const jobs = [
    ['idle.png', 'idle'],
    ['listen.png', 'listen'],
    ['blink.png', 'blink'],
    ['gesture.png', 'gesture'],
  ];
  for (const [name, pose] of jobs) {
    await sharp(Buffer.from(characterSvg(style, palette, pose, opts)))
      .resize(800, 1000)
      .png()
      .toFile(path.join(dir, name));
  }
  const mouths = [['mouth-open.png', 'open'], ['mouth-half.png', 'half'], ['mouth-closed.png', 'closed']];
  for (const [name, kind] of mouths) {
    await sharp(Buffer.from(mouthSvg(kind)))
      .resize(240, 140)
      .png()
      .toFile(path.join(dir, name));
  }
  return palette;
}

// ── s2v avatars 命令 ─────────────────────────────────────────────────────────

async function avatarsCommand(dir, opts = {}) {
  if (opts.list) {
    console.log(chalk.bold('\n  可用形象风格 (--style):\n'));
    for (const [key, s] of Object.entries(STYLES)) {
      console.log(`    ${key.padEnd(10)} ${chalk.dim(s.label)}`);
    }
    console.log(chalk.dim('\n    用法: s2v avatars <项目> --style cat'));
    console.log(chalk.dim('          s2v avatars <项目> --style "A:cat,B:panda"\n'));
    return;
  }

  const { loadConfig } = require('./config');
  const config = loadConfig(dir, { config: opts.config });
  const { loadDialoguePlan } = require('./dialogue');


  // 说话人：优先 dialogue.json（已构建过），否则 config.podcast.speakers，最后默认 A/B
  let labels = [];
  const dlg = loadDialoguePlan(config);
  if (dlg && dlg.speakers) labels = dlg.speakers;
  else if (config.podcast && config.podcast.speakers) labels = Object.keys(config.podcast.speakers);
  if (!labels.length) labels = ['A', 'B'];

  // 解析 --style：整体一种，或 "A:cat,B:panda"
  const spec = opts.style || 'classic';
  const perSpeaker = {};
  if (spec.includes(':')) {
    for (const part of spec.split(',')) {
      const [label, style] = part.split(':').map(x => x.trim());
      if (!STYLES[style]) {
        throw new Error(`未知风格 "${style}"，可用: ${Object.keys(STYLES).join(', ')}（s2v avatars --list 查看）`);
      }
      perSpeaker[label] = style;
    }
  } else if (!STYLES[spec]) {
    throw new Error(`未知风格 "${spec}"，可用: ${Object.keys(STYLES).join(', ')}（s2v avatars --list 查看）`);
  }

  const avatarDir = (config.podcast && config.podcast.avatar && config.podcast.avatar.dir) || 'avatars';
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    const style = perSpeaker[label] || (spec.includes(':') ? 'classic' : spec);
    const target = path.join(config.projectDir, avatarDir, label);
    const marker = path.join(target, 'idle.png');
    if (fs.existsSync(marker) && !opts.force) {
      console.log(chalk.yellow(`  ~ ${label}: 已存在 ${marker}（--force 覆盖）`));
      continue;
    }
    const palette = await generateAvatarAssets(target, i, style);
    console.log(chalk.green(`  + ${label}: ${style} (${palette.name}) → ${target}`));
  }
  console.log(chalk.dim('\n  重建生效: node bin/s2v.js build ' + (dir || '.')));
}

// ── 幻灯片 / 桌面 / 麦克风 ───────────────────────────────────────────────────

/** 播客桌面横条（圆角顶边 + 顶部高光） */
async function generateDesk(file, w, h) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <linearGradient id="desk" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3A4560"/>
      <stop offset="0.3" stop-color="#2A3242"/>
      <stop offset="1" stop-color="#151B27"/>
    </linearGradient>
  </defs>
  <rect x="0" y="4" width="${w}" height="${h - 4}" fill="url(#desk)"/>
  <rect x="0" y="0" width="${w}" height="12" rx="6" fill="#4A5570"/>
  <rect x="0" y="0" width="${w}" height="4" fill="#64719A" opacity="0.9"/>
</svg>`;
  await sharp(Buffer.from(svg)).png().toFile(file);
}

/** 立式播客麦克风剪影（透明背景，由合成层定位到说话人手边） */
async function generateMic(file) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="330">
  <ellipse cx="120" cy="316" rx="90" ry="13" fill="#10151F" opacity="0.4"/>
  <ellipse cx="120" cy="306" rx="82" ry="13" fill="#2A3242"/>
  <rect x="111" y="152" width="18" height="158" rx="8" fill="#2A3242"/>
  <path d="M 96 162 L 144 162" stroke="#2A3242" stroke-width="16" stroke-linecap="round"/>
  <rect x="80" y="56" width="80" height="110" rx="36" fill="#2A3242"/>
  <rect x="91" y="68" width="58" height="86" rx="27" fill="#3D4A62"/>
  <rect x="100" y="78" width="12" height="64" rx="6" fill="#5A6A8A" opacity="0.85"/>
  <rect x="120" y="78" width="8" height="64" rx="4" fill="#5A6A8A" opacity="0.5"/>
</svg>`;
  await sharp(Buffer.from(svg)).png().toFile(file);
}

/** 简单渐变幻灯片（标题 + 副标题 + 页码）；竖屏时标题上移、内容让出底部主持人区 */
async function generateSlide(file, { title, subtitle = '', page, total, palette, w: W = 1680, h: H = 1050 }) {
  const portrait = H > W;
  const titleSize = portrait ? 92 : 96;
  const subSize = portrait ? 50 : 52;
  const titleY = portrait ? H * 0.16 : H / 2 - 40;
  const subY = portrait ? H * 0.16 + titleSize * 1.35 : H / 2 + 70;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${palette.bg1}"/>
      <stop offset="1" stop-color="${palette.bg2}"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <circle cx="${W - 120}" cy="${portrait ? H * 0.30 : 160}" r="${portrait ? 300 : 260}" fill="${palette.body}" opacity="0.12"/>
  <circle cx="${portrait ? W * 0.15 : 140}" cy="${portrait ? H * 0.52 : H - 140}" r="${portrait ? 220 : 200}" fill="${palette.dark}" opacity="0.10"/>
  <text x="${portrait ? W * 0.09 : 120}" y="${titleY}" font-family="Microsoft YaHei" font-weight="bold"
        font-size="${titleSize}" fill="#1F2937">${escapeXml(title)}</text>
  ${subtitle ? `<text x="${portrait ? W * 0.09 : 120}" y="${subY}" font-family="Microsoft YaHei"
        font-size="${subSize}" fill="#4B5563">${escapeXml(subtitle)}</text>` : ''}
  <text x="${W - (portrait ? W * 0.07 : 120)}" y="${H - (portrait ? H * 0.035 : 80)}" text-anchor="end" font-family="Microsoft YaHei"
        font-size="40" fill="#9CA3AF">${page + 1} / ${total}</text>
</svg>`;
  await sharp(Buffer.from(svg)).png().toFile(file);
}

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, c => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;',
  }[c]));
}

/** init --podcast 的默认四页对话稿 */
function defaultDialogueScript(projectName) {
  return `A: 欢迎收听${projectName}播客，我是主持人小蓝。
B: 我是搭档小橘。今天我们聊聊怎么把一份 PPT 自动变成讲解视频。

A: 先说结论，只要三步。第一步，把幻灯片导出成图片，每一页对应一段旁白。
B: 第二步最有意思，文字会自动转成语音，两位主持人各用一个音色，就像我们现在这样。

A: 第三步是合成。口型会跟着音频的强弱自动开合，幻灯片配上转场和运镜。
B: 而且字幕、背景音乐、响度标准化都是全自动的，一键就能出片。

A: 如果你想换成自己的形象，替换 avatars 目录里的图片就行，保持文件名不变。
B: 没错，嘴型的位置和大小都可以在配置里微调。快去试试吧！
`;
}

module.exports = {
  PALETTES,
  STYLES,
  generateAvatarAssets,
  generateDesk,
  generateMic,
  generateSlide,
  defaultDialogueScript,
  avatarsCommand,
};
