/**
 * Azure Personal Voice provider — synthesises via Azure AI Speech REST using
 * an enrolled speakerProfileId (voice clone).
 *
 * Prerequisites:
 *   - Azure Speech resource in a region that supports Personal Voice.
 *   - Responsible-AI application approved for Custom Neural Voice
 *     (https://aka.ms/customneural).
 *   - A speaker profile enrolled via Speech Studio (https://speech.microsoft.com):
 *     record the consent statement, upload a 60 s+ sample, copy the resulting
 *     speakerProfileId into demo.yaml under `azure.speaker_profile_id`.
 *   - AZURE_SPEECH_KEY env var with the Speech resource key.
 *
 * Synthesis uses SSML with <mstts:ttsembedding speakerProfileId="…">.
 */

const { execFileSync } = require('child_process');
const { resolveAll } = require('./deps');
const fs = require('fs');
const path = require('path');
const chalk = require('chalk');

function checkConfig(config) {
  const a = config.azure || {};
  if (!a.key) {
    throw new Error('AZURE_SPEECH_KEY env var is required for voice_provider: azure-personal.');
  }
  if (!a.region) {
    throw new Error('azure.region is required in demo.yaml (e.g. "eastus").');
  }
  if (!a.speaker_profile_id) {
    throw new Error(
      'azure.speaker_profile_id is required. Enrol your voice in Speech Studio ' +
      '(https://speech.microsoft.com → Custom Voice → Personal Voice) and paste the GUID.'
    );
  }
  try {
    execFileSync(resolveAll().ffmpeg || 'ffmpeg', ['-version'], { stdio: 'pipe', windowsHide: true });
  } catch {
    throw new Error('ffmpeg not found. Install it from https://ffmpeg.org or via your package manager.');
  }
}

function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildSsml(text, azure) {
  const safe = escapeXml(text);
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="en-US">
  <voice name="${azure.base_voice}">
    <mstts:ttsembedding speakerProfileId="${azure.speaker_profile_id}">
      ${safe}
    </mstts:ttsembedding>
  </voice>
</speak>`;
}

async function synthesizeChunk(text, mp3Path, azure) {
  const endpoint = `https://${azure.region}.tts.speech.microsoft.com/cognitiveservices/v1`;
  const ssml = buildSsml(text, azure);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': azure.key,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': azure.output_format,
      'User-Agent': 'script-to-video',
    },
    body: ssml,
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Azure TTS ${res.status} ${res.statusText}: ${body.slice(0, 500)}`);
  }

  const audio = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(mp3Path, audio);
}

async function generateAllAudio(config) {
  checkConfig(config);

  const chunksDir = config.chunksDir;
  const txtFiles = fs.readdirSync(chunksDir)
    .filter(f => /^p\d+\.txt$/.test(f))
    .sort();

  let generated = 0;
  let cached = 0;

  for (const txtFile of txtFiles) {
    const base = path.basename(txtFile, '.txt');
    const txtPath = path.join(chunksDir, txtFile);
    const wavPath = path.join(chunksDir, `${base}.wav`);
    const mp3Path = path.join(chunksDir, `${base}.mp3`);

    if (fs.existsSync(wavPath) && fs.statSync(wavPath).mtimeMs > fs.statSync(txtPath).mtimeMs) {
      console.log(chalk.dim(`  ~ ${base} (cached)`));
      cached++;
      continue;
    }

    const text = fs.readFileSync(txtPath, 'utf-8').trim();
    await synthesizeChunk(text, mp3Path, config.azure);

    execFileSync(resolveAll().ffmpeg || 'ffmpeg',
      ['-y', '-i', mp3Path, '-ar', String(config.audio_sample_rate), '-ac', '1', wavPath],
      { stdio: 'pipe', windowsHide: true }
    );

    console.log(chalk.green(`  + ${base}`));
    generated++;
  }

  console.log(chalk.green(`  ${generated} generated, ${cached} cached`));
  return txtFiles.length;
}

module.exports = { generateAllAudio, synthesizeChunk, buildSsml, checkConfig };
