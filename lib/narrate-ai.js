/**
 * AI narration generator — generates natural narration from PPTX slide content.
 * Supports: Claude API, DeepSeek API (OpenAI-compatible), and any OpenAI-compatible provider.
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const sharp = require('sharp');

const STYLE_RULES = {
  brief: {
    length: '5. 每段控制在 15-35 字之间，简洁扼要，只讲核心要点',
    extra: '10. 风格：简介型——用最少的字传达关键信息，不展开背景',
  },
  standard: {
    length: '5. 每段控制在 30-80 字之间',
    extra: '',
  },
  detailed: {
    length: '5. 每段控制在 60-120 字之间，详细展开，解释背景、逻辑和含义',
    extra: '10. 风格：详细型——像深度讲解课，适当补充上下文和举例',
  },
  douyin: {
    length: '5. 每段控制在 30-60 字之间，全部用短句（每句不超过 15 字）',
    extra: '10. 风格：抖音爆款——第一段第一句必须是钩子（反常识结论/悬念提问/大胆断言），中间制造"往下看"的开环，最后一段引导关注或互动；全程口语，禁止书面腔和客套话',
  },
};

function buildSystemPrompt(basePrompt, style = 'standard') {
  const rules = STYLE_RULES[style] || STYLE_RULES.standard;
  let prompt = basePrompt.replace(
    '5. 每段控制在 30-80 字之间',
    rules.length
  );
  if (rules.extra) {
    prompt = prompt.replace(
      '9. 输出格式：第1页讲解、空行、第2页讲解、空行、第3页讲解...（共N段）',
      `${rules.extra}\n9. 输出格式：第1页讲解、空行、第2页讲解、空行、第3页讲解...（共N段）`
    );
  }
  return prompt;
}

const VISION_SYSTEM_PROMPT = `你是一位专业的课程讲解配音师。你的任务是根据幻灯片图片的视觉内容（文字、图表、布局），为每一页生成自然流畅的中文讲解旁白。

【最重要的规则】
- 幻灯片共有 N 页，你必须输出恰好 N 段讲解文字
- 每页幻灯片严格对应一段讲解，用空行分隔
- 不要合并多页内容到一段，也不要跳过任何一页

要求：
1. 每页幻灯片对应一个段落，两个段落之间用一个空行分隔
2. 语言口语化，像一位专业老师在课堂上从容讲解
3. 避免使用缩写和特殊符号：用"百分之"代替"%"，用"和"代替"&"，用"大于"代替">"
4. 适当解释专业术语和图表含义，但不要过度展开
5. 每段控制在 30-80 字之间
6. 不要出现"大家好"、"同学们"等称呼，直接进入内容讲解
7. 如果某页是纯标题或目录页，对应的讲解段落可以简短一些（15-30字）
8. 只输出讲解文字，不要加编号、标题或任何其他标记
9. 输出格式：第1页讲解、空行、第2页讲解、空行、第3页讲解...（共N段）`;

const SYSTEM_PROMPT = `你是一位专业的课程讲解配音师。你的任务是根据 PPT 幻灯片的文字内容，为每一页生成自然流畅的中文讲解旁白。

【最重要的规则】
- 幻灯片共有 N 页，你必须输出恰好 N 段讲解文字
- 每页幻灯片严格对应一段讲解，用空行分隔
- 不要合并多页内容到一段，也不要跳过任何一页

要求：
1. 每页幻灯片对应一个段落，两个段落之间用一个空行分隔
2. 语言口语化，像一位专业老师在课堂上从容讲解
3. 避免使用缩写和特殊符号：用"百分之"代替"%"，用"和"代替"&"，用"大于"代替">"
4. 适当解释专业术语，但不要过度展开
5. 每段控制在 30-80 字之间
6. 不要出现"大家好"、"同学们"等称呼，直接进入内容讲解
7. 如果某页是纯标题或目录页，对应的讲解段落可以简短一些（15-30字）
8. 只输出讲解文字，不要加编号、标题或任何其他标记
9. 输出格式：第1页讲解、空行、第2页讲解、空行、第3页讲解...（共N段）`;

// Provider configurations
const PROVIDERS = {
  deepseek: {
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
    visionModel: 'deepseek-chat',
    envKey: 'DEEPSEEK_API_KEY',
    supportsVision: false,
  },
  claude: {
    name: 'Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    visionModel: 'claude-sonnet-4-20250514',
    envKey: 'ANTHROPIC_API_KEY',
    supportsVision: true,
  },
  openai: {
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    visionModel: 'gpt-4o',
    envKey: 'OPENAI_API_KEY',
    supportsVision: true,
  },
  xiaomi: {
    name: 'Xiaomi MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    defaultModel: 'mimo-v2.6-flash',
    visionModel: 'mimo-v2.6-pro',
    envKey: 'XIAOMI_API_KEY',
    supportsVision: false,
  },
};

/**
 * Build the user message from slide content.
 */
function buildUserMessage(slides, fileName) {
  let msg = `请为以下 PPT 幻灯片生成讲解旁白（文件名：${fileName}）。\n`;
  msg += `【注意】此 PPT 共 ${slides.length} 页，你必须输出恰好 ${slides.length} 段讲解文字，每页一段。\n\n`;

  slides.forEach(s => {
    msg += `--- 第 ${s.slide} 页（共 ${slides.length} 页）---\n`;
    if (s.joined) {
      msg += s.joined + '\n';
    } else if (s.texts && s.texts.length > 0) {
      msg += s.texts.join('\n') + '\n';
    } else {
      msg += '（此页无文字内容，请写一句简短过渡语）\n';
    }
    msg += '\n';
  });

  return msg;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function humanizeError(err, context) {
  const msg = err.message || String(err);
  if (msg === 'fetch failed' || msg.includes('ECONNREFUSED') || msg.includes('ENOTFOUND') || msg.includes('ETIMEDOUT')) {
    return new Error(`${context}：无法连接 AI 服务器，请检查网络、API Key 是否正确，或稍后重试`);
  }
  if (msg.includes('401') || msg.includes('Authentication')) {
    return new Error(`${context}：API Key 无效或已过期，请检查 .env 或界面中的密钥`);
  }
  return err;
}

async function withRetry(fn, label, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = humanizeError(err, label);
      if (i < retries - 1) {
        console.log(chalk.yellow(`  ${label} 失败，${2 * (i + 1)}s 后重试 (${i + 1}/${retries})…`));
        await sleep(2000 * (i + 1));
      }
    }
  }
  throw lastErr;
}

const TRANSLATE_SYSTEM = `You are a professional narration translator.
The user sends Chinese narration paragraphs for a video (one per page).
Translate each into natural, spoken English suitable for text-to-speech.

要求：
1. Exactly one translated paragraph per input paragraph, same order.
2. Output ONLY the English paragraphs separated by blank lines — no numbering,
   no notes, no pinyin, and do not repeat the Chinese original.
3. Conversational and warm, like a narrator speaking to one listener; keep
   each paragraph within roughly ±30% of the original spoken length.
4. Spell symbols out for speech: "%" → percent, "&" → and, ">" → more than;
   no emojis, no markdown, no unusual abbreviations.
5. Keep technical terms and product names accurate.`;

/**
 * Translate Chinese narration paragraphs into spoken-style English.
 * Batch-translates in one call; falls back to per-paragraph calls when the
 * paragraph count comes back mismatched.
 */
async function translateToEnglish(texts, opts = {}) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  const provider = opts.providerObj || PROVIDERS[opts.provider || 'deepseek'];
  if (!provider) {
    throw new Error(`Unknown provider: ${opts.provider}. Available: ${Object.keys(PROVIDERS).join(', ')}`);
  }
  const apiKey = opts.apiKey || (provider.envKey ? process.env[provider.envKey] : null);
  if (!apiKey) {
    throw new Error(
      `API key not found for ${provider.name}.\n` +
      `  Set ${provider.envKey} or pass an API key.`
    );
  }
  const model = opts.model || provider.defaultModel;

  console.log(chalk.blue(`  Translating ${texts.length} paragraph(s) with ${provider.name} (${model})…`));

  const userMessage = texts.map((t, i) => `--- 第 ${i + 1} 段 ---\n${t}`).join('\n\n');
  const raw = await callOpenAICompatible(
    apiKey, provider.baseUrl, model, TRANSLATE_SYSTEM, userMessage, { temperature: 0.2 }
  );
  let paras = raw.split(/\n\n+/).map(p => p.replace(/\n+/g, ' ').trim()).filter(Boolean);

  if (paras.length !== texts.length) {
    console.log(chalk.yellow(`  批量翻译返回 ${paras.length} 段（应为 ${texts.length}），改为逐段翻译…`));
    paras = [];
    for (let i = 0; i < texts.length; i++) {
      const one = await callOpenAICompatible(
        apiKey, provider.baseUrl, model, TRANSLATE_SYSTEM,
        `--- 第 1 段 ---\n${texts[i]}`
      );
      paras.push(one.split(/\n\n+/).map(p => p.replace(/\n+/g, ' ').trim()).filter(Boolean)[0] || texts[i]);
    }
  }

  return paras.map((p, i) => p || texts[i]);
}

/**
 * Compress slide image for vision API (avoid huge payloads).
 */
async function encodeImageForVision(imgPath) {
  const buf = await sharp(imgPath)
    .resize(1280, 720, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();
  return { base64: buf.toString('base64'), mediaType: 'image/jpeg' };
}

/**
 * Call OpenAI-compatible API (DeepSeek, Xiaomi, OpenAI, etc.)
 */
async function callOpenAICompatible(apiKey, baseUrl, model, systemPrompt, userMessage, callOpts = {}) {
  const url = `${baseUrl}/chat/completions`;

  return withRetry(async () => {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage },
          ],
          max_tokens: 4096,
          temperature: callOpts.temperature != null ? callOpts.temperature : 0.7,
        }),
      });
    } catch (err) {
      throw humanizeError(err, 'AI 讲稿生成');
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`API error ${res.status}: ${body.slice(0, 500)}`);
    }

    const data = await res.json();
    return data.choices[0].message.content;
  }, 'AI 讲稿生成');
}

/**
 * Generate narration using the specified AI provider.
 * @param {Array} slides - Array of slide content objects
 * @param {Object} opts - Options: { apiKey, provider, model, fileName }
 * @returns {string} Narration text (paragraphs separated by blank lines)
 */
async function generateNarration(slides, opts = {}) {
  // 支持传入自定义 provider 对象（{ name, baseUrl, defaultModel, envKey }），
  // 供 Web 端"自定义模型"使用；不传则按内置 provider 名解析。
  const provider = opts.providerObj || PROVIDERS[opts.provider || 'deepseek'];
  if (!provider) {
    throw new Error(`Unknown provider: ${opts.provider}. Available: ${Object.keys(PROVIDERS).join(', ')}`);
  }

  const apiKey = opts.apiKey || (provider.envKey ? process.env[provider.envKey] : null);
  if (!apiKey) {
    throw new Error(
      `API key not found for ${provider.name}.\n` +
      `  Set ${provider.envKey} environment variable or use --api-key flag.`
    );
  }

  const model = opts.model || provider.defaultModel;
  const fileName = opts.fileName || 'unknown';
  const style = opts.style || 'standard';
  let systemPrompt = buildSystemPrompt(SYSTEM_PROMPT, style);

  // 目标时长 → 每段字数预算（中文口播约 4 字/秒），让总时长贴近目标
  const targetSeconds = Number(opts.targetSeconds) || 0;
  if (targetSeconds > 0 && slides.length > 0) {
    const budget = Math.round((targetSeconds / slides.length) * 4);
    systemPrompt += `\n【时长目标】全片目标约 ${targetSeconds} 秒、共 ${slides.length} 段：每段控制在约 ${budget} 字（±20%），确保成片时长贴近目标。`;
  }

  console.log(chalk.blue(`  Generating narration with ${provider.name} (${model})...`));

  const userMessage = buildUserMessage(slides, fileName);

  const narration = await callOpenAICompatible(
    apiKey, provider.baseUrl, model, systemPrompt, userMessage
  );

  return alignParagraphCount(narration.trim(), slides.length, slides);
}

/**
 * Ensure paragraph count matches slide count.
 */
function alignParagraphCount(text, slideCount, slides = []) {
  let paragraphs = text.split(/\n\n+/).filter(p => p.trim());

  if (paragraphs.length !== slideCount) {
    console.log(chalk.yellow(
      `  AI generated ${paragraphs.length} paragraphs for ${slideCount} slides — aligning...`
    ));

    if (paragraphs.length < slideCount) {
      const diff = slideCount - paragraphs.length;
      for (let i = 0; i < diff; i++) {
        const idx = paragraphs.length;
        const slideContent = slides[idx] ? (slides[idx].joined || '') : '';
        if (slideContent) {
          const short = slideContent.split('\n')[0].slice(0, 60);
          paragraphs.push(short + '。');
        } else {
          paragraphs.push('接下来我们继续看下一部分内容。');
        }
      }
    } else {
      paragraphs = paragraphs.slice(0, slideCount);
    }

    text = paragraphs.join('\n\n');
    console.log(chalk.green(`  Aligned to ${paragraphs.length} paragraphs`));
  }

  return text;
}

function imageMediaType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

function encodeImageBase64(filePath) {
  return fs.readFileSync(filePath).toString('base64');
}

/**
 * Generate narration for a single slide image (vision, one page at a time).
 */
async function callVisionSingleSlide(apiKey, provider, model, systemPrompt, imgPath, slideIndex, total, fileName) {
  const { base64, mediaType } = await encodeImageForVision(imgPath);
  const slidePrompt = `请为第 ${slideIndex + 1}/${total} 页幻灯片（项目：${fileName}）写一段中文讲解旁白。只输出这一段文字，30-80字，不要编号。`;

  if (provider.name === 'Claude') {
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey });
    const response = await client.messages.create({
      model,
      max_tokens: 512,
      system: systemPrompt,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: slidePrompt },
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
        ],
      }],
    });
    return response.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  }

  const url = `${provider.baseUrl}/chat/completions`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: slidePrompt },
            { type: 'image_url', image_url: { url: `data:${mediaType};base64,${base64}` } },
          ],
        }],
        max_tokens: 512,
        temperature: 0.7,
      }),
    });
  } catch (err) {
    throw humanizeError(err, `第 ${slideIndex + 1} 页图片识别`);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Vision API error ${res.status}: ${body.slice(0, 300)}`);
  }

  const data = await res.json();
  return data.choices[0].message.content.trim();
}

/**
 * Call OpenAI-compatible vision API — legacy all-in-one (not used by default).
 */
async function callOpenAIVision(apiKey, baseUrl, model, systemPrompt, imagePaths, fileName) {
  const content = [
    {
      type: 'text',
      text: `请为以下 ${imagePaths.length} 张幻灯片图片生成讲解旁白（项目名：${fileName}）。\n【注意】共 ${imagePaths.length} 页，你必须输出恰好 ${imagePaths.length} 段讲解文字，每页一段。\n\n我将按顺序发送每一页的图片。`,
    },
  ];

  imagePaths.forEach((imgPath, i) => {
    content.push({ type: 'text', text: `--- 第 ${i + 1} 页（共 ${imagePaths.length} 页）---` });
    content.push({
      type: 'image_url',
      image_url: {
        url: `data:${imageMediaType(imgPath)};base64,${encodeImageBase64(imgPath)}`,
      },
    });
  });

  const url = `${baseUrl}/chat/completions`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content },
      ],
      max_tokens: 4096,
      temperature: 0.7,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Vision API error ${res.status}: ${body.slice(0, 500)}`);
  }

  const data = await res.json();
  return data.choices[0].message.content;
}

/**
 * Call Claude vision API via Anthropic SDK.
 */
async function callClaudeVision(apiKey, model, systemPrompt, imagePaths, fileName) {
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey });

  const content = [
    {
      type: 'text',
      text: `请为以下 ${imagePaths.length} 张幻灯片图片生成讲解旁白（项目名：${fileName}）。\n【注意】共 ${imagePaths.length} 页，你必须输出恰好 ${imagePaths.length} 段讲解文字，每页一段。`,
    },
  ];

  imagePaths.forEach((imgPath, i) => {
    content.push({ type: 'text', text: `--- 第 ${i + 1} 页（共 ${imagePaths.length} 页）---` });
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: imageMediaType(imgPath),
        data: encodeImageBase64(imgPath),
      },
    });
  });

  const response = await client.messages.create({
    model,
    max_tokens: 4096,
    system: systemPrompt,
    messages: [{ role: 'user', content }],
  });

  return response.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
}

/**
 * Generate narration from slide images using a vision-capable AI provider.
 */
async function generateNarrationFromImages(imagePaths, opts = {}) {
  const provider = opts.providerObj || PROVIDERS[opts.provider || 'openai'];
  if (!provider) {
    throw new Error(`Unknown provider: ${opts.provider}. Available: ${Object.keys(PROVIDERS).join(', ')}`);
  }

  if (!provider.supportsVision) {
    throw new Error(
      `${provider.name} does not support image-based narration.\n` +
      `  Use --provider openai or --provider claude for image folders.`
    );
  }

  const apiKey = opts.apiKey || (provider.envKey ? process.env[provider.envKey] : null);
  if (!apiKey) {
    throw new Error(
      `API key not found for ${provider.name}.\n` +
      `  Set ${provider.envKey} environment variable or use --api-key flag.`
    );
  }

  const model = opts.model || provider.visionModel || provider.defaultModel;
  const fileName = opts.fileName || 'unknown';
  const style = opts.style || 'standard';
  const systemPrompt = buildSystemPrompt(VISION_SYSTEM_PROMPT, style);

  console.log(chalk.blue(`  Generating narration from ${imagePaths.length} images with ${provider.name} (${model})...`));

  const paragraphs = [];
  for (let i = 0; i < imagePaths.length; i++) {
    console.log(chalk.dim(`  Vision slide ${i + 1}/${imagePaths.length}…`));
    const para = await withRetry(
      () => callVisionSingleSlide(apiKey, provider, model, systemPrompt, imagePaths[i], i, imagePaths.length, fileName),
      `第 ${i + 1} 页识别`,
      2
    );
    paragraphs.push(para.replace(/\n+/g, ' ').trim());
  }

  const narration = paragraphs.join('\n\n');
  return alignParagraphCount(narration, imagePaths.length);
}

/**
 * Generate narration and save to file.
 */
async function generateNarrationFile(slides, outputPath, opts = {}) {
  const narration = await generateNarration(slides, opts);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, narration, 'utf-8');
  console.log(chalk.green(`  + ${path.basename(outputPath)}`));
  return narration;
}

/**
 * Generate narration from images and save to file.
 */
async function generateNarrationFromImagesFile(imagePaths, outputPath, opts = {}) {
  const narration = await generateNarrationFromImages(imagePaths, opts);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, narration, 'utf-8');
  console.log(chalk.green(`  + ${path.basename(outputPath)}`));
  return narration;
}

module.exports = {
  generateNarration,
  generateNarrationFile,
  generateNarrationFromImages,
  generateNarrationFromImagesFile,
  buildSystemPrompt,
  SYSTEM_PROMPT,
  VISION_SYSTEM_PROMPT,
  PROVIDERS,
  STYLE_RULES,
  callOpenAICompatible,
  alignParagraphCount,
  withRetry,
  translateToEnglish,
  TRANSLATE_SYSTEM,
};
