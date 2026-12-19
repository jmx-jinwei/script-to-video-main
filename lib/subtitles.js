/**
 * Subtitle generator — builds fine-grained SRT / VTT / ASS from the
 * per-chunk sentence timings that edge-tts emits (--write-subtitles →
 * chunks/pXX.srt). Chunks synthesized by other TTS providers (no pXX.srt)
 * fall back to punctuation-split cues with durations distributed
 * proportionally by character count.
 *
 * Cue offsets follow the audio timeline: chunk i starts at the sum of the
 * preceding audio_duration values in slide-timings.json, which matches the
 * ffmpeg audio concat (and the video timeline whenever xfade duration equals
 * transition_duration — the same assumption the rest of the pipeline makes).
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { loadConfig } = require('./config');

// Style presets — the web workbench offers the same list via /api/options.
// `karaoke: true` presets render word-by-word highlight (\k tags) — the
// Douyin/CapCut look. Word timings are derived per sentence cue
// proportionally by display width (exact for sentence boundaries).
const PRESETS = {
  classic: {
    label: '经典白字黑边',
    style: { font: 'Microsoft YaHei', size: 56, color: '#FFFFFF', outline_color: '#000000', outline: 2, shadow: 1, background: 'none', bold: true },
  },
  yellow: {
    label: '经典黄字',
    style: { font: 'Microsoft YaHei', size: 56, color: '#FFD54A', outline_color: '#000000', outline: 2, shadow: 1, background: 'none', bold: true },
  },
  box: {
    label: '白字半透明底框',
    style: { font: 'Microsoft YaHei', size: 52, color: '#FFFFFF', outline_color: '#000000', outline: 2, shadow: 0, background: 'box', bold: true },
  },
  'bold-title': {
    label: '粗体大字',
    style: { font: 'Microsoft YaHei', size: 72, color: '#FFFFFF', outline_color: '#101010', outline: 3, shadow: 2, background: 'none', bold: true },
  },
  douyin: {
    label: '抖音大字卡啦OK（词级高亮）',
    karaoke: true,
    position: { x: 0.5, y: 0.8 },
    style: { font: 'Microsoft YaHei', size: 96, color: '#FFFFFF', outline_color: '#101010', outline: 4, shadow: 0, background: 'none', bold: true },
  },
  'douyin-gold': {
    label: '抖音大字·金色高亮',
    karaoke: true,
    position: { x: 0.5, y: 0.8 },
    style: { font: 'Microsoft YaHei', size: 96, color: '#FFD54A', outline_color: '#101010', outline: 4, shadow: 0, background: 'none', bold: true },
  },
  // 手绘草图风格：墨色字 + 纸色描边，跟画面同一套纸笔语言
  // （需要 fontsdir 指向 templates/anim/fonts，里面的 LXGWWenKai-Regular.ttf）
  handwritten: {
    label: '手写墨字（纸色描边）',
    position: { x: 0.5, y: 0.885 },
    style: { font: 'LXGW WenKai', size: 50, color: '#2B2B2B', outline_color: '#FAF7F0', outline: 3, shadow: 0, background: 'none', bold: false },
  },
};

const FONTS = [
  { id: 'Microsoft YaHei', label: '微软雅黑' },
  { id: 'LXGW WenKai', label: '霞鹜文楷 (手写体)' },
  { id: 'SimHei', label: '黑体' },
  { id: 'KaiTi', label: '楷体' },
  { id: 'SimSun', label: '宋体' },
  { id: 'DengXian', label: '等线' },
  { id: 'PingFang SC', label: '苹方 (macOS)' },
  { id: 'Noto Sans CJK SC', label: '思源黑体 (Noto)' },
  { id: 'Arial', label: 'Arial' },
];

// ── SRT parsing ─────────────────────────────────────────────────────────────

function parseSrtTimestamp(str) {
  const m = str.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

function parseSrt(content) {
  const cues = [];
  const blocks = content.replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').filter(l => l.trim() !== '');
    if (!lines.length) continue;
    let idx = 0;
    if (/^\d+$/.test(lines[0].trim())) idx = 1;
    const timeLine = lines[idx];
    if (!timeLine || !timeLine.includes('-->')) continue;
    const [startStr, endStr] = timeLine.split('-->');
    const start = parseSrtTimestamp(startStr);
    const endMatch = endStr.trim().match(/\S+/);
    const end = endMatch ? parseSrtTimestamp(endMatch[0]) : null;
    if (start === null || end === null) continue;
    const text = lines.slice(idx + 1).join('\n').trim();
    if (!text) continue;
    cues.push({ start, end, text });
  }
  return cues;
}

// ── Fallback cue splitting (no edge-tts .srt available) ─────────────────────

/**
 * Split text into cue-sized pieces: first at sentence punctuation, then at
 * clause punctuation when a sentence exceeds maxChars, then hard-wrap.
 * Adjacent short pieces are merged so cues don't flash by.
 */
function splitCueText(text, maxChars) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  // Split at sentence enders, keeping the punctuation with the piece.
  const sentences = clean.match(/[^。！？!?…]+[。！？!?…]*/g) || [clean];
  const pieces = [];
  for (const s of sentences) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    if (trimmed.length <= maxChars) { pieces.push(trimmed); continue; }
    // Sentence too long → split at clause punctuation.
    const clauses = trimmed.match(/[^，,、；;：:]+[，,、；;：:]*/g) || [trimmed];
    let buf = '';
    for (const c of clauses) {
      const piece = c.trim();
      if (!piece) continue;
      if ((buf + piece).length <= maxChars) { buf += piece; continue; }
      if (buf) pieces.push(buf);
      if (piece.length <= maxChars) { buf = piece; continue; }
      // Still too long → word-wrap at spaces (hard-wrap only words that
      // alone exceed maxChars — never cut inside a word).
      const words = piece.split(' ');
      let line = '';
      for (const word of words) {
        if (line && (line + ' ' + word).length > maxChars) {
          pieces.push(line);
          line = word;
        } else {
          line = line ? line + ' ' + word : word;
        }
        while (line.length > maxChars) {
          pieces.push(line.slice(0, maxChars));
          line = line.slice(maxChars);
        }
      }
      if (line) buf = line; else buf = '';
    }
    if (buf) pieces.push(buf);
  }

  // Merge pieces that are too short to read comfortably.
  const merged = [];
  for (const p of pieces) {
    if (merged.length && (merged[merged.length - 1] + p).length <= maxChars) {
      merged[merged.length - 1] += p;
    } else {
      merged.push(p);
    }
  }
  return merged;
}

/** Wrap a single cue's text into lines of maxChars for display. */
function wrapLines(text, maxChars) {
  const out = [];
  for (const para of text.split('\n')) {
    if (para.length <= maxChars) { out.push(para); continue; }
    for (let i = 0; i < para.length; i += maxChars) {
      out.push(para.slice(i, i + maxChars));
    }
  }
  return out.join('\n');
}

// ── Display-width wrapping (region-aware) ───────────────────────────────────

/**
 * Estimated display width of a string in CJK-char units:
 * fullwidth (CJK, fullwidth forms, CJK punctuation) = 1.0, others ≈ 0.55.
 */
function textWidthUnits(text) {
  let units = 0;
  for (const ch of text) {
    units += /[\u2E80-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\uFF00-\uFF60\u3000-\u303F]/.test(ch) ? 1 : 0.55;
  }
  return units;
}

/** 英文按词换行（空格边界贪心填充），避免 CJK 逐字换行把单词截断 */
function wrapByWords(text, maxPx, fontSize) {
  const maxUnits = Math.max(4, maxPx / fontSize);
  const out = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(' ').filter(Boolean);
    let line = '';
    let units = 0;
    for (const w of words) {
      const wu = textWidthUnits(w) + (line ? 1 : 0);
      if (line && units + wu > maxUnits) {
        out.push(line);
        line = w;
        units = textWidthUnits(w);
      } else {
        line = line ? line + ' ' + w : w;
        units += wu;
      }
    }
    if (line) out.push(line);
  }
  return out.join('\n');
}

/**
 * Wrap text so each line fits maxPx at the given font size. Greedy fill with
 * break-anywhere for overlong runs (standard CJK subtitle behaviour). Returns
 * the lines joined with '\n'.
 */
function wrapByDisplayWidth(text, maxPx, fontSize) {
  if (!maxPx || maxPx <= 0 || !fontSize) return wrapLines(text, 20);
  const maxUnits = Math.max(4, maxPx / fontSize);
  const out = [];
  for (const para of String(text).split('\n')) {
    const chars = [...para];
    let line = '';
    let lineUnits = 0;
    for (const ch of chars) {
      const w = /[\u2E80-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\uFF00-\uFF60\u3000-\u303F]/.test(ch) ? 1 : 0.55;
      if (line && lineUnits + w > maxUnits) {
        out.push(line);
        line = '';
        lineUnits = 0;
        if (ch === ' ') continue; // 换行处的空格直接吞掉
      }
      line += ch;
      lineUnits += w;
    }
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Choose a subtitle wrapping strategy by script so Latin words are never
 * split in the middle while CJK text can still break at character boundaries.
 */
function wrapSubtitleText(text, maxPx, fontSize) {
  const value = String(text ?? '');
  const hasCjk = /[\u2E80-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]/.test(value);
  return hasCjk
    ? wrapByDisplayWidth(value, maxPx, fontSize)
    : wrapByWords(value, maxPx, fontSize);
}

/**
 * Resolve the wrapping limit in px for a config: band width = slide content
 * width × subtitles.width (content width mirrors ffmpeg scale+pad when
 * slideAspect is known). Falls back to max_chars_per_line × size.
 */
function resolveBandPx(subs, res, slideAspect, fontSize) {
  const W = Array.isArray(res) ? res[0] : parseInt(res);
  const H = Array.isArray(res) ? res[1] : parseInt(String(res).split('x')[1]);
  const width = Math.min(1, Math.max(0.2, Number(subs?.width) || 0.8));
  const contentW = slideAspect && slideAspect.w && slideAspect.h
    ? Math.min(W, H * slideAspect.w / slideAspect.h) // ffmpeg scale+pad 后的画面内容宽
    : W;
  const bandPx = contentW * width;
  if (!bandPx || !fontSize) {
    return { bandPx: 0, fallbackChars: subs?.max_chars_per_line || 20 };
  }
  return { bandPx, fallbackChars: 0 };
}

// ── Cue collection ──────────────────────────────────────────────────────────

/**
 * Build the global cue list from chunks + timings. Returns
 * [{start, end, text}] in seconds on the global timeline.
 */
function buildCues(config) {
  const timingsPath = path.join(config.outputDir, 'slide-timings.json');
  if (!fs.existsSync(timingsPath)) {
    throw new Error('slide-timings.json not found. Run the build or narrate step first.');
  }
  const timings = JSON.parse(fs.readFileSync(timingsPath, 'utf-8'));

  const maxChars = config.subtitles?.max_chars_per_line || 20;
  const cues = [];
  let offset = 0;

  // 过场卡模式：每页之后有 0.6s 黑场卡（视频时间轴比音频多出卡时长）
  const cardDur = config.animation && config.stage_card ? (config.stage_card_duration || 0.6) : 0;

  timings.forEach((t, idx) => {
    const base = String(t.chunk || '').replace(/\.wav$/, '');
    const txtPath = path.join(config.chunksDir, `${base}.txt`);
    const srtPath = path.join(config.chunksDir, `${base}.srt`);
    const text = fs.existsSync(txtPath) ? fs.readFileSync(txtPath, 'utf-8').trim() : '';
    const dur = t.audio_duration || 0;

    if (fs.existsSync(srtPath)) {
      const chunkCues = parseSrt(fs.readFileSync(srtPath, 'utf-8'));
      for (const c of chunkCues) {
        cues.push({ start: offset + c.start, end: offset + c.end, text: c.text });
      }
    } else if (text && dur > 0) {
      // Fallback: no sentence timings — split by punctuation, distribute the
      // chunk duration proportionally by character count.
      const pieces = splitCueText(text, maxChars);
      const totalChars = pieces.reduce((s, p) => s + p.length, 0) || 1;
      let t0 = offset;
      for (const p of pieces) {
        const d = dur * (p.length / totalChars);
        cues.push({ start: t0, end: t0 + d, text: p });
        t0 += d;
      }
      if (cues.length) cues[cues.length - 1].end = offset + dur;
    }

    offset += cardDur > 0
      ? dur + cardDur
      : dur;
  });

  // Clamp small overlaps between adjacent cues (edge-tts cues overlap ~50ms).
  for (let i = 0; i < cues.length - 1; i++) {
    if (cues[i].end > cues[i + 1].start) {
      cues[i].end = Math.max(cues[i].start + 0.2, cues[i + 1].start);
    }
  }
  return cues;
}

// ── Karaoke (word-level highlight) — Douyin-style presets ───────────────────

/**
 * Tokenize cue text into word units for karaoke timing:
 * CJK characters are individual tokens, latin/digit runs stay whole,
 * punctuation attaches to the previous token. spaceAfter preserves the
 * original spacing so the text can be reassembled faithfully.
 */
function tokenizeForKaraoke(text) {
  const tokens = [];
  const re = /([A-Za-z0-9'’\-]+)|([\u2E80-\u9FFF\u3400-\u4DBF\uF900-\uFAFF])|(\S)/g;
  let m;
  let last = 0;
  while ((m = re.exec(text))) {
    // 两个 token 之间的间隙含空白 → 前一 token 之后有空格
    if (tokens.length && /\s/.test(text.slice(last, m.index))) {
      tokens[tokens.length - 1].spaceAfter = true;
    }

    // Keep sentence punctuation with the preceding word. If punctuation is
    // split into its own token, a line break can leave a lonely `.` or `,`
    // below an otherwise complete English subtitle line.
    if (tokens.length && /[,.;:!?%…，。！？；：、]/.test(m[0])) {
      tokens[tokens.length - 1].t += m[0];
      last = m.index + m[0].length;
      continue;
    }

    tokens.push({ t: m[0], spaceAfter: false });
    last = m.index + m[0].length;
  }
  return tokens;
}

/**
 * Allocate a cue's duration across tokens proportionally by display width.
 * Returns [{...token, cs}] with centisecond karaoke durations (min 1),
 * last token absorbing the rounding drift.
 */
function allocateKaraokeTimings(tokens, startSec, endSec) {
  const weights = tokens.map(w => Math.max(0.3, textWidthUnits(w.t)));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const durationCs = Math.max(1, Math.round((endSec - startSec) * 100));
  let used = 0;
  const out = tokens.map((w, i) => {
    const isLast = i === tokens.length - 1;
    let cs = isLast
      ? Math.max(1, durationCs - used)
      : Math.max(1, Math.round(durationCs * (weights[i] / total)));
    if (!isLast) used += cs;
    return { ...w, cs };
  });
  return out;
}

/**
 * Group karaoke tokens into display lines that fit maxUnits per line
 * (same display-width model as wrapByDisplayWidth). Returns lines of tokens.
 */
function layoutKaraokeLines(tokens, maxUnits) {
  const lines = [];
  let line = [];
  let units = 0;
  for (const w of tokens) {
    const wUnits = Math.max(0.3, textWidthUnits(w.t)) + (w.spaceAfter ? 0.3 : 0);
    if (line.length && units + wUnits > maxUnits) {
      lines.push(line);
      line = [];
      units = 0;
    }
    line.push(w);
    units += wUnits;
  }
  if (line.length) lines.push(line);
  return lines;
}

/**
 * Build the text field of one karaoke Dialogue: per-token {\k}<centiseconds>
 * tags (ASS karaoke fills PrimaryColour over SecondaryColour as narration
 * progresses), lines joined with \N. maxUnits limits the display width of
 * each line (textWidthUnits model); 0/undefined = no wrapping.
 */
function buildKaraokeText(tokens, maxUnits = 0) {
  const lines = maxUnits > 0 ? layoutKaraokeLines(tokens, maxUnits) : [tokens];
  return lines
    .map(line => line.map(w => `{\\k${w.cs}}${w.t}${w.spaceAfter ? ' ' : ''}`).join('').trimEnd())
    .join('\\N');
}

// ── Bilingual (中文对照) cue layer ───────────────────────────────────────────

/** 在 text 的 pos 附近（±window 字符）找最近的标点/空格，返回其后的切点。 */
function snapCutToBoundary(chars, pos, window = 12) {
  const isBreak = (ch) => /[，。！？；、：,.!?;:…\s]/.test(ch);
  if (pos <= 0) return 0;
  if (pos >= chars.length) return chars.length;
  for (let r = 0; r <= window; r++) {
    if (isBreak(chars[pos + r])) return pos + r + 1;
    if (pos - r > 0 && isBreak(chars[pos - r])) return pos - r + 1;
  }
  return pos;
}

/**
 * Bilingual 中文对照：与英文 cue 逐条对齐。
 *
 * 每页的中文段落按"英文字符进度分数"切成 k 段（k = 该页英文 cue 数），
 * 切点吸附到最近的标点/空格，第 j 段中文共用第 j 条英文 cue 的精确时间。
 * 这样英文每翻一张字幕卡，下方中文同步换——节奏完全一致。
 * 中文源：narration.zh.txt（每页一段，翻译时由工作台自动保留）。
 * 无中文源时返回 []。
 */
function buildZhCues(config) {
  const zhPath = path.join(config.projectDir, config.narration_zh || 'narration.zh.txt');
  if (!fs.existsSync(zhPath)) return [];

  const timingsPath = path.join(config.outputDir, 'slide-timings.json');
  if (!fs.existsSync(timingsPath)) return [];
  const timings = JSON.parse(fs.readFileSync(timingsPath, 'utf-8'));

  const enCues = buildCues(config);
  const paragraphs = fs.readFileSync(zhPath, 'utf-8')
    .replace(/\r\n/g, '\n').trim().split(/\n\n+/).map(p => p.trim()).filter(Boolean);
  if (paragraphs.length !== timings.length) {
    console.log(chalk.yellow(
      `  中文原稿段数(${paragraphs.length})与页数(${timings.length})不符 — 跳过双语字幕`
    ));
    return [];
  }

  // 对话项目：带 A:/B: 前缀的中文行与语音轮次 1:1 对齐（最准）
  const dlgPath = path.join(config.outputDir, 'dialogue-timings.json');
  const dlg = fs.existsSync(dlgPath)
    ? JSON.parse(fs.readFileSync(dlgPath, 'utf-8'))
    : null;

  const zhCues = [];
  let pageStart = 0;
  timings.forEach((t, i) => {
    const pageDur = t.audio_duration || 0;
    const pageEnd = pageStart + pageDur;
    const zhText = paragraphs[i];

    // ① 逐轮 1:1（每行中文 ↔ 每轮语音，前缀剥掉不显示）
    const dlgPage = dlg && dlg.pages[i];
    const zhLines = zhText.split('\n').map(l => l.replace(SPEAKER_PREFIX, '').trim()).filter(Boolean);
    if (dlgPage && dlgPage.turns.length && dlgPage.turns.length === zhLines.length) {
      dlgPage.turns.forEach((turn, j) => {
        zhCues.push({
          start: pageStart + turn.start,
          end: pageStart + turn.end,
          text: zhLines[j] || '',
        });
      });
      pageStart += pageDur;
      return;
    }

    const pageCues = enCues.filter(c => c.start < pageEnd - 0.01 && c.end > pageStart + 0.01);
    if (!zhText) { pageStart += pageDur; return; }

    if (pageCues.length === 0) {
      zhCues.push({ start: pageStart, end: pageEnd, text: zhText });
      pageStart += pageDur;
      return;
    }

    // 每条英文 cue 的起始进度分数（按英文字符累计）
    const totalEn = pageCues.reduce((n, c) => n + c.text.length, 0) || 1;
    let cum = 0;
    const fracs = pageCues.map(c => { const f = cum / totalEn; cum += c.text.length; return f; });

    // 中文切成句子，按字符进度算出每句的起止分数；英文 cue 落在哪个中文
    // 句子的区间内，就显示哪一句（一句中文可跨多张英文卡；句多于卡时，
    // 剩余句并入最后一张卡）。中文永远整句显示，不出现碎字。
    const zhTextFlat = zhLines.join('');
    const zhSents = (zhTextFlat.match(/[^。！？!?…；;]+[。！？!?…；;]*/g) || [zhTextFlat])
      .map(s => s.trim()).filter(Boolean);
    const totalZh = zhSents.reduce((n, s) => n + s.length, 0) || 1;
    let zc = 0;
    const sentSpans = zhSents.map(s => {
      const f0 = zc / totalZh;
      zc += s.length;
      return { text: s, f0, f1: zc / totalZh };
    });

    let sentIdx = 0;
    pageCues.forEach((c, j) => {
      while (sentIdx < sentSpans.length - 1 && sentSpans[sentIdx + 1].f0 <= fracs[j] + 1e-9) {
        sentIdx++;
      }
      // 最后一张卡吞掉所有剩余句子
      const text = (j === pageCues.length - 1)
        ? sentSpans.slice(sentIdx).map(s => s.text).join('')
        : sentSpans[sentIdx].text;
      if (text) zhCues.push({ start: c.start, end: c.end, text });
    });

    pageStart += pageDur;
  });
  return zhCues;
}

// 行首说话人前缀（en/zh 对照层的 A:/B: 标记，不显示在画面上）
const SPEAKER_PREFIX = /^[A-Za-z0-9\u4e00-\u9fff]{1,12}\s*[:：]\s*/;

/**
 * 英文对照层（中文旁白项目）：narration.en.txt（每页一段英文翻译）。
 * 对齐策略（从准到粗）：
 *   1. 对话项目且英文行数 == 轮次数 → 逐轮 1:1（第 j 行 ↔ 第 j 轮语音窗口），
 *      "A:/B:" 说话人前缀自动去掉 —— 这是最准的对齐；
 *   2. 对话项目但行数不匹配 → 英文按句切分，经"轮次时间结点"插值到时间轴
 *      （句间进度按轮次时长加权，轮边界严格对齐换人时刻）；
 *   3. 非对话项目 → 按页内中文字幕卡的字符进度分配（旧行为）。
 */
function buildEnCues(config) {
  const enPath = path.join(config.projectDir, config.narration_en || 'narration.en.txt');
  if (!fs.existsSync(enPath)) return [];

  const timingsPath = path.join(config.outputDir, 'slide-timings.json');
  if (!fs.existsSync(timingsPath)) return [];
  const timings = JSON.parse(fs.readFileSync(timingsPath, 'utf-8'));

  const paragraphs = fs.readFileSync(enPath, 'utf-8')
    .replace(/\r\n/g, '\n').trim().split(/\n\n+/).map(p => p.trim()).filter(Boolean);
  if (paragraphs.length !== timings.length) {
    console.log(chalk.yellow(
      `  英文对照段数(${paragraphs.length})与页数(${timings.length})不符 — 跳过英文层`
    ));
    return [];
  }

  const dlgPath = path.join(config.outputDir, 'dialogue-timings.json');
  const dlg = fs.existsSync(dlgPath)
    ? JSON.parse(fs.readFileSync(dlgPath, 'utf-8'))
    : null;
  let mainCuesCache = null;

  const enCues = [];
  let pageStart = 0;
  timings.forEach((t, i) => {
    const pageDur = t.audio_duration || 0;
    const raw = paragraphs[i];
    if (!raw) { pageStart += pageDur; return; }

    // 去掉行首说话人前缀，保留纯台词
    const lines = raw.split('\n').map(l => l.replace(SPEAKER_PREFIX, '').trim()).filter(Boolean);
    const dlgPage = dlg && dlg.pages[i];

    // ① 逐轮 1:1
    if (dlgPage && dlgPage.turns.length && dlgPage.turns.length === lines.length) {
      dlgPage.turns.forEach((turn, j) => {
        enCues.push({
          start: pageStart + turn.start,
          end: pageStart + turn.end,
          text: lines[j] || '',
        });
      });
      pageStart += pageDur;
      return;
    }

    const enText = lines.join(' ');
    const enSents = (enText.match(/[^.!?。！？…]+[.!?。！？…]*/g) || [enText])
      .map(s => s.trim()).filter(Boolean);
    const totalEn = enSents.reduce((n, s) => n + s.length, 0) || 1;

    // ② 轮次结点插值：英文句子的字符进度 → 轮次时间轴
    if (dlgPage && dlgPage.turns.length) {
      const turns = dlgPage.turns;
      const totalTime = turns.reduce((s, x) => s + (x.end - x.start), 0) || 1;
      const knots = [{ c: 0, t: 0 }];
      let acc = 0;
      for (const turn of turns) {
        acc += turn.end - turn.start;
        knots.push({ c: totalEn * (acc / totalTime), t: acc });
      }
      const charToTime = f => {
        const c = f * totalEn;
        for (let k = 1; k < knots.length; k++) {
          if (c <= knots[k].c + 1e-9) {
            const a = knots[k - 1], b = knots[k];
            return a.t + (b.c > a.c ? (c - a.c) / (b.c - a.c) * (b.t - a.t) : 0);
          }
        }
        return acc;
      };
      let ec = 0;
      for (const s of enSents) {
        const f0 = ec / totalEn;
        ec += s.length;
        enCues.push({
          start: pageStart + charToTime(f0),
          end: pageStart + charToTime(ec / totalEn),
          text: s,
        });
      }
      pageStart += pageDur;
      return;
    }

    // ③ 非对话：按页内中文字幕卡的字符进度分配（句中点落在哪张卡就显示哪句）
    if (!mainCuesCache) mainCuesCache = buildCues(config);
    const pageEnd = pageStart + pageDur;
    const pageCues = mainCuesCache.filter(c => c.start < pageEnd - 0.01 && c.end > pageStart + 0.01);
    if (!pageCues.length) {
      enCues.push({ start: pageStart, end: pageEnd, text: enText });
      pageStart += pageDur;
      return;
    }
    const totalMain = pageCues.reduce((n, c) => n + c.text.length, 0) || 1;
    let cum = 0;
    const fracs = pageCues.map(c => { const f = cum / totalMain; cum += c.text.length; return f; });
    // 每句英文的字符区间（用于找句中点）
    const spans = [];
    let acc2 = 0;
    for (const s of enSents) {
      spans.push({ text: s, mid: acc2 + s.length / 2 });
      acc2 += s.length;
    }
    let sentIdx = 0;
    pageCues.forEach((c, j) => {
      const frac = fracs[j] * totalMain;
      while (sentIdx < spans.length - 1 && spans[sentIdx + 1].mid <= frac) sentIdx++;
      enCues.push({ start: c.start, end: c.end, text: spans[sentIdx].text });
    });
    pageStart += pageDur;
  });
  return enCues;
}

// ── Writers ─────────────────────────────────────────────────────────────────

function formatSrt(seconds) {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function formatVtt(seconds) {
  return formatSrt(seconds).replace(',', '.');
}

function formatAss(seconds) {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.round((clamped % 1) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** #RRGGBB → &HAABBGGRR (ASS colour, AA: 00 = opaque). */
function hexToAss(color, alpha = '00') {
  const hex = String(color || '#FFFFFF').replace('#', '').padEnd(6, '0');
  const [r, g, b] = [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)];
  return `&H${alpha}${b}${g}${r}`.toUpperCase();
}

function writeSrt(cues, filePath, wrapFn) {
  const content = cues.map((c, i) =>
    `${i + 1}\n${formatSrt(c.start)} --> ${formatSrt(c.end)}\n${wrapFn(c.text)}\n`
  ).join('\n');
  fs.writeFileSync(filePath, content, 'utf-8');
}

function writeVtt(cues, filePath, wrapFn) {
  const content = 'WEBVTT\n\n' + cues.map((c, i) =>
    `${i + 1}\n${formatVtt(c.start)} --> ${formatVtt(c.end)}\n${wrapFn(c.text)}\n`
  ).join('\n');
  fs.writeFileSync(filePath, content, 'utf-8');
}

/** 相邻同文本 cue 合并成一条事件——否则同一段中文每张英文卡都重新淡入淡出，视觉上在闪。 */
function mergeConsecutiveIdentical(cues, gapTolerance = 0.05) {
  const out = [];
  for (const c of cues) {
    const last = out[out.length - 1];
    if (last && last.text === c.text && c.start - last.end <= gapTolerance) {
      last.end = Math.max(last.end, c.end);
    } else {
      out.push({ ...c });
    }
  }
  return out;
}

/**
 * Write a styled .ass file. Position comes from config.subtitles.position
 * (normalized 0–1 within the slide content area, matching the workbench drag
 * preview) and is applied per event via {\an5\pos(X,Y)} in full video-frame
 * coordinates. slideAspect (first slide's pixel size) lets us mirror the
 * scale+pad geometry ffmpeg applies, so burn-in matches the preview even when
 * the deck aspect differs from the output resolution.
 *
 * Karaoke presets (`karaoke: true`, e.g. "douyin") render word-level
 * highlight events instead: each cue becomes {\k} tags filled progressively
 * (unsung = dimmed, sung = the style colour). Font size is normalized to a
 * 1080p-height reference so the big-word look holds at 720p and 9:16.
 * 卡片之间不做淡入淡出（瞬时切换），中文层合并同文本连续事件并按英文实际
 * 行数动态下移——否则长句跨卡时同一行中文反复闪烁、多行大字会压住中文。
 */
/**
 * 为单条 cue 挑一个不超过 maxLines 行的字号（从基准字号逐级缩小，
 * 下限 34px）。karaoke 模式按 token 布局行数，普通模式按整文本换行。
 * 返回 { size, text } —— text 为该字号下的换行结果（karaoke 为 {\k} 文本）。
 */
function fitCueSize(baseSize, maxLines, bandPx, mode, plainText, karaokeTokens) {
  if (!maxLines || maxLines < 1) {
    return {
      size: baseSize,
      text: mode === 'karaoke' ? buildKaraokeText(karaokeTokens, bandPx / baseSize) : plainText,
    };
  }
  let size = baseSize;
  for (;;) {
    const units = bandPx ? bandPx / size : 0;
    const lines = mode === 'karaoke'
      ? layoutKaraokeLines(karaokeTokens, units).length
      : wrapByDisplayWidth(plainText, bandPx, size).split('\n').length;
    if (lines <= maxLines || size <= 34) {
      return {
        size,
        text: mode === 'karaoke' ? buildKaraokeText(karaokeTokens, units) : wrapByDisplayWidth(plainText, bandPx, size),
      };
    }
    size = Math.max(34, Math.round(size * 0.92));
  }
}

async function writeAss(cues, config, filePath, slideAspect = null, wrapFn = null, layer2 = null, layer2Lang = 'zh') {
  const subs = config.subtitles || {};
  const presetDef = PRESETS[subs.preset] || {};
  const karaoke = !!presetDef.karaoke || !!subs.karaoke;
  const bilingual = Array.isArray(layer2) && layer2.length > 0;
  const l2Lang = layer2Lang === 'en' ? 'en' : 'zh';
  const l2StyleName = l2Lang === 'en' ? 'SubEn' : 'SubZh';
  const style = { ...(presetDef.style || PRESETS.classic.style), ...(subs.style || {}) };
  const pos = { x: 0.5, y: 0.88, ...(presetDef.position || {}), ...(subs.position || {}) };
  const maxChars = subs.max_chars_per_line || 20;
  const wrap = wrapFn || (t => wrapLines(t, maxChars));
  const res = config.resolution || [1920, 1080];
  const W = Array.isArray(res) ? res[0] : parseInt(res);
  const H = Array.isArray(res) ? res[1] : parseInt(String(res).split('x')[1]);

  // Karaoke presets: size is authored against 1080p height — rescale so the
  // Douyin big-word look keeps the same visual weight at other resolutions.
  // （仅预设自带 karaoke 时重缩放；classic + subs.karaoke 组合按原字号渲染）
  const fontSize = presetDef.karaoke
    ? Math.max(24, Math.round(style.size * (H / 1080)))
    : Math.round(style.size);
  const maxLines = Number(subs.max_lines) || 0;

  // 对照层字号/位置：默认主字幕下方自适应（zh 兼容行为），可配置固定位置
  // （如竖屏把英文对照放画面中部）与独立字号
  const l2Size = bilingual
    ? Math.max(22, Math.round(Number(subs.bilingual_size) || Math.round(fontSize * 0.55)))
    : 0;
  const l2PosDef = subs.bilingual_position || null;

  // Mirror ffmpeg scale+pad: slide content rect centered inside the frame.
  let px, py;
  let cw = W, ch = H, coffX = 0, coffY = 0;
  if (slideAspect && slideAspect.w && slideAspect.h) {
    const s = Math.min(W / slideAspect.w, H / slideAspect.h);
    cw = slideAspect.w * s;
    ch = slideAspect.h * s;
    coffX = (W - cw) / 2;
    coffY = (H - ch) / 2;
    px = Math.round(coffX + pos.x * cw);
    py = Math.round(coffY + pos.y * ch);
  } else {
    px = Math.round(pos.x * W);
    py = Math.round(pos.y * H);
  }

  const { bandPx } = resolveBandPx(subs, res, slideAspect, fontSize);
  const maxUnits = bandPx ? bandPx / fontSize : 0;
  // 对照层独立带宽（bilingual_width，默认随主字幕 width）
  const l2Band = resolveBandPx(
    { ...subs, width: Number(subs.bilingual_width) || subs.width },
    res, slideAspect, l2Size
  ).bandPx || bandPx;
  const l2Wrap = bilingual
    ? (t => (l2Band
      ? (l2Lang === 'en' ? wrapByWords(t, l2Band, l2Size) : wrapByDisplayWidth(t, l2Band, l2Size))
      : wrapLines(t, maxChars)))
    : null;
  const l2Colour = l2Lang === 'en'
    ? hexToAss(style.en_color || style.color)
    : hexToAss(style.zh_color || style.color);

  const isBox = style.background === 'box';
  const borderStyle = isBox ? 4 : 1;
  const shadow = isBox ? 0 : (style.shadow || 0);
  const backColour = isBox ? '&H60000000' : hexToAss('#000000', '50');
  // 未唱词保持较高可读度（原 4D≈30% 不透明太暗，逐词跳变刺眼）
  // 未读词颜色：浅色背景上可配深灰 unsung_color（显式设置时不加透明度）
  const secondary = karaoke
    ? hexToAss(style.unsung_color || '#FFFFFF', style.unsung_color ? '00' : '66')
    : hexToAss(style.color);

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Sub,${style.font},${fontSize},${hexToAss(style.color)},${secondary},${hexToAss(style.outline_color)},${backColour},${style.bold ? -1 : 0},0,0,0,100,100,0,0,${borderStyle},${style.outline || 0},${shadow},5,20,20,20,1`,
    bilingual
      ? `Style: ${l2StyleName},${style.font},${l2Size},${l2Colour},${karaoke ? hexToAss(l2Lang === 'en' ? (style.en_color || style.color) : (style.zh_color || style.color), '66') : l2Colour},${hexToAss(style.outline_color)},${backColour},${style.bold ? -1 : 0},0,0,0,100,100,0,0,1,${Math.max(2, Math.round((style.outline || 2) * 0.6))},0,5,20,20,20,1`
      : null,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].filter(Boolean).join('\n');

  // 每条英文 cue 的实际行数（决定中文行要下移多少才不重叠）
  const enLineCounts = cues.map(c => karaoke
    ? layoutKaraokeLines(allocateKaraokeTimings(tokenizeForKaraoke(c.text), c.start, c.end), maxUnits).length
    : wrap(c.text).split('\n').length);

  let events;
  if (karaoke) {
    events = cues.map((c) => {
      const tokens = allocateKaraokeTimings(tokenizeForKaraoke(c.text), c.start, c.end);
      const fit = fitCueSize(fontSize, maxLines, bandPx, 'karaoke', c.text, tokens);
      const fsTag = fit.size < fontSize ? `{\\fs${fit.size}}` : '';
      return `Dialogue: 0,${formatAss(c.start)},${formatAss(c.end)},Sub,,0,0,0,,{\\an5\\pos(${px},${py})}${fsTag}${fit.text}`;
    }).join('\n');
  } else {
    events = cues.map(c => {
      const fit = fitCueSize(fontSize, maxLines, bandPx, 'plain', c.text, null);
      const fsTag = fit.size < fontSize ? `{\\fs${fit.size}}` : '';
      return `Dialogue: 0,${formatAss(c.start)},${formatAss(c.end)},Sub,,0,0,0,,{\\an5\\pos(${px},${py})}${fsTag}${fit.text.replace(/\n/g, '\\N')}`;
    }).join('\n');
  }

  if (bilingual) {
    const merged = mergeConsecutiveIdentical(layer2);
    const l2Events = merged.map(c => {
      let x2 = px, y2 = py;
      if (l2PosDef) {
        // 固定位置（如竖屏把英文对照放画面中部空白带）
        x2 = Math.round(coffX + l2PosDef.x * cw);
        y2 = Math.round(coffY + l2PosDef.y * ch);
      } else {
        // 默认（zh 兼容）：主字幕下方，行数多的卡动态下移
        let lines = 1;
        cues.forEach((e, i) => {
          if (e.start < c.end - 0.01 && e.end > c.start + 0.01) {
            lines = Math.max(lines, enLineCounts[i]);
          }
        });
        y2 = Math.min(
          H - l2Size - Math.round(H * 0.015),
          py + Math.round(lines * fontSize * 0.5 + l2Size * 0.65)
        );
      }
      // 对照层行数上限（bilingual_max_lines，如底部中文 ≤2 行）——超限缩字号
      const fit = fitCueSize(l2Size, Number(subs.bilingual_max_lines) || 0, l2Band,
        karaoke ? 'karaoke' : 'plain', l2Wrap ? l2Wrap(c.text).replace(/\\N/g, '\n') : c.text,
        karaoke ? allocateKaraokeTimings(tokenizeForKaraoke(c.text), c.start, c.end) : null);
      let text;
      if (karaoke) {
        // 对照层同样词级高亮（追赶动效）
        text = fit.text;
      } else {
        text = fit.text.replace(/\n/g, '\\N');
      }
      const fsTag = fit.size < l2Size ? `{\\fs${fit.size}}` : '';
      return `Dialogue: 1,${formatAss(c.start)},${formatAss(c.end)},${l2StyleName},,0,0,0,,{\\an5\\pos(${x2},${y2})}${fsTag}${text}`;
    }).join('\n');
    events = events + '\n' + l2Events;
  }

  fs.writeFileSync(filePath, header + '\n' + events + '\n', 'utf-8');
}

/**
 * Read the first slide's pixel size (sharp) so subtitle positioning can
 * mirror ffmpeg's scale+pad geometry. Best-effort: returns null on failure.
 */
async function getSlideAspect(config) {
  try {
    const dir = fs.existsSync(config.annotatedDir) &&
      fs.readdirSync(config.annotatedDir).some(f => f.endsWith('.png'))
      ? config.annotatedDir
      : config.slidesDir;
    const first = path.join(dir, 'slide-00.png');
    if (!fs.existsSync(first)) return null;
    const sharp = require('sharp');
    const meta = await sharp(first).metadata();
    return meta.width && meta.height ? { w: meta.width, h: meta.height } : null;
  } catch {
    return null;
  }
}

// ── Entry point ─────────────────────────────────────────────────────────────

/**
 * Generate subtitle files from narration chunks + timings.
 * Writes <name>.srt / <name>.vtt (and <name>.ass when burn_in is enabled).
 */
async function subtitles(dir, cliOpts = {}) {
  const config = loadConfig(dir, cliOpts);
  const format = cliOpts.format || 'both';
  const subs = config.subtitles || {};
  const maxChars = subs.max_chars_per_line || 20;

  const cues = buildCues(config);

  // 对照层：narration.en.txt（英文对照，中文旁白项目）优先于
  // narration.zh.txt（中文对照，英文旁白项目，兼容行为）；
  // subtitles.bilingual_lang 可强制指定方向
  let layer2 = null;
  let layer2Lang = 'zh';
  if (subs.bilingual !== false) {
    const enPath = path.join(config.projectDir, config.narration_en || 'narration.en.txt');
    const zhPath = path.join(config.projectDir, config.narration_zh || 'narration.zh.txt');
    const wantEn = subs.bilingual_lang === 'en' ||
      (subs.bilingual_lang !== 'zh' && fs.existsSync(enPath));
    if (wantEn && fs.existsSync(enPath)) {
      layer2 = buildEnCues(config);
      layer2Lang = 'en';
    } else if (fs.existsSync(zhPath) && subs.bilingual_lang !== 'en') {
      layer2 = buildZhCues(config);
      layer2Lang = 'zh';
    }
    if (layer2 && layer2.length) {
      console.log(chalk.green(`  + ${layer2Lang === 'en' ? '英文' : '中文'}对照 ${layer2.length} 条`));
    }
  }

  // Region-width wrapping: lines fit the subtitle band for every output
  // format, so the burned-in result matches the workbench preview.
  const styleSize = Number(subs.style?.size) || 56;
  const slideAspect = await getSlideAspect(config);
  const { bandPx } = resolveBandPx(subs, config.resolution, slideAspect, styleSize);
  const wrapFn = bandPx
    ? (t => wrapSubtitleText(t, bandPx, styleSize))
    : (t => wrapLines(t, maxChars));

  if (format === 'srt' || format === 'both' || format === 'all') {
    writeSrt(cues, path.join(config.outputDir, `${config.name}.srt`), wrapFn);
    console.log(chalk.green(`  + ${config.name}.srt`));
  }
  if (format === 'vtt' || format === 'both' || format === 'all') {
    writeVtt(cues, path.join(config.outputDir, `${config.name}.vtt`), wrapFn);
    console.log(chalk.green(`  + ${config.name}.vtt`));
  }
  if (subs.burn_in || format === 'all') {
    await writeAss(cues, config, path.join(config.outputDir, `${config.name}.ass`), slideAspect, wrapFn, layer2, layer2Lang);
    console.log(chalk.green(`  + ${config.name}.ass`));
  }

  console.log(chalk.green(`  ${cues.length} subtitle entries generated`));
}

module.exports = {
  subtitles,
  buildCues,
  parseSrt,
  splitCueText,
  writeAss,
  wrapByDisplayWidth,
  wrapSubtitleText,
  textWidthUnits,
  formatSrt,
  formatVtt,
  tokenizeForKaraoke,
  allocateKaraokeTimings,
  buildKaraokeText,
  buildZhCues,
  buildEnCues,
  PRESETS,
  FONTS,
};
