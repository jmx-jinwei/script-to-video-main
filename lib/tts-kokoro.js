/**
 * Kokoro provider — local, open-source synthesis (Apache-2.0 Kokoro-82M).
 *
 * Runs fully offline via the kokoro-js npm package (ONNX Runtime for Node) —
 * no Python, no API key. Model weights (~92 MB in q8) are downloaded once to
 * a shared cache; the 54 voice style vectors ship inside the npm package.
 *
 * Prerequisites:
 *   - npm install kokoro-js   (pulls @huggingface/transformers + onnxruntime-node)
 *   - ffmpeg (resampling 24 kHz → config.audio_sample_rate)
 *
 * Config (demo.yaml):
 *   voice_provider: kokoro
 *   kokoro:
 *     voice: af_heart       # see `s2v voices --provider kokoro`
 *     speed: 1.0            # 0.5 – 2.0
 *     model: onnx-community/Kokoro-82M-v1.0-ONNX
 *     dtype: q8             # q8 (~92 MB) | fp32 (~330 MB, best quality)
 *     device: null          # null = auto (CPU via onnxruntime-node)
 *     cache_dir: null       # default: ~/.cache/s2v-kokoro
 *     remote_host: null     # force a HF endpoint, e.g. https://hf-mirror.com
 *     gap_ms: 60            # silence inserted between sentence segments
 *
 * Subtitles: Kokoro exposes no word-boundary timings, so cues fall back to
 * the punctuation-split proportional timing in subtitles.js (same as the
 * vibevoice provider).
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const chalk = require('chalk');
const { resolveAll, assertDeps } = require('./deps');

const DEFAULT_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const HF_HOST = 'https://huggingface.co/';
const HF_MIRROR = 'https://hf-mirror.com/';
const KOKORO_SAMPLE_RATE = 24000;

// Kokoro's transformer consumes at most ~510 phoneme tokens per pass and
// kokoro-js silently truncates beyond that, so narration must be fed in
// sentence-sized chunks. ~480 chars ≈ 60–70 words is a safe ceiling.
const MAX_CHUNK_CHARS = 480;

/**
 * Curated voice list (English voices only — kokoro-js phonemizes English).
 * Metadata mirrors the grades published in the Kokoro-82M voice table.
 */
const KOKORO_VOICES = {
  'af_heart':   { gender: 'Female', lang: 'English (US)', note: 'Warm, expressive — best overall voice, top pick for narration' },
  'af_bella':   { gender: 'Female', lang: 'English (US)', note: 'Bright, enthusiastic — great for energetic explainers' },
  'af_nicole':  { gender: 'Female', lang: 'English (US)', note: 'Soft, close-mic whisper tone — intimate storytelling' },
  'af_kore':    { gender: 'Female', lang: 'English (US)', note: 'Steady, professional delivery' },
  'af_sarah':   { gender: 'Female', lang: 'English (US)', note: 'Clear, neutral American female' },
  'af_sky':     { gender: 'Female', lang: 'English (US)', note: 'Light, casual tone' },
  'am_michael': { gender: 'Male',   lang: 'English (US)', note: 'Calm, balanced American male — reliable narration default' },
  'am_fenrir':  { gender: 'Male',   lang: 'English (US)', note: 'Deep, resonant male' },
  'am_puck':    { gender: 'Male',   lang: 'English (US)', note: 'Lively, playful delivery' },
  'am_adam':    { gender: 'Male',   lang: 'English (US)', note: 'Neutral male (lower naturalness)' },
  'bf_emma':    { gender: 'Female', lang: 'English (UK)', note: 'Best British female — poised BBC-style delivery' },
  'bf_isabella':{ gender: 'Female', lang: 'English (UK)', note: 'Refined British female' },
  'bm_george':  { gender: 'Male',   lang: 'English (UK)', note: 'Warm British male, documentary feel' },
  'bm_fable':   { gender: 'Male',   lang: 'English (UK)', note: 'Storyteller cadence, British male' },
  'bm_lewis':   { gender: 'Male',   lang: 'English (UK)', note: 'Casual British male' },
};

function checkDeps(config) {
  try {
    require.resolve('kokoro-js');
  } catch {
    throw new Error(
      'kokoro-js is not installed (required for voice_provider: kokoro).\n' +
      '  Install with: npm install kokoro-js'
    );
  }
  assertDeps(['ffmpeg']);
}

/**
 * Split narration into model-safe chunks: sentence boundaries first, then
 * comma boundaries for overlong sentences, then merge tiny neighbours.
 */
function splitIntoChunks(text, maxChars = MAX_CHUNK_CHARS) {
  const sentences = text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]*\s*/g) || [text];

  const pieces = [];
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (sentence.length <= maxChars) {
      pieces.push(sentence);
      continue;
    }
    let buffer = '';
    for (const part of sentence.split(/(?<=,)\s+/)) {
      const candidate = buffer ? `${buffer} ${part}` : part;
      if (buffer && candidate.length > maxChars) {
        pieces.push(buffer);
        buffer = part;
      } else {
        buffer = candidate;
      }
    }
    if (buffer.trim()) pieces.push(buffer.trim());
  }

  const merged = [];
  for (const piece of pieces) {
    const last = merged[merged.length - 1];
    if (last && `${last} ${piece}`.length <= maxChars) {
      merged[merged.length - 1] = `${last} ${piece}`;
    } else {
      merged.push(piece);
    }
  }
  return merged;
}

function clampSpeed(speed) {
  const n = Number(speed);
  if (!Number.isFinite(n)) return 1.0;
  return Math.min(2.0, Math.max(0.5, n));
}

/**
 * huggingface.co is unreachable on some networks (it hangs rather than
 * failing fast), so probe it briefly and fall back to the hf-mirror.com
 * mirror. An explicit config.remote_host always wins.
 */
async function resolveRemoteHost(explicit) {
  if (explicit) return explicit;
  try {
    await fetch(`${HF_HOST}${DEFAULT_MODEL}/resolve/main/config.json`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(4000),
    });
    return HF_HOST;
  } catch {
    console.log(chalk.yellow('  huggingface.co unreachable — using hf-mirror.com mirror'));
    return HF_MIRROR;
  }
}

function makeProgressLogger() {
  const lastLogged = new Map();
  return (p) => {
    if (p.status !== 'progress' || !p.file || !p.total) return;
    const pct = Math.floor((p.loaded / p.total) * 100);
    const prev = lastLogged.get(p.file) ?? -10;
    if (pct >= prev + 10 || pct === 100) {
      lastLogged.set(p.file, pct);
      process.stdout.write(`\r  ${p.file}: ${pct}%   `);
      if (pct === 100) process.stdout.write('\n');
    }
  };
}

let modelPromise = null;

async function loadTTS(config) {
  if (!modelPromise) modelPromise = doLoad(config);
  return modelPromise;
}

async function doLoad(config) {
  checkDeps(config);

  const { KokoroTTS } = require('kokoro-js');
  const { env } = require('@huggingface/transformers');

  const cacheDir = config.kokoro.cache_dir ||
    path.join(os.homedir(), '.cache', 's2v-kokoro');
  fs.mkdirSync(cacheDir, { recursive: true });
  env.cacheDir = cacheDir;
  env.allowLocalModels = false;
  env.remoteHost = await resolveRemoteHost(config.kokoro.remote_host);

  const dtype = config.kokoro.dtype || 'q8';
  const loadOpts = { dtype, progress_callback: makeProgressLogger() };
  if (config.kokoro.device) loadOpts.device = config.kokoro.device;

  const sizeHint = dtype === 'q8' ? '~92 MB' : '~330 MB';
  console.log(chalk.dim(`  loading Kokoro-82M (${dtype}, first run downloads ${sizeHint})…`));

  try {
    return await KokoroTTS.from_pretrained(config.kokoro.model || DEFAULT_MODEL, loadOpts);
  } catch (err) {
    if (env.remoteHost !== HF_MIRROR && !config.kokoro.remote_host) {
      console.log(chalk.yellow('  download failed — retrying via hf-mirror.com…'));
      env.remoteHost = HF_MIRROR;
      return await KokoroTTS.from_pretrained(config.kokoro.model || DEFAULT_MODEL, loadOpts);
    }
    throw err;
  }
}

/**
 * Synthesize one paragraph → Float32Array at 24 kHz mono.
 * Long paragraphs are generated sentence-by-sentence and concatenated
 * (kokoro silently truncates anything beyond ~510 phonemes).
 */
async function synthesize(tts, text, kokoro) {
  const chunks = splitIntoChunks(text);
  const gapSamples = Math.round(KOKORO_SAMPLE_RATE * ((kokoro.gap_ms ?? 60) / 1000));
  const gap = new Float32Array(gapSamples);
  const speed = clampSpeed(kokoro.speed);
  const voice = kokoro.voice || 'af_heart';

  const parts = [];
  for (let i = 0; i < chunks.length; i++) {
    const audio = await tts.generate(chunks[i], { voice, speed });
    parts.push(audio.audio);
    if (i < chunks.length - 1) parts.push(gap);
  }

  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function float32ToWav(samples, sampleRate) {
  const bytesPerSample = 2;
  const buffer = Buffer.alloc(44 + samples.length * bytesPerSample);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples.length * bytesPerSample, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);           // PCM
  buffer.writeUInt16LE(1, 22);           // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * bytesPerSample, 28);
  buffer.writeUInt16LE(bytesPerSample, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples.length * bytesPerSample, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.min(1, Math.max(-1, samples[i]));
    buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buffer;
}

async function generateAllAudio(config) {
  checkDeps(config);

  const kokoro = config.kokoro || {};
  const chunksDir = config.chunksDir;
  const txtFiles = fs.readdirSync(chunksDir)
    .filter(f => /^p\d+\.txt$/.test(f))
    .sort();

  let generated = 0;
  let cached = 0;
  let tts = null;

  for (const txtFile of txtFiles) {
    const base = path.basename(txtFile, '.txt');
    const txtPath = path.join(chunksDir, txtFile);
    const wavPath = path.join(chunksDir, `${base}.wav`);
    const rawPath = path.join(chunksDir, `${base}.kokoro.wav`);

    if (fs.existsSync(wavPath) && fs.statSync(wavPath).mtimeMs > fs.statSync(txtPath).mtimeMs) {
      console.log(chalk.dim(`  ~ ${base} (cached)`));
      cached++;
      continue;
    }

    if (!tts) tts = await loadTTS(config);

    const text = fs.readFileSync(txtPath, 'utf-8').trim();
    const samples = await synthesize(tts, text, kokoro);
    fs.writeFileSync(rawPath, float32ToWav(samples, KOKORO_SAMPLE_RATE));

    execFileSync(resolveAll().ffmpeg || 'ffmpeg',
      ['-y', '-i', rawPath, '-ar', String(config.audio_sample_rate), '-ac', '1', wavPath],
      { stdio: 'pipe', windowsHide: true }
    );

    const seconds = samples.length / KOKORO_SAMPLE_RATE;
    console.log(chalk.green(`  + ${base} (${seconds.toFixed(2)}s)`));
    generated++;
  }

  if (generated === 0) console.log(chalk.green(`  0 generated, ${cached} cached`));
  else console.log(chalk.green(`  ${generated} generated, ${cached} cached`));
  return txtFiles.length;
}

/**
 * One-shot preview synthesis for the web editor: text → MP3 file.
 * Returns the audio duration in seconds.
 */
async function synthesizePreviewMp3(text, outMp3Path, kokoroOpts = {}) {
  checkDeps({});

  const config = { kokoro: { ...kokoroOpts } };
  const tts = await loadTTS(config);
  const samples = await synthesize(tts, text, config.kokoro);
  const tmpWav = outMp3Path.replace(/\.mp3$/, '.src.wav');
  fs.writeFileSync(tmpWav, float32ToWav(samples, KOKORO_SAMPLE_RATE));
  execFileSync(resolveAll().ffmpeg || 'ffmpeg', ['-y', '-i', tmpWav, '-b:a', '96k', outMp3Path], { stdio: 'pipe', windowsHide: true });
  try { fs.unlinkSync(tmpWav); } catch { /* best effort */ }
  return samples.length / KOKORO_SAMPLE_RATE;
}

module.exports = {
  generateAllAudio,
  checkDeps,
  splitIntoChunks,
  synthesizePreviewMp3,
  KOKORO_VOICES,
};
