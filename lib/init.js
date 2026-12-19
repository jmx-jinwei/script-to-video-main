/**
 * Init command — scaffolds a new script-to-video project directory
 * with template files ready to fill in.
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const yaml = require('js-yaml');

async function init(name, opts = {}) {
  const projectName = name || 'my-video';
  const projectDir = path.join(process.cwd(), projectName);

  if (fs.existsSync(projectDir)) {
    console.log(chalk.red(`\n  Directory already exists: ${projectName}`));
    console.log(chalk.dim('  Choose a different name or delete the existing directory.\n'));
    process.exit(1);
  }

  const isPodcast = !!opts.podcast;
  const voice = opts.voice || (isPodcast ? 'zh-CN-YunxiNeural' : 'en-GB-RyanNeural');
  const resolution = opts.resolution || (isPodcast ? '1080x1920' : '1680x1050');
  const source = opts.source || 'directory';

  // Create directory structure
  fs.mkdirSync(path.join(projectDir, 'slides'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'output'), { recursive: true });

  // demo.yaml
  const config = {
    name: path.basename(projectName),
    resolution,
    voice,
    rate: '-5%',
    pitch: '-2Hz',
    transition: 'fade',
    transition_duration: 0.4,
    tail_silence: 3.0,
    crf: 20,
    slides_source: source,
    narration: 'narration.txt',
    callouts: 'callouts.json',
  };

  if (isPodcast) {
    const labelA = 'A', labelB = 'B';
    config.podcast = {
      layout: 'duo',
      gap_ms: 300,
      speakers: {
        [labelA]: { voice: 'zh-CN-YunxiNeural' },
        [labelB]: { voice: 'zh-CN-XiaoxiaoNeural' },
      },
    };
    config.subtitles = {
      enabled: true,
      burn_in: true,
      preset: 'classic',
      position: { x: 0.5, y: 0.87 },
      width: 0.5,
    };
  }

  if (source === 'pptx') {
    config.slides_file = 'presentation.pptx';
  }
  if (source === 'google-slides') {
    config.slides_id = 'YOUR_GOOGLE_SLIDES_ID_HERE';
  }

  fs.writeFileSync(
    path.join(projectDir, 'demo.yaml'),
    yaml.dump(config, { lineWidth: 120, quotingType: '"' })
  );

  // ── Podcast scaffold: dialogue script + generated placeholder assets ─────

  if (isPodcast) {
    const { generateAvatarAssets, generateSlide, defaultDialogueScript, PALETTES } = require('./avatar-assets');
    const base = path.basename(projectName);

    fs.writeFileSync(path.join(projectDir, 'narration.txt'), defaultDialogueScript(base));

    fs.writeFileSync(path.join(projectDir, 'callouts.json'), '[]\n');

    await generateAvatarAssets(path.join(projectDir, 'avatars', 'A'), 0);
    await generateAvatarAssets(path.join(projectDir, 'avatars', 'B'), 1);

    const titles = [
      [base, '一档关于自动化视频的播客'],
      ['三步流程', '导出幻灯片 · 逐页旁白 · 自动配音'],
      ['自动合成', '口型随语音开合，转场运镜全自动'],
      ['自定义形象', '替换 avatars/ 目录图片即可出镜'],
    ];
    for (let i = 0; i < titles.length; i++) {
      await generateSlide(path.join(projectDir, 'slides', `slide-${String(i).padStart(2, '0')}.png`), {
        title: titles[i][0],
        subtitle: titles[i][1],
        page: i,
        total: titles.length,
        palette: PALETTES[i % PALETTES.length],
        w: parseInt(resolution.split('x')[0], 10) || 1680,
        h: parseInt(resolution.split('x')[1], 10) || 1050,
      });
    }

    fs.writeFileSync(
      path.join(projectDir, '.gitignore'),
      `output/chunks/
output/avatar/
output/slides-annotated/
output/build-video.sh
output/*.mp4
output/*.srt
output/*.vtt
output/*.ass
output/*-thumb.png
`
    );

    console.log(chalk.bold(`\n  Scaffolded podcast: ${projectName}/\n`));
    console.log('  Created:');
    console.log(chalk.green('    demo.yaml          ') + chalk.dim('← 双人音色 + 字幕已配好'));
    console.log(chalk.green('    narration.txt      ') + chalk.dim('← A:/B: 对话稿（编辑这个！）'));
    console.log(chalk.green('    avatars/A|B/       ') + chalk.dim('← 占位形象（换成你自己的 PNG）'));
    console.log(chalk.green('    slides/            ') + chalk.dim('← 占位幻灯片（换成你的 PNG）'));
    console.log(chalk.green('    output/            ') + chalk.dim('← 生成产物'));

    console.log(chalk.bold('\n  Next steps:\n'));
    console.log('  1. 编辑 narration.txt — "说话人: 台词"，一行一轮');
    console.log('  2. 用你自己的形象替换 avatars/A/idle.png 与 avatars/B/idle.png');
    console.log('     （透明背景 PNG；可选 mouth-open/half/closed.png 三态口型）');
    console.log('  3. 运行: s2v build ' + projectName);
    console.log('  4. 在 output/ 找到成片\n');

    console.log(chalk.dim('  布局: demo.yaml → podcast.layout: duo(同框) | switch(单人切换)\n'));
    return;
  }

  // narration.txt
  fs.writeFileSync(
    path.join(projectDir, 'narration.txt'),
    `Welcome to ${projectName}. This is your title slide. Add a brief introduction here that sets the stage for your audience.

This is slide two. Each paragraph in this file becomes one slide in your video. The text-to-speech engine will read this paragraph while slide-01.png is displayed.

Write your narration naturally, as if you were presenting to a colleague. Avoid abbreviations like APIs or PRs — spell them out for clearer speech synthesis.

This is the final slide. Summarise your key points and end with a clear call to action. The video will hold on this slide for a few extra seconds before ending.
`
  );

  // callouts.json
  fs.writeFileSync(
    path.join(projectDir, 'callouts.json'),
    JSON.stringify([
      {
        slide: 0,
        label: 'Title',
        x: 100,
        y: 100,
        w: 400,
        h: 60,
      },
    ], null, 2) + '\n'
  );

  // .gitignore
  fs.writeFileSync(
    path.join(projectDir, '.gitignore'),
    `output/chunks/
output/slides-annotated/
output/build-video.sh
output/*.mp4
output/*.srt
output/*.vtt
output/*-thumb.png
`
  );

  console.log(chalk.bold(`\n  Scaffolded: ${projectName}/\n`));
  console.log('  Created:');
  console.log(chalk.green('    demo.yaml          ') + chalk.dim('← video configuration'));
  console.log(chalk.green('    narration.txt      ') + chalk.dim('← your script (edit this!)'));
  console.log(chalk.green('    callouts.json      ') + chalk.dim('← optional highlight annotations'));
  console.log(chalk.green('    slides/            ') + chalk.dim('← drop your PNGs here'));
  console.log(chalk.green('    output/            ') + chalk.dim('← generated files go here'));
  console.log(chalk.green('    .gitignore         ') + chalk.dim('← ignores generated artifacts'));

  console.log(chalk.bold('\n  Next steps:\n'));

  if (source === 'directory') {
    console.log('  1. Drop your slide PNGs into slides/ as slide-00.png, slide-01.png, …');
  } else if (source === 'pptx') {
    console.log('  1. Place your .pptx file in the project directory');
    console.log('     Then run: s2v import');
  } else if (source === 'google-slides') {
    console.log('  1. Update slides_id in demo.yaml with your Google Slides ID');
    console.log('     Then run: s2v import');
  }

  console.log('  2. Edit narration.txt — one paragraph per slide');
  console.log('  3. Run: s2v build');
  console.log('  4. Find your video in output/\n');

  console.log(chalk.dim('  Tip: run "s2v voices" to browse available TTS voices'));
  console.log(chalk.dim('  Tip: run "s2v transitions" to see all transition effects\n'));
}

module.exports = { init };
