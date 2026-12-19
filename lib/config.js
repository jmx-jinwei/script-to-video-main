/**
 * Configuration loader — reads demo.yaml and merges with CLI overrides.
 *
 * Supports three slide sources:
 *   - "directory"      → folder of PNGs (default)
 *   - "pptx"           → PowerPoint file, converted to PNGs via LibreOffice
 *   - "google-slides"  → Google Slides deck, exported as PNGs via API
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const DEFAULTS = {
  name: 'demo',
  resolution: [1680, 1050],

  // TTS provider — one of:
  //   "edge-tts"       free, public Microsoft Edge endpoint (default)
  //   "azure-personal" Azure AI Speech Personal Voice (voice cloning, requires approval)
  //   "vibevoice"      local Microsoft VibeVoice-Realtime (preset speakers, no cloning)
  //   "kokoro"         local open-source Kokoro-82M (Apache-2.0, offline, no API key)
  voice_provider: 'edge-tts',

  // edge-tts settings
  voice: 'en-GB-RyanNeural',
  rate: '-5%',
  pitch: '-2Hz',

  // azure-personal settings
  //   Key is read from env (AZURE_SPEECH_KEY) — never put it in demo.yaml.
  //   Enrollment (consent + sample → speaker_profile_id) is done in Speech Studio,
  //   see https://speech.microsoft.com. Paste the resulting GUID here.
  azure: {
    region: null,                            // e.g. "eastus", "westeurope"
    base_voice: 'DragonLatestNeural',        // DragonLatestNeural | PhoenixLatestNeural
    speaker_profile_id: null,                // GUID from Speech Studio enrollment
    api_version: '2024-02-01-preview',
    output_format: 'audio-24khz-48kbitrate-mono-mp3',
  },

  // vibevoice settings — requires local install of microsoft/VibeVoice (pip install -e .[streamingtts])
  vibevoice: {
    model_path: 'microsoft/VibeVoice-Realtime-0.5B',
    speaker: 'Carter',                       // preset speaker name (run `s2v voices --provider vibevoice` to list)
    device: 'auto',                          // auto | cuda | mps | cpu
    python: null,                            // default to the detected Python interpreter
    cfg_scale: 1.5,
  },

  // kokoro settings — local open-source TTS via the kokoro-js npm package.
  //   npm install kokoro-js
  //   list voices: s2v voices --provider kokoro
  kokoro: {
    voice: 'af_heart',                       // voice code, see `s2v voices --provider kokoro`
    speed: 1.0,                              // 0.5 – 2.0
    model: 'onnx-community/Kokoro-82M-v1.0-ONNX',
    dtype: 'q8',                             // q8 (~92 MB) | fp32 (~330 MB, best quality)
    device: null,                            // null = auto (CPU via onnxruntime-node)
    cache_dir: null,                         // default: ~/.cache/s2v-kokoro
    remote_host: null,                       // force HF endpoint, e.g. https://hf-mirror.com
    gap_ms: 60,                              // silence between sentence segments
  },

  // Image generation settings — narration → per-page slide images
  //   (s2v gen-images). Key is env-only: SILICONFLOW_API_KEY.
  image_gen: {
    provider: null,                          // siliconflow | pollinations (null = auto)
    model: null,                             // default per provider (FLUX.1-schnell / flux)
    style: null,                             // global style prefix (default: built-in flat editorial)
    negative_prompt: '',
    size: null,                              // generation size (siliconflow); null = follow target aspect
    steps: null,                             // siliconflow num_inference_steps (FLUX.1-schnell default 4)
    seed: null,                              // fixed seed for reproducible decks
    use_ai_prompts: true,                    // LLM rewrites narration → English image prompts
  },
  transition: 'fade',
  transition_duration: 0.4,
  tail_silence: 3.0,
  crf: 20,
  preset: 'medium',
  fps: 25,
  audio_bitrate: '128k',
  audio_sample_rate: 44100,

  // Ken Burns motion — slow zoom/pan on every slide (ffmpeg zoompan).
  // The single biggest "PPT feel" killer; disable with kenburns: false.
  kenburns: true,
  // 一页多镜头：按句界硬切镜头（最短 2.2s），镜头密度对齐短视频节奏
  multi_shot: true,
  // 页间转场 whoosh 音效（程序生成，无需素材）
  sfx: true,
  // 自动闪避：narration side-chains the background music (duck during speech)
  music_ducking: true,
  // Normalize final loudness to -14 LUFS (Douyin/YouTube streaming standard)
  loudnorm: true,
  slides_source: 'directory',
  slides_dir: 'slides',
  slides_file: null,
  slides_id: null,

  // HTML 动画模式 — slides 由 templates/anim 场景页经 Playwright 逐帧渲染
  // （scenes.json 定义每页模板+数据，TTS 句级 cue 驱动逐条点亮）。
  // kenburns/multi_shot 在该模式下自动关闭。
  stage_card: false,             // 页间过场卡（黑底 STAGE n/total + 静音段，动画模式）
  stage_card_duration: 1.4,
  animation: false,
  anim_style: 'douyin',          // douyin(快节奏口语+卡拉OK字幕) | standard
  anim_theme: 'midnight',        // 动画主题皮肤：midnight/mono/daylight/sunset/aurora
  narration: 'narration.txt',
  // 中文原稿（每页一段）——存在时字幕自动加中文对照层（双语）
  narration_zh: 'narration.zh.txt',
  // 英文原稿（每页一段）——存在时字幕自动加英文对照层（中文旁白项目的双语）
  narration_en: 'narration.en.txt',
  callouts: 'callouts.json',
  click_sound: null,
  background_music: null,       // path to background music file (mp3/wav)
  music_volume: 0.15,           // background music volume (0.0–1.0, relative to narration)
  qa_rules: {},
  preprocess: {
    colon_to_period: true,
    percent_to_word: true,
    ensure_trailing_period: true,
  },

  // Podcast / dialogue mode — narration.txt uses "A: … / B: …" speaker lines.
  // Each speaker gets its own TTS voice and an avatar overlay driven by the
  // audio envelope (mouth open/half/closed), composited by ffmpeg-builder.
  podcast: {
    enabled: true,                 // 对话项目自动生效；false 强制按普通旁白处理
    mode: null,                     // solo 单人博客 | duo 双人对话；null 兼容旧 layout
    layout: 'duo',                 // duo 同框 | switch 单人切换（当前说话人）
    gap_ms: 300,                   // 轮次之间的停顿
    speakers: {},                  // label → { voice, rate, pitch, avatar_dir, mouth:{x,y,w}, pos:[x,y], height }
    avatar: {
      dir: 'avatars',              // 形象素材根目录（默认 avatars/<label>/）
      height: null,                // 形象高度占比；null = 按横竖屏自适应（竖屏 0.30 / 横屏 0.44）
      pos: null,                   // 默认构图：duo 底部左右 / switch 右下角，[x, y] 归一化锚点（中下）
      bob: 3,                      // 兼容保留（新动态由 plan.motion 控制）
      margin: 0.02,                // duo 布局左右留白
      desk: true,                  // 播客桌面道具：true 自动生成 | 文件路径 | false 关闭
      desk_height: 0.10,           // 桌面高度占画面高度比例
    },
  },

  // Subtitles — fine-grained cues come from edge-tts word-boundary timings;
  // other TTS providers fall back to punctuation-split proportional timing.
  //   enabled  generate .srt/.vtt/.ass next to the video
  //   burn_in  render the styled .ass onto the video frames (ffmpeg libass)
  //   bilingual 中英对照（narration.zh.txt 存在时生效，false 关闭）
  subtitles: {
    enabled: false,
    burn_in: false,
    bilingual: true,
    bilingual_lang: null,                  // 对照语言：'zh' | 'en' | null(自动按文件)
    bilingual_position: null,              // 对照层固定位置 {x,y}（默认主字幕下方自适应）
    bilingual_size: null,                  // 对照层字号（默认主字号 × 0.55）
    bilingual_width: null,                 // 对照层带宽（默认随主字幕 width）
    bilingual_max_lines: null,             // 对照层最大行数（超限自动缩字号；null 不限）
    karaoke: false,                        // 词级高亮（追赶动效，主字幕层）
    max_lines: null,                       // 主字幕最大行数（超限自动缩字号；null 不限）
    preset: 'classic',                     // classic | yellow | box | bold-title | douyin | douyin-gold
    style: {
      font: 'Microsoft YaHei',
      size: 56,                            // px at PlayResY = video height
      color: '#FFFFFF',
      outline_color: '#000000',
      outline: 2,
      shadow: 1,
      background: 'none',                  // none | box
      bold: true,
    },
    position: { x: 0.5, y: 0.88 },         // subtitle block center, normalized 0–1
    width: 0.8,                            // subtitle band width, fraction of slide content width
    max_chars_per_line: 20,
    fontsdir: null,                        // optional extra font folder for libass
  },
};

/**
 * Resolve the project directory from a name or path.
 */
function resolveDir(dir) {
  if (!dir) return process.cwd();
  const asPath = path.resolve(dir);
  if (fs.existsSync(asPath) && fs.statSync(asPath).isDirectory()) return asPath;
  const asSub = path.join(process.cwd(), dir);
  if (fs.existsSync(asSub) && fs.statSync(asSub).isDirectory()) return asSub;
  return asPath;
}

/**
 * Load config from demo.yaml, merged with defaults and CLI overrides.
 */
function loadConfig(dir, cliOpts = {}) {
  const projectDir = resolveDir(dir);
  const configFile = cliOpts.config || 'demo.yaml';
  const configPath = path.resolve(projectDir, configFile);

  let fileConfig = {};
  if (fs.existsSync(configPath)) {
    fileConfig = yaml.load(fs.readFileSync(configPath, 'utf-8')) || {};
  }

  // Parse resolution
  let resolution = cliOpts.resolution || fileConfig.resolution || DEFAULTS.resolution;
  if (typeof resolution === 'string') {
    resolution = resolution.split(/[xX×]/).map(Number);
  }
  if (!Array.isArray(resolution) || resolution.length !== 2 ||
      resolution.some(v => !Number.isSafeInteger(v) || v < 2 || v % 2 !== 0)) {
    throw new Error('Invalid resolution. Use two positive even dimensions such as 1920x1080.');
  }

  const config = {
    ...DEFAULTS,
    ...fileConfig,
    resolution,
    projectDir,
    outputDir: path.join(projectDir, 'output'),
  };

  // Deep-merge azure/vibevoice/kokoro/image_gen/subtitles blocks so partial overrides don't wipe defaults
  config.azure = { ...DEFAULTS.azure, ...(fileConfig.azure || {}) };
  config.vibevoice = { ...DEFAULTS.vibevoice, ...(fileConfig.vibevoice || {}) };
  config.kokoro = { ...DEFAULTS.kokoro, ...(fileConfig.kokoro || {}) };
  config.image_gen = { ...DEFAULTS.image_gen, ...(fileConfig.image_gen || {}) };
  config.podcast = {
    ...DEFAULTS.podcast,
    ...(fileConfig.podcast || {}),
    avatar: { ...DEFAULTS.podcast.avatar, ...((fileConfig.podcast || {}).avatar || {}) },
    speakers: { ...((fileConfig.podcast || {}).speakers || {}) },
  };
  config.subtitles = {
    ...DEFAULTS.subtitles,
    ...(fileConfig.subtitles || {}),
    style: { ...DEFAULTS.subtitles.style, ...(fileConfig.subtitles?.style || {}) },
    position: { ...DEFAULTS.subtitles.position, ...(fileConfig.subtitles?.position || {}) },
  };

  // CLI overrides
  if (cliOpts.voiceProvider) config.voice_provider = cliOpts.voiceProvider;
  if (cliOpts.voice) config.voice = cliOpts.voice;
  if (cliOpts.rate) config.rate = cliOpts.rate;
  if (cliOpts.pitch) config.pitch = cliOpts.pitch;
  if (cliOpts.speakerProfileId) config.azure.speaker_profile_id = cliOpts.speakerProfileId;
  if (cliOpts.azureRegion) config.azure.region = cliOpts.azureRegion;
  if (cliOpts.vvSpeaker) config.vibevoice.speaker = cliOpts.vvSpeaker;
  if (cliOpts.kokoroVoice) config.kokoro.voice = cliOpts.kokoroVoice;
  if (cliOpts.kokoroSpeed !== undefined) config.kokoro.speed = cliOpts.kokoroSpeed;

  // Azure Speech key is env-only
  config.azure.key = process.env.AZURE_SPEECH_KEY || null;
  if (cliOpts.transition) config.transition = cliOpts.transition;
  if (cliOpts.transitionDuration !== undefined) config.transition_duration = cliOpts.transitionDuration;
  if (cliOpts.crf !== undefined) config.crf = cliOpts.crf;
  if (cliOpts.output) config.outputPath = path.resolve(cliOpts.output);
  if (cliOpts.music) config.background_music = cliOpts.music;
  if (cliOpts.musicVolume !== undefined) config.music_volume = cliOpts.musicVolume;
  if (cliOpts.subtitles) config.subtitles.enabled = true;
  if (cliOpts.burnSubtitles) {
    config.subtitles.enabled = true;
    config.subtitles.burn_in = true;
  }

  // Resolve paths
  config.narrationPath = path.resolve(projectDir, config.narration);
  config.calloutsPath = path.resolve(projectDir, config.callouts);
  config.slidesDir = path.join(config.outputDir, 'slides');
  config.annotatedDir = path.join(config.outputDir, 'slides-annotated');
  config.chunksDir = path.join(config.outputDir, 'chunks');

  // Source-specific paths
  if (config.slides_source === 'directory') {
    config.sourceDir = path.resolve(projectDir, config.slides_dir || 'slides');
  }
  if (config.slides_source === 'pptx' && config.slides_file) {
    config.pptxPath = path.resolve(projectDir, config.slides_file);
  }

  // Name fallback
  if (!config.name || config.name === 'demo') {
    config.name = path.basename(projectDir);
  }

  // Output path
  if (!config.outputPath) {
    config.outputPath = path.join(config.outputDir, `${config.name}.mp4`);
  } else {
    config.outputPath = path.resolve(projectDir, config.outputPath);
  }

  return config;
}

module.exports = { loadConfig, resolveDir, DEFAULTS };
