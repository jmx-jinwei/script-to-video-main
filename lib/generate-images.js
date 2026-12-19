/**
 * Image generation module — turns narration into per-page slide images,
 * so a blog video can be produced without any pre-existing slides.
 *
 * Flow:
 *   narration.txt (one paragraph per page)
 *     → [optional] LLM rewrites each paragraph into a concise English
 *       image prompt with a locked style prefix
 *     → text-to-image provider
 *     → sharp cover-crop to config.resolution
 *     → slide-XX.png (feeds the normal import → render pipeline)
 *
 * Providers:
 *   siliconflow   POST /v1/images/generations — FLUX.1-schnell free tier,
 *                 needs SILICONFLOW_API_KEY (cloud.siliconflow.cn), direct
 *                 access from CN
 *   pollinations  GET image.pollinations.ai — keyless, throttled, no signup;
 *                 good default when no key is configured
 *
 * The LLM step reuses narrate-ai's provider config (DEEPSEEK_API_KEY etc.).
 * Without any LLM key, pass useAiPrompts: false and the narration text
 * itself becomes the prompt (works fine for English narration).
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const sharp = require('sharp');
const {
  PROVIDERS,
  callOpenAICompatible,
  alignParagraphCount,
} = require('./narrate-ai');

const IMAGE_PROVIDERS = {
  siliconflow: {
    name: 'SiliconFlow',
    endpoint: 'https://api.siliconflow.cn/v1/images/generations',
    envKey: 'SILICONFLOW_API_KEY',
    defaultModel: 'black-forest-labs/FLUX.1-schnell',
  },
  pollinations: {
    name: 'Pollinations',
    endpoint: 'https://image.pollinations.ai/prompt/',
    envKey: null,
    defaultModel: 'flux',
  },
};

// Style presets keep every page visually coherent. "cinematic" photography
// reads best on the free models (flat illustration exposes their blur the
// most), so it is the default. `image_gen.style` accepts a preset name or any
// raw style text.
const STYLE_PRESETS = {
  cinematic: 'soft cinematic photography, warm diffused natural light, shallow depth of field, cozy muted color palette, high detail, sharp focus, no text, no letters, no watermark',
  flat: 'modern flat editorial illustration, clean minimal composition, soft gradients, cohesive muted color palette, no text, no letters, no watermark',
  cozy3d: 'cozy stylized 3d render, soft rounded shapes, warm pastel palette, gentle soft lighting, cute miniature diorama scene, high detail, no text, no letters, no watermark',
};

const DEFAULT_STYLE = STYLE_PRESETS.cinematic;

// SiliconFlow applies this when no negative_prompt is configured; Pollinations
// has no negative-prompt parameter.
const DEFAULT_NEGATIVE =
  'text, letters, words, watermark, logo, signature, blurry, low quality, ' +
  'jpeg artifacts, distorted anatomy, extra fingers';

function resolveStyle(style) {
  if (style == null || style === '') return DEFAULT_STYLE;
  return STYLE_PRESETS[style] || style;
}

const IMAGE_PROMPT_SYSTEM = `You are a prompt engineer for text-to-image models.
The user sends narration paragraphs, one per video page. For EACH paragraph,
write ONE concise English image prompt (max 60 words) for a single illustration
that visually supports that narration.

Rules:
1. Exactly one prompt per paragraph, in the same order.
2. One prompt per line, no numbering, no quotes, no explanations.
3. Every prompt must name one clear focal subject, its setting, the lighting,
   and the shot type (wide / medium / close-up). Vary the shot type across
   pages, but keep characters, setting and art direction consistent so the
   pages feel like one coherent deck.
4. Do NOT include any text, letters, numbers, logos or watermarks in the image.
5. Avoid close-ups of screens, monitors, documents or book pages — diffusion
   models render their content as unreadable blur; show the device or scene
   from an angle where the display is not the focus.
6. Prefer one unified scene over split, collage or side-by-side comparison
   compositions.
7. Concrete and visual: specific objects, places and actions beat abstract
   concepts. If the narration is abstract, show a concrete metaphor.`;

function resolveImageProvider(name) {
  const key = name || 'pollinations';
  const provider = IMAGE_PROVIDERS[key];
  if (!provider) {
    throw new Error(`Unknown image provider "${name}". Available: ${Object.keys(IMAGE_PROVIDERS).join(', ')}`);
  }
  return key;
}

/** Pollinations is keyless; SiliconFlow needs its key at call time. */
function resolveImageApiKey(providerName, config, opts) {
  const provider = IMAGE_PROVIDERS[providerName];
  if (!provider.envKey) return null;
  const key = opts.apiKey || (config.image_gen && config.image_gen.api_key) ||
    process.env[provider.envKey] || null;
  if (!key) {
    throw new Error(
      `${provider.name} 需要 API Key。设置环境变量 ${provider.envKey}（在 cloud.siliconflow.cn 免费注册即可获取），` +
      `或改用免费无需 Key 的 --image-provider pollinations`
    );
  }
  return key;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function withRetry(fn, label, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < retries - 1) {
        console.log(chalk.yellow(`  ${label} 失败，${2 * (i + 1)}s 后重试 (${i + 1}/${retries})…`));
        await sleep(2000 * (i + 1));
      }
    }
  }
  throw lastErr;
}

/**
 * Rewrite narration paragraphs into image prompts via a text LLM.
 * Falls back to the narration text itself when no LLM is usable.
 */
async function buildImagePrompts(paragraphs, opts = {}) {
  const provider = opts.providerObj || PROVIDERS[opts.provider || 'deepseek'];
  if (!provider) {
    throw new Error(`Unknown LLM provider: ${opts.provider}`);
  }
  const apiKey = opts.apiKey || (provider.envKey ? process.env[provider.envKey] : null);
  if (!apiKey) {
    console.log(chalk.yellow('  未配置 LLM Key，直接用讲稿原文作为生图提示词…'));
    return paragraphs.map(p => p.slice(0, 400));
  }

  const userMessage =
    `共 ${paragraphs.length} 页。下面是每页的讲解词，请为每页写一条英文生图提示词：\n\n` +
    paragraphs.map((p, i) => `--- 第 ${i + 1} 页 ---\n${p}`).join('\n\n');

  const raw = await callOpenAICompatible(
    apiKey, provider.baseUrl, opts.model || provider.defaultModel,
    IMAGE_PROMPT_SYSTEM, userMessage
  );

  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
  return alignParagraphCount(lines.join('\n\n'), paragraphs.length)
    .split(/\n\n+/)
    .map(s => s.replace(/\n+/g, ' ').trim());
}

/**
 * Call the text-to-image provider, return raw image bytes.
 */
async function generateImageBytes(prompt, opts) {
  const providerName = opts.provider;
  const provider = IMAGE_PROVIDERS[providerName];
  const seedPart = opts.seed != null ? `&seed=${opts.seed}` : '';

  if (providerName === 'siliconflow') {
    const res = await fetch(provider.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({
        model: opts.model || provider.defaultModel,
        prompt,
        image_size: opts.size || '1344x768',
        batch_size: 1,
        negative_prompt: opts.negativePrompt || DEFAULT_NEGATIVE,
        ...(opts.steps ? { num_inference_steps: opts.steps } : {}),
        ...(opts.seed != null ? { seed: opts.seed } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 401) {
        throw new Error('SiliconFlow 401：API Key 无效，请检查 SILICONFLOW_API_KEY');
      }
      throw new Error(`SiliconFlow ${res.status}: ${body.slice(0, 300)}`);
    }
    const data = await res.json();
    const url = (data.images && data.images[0] && data.images[0].url) ||
      (data.data && data.data[0] && data.data[0].url) || null;
    if (!url) throw new Error('SiliconFlow 响应中没有图片 URL');
    const imgRes = await fetch(url);
    if (!imgRes.ok) throw new Error(`下载生成图片失败: HTTP ${imgRes.status}`);
    return Buffer.from(await imgRes.arrayBuffer());
  }

  // pollinations — the prompt IS the URL path; response body is the image.
  // The anonymous tier is rate-limited (≈1 image/30–60s): pace requests and
  // wait out HTTP 402/429 instead of failing the whole deck.
  const url =
    provider.endpoint + encodeURIComponent(prompt.slice(0, 1500)) +
    `?width=${opts.width || 1280}&height=${opts.height || 720}` +
    `&model=${encodeURIComponent(opts.model || provider.defaultModel)}` +
    `&nologo=true` + seedPart;

  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(url);
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    if ((res.status === 402 || res.status === 429) && attempt < maxAttempts) {
      console.log(chalk.yellow(`  Pollinations 限流（${res.status}），等待 30s 后重试 ${attempt}/${maxAttempts - 1}…`));
      await sleep(30000);
      continue;
    }
    throw new Error(
      `Pollinations HTTP ${res.status}（免费通道约每分钟 1 张；量大建议注册` +
      ` SiliconFlow 免费 Key：cloud.siliconflow.cn，然后 --image-provider siliconflow）`
    );
  }
  throw new Error('Pollinations 重试次数用尽');
}

/**
 * Generate slide images for narration paragraphs.
 *
 * opts:
 *   paragraphs      array of narration paragraphs (one per page) — required
 *   outDir          directory to write slide-XX.png into — required
 *   resolution      [w, h] final image size (default 1920x1080)
 *   provider        'siliconflow' | 'pollinations' (default: siliconflow if
 *                   SILICONFLOW_API_KEY is set, else pollinations)
 *   model / size / negativePrompt / seed / apiKey
 *   style           global style prefix (DEFAULT_STYLE when omitted)
 *   useAiPrompts    LLM-rewrite paragraphs into prompts (default true)
 *   pages           subset of paragraph indices to generate (default: all)
 *   llmProvider / llmModel / llmApiKey   for the prompt-rewriting step
 *   force           regenerate pages whose PNG already exists
 *   onProgress      (i, total, label) callback per page
 *
 * Returns the list of written file paths.
 */
async function generateSlideImages(opts = {}) {
  const paragraphs = opts.paragraphs;
  if (!paragraphs || paragraphs.length === 0) {
    throw new Error('没有可用的讲稿段落（narration.txt 需每页一段）');
  }
  const outDir = opts.outDir;
  if (!outDir) throw new Error('outDir is required');
  fs.mkdirSync(outDir, { recursive: true });

  const resolution = opts.resolution || [1920, 1080];
  const providerName = resolveImageProvider(
    opts.provider || (process.env.SILICONFLOW_API_KEY ? 'siliconflow' : 'pollinations')
  );
  const apiKey = resolveImageApiKey(providerName, { image_gen: opts.imageGen || {} }, opts);
  const style = resolveStyle(opts.style);

  const [w, h] = resolution;
  // 弱模型在大尺寸下输出发糊：Pollinations 限制长边 1280（保持纵横比），
  // 之后由 sharp 高质量放大到目标分辨率；SiliconFlow 的 FLUX 直接用原生尺寸。
  const genCap = 1280;
  let genWidth = w;
  let genHeight = h;
  if (providerName === 'pollinations' && Math.max(w, h) > genCap) {
    if (w >= h) { genWidth = genCap; genHeight = Math.round(genCap * h / w); }
    else { genHeight = genCap; genWidth = Math.round(genCap * w / h); }
  }
  // SiliconFlow 默认生图尺寸跟随目标纵横比（竖屏项目 → 竖版出图）
  const aspect = w / h;
  const autoSize = aspect > 1.2 ? '1344x768' : aspect < 0.83 ? '768x1344' : '1024x1024';
  const genOpts = {
    provider: providerName,
    model: opts.model,
    apiKey,
    size: opts.size || autoSize,
    negativePrompt: opts.negativePrompt,
    steps: opts.steps,
    seed: opts.seed != null && opts.seed !== '' ? Number(opts.seed) : null,
    width: genWidth,
    height: genHeight,
  };

  const slidePath = (i) => path.join(outDir, `slide-${String(i).padStart(2, '0')}.png`);
  const narrationMtime = opts.narrationPath && fs.existsSync(opts.narrationPath)
    ? fs.statSync(opts.narrationPath).mtimeMs : 0;

  // Which pages actually need generating? Explicit `pages` subset first,
  // then skip pages without narration or with a fresh-enough PNG.
  const todoIdx = (Array.isArray(opts.pages) && opts.pages.length
    ? opts.pages
    : paragraphs.map((_, i) => i)
  ).filter(i => {
    if (i < 0 || i >= paragraphs.length) return false;
    if (!paragraphs[i] || !paragraphs[i].trim()) return false;
    if (opts.force) return true;
    if (!fs.existsSync(slidePath(i))) return true;
    return narrationMtime > 0 && fs.statSync(slidePath(i)).mtimeMs <= narrationMtime;
  });

  if (todoIdx.length === 0) {
    console.log(chalk.green('  所有页面配图已存在（--force 可强制重新生成）'));
    return [];
  }

  // Prompt source: LLM rewrite (only for the pages being generated) or the
  // narration text itself.
  const source = todoIdx.map(i => paragraphs[i]);
  let prompts;
  if (opts.useAiPrompts !== false) {
    console.log(chalk.blue(`  用 LLM 生成 ${source.length} 页的英文生图提示词…`));
    prompts = await buildImagePrompts(source, {
      provider: opts.llmProvider,
      model: opts.llmModel,
      apiKey: opts.llmApiKey,
      providerObj: opts.llmProviderObj,
    });
  } else {
    prompts = source.map(p => p.slice(0, 400));
  }
  if (style) prompts = prompts.map(p => `${style}. ${p}`);

  const written = [];
  for (let k = 0; k < todoIdx.length; k++) {
    const i = todoIdx[k];
    const outPath = slidePath(i);
    if (opts.onProgress) opts.onProgress(i, paragraphs.length, 'generating');
    console.log(chalk.dim(`  生图 第 ${i + 1}/${paragraphs.length} 页 (${providerName})…`));
    // Pollinations 匿名档限流：请求间隔 20s，避免连续 402
    if (providerName === 'pollinations' && k > 0) await sleep(20000);
    const bytes = await withRetry(
      () => generateImageBytes(prompts[k], genOpts),
      `第 ${i + 1} 页生图`
    );
    // Pollinations 匿名档强制右下角水印（nologo 已失效）——裁掉底部 8%
    let pipeline = sharp(bytes);
    if (providerName === 'pollinations') {
      const meta = await pipeline.metadata();
      const cut = Math.round(meta.height * 0.08);
      pipeline = sharp(bytes).extract({ left: 0, top: 0, width: meta.width, height: meta.height - cut });
    }
    await pipeline
      .resize(w, h, { fit: 'cover', position: 'centre' })
      .png()
      .toFile(outPath);
    if (opts.onProgress) opts.onProgress(i, paragraphs.length, 'done');
    console.log(chalk.green(`  + ${path.basename(outPath)}`));
    written.push(outPath);
  }

  return written;
}

/**
 * CLI entry — read narration.txt from a project dir and generate its slides.
 */
async function generateImagesForProject(dir, cliOpts = {}) {
  const { loadConfig } = require('./config');
  const config = loadConfig(dir, cliOpts);

  const narrationPath = config.narrationPath;
  if (!fs.existsSync(narrationPath)) {
    throw new Error(`narration.txt not found in ${dir}`);
  }
  const paragraphs = fs.readFileSync(narrationPath, 'utf-8')
    .split(/\n\n+/).map(p => p.trim()).filter(Boolean);
  if (paragraphs.length === 0) throw new Error('narration.txt 是空的');

  // 图片写入源 slides/ 目录（directory 源），build 时由 import 步骤拷贝
  const outDir = path.join(config.projectDir, config.slides_dir || 'slides');

  const ig = config.image_gen || {};
  return generateSlideImages({
    paragraphs,
    narrationPath,
    outDir,
    resolution: config.resolution,
    provider: cliOpts.imageProvider || ig.provider,
    model: cliOpts.imageModel || ig.model,
    style: cliOpts.imageStyle != null ? cliOpts.imageStyle : ig.style,
    negativePrompt: cliOpts.imageNegative || ig.negative_prompt,
    seed: cliOpts.imageSeed != null ? cliOpts.imageSeed : ig.seed,
    size: cliOpts.imageSize || ig.size,
    steps: ig.steps || undefined,
    apiKey: cliOpts.imageApiKey,
    useAiPrompts: cliOpts.noAi ? false : (ig.use_ai_prompts !== false),
    llmProvider: cliOpts.aiProvider,
    llmModel: cliOpts.model,
    llmApiKey: cliOpts.apiKey,
    force: !!cliOpts.force,
    imageGen: ig,
  });
}

module.exports = {
  generateSlideImages,
  generateImagesForProject,
  buildImagePrompts,
  generateImageBytes,
  IMAGE_PROVIDERS,
  STYLE_PRESETS,
  DEFAULT_STYLE,
  DEFAULT_NEGATIVE,
};
