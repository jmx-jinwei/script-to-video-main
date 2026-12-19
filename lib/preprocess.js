/**
 * Narration preprocessor — splits narration.txt into chunks and applies
 * text transformations for better TTS output.
 *
 * Each paragraph (separated by blank lines) becomes one chunk = one slide.
 *
 * 对话项目（"A: … / B: …" 行）由 lib/dialogue.js 解析：每页仍是
 * 一个 chunk，但额外写出轮次文件 pXX-tNN.txt 供 TTS 按说话人合成，
 * 并把说话人结构写入 output/dialogue.json。
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { parseDialogue, writeDialoguePlan } = require('./dialogue');

/**
 * Split narration text into paragraphs and apply TTS-friendly transformations.
 */
function preprocessText(raw, rules = {}) {
  const {
    colon_to_period = true,
    percent_to_word = true,
    ensure_trailing_period = true,
  } = rules;

  const paragraphs = raw.replace(/\r\n/g, '\n').trim().split(/\n\n+/).filter(p => p.trim());

  return paragraphs.map(p => {
    let text = p.trim();

    // Replace ": " followed by uppercase → ". " (reads colons as pauses)
    if (colon_to_period) {
      text = text.replace(/:\s+([A-Z])/g, '. $1');
    }

    // Replace "42%" → "42 percent" (TTS reads % poorly)
    if (percent_to_word) {
      text = text.replace(/\b(\d+)%/g, '$1 percent');
    }

    // Ensure chunk ends with punctuation
    if (ensure_trailing_period) {
      text = text.replace(/([a-zA-Z0-9])\s*$/, '$1.');
    }

    return text;
  });
}

/**
 * Write preprocessed chunks to output/chunks/p00.txt, p01.txt, etc.
 * 内容未变的文件跳过写入（保住 mtime），让 TTS/动画渲染的增量缓存
 * 在重复 build 时真正生效 —— 否则每次 build 都会全量重合成重渲染。
 */
function writeChunks(chunks, chunksDir) {
  fs.mkdirSync(chunksDir, { recursive: true });

  let written = 0;
  chunks.forEach((text, i) => {
    const filePath = path.join(chunksDir, `p${String(i).padStart(2, '0')}.txt`);
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf-8') === text) return;
    fs.writeFileSync(filePath, text);
    written++;
  });

  // 陈旧的余量文件清理：页数变少时旧 pXX.txt 会残留并触发幽灵 TTS
  const stale = fs.readdirSync(chunksDir)
    .filter(f => /^p\d+\.txt$/.test(f) && parseInt(f.slice(1), 10) >= chunks.length);
  for (const f of stale) {
    const base = f.replace(/\.txt$/, '');
    for (const ext of ['.txt', '.wav', '.srt', '.mp3']) {
      try { fs.unlinkSync(path.join(chunksDir, base + ext)); } catch { /* absent */ }
    }
  }

  console.log(chalk.green(`  ${chunks.length} chunks written${written ? ` (${written} changed)` : ' (unchanged)'}`));
  return chunks.length;
}

/**
 * Full preprocess step: read narration.txt → split → transform → write chunks.
 * 对话项目额外写轮次 txt + dialogue.json。
 */
function preprocess(config) {
  const raw = fs.readFileSync(config.narrationPath, 'utf-8');

  if (config.podcast && config.podcast.enabled === false) {
    const chunks = preprocessText(raw, config.preprocess || {});
    writeChunks(chunks, config.chunksDir);
    return chunks;
  }

  const parsed = parseDialogue(raw, t => preprocessText(t, config.preprocess || {})[0]);
  const podcastMode = String(config.podcast?.mode || config.podcast?.layout || '').toLowerCase();
  const forceSolo = podcastMode === 'solo' || podcastMode === 'single';

  if (!parsed.isDialogue && !forceSolo) {
    const chunks = preprocessText(raw, config.preprocess || {});
    writeChunks(chunks, config.chunksDir);
    return chunks;
  }

  // 对话路径：每页一个 chunk（轮次文本合并，供 QA/字幕兜底），
  // 轮次单独写 pXX-tNN.txt
  fs.mkdirSync(config.chunksDir, { recursive: true });
  const chunks = parsed.pages.map(p =>
    p.turns.map(t => t.text).join('\n')
  );
  chunks.forEach((text, i) => {
    const base = `p${String(i).padStart(2, '0')}`;
    fs.writeFileSync(path.join(config.chunksDir, `${base}.txt`), text);
  });
  parsed.pages.forEach((p, i) => {
    const base = `p${String(i).padStart(2, '0')}`;
    p.turns.forEach((t, j) => {
      fs.writeFileSync(
        path.join(config.chunksDir, `${base}-t${String(j).padStart(2, '0')}.txt`),
        t.text
      );
    });
  });
  writeDialoguePlan(config, parsed);

  console.log(chalk.green(`  ${chunks.length} chunks written (dialogue: ${parsed.speakers.join(' / ')})`));
  return chunks;
}

module.exports = { preprocess, preprocessText, writeChunks };
