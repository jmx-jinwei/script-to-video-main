/**
 * 风格×音色示例矩阵生成器：同一分镜渲染 5 套主题 + 5 种音色。
 * 产物：anim-showcase/<序号>-<主题>-<音色>/output/<name>.mp4
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'anim-showcase');

const SCENES = {
  title: '动画视频风格样本',
  topic: '风格与音色示例（同一分镜）',
  theme: null,
  pages: [
    {
      template: 'title',
      data: {
        kicker: '风格预览',
        title: '同一条片，*五种*气质',
        subtitle: '分镜相同 · 主题与音色不同',
        index: '01',
      },
      narration: '同一条分镜，能长出完全不同的气质。秘密就在主题皮肤和配音音色这两层。',
    },
    {
      template: 'bullets',
      data: {
        kicker: '构成',
        title: '一条片的三个部件',
        items: ['AI 自动写分镜', '动画逐句点亮', '声音随时可换'],
      },
      narration: '一条片子由三个部件组成。第一，AI 自动写分镜。第二，动画跟着语音逐句点亮。第三，声音随时可以更换。',
    },
    {
      template: 'outro',
      data: {
        kicker: '选择',
        title: '挑一个你喜欢的风格',
        points: ['五套主题皮肤', '多种中文音色'],
        cta: '开始创作',
      },
      narration: '挑一个你喜欢的风格，配上喜欢的声音，就可以开始创作了。感谢观看。',
    },
  ],
};

const NARRATION = SCENES.pages.map(p => p.narration).join('\n\n') + '\n';

const COMBOS = [
  { dir: '1-midnight-云希男声', theme: 'midnight', voice: 'zh-CN-YunxiNeural', desc: '深空蓝紫 × 阳光男声' },
  { dir: '2-daylight-晓晓女声', theme: 'daylight', voice: 'zh-CN-XiaoxiaoNeural', desc: '浅色纸感 × 温暖女声' },
  { dir: '3-mono-云扬男声', theme: 'mono', voice: 'zh-CN-YunyangNeural', desc: '黑白极简 × 新闻男声' },
  { dir: '4-sunset-晓伊女声', theme: 'sunset', voice: 'zh-CN-XiaoyiNeural', desc: '暖色晚霞 × 活泼女声' },
  { dir: '5-aurora-云健男声', theme: 'aurora', voice: 'zh-CN-YunjianNeural', desc: '极光青绿 × 浑厚男声' },
];

function yamlFor(c) {
  const fontsDir = path.join(__dirname, '..', 'templates', 'anim', 'fonts').replace(/\\/g, '/');
  const light = c.theme === 'daylight';
  return [
    `name: ${c.dir}`,
    `resolution: [1920, 1080]`,
    `fps: 30`,
    `voice: ${c.voice}`,
    `rate: '+8%'`,
    `pitch: '+2Hz'`,
    ``,
    `animation: true`,
    `anim_style: douyin`,
    `anim_theme: ${c.theme}`,
    ``,
    `transition: smoothleft`,
    `transition_duration: 0.5`,
    `kenburns: false`,
    `multi_shot: false`,
    `sfx: true`,
    `anim_sfx: true`,
    `background_music: lofi`,
    `music_ducking: true`,
    `loudnorm: true`,
    ``,
    `subtitles:`,
    `  enabled: true`,
    `  burn_in: true`,
    `  preset: douyin`,
    `  karaoke: true`,
    `  position: { x: 0.5, y: 0.9 }`,
    `  max_chars_per_line: 22`,
    `  fontsdir: '${fontsDir}'`,
    `  style:`,
    `    font: MiSans`,
    ...(light ? [`    color: '#16233B'`, `    outline_color: '#FFFFFF'`, `    outline: 3`] : []),
  ].join('\n') + '\n';
}

(async () => {
  // 1) 脚手架
  for (const c of COMBOS) {
    const dir = path.join(OUT, c.dir);
    fs.mkdirSync(path.join(dir, 'anim'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'demo.yaml'), yamlFor(c), 'utf-8');
    fs.writeFileSync(path.join(dir, 'narration.txt'), NARRATION, 'utf-8');
    const scenes = JSON.parse(JSON.stringify(SCENES));
    scenes.theme = c.theme;
    fs.writeFileSync(path.join(dir, 'anim', 'scenes.json'), JSON.stringify(scenes, null, 2), 'utf-8');
    console.log('scaffolded', c.dir, `(${c.desc})`);
  }
  // 2) 串行构建
  const { build } = require('../lib/build');
  for (const c of COMBOS) {
    console.log(`\n=== BUILD ${c.dir} (${c.desc}) ===`);
    try {
      await build(path.join(OUT, c.dir), { embedded: true, skipQa: true, thumbnail: true });
    } catch (err) {
      console.error(`BUILD FAILED ${c.dir}:`, err.message);
    }
  }
  console.log('\nALL SHOWCASE BUILDS DONE');
  for (const c of COMBOS) {
    const mp4 = path.join(OUT, c.dir, 'output', `${c.dir}.mp4`);
    console.log(fs.existsSync(mp4) ? `  OK   ${path.relative(ROOT, mp4)}` : `  MISS ${c.dir}`);
  }
})().catch(e => { console.error(e); process.exit(1); });
