/**
 * Slide importer — converts slides from various sources into numbered PNGs.
 *
 * Supported sources:
 *   - "directory"      → copies and renames PNGs from a folder
 *   - "pptx"           → converts PowerPoint to PNGs via LibreOffice headless
 *   - "google-slides"  → exports slides as PNGs via Google Slides API
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { loadConfig } = require('./config');

/**
 * Import slides from a directory of existing PNGs.
 * Copies and renames them to slide-00.png, slide-01.png, etc.
 */
async function importFromDirectory(config) {
  const sourceDir = config.sourceDir;
  const outDir = config.slidesDir;

  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Slides directory not found: ${sourceDir}`);
  }

  fs.mkdirSync(outDir, { recursive: true });

  const files = fs.readdirSync(sourceDir)
    .filter(f => /\.(png|jpg|jpeg|webp)$/i.test(f))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  if (files.length === 0) {
    throw new Error(`No image files found in ${sourceDir}`);
  }

  for (let i = 0; i < files.length; i++) {
    const src = path.join(sourceDir, files[i]);
    const dest = path.join(outDir, `slide-${String(i).padStart(2, '0')}.png`);

    if (files[i].toLowerCase().endsWith('.png')) {
      fs.copyFileSync(src, dest);
    } else {
      // Convert non-PNG images to PNG using sharp
      const sharp = require('sharp');
      // Read from a buffer so libvips does not keep the user's file locked on Windows.
      await sharp(await fs.promises.readFile(src)).png().toFile(dest);
    }
  }

  console.log(chalk.green(`  ${files.length} slides imported from ${sourceDir}`));
  return files.length;
}

// Use the same multipage PDF and Windows PowerPoint exporters as the web UI.
// LibreOffice's direct PNG export otherwise silently returns just one slide.
function importFromPptx(config) {
  if (!config.pptxPath || !fs.existsSync(config.pptxPath)) {
    throw new Error(`PowerPoint file not found: ${config.pptxPath}`);
  }
  const { exportSlidesAsPng } = require('./pptx-to-video');
  return exportSlidesAsPng(config.pptxPath, config.outputDir);
}

/**
 * Import slides from Google Slides via the Slides API (authenticated).
 * Requires: GOOGLE_APPLICATION_CREDENTIALS (service account) or GOOGLE_API_KEY.
 * The presentation must be shared with the service account email.
 */
async function importFromGoogleSlides(config) {
  const slideId = config.slides_id;
  const outDir = config.slidesDir;

  if (!slideId) {
    throw new Error('slides_id is required in demo.yaml for google-slides source');
  }

  const { google } = require('googleapis');
  let auth;

  // ADC (gcloud auth application-default login), service account, or API key
  try {
    auth = new google.auth.GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/presentations.readonly'],
    });
  } catch {
    if (process.env.GOOGLE_API_KEY) {
      auth = process.env.GOOGLE_API_KEY;
    } else {
      throw new Error(
        'Google authentication required.\n' +
        '  Run: gcloud auth application-default login\n' +
        '  Or set GOOGLE_APPLICATION_CREDENTIALS or GOOGLE_API_KEY.'
      );
    }
  }

  fs.mkdirSync(outDir, { recursive: true });

  console.log(chalk.dim('  Authenticating with Google Slides API…'));

  const slides = google.slides({ version: 'v1', auth });
  const presentation = await slides.presentations.get({ presentationId: slideId });
  const slideList = presentation.data.slides;

  console.log(chalk.blue(`  Exporting ${slideList.length} slides from Google Slides…`));

  // Export each slide as PNG via the thumbnail API
  for (let i = 0; i < slideList.length; i++) {
    const slideObjectId = slideList[i].objectId;
    const thumbnail = await slides.presentations.pages.getThumbnail({
      presentationId: slideId,
      pageObjectId: slideObjectId,
      'thumbnailProperties.mimeType': 'PNG',
      'thumbnailProperties.thumbnailSize': 'LARGE',
    });

    const imageUrl = thumbnail.data.contentUrl;
    const https = require('https');

    await new Promise((resolve, reject) => {
      const dest = path.join(outDir, `slide-${String(i).padStart(2, '0')}.png`);
      const file = fs.createWriteStream(dest);
      https.get(imageUrl, response => {
        response.pipe(file);
        file.on('finish', () => { file.close(); resolve(); });
      }).on('error', reject);
    });

    console.log(chalk.green(`  + slide-${String(i).padStart(2, '0')}`));
  }

  console.log(chalk.green(`  ${slideList.length} slides exported from Google Slides`));
  return slideList.length;
}

/**
 * Main import dispatcher — routes to the correct importer based on config.
 */
async function importSlides(dir, cliOpts = {}) {
  const config = loadConfig(dir, cliOpts);

  console.log(chalk.bold('\n  Importing slides…'));
  console.log(chalk.dim(`  Source: ${config.slides_source}`));

  switch (config.slides_source) {
    case 'directory':
      return importFromDirectory(config);
    case 'pptx':
      return importFromPptx(config);
    case 'google-slides':
      return await importFromGoogleSlides(config);
    default:
      throw new Error(`Unknown slides_source: ${config.slides_source}. Use "directory", "pptx", or "google-slides".`);
  }
}

module.exports = { importSlides, importFromDirectory, importFromPptx, importFromGoogleSlides };
