/**
 * 词级对轴 —— faster-whisper 把每页旁白对齐到字/词（页内相对秒）。
 *
 * 用途（动画模式）：
 *   - 字级卡拉OK字幕（{\k} 逐词点亮，不再按宽度均分）
 *   - 引导员机器人嘴型同步（讲到哪个词，嘴就动）
 *   - 音效可按词触发（进阶）
 *
 * 依赖：Python 环境里有 faster-whisper（pip install faster-whisper；
 * 首次运行自动下载 small int8 权重 ~180MB）。不可用时优雅跳过 ——
 * 回退到 edge-tts 的句级 SRT，其余功能不受影响。
 *
 * 缓存：words/pXX.json 比对应 wav 新即跳过。
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { pythonCmd } = require('./deps');
const { execFileSync } = require('child_process');

/** 探测 python + faster-whisper 是否可用（进程内缓存） */
let _available = null;
function whisperAvailable(config) {
  if (_available !== null) return _available;
  try {
    execFileSync(pythonCmd(), ['-c', 'import faster_whisper'], { stdio: 'pipe', timeout: 30000 });
    _available = true;
  } catch {
    _available = false;
  }
  return _available;
}

/**
 * 对整组页面做词级对齐。timings = slide-timings.json 内容。
 * 产出 output/anim/words/pXX.json（页内相对秒）。
 */
async function alignWords(config, timings) {
  if (!whisperAvailable(config)) {
    console.log(chalk.yellow('  ~ 词级对轴跳过：python 环境缺少 faster-whisper（pip install faster-whisper）'));
    return;
  }

  const wordsDir = path.join(config.outputDir, 'anim', 'words');
  fs.mkdirSync(wordsDir, { recursive: true });

  // 语言从音色名推断（en-US-* → en，zh-CN-* → zh）
  const lang = /^en/i.test(config.voice || '') ? 'en'
    : /^zh/i.test(config.voice || '') ? 'zh' : null;

  const manifest = {
    model: 'small',
    language: lang,
    pages: timings.map((t, i) => ({
      wav: path.join(config.chunksDir, t.chunk),
      out: path.join(wordsDir, `p${String(i).padStart(2, '0')}.json`),
    })),
  };
  const manifestPath = path.join(wordsDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const script = path.join(__dirname, '..', 'scripts', 'align_words.py');
  console.log(chalk.blue(`  词级对轴：${manifest.pages.length} 页（faster-whisper small int8）…`));
  execFileSync(pythonCmd(), [script, manifestPath], { stdio: 'inherit' });
  console.log(chalk.green('  ✓ 词级时间轴已生成'));
}

module.exports = { alignWords, whisperAvailable };
