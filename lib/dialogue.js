/**
 * Dialogue parser & audio plan — podcast mode.
 *
 * narration.txt 支持 "说话人: 台词" 的对话格式（每页一段，行首说话人标签）：
 *
 *   A: 欢迎来到本期节目。
 *   B: 今天我们聊聊自动化做视频。
 *
 * parseDialogue() 把每页拆成轮次（turn），项目里出现"同页 ≥2 个不同说话人"
 * 即判定为对话项目。tts.js 按轮次用各自音色合成并拼回 pXX.wav；
 * avatar.js 按轮次时间窗驱动口型；ffmpeg-builder.js 叠加形象层。
 */

const fs = require('fs');
const path = require('path');

// 行首说话人标签：1–12 个连续字符（不含空格），后跟冒号（中英文皆可）
const SPEAKER_LINE = /^([A-Za-z0-9\u4e00-\u9fff]{1,12})\s*[:：]\s*(.*)$/;

// 未显式配置音色时的搭档音色（第二个说话人自动换声，避免两人同声）
const PARTNER_VOICE = {
  'zh-CN-XiaoxiaoNeural': 'zh-CN-YunxiNeural',
  'zh-CN-XiaoyiNeural': 'zh-CN-YunxiNeural',
  'zh-CN-YunxiNeural': 'zh-CN-XiaoxiaoNeural',
  'zh-CN-YunyangNeural': 'zh-CN-XiaoxiaoNeural',
  'zh-CN-YunjianNeural': 'zh-CN-XiaoxiaoNeural',
  'zh-CN-liaoning-XiaobeiNeural': 'zh-CN-YunxiNeural',
  'en-GB-RyanNeural': 'en-GB-SoniaNeural',
  'en-GB-SoniaNeural': 'en-GB-RyanNeural',
  'en-GB-LibbyNeural': 'en-GB-RyanNeural',
  'en-US-JennyNeural': 'en-US-GuyNeural',
  'en-US-AriaNeural': 'en-US-GuyNeural',
  'en-US-AnaNeural': 'en-US-GuyNeural',
  'en-US-GuyNeural': 'en-US-JennyNeural',
  'en-US-ChristopherNeural': 'en-US-AriaNeural',
};

/**
 * Parse narration into pages of speaker turns.
 * transformText (optional) applies TTS-friendly rules to each turn's text.
 * Returns { isDialogue, speakers, pages: [{ turns: [{ speaker, text }] }] }.
 */
function parseDialogue(raw, transformText = t => t) {
  const paragraphs = raw.replace(/\r\n/g, '\n').trim().split(/\n\n+/).filter(p => p.trim());
  const pages = paragraphs.map(para => {
    const turns = [];
    for (const line of para.split('\n').map(l => l.trim()).filter(Boolean)) {
      const m = line.match(SPEAKER_LINE);
      if (m && m[2].trim()) {
        turns.push({ speaker: m[1], text: transformText(m[2].trim()) });
      } else if (turns.length) {
        // 无前缀行 = 上一轮的续行
        turns[turns.length - 1].text = transformText(turns[turns.length - 1].text + ' ' + line);
      } else {
        turns.push({ speaker: null, text: transformText(line) });
      }
    }
    return { turns };
  });

  const speakers = [];
  for (const p of pages) {
    for (const t of p.turns) {
      if (t.speaker && !speakers.includes(t.speaker)) speakers.push(t.speaker);
    }
  }

  // 项目级判定：至少一页出现 ≥2 个不同说话人
  const isDialogue = pages.some(p => {
    const set = new Set(p.turns.map(t => t.speaker).filter(Boolean));
    return p.turns.length >= 2 && set.size >= 2;
  });

  // 无前缀的页/轮次归给第一位说话人（主持人）
  const host = speakers[0] || 'A';
  if (!speakers.length) speakers.push(host);
  else if (!speakers.includes(host)) speakers.unshift(host);
  for (const p of pages) {
    for (const t of p.turns) {
      if (!t.speaker) t.speaker = host;
    }
  }

  return { isDialogue, speakers, pages };
}

/**
 * Resolve the visual/audio mode without breaking existing layout configs.
 * `mode` is the new explicit switch; legacy `layout` remains supported.
 */
function resolvePodcastMode(config = {}, labels = []) {
  const podcast = config.podcast || {};
  const explicit = String(podcast.mode || '').toLowerCase();
  if (explicit === 'solo' || explicit === 'single') return 'solo';
  if (explicit === 'duo' || explicit === 'switch') return explicit;

  const legacy = String(podcast.layout || '').toLowerCase();
  if (legacy === 'solo' || legacy === 'single') return 'solo';
  if (legacy === 'duo' || legacy === 'switch') return legacy;
  return labels.length <= 1 ? 'solo' : 'duo';
}

/** dialogue.json 读写（preprocess 写，tts/avatar 读） */
function dialoguePlanPath(config) {
  return path.join(config.outputDir, 'dialogue.json');
}

function writeDialoguePlan(config, parsed) {
  fs.mkdirSync(config.outputDir, { recursive: true });
  fs.writeFileSync(dialoguePlanPath(config), JSON.stringify({
    speakers: parsed.speakers,
    pages: parsed.pages.map(p => ({
      turns: p.turns.map(t => ({ speaker: t.speaker })),
    })),
  }, null, 2));
}

function loadDialoguePlan(config) {
  const p = dialoguePlanPath(config);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf-8')) : null;
}

/** 对话模式是否生效：dialogue.json 存在（≥2 说话人）且未被 podcast.enabled=false 关闭 */
function dialogueEnabled(config) {
  if (config.podcast && config.podcast.enabled === false) return false;
  const dlg = loadDialoguePlan(config);
  if (!dlg || !dlg.speakers || !dlg.speakers.length) return false;
  const mode = resolvePodcastMode(config, dlg.speakers);
  return mode === 'solo' ? dlg.speakers.length >= 1 : dlg.speakers.length >= 2;
}

/** 轮次间停顿秒数 */
function turnGap(config) {
  return Math.max(0, Number(config.podcast?.gap_ms ?? 300)) / 1000;
}

/**
 * 解析每个说话人的生效配置（音色/语速/形象目录/口型位置/构图位置）。
 * 未配置时：第一个说话人用全局 voice，第二个自动换搭档音色。
 */
function resolveSpeakers(config, labels) {
  const podcast = config.podcast || {};
  const avatarCfg = podcast.avatar || {};
  const layout = resolvePodcastMode(config, labels);

  return labels.map((label, i) => {
    const cfg = (podcast.speakers && podcast.speakers[label]) || {};
    const fallbackVoice = i === 1
      ? (PARTNER_VOICE[config.voice] || config.voice)
      : config.voice;

    // 竖屏（抖音 9:16）与横屏的默认构图分开：
    //   横屏 duo：底部左右 0.18/0.82，高度 0.44
    //   竖屏 duo：底部左右 0.26/0.74，高度 0.30（按宽度算才不会两人重叠）
    const res = config.resolution || [1680, 1050];
    const vw = Array.isArray(res) ? res[0] : parseInt(res);
    const vh = Array.isArray(res) ? res[1] : parseInt(String(res).split('x')[1]);
    const portrait = vh > vw;

    const slotW = (1 - 2 * (avatarCfg.margin ?? 0.02)) / labels.length;
    let posDefault;
    let heightDefault;
    if (layout === 'solo') {
      posDefault = [portrait ? 0.68 : 0.76, 1.0];
      heightDefault = portrait ? 0.38 : 0.50;
    } else if (layout === 'switch') {
      posDefault = [portrait ? 0.80 : 0.82, 1.0];
      heightDefault = portrait ? 0.42 : 0.55;
    } else if (labels.length === 2) {
      // 竖屏两人贴边站（身体允许轻微出血到画框，头部完整）；横屏外扩避开字幕带
      posDefault = portrait ? [0.24 + i * 0.52, 1.0] : [0.18 + i * 0.64, 1.0];
      heightDefault = portrait ? 0.32 : 0.44;
    } else {
      posDefault = [(avatarCfg.margin ?? 0.02) + slotW * (i + 0.5), 1.0];
      heightDefault = portrait ? 0.26 : 0.44;
    }

    const dir = path.resolve(config.projectDir,
      cfg.avatar_dir || path.join(avatarCfg.dir || 'avatars', label));

    return {
      label,
      voice: cfg.voice || fallbackVoice,
      rate: cfg.rate || config.rate,
      pitch: cfg.pitch || config.pitch,
      avatar_dir: dir,
      idle: path.join(dir, 'idle.png'),
      listen: path.join(dir, 'listen.png'),
      blink: path.join(dir, 'blink.png'),
      gesture: path.join(dir, 'gesture.png'),
      mouth: fs.existsSync(path.join(dir, 'mouth-open.png')) &&
             fs.existsSync(path.join(dir, 'mouth-closed.png'))
        ? {
            open: path.join(dir, 'mouth-open.png'),
            half: path.join(dir, 'mouth-half.png') || null, // 不存在时由 plan 阶段清理
            closed: path.join(dir, 'mouth-closed.png'),
            // 口型在形象图内的相对位置（0–1，相对整张 idle.png）；w 略大，
            // 口型层是唯一的嘴（形象帧不画嘴）
            rel: { x: 0.5, y: 0.405, w: 0.21, ...(cfg.mouth || {}) },
          }
        : null,
      layout: {
        pos: cfg.pos || avatarCfg.pos || posDefault,
        height: cfg.height || avatarCfg.height || heightDefault,
      },
      accent: cfg.accent || (i === 0 ? '#42A5F5' : '#FF8A65'),
      name: cfg.name || label,
      mic: cfg.mic || null,
    };
  }).map(s => ({
    ...s,
    listen: fs.existsSync(s.listen) ? s.listen : null,
    blink: fs.existsSync(s.blink) ? s.blink : null,
    gesture: fs.existsSync(s.gesture) ? s.gesture : null,
    mouth: s.mouth && fs.existsSync(s.mouth.open) && fs.existsSync(s.mouth.closed)
      ? { ...s.mouth, half: fs.existsSync(s.mouth.half || '') ? s.mouth.half : null }
      : null,
  }));
}

module.exports = {
  parseDialogue,
  writeDialoguePlan,
  loadDialoguePlan,
  dialogueEnabled,
  resolveSpeakers,
  resolvePodcastMode,
  turnGap,
  PARTNER_VOICE,
  SPEAKER_LINE,
};
