# Agent Instructions for script-to-video

This file provides context for AI coding agents (GitHub Copilot, Claude Code, Cursor, Cody, etc.) working on this repository.

## What This Project Does

`script-to-video` is a CLI tool that converts a narration script + slides into a polished narrated video with text-to-speech, transitions, and annotations.

**Input:** narration.txt + slides (PNGs, PPTX, or Google Slides) + optional config
**Output:** MP4 video with TTS narration, xfade transitions, and optional subtitles

## Architecture

```
User provides:
  narration.txt      → plain text, one paragraph per slide
                       (podcast: "Speaker: line" dialogue turns — see dialogue.js)
  slides/            → PNG images (or PPTX / Google Slides ID)
  demo.yaml          → optional configuration
  callouts.json      → optional highlight annotations

Pipeline:
  Import → Preprocess → TTS → Timings → Annotate → Avatars (podcast) → QA → FFmpeg → MP4

Modules (lib/):
  config.js          → YAML config + CLI merge + defaults
  import-slides.js   → directory / PPTX / Google Slides → PNGs
  preprocess.js      → narration text → TTS-ready chunks; dialogue projects
                       ("A:/B:" lines) also emit per-turn pXX-tNN.txt +
                       output/dialogue.json (via dialogue.js)
  dialogue.js        → podcast mode: speaker-turn parser, per-speaker config
                       (voice / avatar dir / mouth placement / on-screen
                       position), turn gaps; resolveSpeakers() shared by
                       TTS & avatar steps
  avatar.js          → podcast avatars: turn WAV amplitude → mouth timeline
                       (closed/half/open, 40ms RMS + hold merge), per-page
                       ffconcat mouth files + output/avatar/plan.json for
                       ffmpeg-builder; the mouth overlay is the SINGLE mouth
                       source (pose frames ship mouthless — no double-mouth
                       misalignment); duo layout keeps every host in frame
                       (turn-less pages = pure listener, always-closed mouth);
                       deterministic blink/gesture timelines (seeded by
                       speaker+page, needs optional blink.png/gesture.png art)
                       scatter into speak windows; also emits scene props
                       (desk bar + mics, output/avatar/) unless
                       podcast.avatar.desk: false; portrait-vs-landscape
                       avatar size/positions adapt via config.resolution;
                       pure Node (no ML) — swap in MuseTalk/Wav2Lip later by
                       replacing plan generation
  avatar-assets.js   → placeholder host avatars in 5 selectable styles
                       (classic/cat/panda/robot/bunny — `s2v avatars --list`),
                       each with idle/listen/blink/gesture pose frames; pose
                       frames ship MOUTHLESS (mouth overlay is the single
                       mouth source, zone must stay at 400,405 on 800x1000);
                       also draws slide art via sharp SVG for
                       `s2v init --podcast`
  tts.js             → TTS dispatcher (voice_provider): edge-tts (default),
                       kokoro (local open-source Kokoro-82M via kokoro-js,
                       offline, best free English), azure-personal (cloned
                       voice), vibevoice (local VibeVoice-Realtime);
                       every provider writes pXX.wav into chunksDir;
                       dialogue projects synthesize per turn with per-speaker
                       voices, then stitch turns + gaps back into pXX.wav and
                       merge per-turn .srt (dialogue needs edge-tts)
  timings.js         → WAV header / FFmpeg → slide-timings.json
  anim-runtimes.js   → 动画运行时接入层（GSAP/Lottie/ECharts/Three.js/手绘）：
                       ① 虚拟静态服务器 installVHost()——用 ctx.route 拦截
                       http://s2v.local/** 从磁盘回填，页面不再走 file://
                       （three r150+ 只发 ESM，file:// 下 Chrome 禁加载
                       module；fetch Lottie JSON/同源字体同样需要 http 语义）
                       ② 运行时注册表 + detectRuntimes()（扫模板源码关键字
                       决定注入哪些库，gsap 永远注入；lottie/echarts 走
                       addScriptTag 注 UMD，three 走 await import(A.lib.three)
                       拿 ESM 命名空间），避免每页白载 3MB
                       ③ Lottie 素材库：manifest.json 清单 + recolor() 按主题
                       重写 fill/stroke（含颜色关键帧），素材颜色不绑死主题
                       ④ 手绘：rough.js + templates/anim/handdrawn-kit.js，
                       霞鹜文楷（OFL，分片 woff2）按需注入；模板出现 __HD
                       即启用，且自动 bare（不注入光斑/HUD/进度条）
  render-html.js     → HTML 动画页渲染器（animation: true 项目）：Playwright
                       headless Chromium 逐帧渲染 templates/anim 模板页 →
                       image2pipe 直通 ffmpeg → output/anim/pXX.mp4（每页时长
                       = slide_duration，与 TTS 对齐）；页面契约：注入
                       window.__ANIM__={data,cues,duration,pageIndex,
                       pageCount,videoTitle,lib,lottie,runtimes}，页面提供
                       __buildAnim()（可 async）构建 GSAP paused 时间轴并暴露
                       window.__seek(t)（一切画面都是 t 的纯函数，禁止 CSS
                       animation 自走）+ __ready；页面经 anim-runtimes 的虚拟
                       服务器加载，运行时按需注入（three 页自动改用
                       --use-angle=swiftshader 开软件 WebGL，其余页维持
                       --disable-gpu）；gsap 全插件包（SplitText/DrawSVG/
                       MorphSVG/MotionPath/CustomEase）与 可选 MiSans 字体
                       （用户本机提供，未随项目发布）
                       由渲染器注入；渲染器
                       还统一注入持久层：底部章节进度条 + 顶部话题 HUD +
                       环境漂移光斑层（纯 t 函数，title 页自带光斑故跳过）
                       （包装 __seek 驱动，全模板一致）；anim_theme 换肤：
                       模板颜色全部走 CSS 变量，lib/anim-styles.js 定义
                       midnight/mono/daylight/sunset/aurora/pixel 六套（pixel 附专属 extraCSS：像素字体+直角硬阴影+扫描线+分段进度条；decorScript 挂动态图案层 templates/anim/pixel-decor.js——机器人吉祥物/金币/信号点/烟花等精灵与旁白 cue 联动，双画布：星空云在内容后、精灵在内容前；主题可带 subtitle 覆盖字幕字体/颜色、transition 覆盖页间转场如 pixelize），daylight
                       自动配深字白边字幕；页内句级 cue
                       取自 chunks/pXX.srt（说到哪条亮哪条）；
                       renderAnimPages() 带增量缓存（mp4 比场景/模板/音频/
                       运行时/Lottie 素材新即跳过），animThumbnail() 从
                       p00.mp4 抽封面
  generate-anim.js   → AI 分镜（s2v anim "<topic>"）：编导型 LLM 输出 JSON
                       分镜（每页 template+data+narration，首页 title 尾页
                       outro，bullets/steps/cards 旁白句数=条目数以对齐 cue）
                       → 兜底校验（TEMPLATES 注册表 schema 修补）→ 落地标准
                       项目（narration.txt + anim/scenes.json + demo.yaml）→
                       直接 build；provider 复用 narrate-ai（XIAOMI/DEEPSEEK/
                       OPENAI/ANTHROPIC_API_KEY，或 --ai-provider+--api-key）
  annotate.js        → callouts.json → highlighted PNGs (sharp + canvas)
  ffmpeg-builder.js  → generates FFmpeg xfade build script; multi-shot
                       pacing (multi_shot: pages hard-cut into 2.2s+ shots at
                       sentence cues, concat per page — fps filter normalizes
                       timebase or xfade fails), Ken Burns (zoompan) per shot
                       when config.kenburns, procedural whoosh SFX at page
                       boundaries (sfx), BGM side-chain ducking
                       (music_ducking) and loudnorm to -14 LUFS (loudnorm);
                       animation 项目（config.animation）：每页输入是
                       output/anim/pXX.mp4 整段镜头，Ken Burns/多镜头/播客
                       形象自动关闭，其余 xfade/音频/SFX/字幕链复用；
                       stage_card 模式：页间插入 STAGE 过场卡 + 等长静音段
                       （concat 硬切，无 xfade）——页视频用 -t 裁到音频时长、
                       字幕 cue 偏移含卡时长，保证过场卡后音画仍同步；
                       podcast projects overlay avatar art + per-page mouth
                       ffconcat streams per page (duo = both hosts always in
                       frame, switch = enable='between(t,…)' per turn) before
                       the xfade chain; the active speaker is full-brightness
                       with a lifted/livelier bob, the listener is dimmed
                       (colorchannelmixer) on a listen.png pose; desk bar +
                       mic overlays add the studio feel; plan from
                       output/avatar/plan.json
  qa.js              → 13-point validation framework
  subtitles.js       → SRT / VTT / styled ASS generation; per-sentence cues
                       come from edge-tts --write-subtitles (chunks/pXX.srt),
                       other TTS providers fall back to punctuation-split
                       proportional timing (word-boundary aware for English);
                       karaoke presets (douyin: `karaoke: true`) render
                       word-level {\k} highlight ASS, font size normalized to
                       1080p height; bilingual mode (narration.zh.txt present,
                       subtitles.bilingual) adds a smaller Chinese line synced
                       per page proportionally; PRESETS/FONTS shared with web
  thumbnail.js       → poster frame extraction
  transitions.js     → xfade transition gallery (45+ types)
  voices.js          → TTS voice browser — Edge recommendations (incl. the
                       newer Multilingual family) + `s2v voices --provider kokoro`
  build.js           → full pipeline orchestrator
  narrate.js         → standalone TTS generation
  generate-images.js → narration → per-page slide images (s2v gen-images);
                       LLM rewrites each paragraph into an English image
                       prompt (reuses narrate-ai providers), then a
                       text-to-image provider renders it: siliconflow
                       (SILICONFLOW_API_KEY, free tier, recommended) or
                       pollinations (keyless, rate-limited, watermark
                       cropped). Writes slide-XX.png; existing files newer
                       than narration.txt are skipped
  init.js            → project scaffolding; `--podcast` generates the dialogue
                       script, dual-voice demo.yaml, placeholder avatar sets
                       (avatars/A, avatars/B) and slide art
  capture.js         → optional Playwright passthrough

Web platform (frontend web/ + REST API, start with `node server.js`):
  web.js             → HTTP server: static files + /api/* routing
  web-projects.js    → interactive project API: upload → slide PNGs →
                       per-page scripts (manual or AI) → render; slide image
                       serving, per-slide TTS preview (edge-tts + kokoro
                       voices with proportional srt cues), Chinese→English
                       translation (Chinese originals kept in edit.scriptsZh
                       → narration.zh.txt for bilingual subtitles), draft
                       autosave, subtitle style/position options → demo.yaml
  web-jobs.js        → job store with disk persistence (web-workspace/jobs)
  web-worker.js      → worker thread for PPTX→PNG export + video render
                       (keeps the HTTP server responsive during execSync work)
  converter.js       → unified conversion backend shared by CLI and web
  pptx-to-video.js   → PPTX → video orchestrator; slide export via
                       LibreOffice→PDF→PyMuPDF, with local PowerPoint COM
                       fallback on Windows (scripts/ppt_export_png.ps1)
  images-to-video.js → image folder → video
  narrate-ai.js      → AI narration (Xiaomi MiMo / DeepSeek / OpenAI / Claude);
                       optional — manually written per-page scripts need no AI
  pptx-content.js    → per-slide text extraction (python-pptx)
  sfx.js             → procedural sound effects (generateWhoosh / generatePop /
                       generateDing): whoosh at page transitions; pop/ding are
                       element-level accents ffmpeg-builder places at sentence
                       cues in animation projects (anim_sfx, mixed ~-13dB
                       under the narration)
  music.js           → generated background music presets
```

Web project flow (the "editing desk"):
```
  POST /api/projects                  upload PPT/images → worker exports
                                      slide-XX.png → status: uploaded;
                                      inputType=ai-images creates placeholder
                                      pages from pageCount+topic (no upload)
  GET  /api/projects/:id              slides + draft scripts + options
  PUT  /api/projects/:id/scripts      save draft (autosaved per page)
  POST /api/projects/:id/generate     AI fills scripts (all or one page)
  POST /api/projects/:id/translate    Chinese scripts → spoken-style English
                                      narration (text LLM, per page or all)
  POST /api/projects/:id/generate-images  AI images per page from its script
                                      (siliconflow/pollinations; replaces
                                      placeholders; ai-images projects use the
                                      text-LLM path for scripts, not vision)
  POST /api/projects/:id/preview-audio  per-page TTS preview (cached)
  POST /api/projects/:id/render       narration.txt + demo.yaml → MP4
  GET  /api/projects/:id/slides/:n    slide image (?thumb=1 for JPEG thumb)
```

Project status flow: `preparing → uploaded → running → done / error`.

## Key Design Decisions

1. **Optional Chromium runtime** — regular slide projects use the supplied PNGs, PPTX or Google Slides. HTML animation projects use playwright-core with Chromium.
2. **CommonJS** — uses require/module.exports for broad Node.js compatibility.
3. **Config cascade** — defaults → demo.yaml → CLI flags. Every option works at every level.
4. **Modular pipeline** — each step can run independently via CLI subcommands.
5. **Caching** — TTS audio is cached; WAV files newer than their text source are skipped.

## External Dependencies (System)

| Tool | Required For | Install |
|------|-------------|---------|
| edge-tts | TTS audio | `pip install edge-tts` |
| ffmpeg | Video assembly | `brew install ffmpeg` / apt / choco |
| ffprobe | Audio timing | (comes with ffmpeg) |
| soffice | PPTX import | `brew install --cask libreoffice` (optional) |

## Common Tasks

### Add a new CLI command
1. Add command definition in `bin/s2v.js`
2. Create handler module in `lib/`
3. Wire config options through `lib/config.js`

### Add a new QA check
Edit `lib/qa.js` — add to the relevant section or use custom rules in demo.yaml:
```yaml
qa_rules:
  forbidden_words: ["TODO", "FIXME"]
  warn_words: ["maybe", "probably"]
```

### Add a new transition
Edit `lib/transitions.js` — add entry to the TRANSITIONS array.

### Add a new voice recommendation
Edit `lib/voices.js` — add entry to the RECOMMENDED object.

### Add a new HTML animation template (anim)
1. Create `templates/anim/<name>.html` — self-contained (inline CSS/JS), follow
   an existing template: define `window.__buildAnim()` (may be `async`) building
   a GSAP paused timeline from `window.__ANIM__` ({data, cues, duration}),
   expose `window.__seek(t)` (pure function of t — no CSS animations/Date.now),
   set `window.__ready = true`.
2. Need Lottie / ECharts / Three.js? Just use the global (`lottie.`,
   `echarts.init`) or `await import(A.lib.three)` — `detectRuntimes()` scans the
   template source and injects only what it finds (gsap is always injected).
   Never add `<script src>` tags; templates must stay dependency-free.
3. Register it in `lib/generate-anim.js` `TEMPLATES` (schema shown to the LLM +
   `fix()` data-repair).
4. Smoke-test visuals: `node scripts/anim-smoke.js` → eyeball extracted frames.

Determinism rules for the extra runtimes (violating these makes frames drift):
- **Lottie**: `autoplay:false` + `goToAndStop(frame, true)` only. Any keyframe
  you author must carry `i`/`o` bezier handles — without them lottie-web
  interpolates `NaN` and the layer silently disappears.
- **ECharts**: `animation:false`, then `setOption(interpolated, {lazyUpdate:false})`
  + `chart.getZr().refreshImmediately()` inside `__seek`, otherwise the canvas
  updates on the next rAF and screenshots capture a stale frame.
- **Three.js**: set camera/mesh state from `t`, then `renderer.render()`. Keep
  `setPixelRatio(1)` so canvas pixels match the screenshot size.

CSS rule for template colors — **never exceed 100% in `color-mix()`**:
`color-mix(in srgb, var(--a1) 1200%, transparent)` is **invalid** and computes to
`rgba(0,0,0,0)` in Chromium (the whole `border`/`box-shadow`/`background`
declaration silently falls back or vanishes). Write the actual opacity you want:
`color-mix(in srgb, var(--a1) 18%, transparent)` for a glow, `34%` for a border.
This bug shipped in several templates and made every halo/border invisible —
if a template looks "flat", check for oversized percentages first.

Subtitle safe area: burned-in subtitles sit at `y=0.9`, so keep page content out
of the bottom ~15vmin (`.wrap { padding-bottom: 15vmin }`, or `bottom: 15vmin`
for absolutely positioned blocks) or long captions will collide with the text.

### Add a Lottie asset
Drop the JSON in `templates/anim/assets/lottie/`, add an entry to
`manifest.json` (`name` / `tint` / `frames` / `license`), reference it from
template data (`icon: "<name>"`). Colors are rewritten to the active theme by
`recolor()`; pick `tint: mono` (line icons), `duotone` (two-tone art) or
`keep` (multi-color brand art). Regenerate the bundled set with
`node scripts/make-lottie-assets.js`.

## Testing

```bash
# Web platform (upload → per-page editing → render)
node server.js                 # then open http://localhost:3765

# Full build with sample project
npm run demo

# QA only
node bin/s2v.js qa output/offline-demo

# List voices
node bin/s2v.js voices --lang en

# List transitions
node bin/s2v.js transitions

# Scaffold new project
node bin/s2v.js init test-project

# Podcast (dialogue) project — A:/B: script, two hosts, mouth-sync avatars
node bin/s2v.js init my-podcast --podcast
node bin/s2v.js build my-podcast
node bin/s2v.js build examples/podcast   # checked-in example (duo layout)

# HTML animation explainer — topic → AI storyboard → animated MP4
node bin/s2v.js anim "三分钟搞懂 RAG" --pages 6          # needs an AI key in .env
node bin/s2v.js build examples/anim-demo                 # needs Chromium and online TTS
```

## Desktop Packaging

See [desktop/README.md](desktop/README.md) for development and Windows packaging.
The desktop shell starts server.js on loopback. desktop/after-pack.js stages
the root backend with production dependencies. Runtime tools can be supplied
separately. Do not edit or publish an old copy in desktop/resources/app.

## Checks before publishing

Run npm test, python scripts/test_read_pptx.py and npm run demo. Only the
recorded mode consumes local WAV/MP3 inputs without a TTS service. Keep
private scripts, audio, user workspaces and .env out of commits.
