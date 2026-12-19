/**
 * PPTX content reader — extracts text from each slide of a .pptx file
 * using python-pptx via a Python subprocess.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { resolveAll } = require('./deps');

const READ_PPTX_SCRIPT = path.join(__dirname, '..', 'scripts', 'read_pptx.py');

/**
 * Read all slides from a PPTX file.
 * Returns: [{ slide: 1, texts: [...], joined: "..." }, ...]
 */
function readPptxContent(pptxPath) {
  if (!fs.existsSync(pptxPath)) {
    throw new Error(`PPTX file not found: ${pptxPath}`);
  }

  if (!fs.existsSync(READ_PPTX_SCRIPT)) {
    throw new Error(`PPTX reader script not found: ${READ_PPTX_SCRIPT}`);
  }

  console.log(chalk.blue(`  Reading PPTX: ${path.basename(pptxPath)}`));

  const raw = execFileSync(
    resolveAll().python || (process.platform === 'win32' ? 'python' : 'python3'),
    [READ_PPTX_SCRIPT, pptxPath],
    { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024, windowsHide: true }
  );

  const slides = JSON.parse(raw);
  console.log(chalk.green(`  ${slides.length} slides extracted`));

  return slides;
}

/**
 * Get PPTX files from a directory.
 */
function listPptxFiles(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`Directory not found: ${dir}`);
  }

  return fs.readdirSync(dir)
    .filter(f => f.toLowerCase().endsWith('.pptx') && !f.startsWith('~$'))
    .sort()
    .map(f => path.join(dir, f));
}

module.exports = { readPptxContent, listPptxFiles };
