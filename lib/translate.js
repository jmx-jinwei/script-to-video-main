/**
 * Translate command — narration.txt → narration.en.txt via AI text LLM,
 * for bilingual subtitles (English layer synced to the Chinese narration).
 * Requires an LLM API key (DEEPSEEK_API_KEY etc., same providers as
 * narrate-ai). Alternatively hand-write narration.en.txt (one paragraph
 * per page) — subtitles pick it up automatically.
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { loadConfig } = require('./config');

async function translate(dir, opts = {}) {
  const config = loadConfig(dir, { config: opts.config });
  if (!fs.existsSync(config.narrationPath)) {
    throw new Error(`narration.txt not found at ${config.narrationPath}`);
  }

  const enPath = path.join(config.projectDir, config.narration_en || 'narration.en.txt');
  if (fs.existsSync(enPath) && !opts.force) {
    console.log(chalk.yellow(`  ${config.narration_en || 'narration.en.txt'} 已存在（--force 重新翻译）`));
    return;
  }

  const pages = fs.readFileSync(config.narrationPath, 'utf-8')
    .replace(/\r\n/g, '\n').trim().split(/\n\n+/).map(p => p.trim()).filter(Boolean);

  const { translateToEnglish } = require('./narrate-ai');
  const translated = await translateToEnglish(pages, {
    provider: opts.provider || 'deepseek',
    apiKey: opts.apiKey,
    model: opts.model,
  });

  fs.writeFileSync(enPath, translated.join('\n\n') + '\n', 'utf-8');
  console.log(chalk.green(`  + ${enPath}（${translated.length} 段）`));
  console.log(chalk.dim('  下次 build 时 burn-in 字幕会自动加英文对照层'));
}

module.exports = { translate };
