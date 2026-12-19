/**
 * Voice browser — lists available Edge TTS voices with filtering by language
 * and gender. Includes curated recommendations with sample text previews.
 */

const { execFileSync } = require('child_process');
const chalk = require('chalk');
const { edgeTtsSpawn } = require('./deps');
const { KOKORO_VOICES } = require('./tts-kokoro');

/**
 * Curated voice recommendations with sample descriptions.
 * These are the best voices for narration based on quality and naturalness.
 * The Multilingual family is Microsoft's newest generation — noticeably more
 * natural than the older Neural voices, especially for English narration.
 */
const RECOMMENDED = {
  'en-US-AndrewMultilingualNeural': { gender: 'Male',   lang: 'English (US)',     note: '★ Most natural English male — podcast-style, best pick for narration' },
  'en-US-AvaMultilingualNeural':    { gender: 'Female', lang: 'English (US)',     note: '★ Most natural English female — warm, conversational' },
  'en-US-BrianMultilingualNeural':  { gender: 'Male',   lang: 'English (US)',     note: 'Natural male — confident, documentary tone' },
  'en-US-EmmaMultilingualNeural':   { gender: 'Female', lang: 'English (US)',     note: 'Natural female — bright, engaging' },
  'en-GB-RyanNeural':       { gender: 'Male',   lang: 'English (UK)',     note: 'Natural British male — great for professional demos (default)' },
  'en-GB-SoniaNeural':      { gender: 'Female', lang: 'English (UK)',     note: 'Clear British female — warm, authoritative tone' },
  'en-US-GuyNeural':        { gender: 'Male',   lang: 'English (US)',     note: 'Friendly American male — casual, approachable' },
  'en-US-JennyNeural':      { gender: 'Female', lang: 'English (US)',     note: 'American female — clear, professional' },
  'en-US-AriaNeural':       { gender: 'Female', lang: 'English (US)',     note: 'American female — expressive, engaging' },
  'en-US-DavisNeural':      { gender: 'Male',   lang: 'English (US)',     note: 'American male — calm, measured delivery' },
  'en-AU-WilliamNeural':    { gender: 'Male',   lang: 'English (AU)',     note: 'Australian male — relaxed, friendly' },
  'en-AU-NatashaNeural':    { gender: 'Female', lang: 'English (AU)',     note: 'Australian female — bright, clear' },
  'en-IN-PrabhatNeural':    { gender: 'Male',   lang: 'English (India)',  note: 'Indian English male — clear articulation' },
  'en-IN-NeerjaNeural':     { gender: 'Female', lang: 'English (India)', note: 'Indian English female — warm, professional' },
  'es-ES-AlvaroNeural':     { gender: 'Male',   lang: 'Spanish (Spain)',  note: 'Spanish male — warm, engaging' },
  'es-MX-JorgeNeural':      { gender: 'Male',   lang: 'Spanish (Mexico)', note: 'Mexican Spanish male — friendly, clear' },
  'fr-FR-HenriNeural':      { gender: 'Male',   lang: 'French',           note: 'French male — smooth, natural' },
  'fr-FR-DeniseNeural':     { gender: 'Female', lang: 'French',           note: 'French female — elegant delivery' },
  'de-DE-ConradNeural':     { gender: 'Male',   lang: 'German',           note: 'German male — clear, professional' },
  'de-DE-KatjaNeural':      { gender: 'Female', lang: 'German',           note: 'German female — precise, authoritative' },
  'pt-BR-AntonioNeural':    { gender: 'Male',   lang: 'Portuguese (BR)',  note: 'Brazilian Portuguese male — natural flow' },
  'it-IT-DiegoNeural':      { gender: 'Male',   lang: 'Italian',          note: 'Italian male — warm, expressive' },
  'ja-JP-KeitaNeural':      { gender: 'Male',   lang: 'Japanese',         note: 'Japanese male — clear pronunciation' },
  'zh-CN-YunxiNeural':      { gender: 'Male',   lang: 'Chinese (CN)',     note: 'Mandarin male — natural, authoritative' },
  'ko-KR-InJoonNeural':     { gender: 'Male',   lang: 'Korean',           note: 'Korean male — professional tone' },
  'hi-IN-MadhurNeural':     { gender: 'Male',   lang: 'Hindi',            note: 'Hindi male — clear, professional' },
  'ar-SA-HamedNeural':      { gender: 'Male',   lang: 'Arabic (Saudi)',   note: 'Arabic male — formal, clear' },
  'nl-NL-MaartenNeural':    { gender: 'Male',   lang: 'Dutch',            note: 'Dutch male — clear, professional' },
  'tr-TR-AhmetNeural':      { gender: 'Male',   lang: 'Turkish',          note: 'Turkish male — clear articulation' },
};

/**
 * List the local Kokoro-82M voices (no model download or edge-tts needed).
 */
function listKokoroVoices({ lang, gender, json } = {}) {
  let entries = Object.entries(KOKORO_VOICES);
  if (lang) {
    entries = entries.filter(([name]) =>
      name.startsWith(lang.toLowerCase() + '_') ||
      KOKORO_VOICES[name].lang.toLowerCase().includes(lang.toLowerCase())
    );
  }
  if (gender) {
    entries = entries.filter(([, v]) => v.gender.toLowerCase() === gender.toLowerCase());
  }

  if (json) {
    console.log(JSON.stringify(Object.fromEntries(entries), null, 2));
    return;
  }

  console.log(chalk.bold('\n  Kokoro-82M voices (local, open-source, offline)\n'));
  for (const [name, v] of entries) {
    const top = name === 'af_heart' || name === 'am_michael' ? chalk.yellow(' ★') : '';
    console.log(`  ${chalk.green(name.padEnd(14))} ${chalk.dim(v.gender.padEnd(8))} ${v.lang.padEnd(14)} ${v.note}${top}`);
  }

  console.log(chalk.bold('\n  Usage\n'));
  console.log(chalk.dim('  1. Install once:  npm install kokoro-js   (downloads model ~92 MB on first run)'));
  console.log(chalk.dim('  2. demo.yaml:     voice_provider: kokoro'));
  console.log(chalk.dim('                    kokoro:'));
  console.log(chalk.dim('                      voice: af_heart        # speed: 1.0'));
  console.log(chalk.dim('  3. Or CLI:        s2v build --voice-provider kokoro --kokoro-voice af_heart\n'));
}

/**
 * List available voices, optionally filtered by language and gender.
 */
async function listVoices(opts = {}) {
  const { lang, gender, json, provider } = opts;

  if (provider === 'kokoro') {
    listKokoroVoices({ lang, gender, json });
    return;
  }

  // Show recommended voices first
  if (!json) {
    console.log(chalk.bold('\n  Recommended voices for narration\n'));

    let filtered = Object.entries(RECOMMENDED);
    if (lang) {
      filtered = filtered.filter(([name]) =>
        name.toLowerCase().startsWith(lang.toLowerCase() + '-') ||
        name.toLowerCase().includes(`-${lang.toLowerCase()}`)
      );
    }
    if (gender) {
      filtered = filtered.filter(([, v]) =>
        v.gender.toLowerCase() === gender.toLowerCase()
      );
    }

    if (filtered.length === 0) {
      console.log(chalk.yellow('  No recommended voices match your filter.\n'));
    } else {
      for (const [name, v] of filtered) {
        const def = name === 'en-GB-RyanNeural' ? chalk.dim(' ← default') : '';
        console.log(`  ${chalk.green(name.padEnd(28))} ${chalk.dim(v.gender.padEnd(8))} ${v.lang.padEnd(22)} ${v.note}${def}`);
      }
    }

    console.log(chalk.bold('\n  Voice tuning options\n'));
    console.log('  --rate     Speech rate:  "-10%" (slower) to "+20%" (faster)');
    console.log('  --pitch    Pitch shift:  "-4Hz" (deeper) to "+4Hz" (higher)\n');
    console.log(chalk.dim('  Example: s2v build --voice en-US-GuyNeural --rate "-3%" --pitch "+1Hz"\n'));
    console.log(chalk.dim('  Or in demo.yaml:'));
    console.log(chalk.dim('    voice: en-US-GuyNeural'));
    console.log(chalk.dim('    rate: "-3%"'));
    console.log(chalk.dim('    pitch: "+1Hz"\n'));
  }

  // Try to get full list from edge-tts
  if (!json) {
    console.log(chalk.bold('  All available voices'));
    console.log(chalk.dim('  (requires edge-tts installed: pip install edge-tts)\n'));
  }

  try {
    const [cmd, prefix] = edgeTtsSpawn();
    const raw = execFileSync(cmd, [...prefix, '--list-voices'], { encoding: 'utf-8', timeout: 15000, windowsHide: true });
    const lines = raw.trim().split('\n');

    // Parse voice list
    const voices = [];
    let current = {};
    for (const line of lines) {
      if (line.startsWith('Name: ')) {
        if (current.name) voices.push(current);
        current = { name: line.replace('Name: ', '').trim() };
      } else if (line.startsWith('Gender: ')) {
        current.gender = line.replace('Gender: ', '').trim();
      } else {
        const row = line.trim().match(/^(\S+-\S+)\s+(Male|Female)\b/i);
        if (row) voices.push({ name: row[1], gender: row[2] });
      }
    }
    if (current.name) voices.push(current);

    // Filter
    let filtered = voices;
    if (lang) {
      filtered = filtered.filter(v =>
        v.name.toLowerCase().startsWith(lang.toLowerCase() + '-')
      );
    }
    if (gender) {
      filtered = filtered.filter(v =>
        v.gender && v.gender.toLowerCase() === gender.toLowerCase()
      );
    }

    if (json) {
      console.log(JSON.stringify(filtered, null, 2));
    } else {
      console.log(chalk.dim(`  ${filtered.length} voices found${lang ? ` for "${lang}"` : ''}${gender ? ` (${gender})` : ''}\n`));
      for (const v of filtered) {
        const isRecommended = RECOMMENDED[v.name] ? chalk.yellow(' ★') : '';
        console.log(`  ${chalk.dim(v.name.padEnd(32))} ${(v.gender || '').padEnd(8)}${isRecommended}`);
      }
      console.log();
    }
  } catch {
    if (json) {
      const fallback = Object.entries(RECOMMENDED).map(([name, voice]) => ({ name, gender: voice.gender }))
        .filter(v => !lang || v.name.toLowerCase().startsWith(lang.toLowerCase() + '-'))
        .filter(v => !gender || v.gender.toLowerCase() === gender.toLowerCase());
      console.log(JSON.stringify(fallback, null, 2));
    } else {
      console.log(chalk.yellow('  Edge voice list unavailable — showing recommendations only.'));
      console.log(chalk.dim('  Check your network, or install edge-tts with pip install edge-tts.'));
    }
  }
}

/**
 * Generate a voice sample — creates a short audio clip with the given voice.
 * Useful for previewing voices before committing to one.
 */
async function generateSample(voiceName, outputPath, opts = {}) {
  const rate = opts.rate || '-5%';
  const pitch = opts.pitch || '-2Hz';
  const sampleText = opts.text || 'This is a sample of the voice you selected for your video narration. It demonstrates the tone, pace, and clarity you can expect in your final video.';

  try {
    const [cmd, prefix] = edgeTtsSpawn();
    execFileSync(cmd,
      [...prefix, '--voice', voiceName, '--rate=' + rate, '--pitch=' + pitch, '--text', sampleText, '--write-media', outputPath],
      { stdio: 'pipe', windowsHide: true }
    );
    return outputPath;
  } catch (err) {
    throw new Error(`Failed to generate sample for ${voiceName}: ${err.message}`);
  }
}

module.exports = { listVoices, generateSample, RECOMMENDED };
