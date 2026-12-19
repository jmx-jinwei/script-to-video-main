# Script to Video · CLI reference

[安装、网页版、录音模式和输出目录](../README.md)

Run these commands in the repository root after `npm ci`. Replace `s2v` with `node bin/s2v.js`, or first run `npm link` for a local CLI shortcut.

## Project Structure

```
my-video/
  demo.yaml          ← configuration (voice, transitions, etc.)
  narration.txt      ← your script (one paragraph per slide)
  callouts.json      ← optional: highlight annotations
  slides/            ← your slide images (slide-00.png, slide-01.png, …)
  output/            ← generated files
    chunks/          ← TTS audio per paragraph
    slides-annotated/← slides with callout overlays
    slide-timings.json
    my-video.mp4     ← your video
    my-video.srt     ← subtitles (if --subtitles)
```

## Configuration

### demo.yaml

```yaml
name: my-video
resolution: 1920x1080
voice: en-GB-RyanNeural        # Edge TTS voice name
rate: "-5%"                    # Speech rate (-10% slower, +20% faster)
pitch: "-2Hz"                  # Pitch shift (-4Hz deeper, +4Hz higher)
transition: fade               # xfade type (run: s2v transitions)
transition_duration: 0.4       # Transition length in seconds
tail_silence: 3.0              # Extra seconds on last slide
crf: 20                        # Video quality (0–51, lower = better)
slides_source: directory       # "directory", "pptx", or "google-slides"
slides_dir: slides             # Folder of PNGs (for directory source)
# slides_file: deck.pptx      # PowerPoint file (for pptx source)
# slides_id: 1BxiM...         # Google Slides ID (for google-slides source)
narration: narration.txt
callouts: callouts.json
# click_sound: click.wav      # Optional click sound to mix in

# Annotation styling (optional)
annotation_style:
  highlight_colour: "rgba(255,220,0,0.35)"
  border_colour: "#FFD700"
  label_bg: "#FFD700"
  label_text: "#1a1a1a"

# Custom QA rules (optional)
qa_rules:
  forbidden_words: ["TODO", "FIXME"]
  warn_words: ["hack", "workaround"]

# Text preprocessing (optional)
preprocess:
  colon_to_period: true        # "Title: Description" → "Title. Description"
  percent_to_word: true        # "42%" → "42 percent"
  ensure_trailing_period: true # Add "." if chunk doesn't end with punctuation
```

### Slide Sources

#### Directory of PNGs (default)

```yaml
slides_source: directory
slides_dir: slides      # folder containing slide-00.png, slide-01.png, …
```

Drop your images (PNG, JPG, WebP) into the slides folder. They'll be sorted alphabetically and renamed to `slide-00.png`, `slide-01.png`, etc.

#### PowerPoint

```yaml
slides_source: pptx
slides_file: presentation.pptx
```

Requires LibreOffice (`soffice`) installed:
```bash
brew install --cask libreoffice   # macOS
sudo apt install libreoffice      # Ubuntu
```

#### Google Slides

```yaml
slides_source: google-slides
slides_id: YOUR_PRESENTATION_ID_HERE
```

Requires authentication:
```bash
export GOOGLE_SLIDES_API_KEY=your-api-key
# OR
export GOOGLE_APPLICATION_CREDENTIALS=path/to/service-account.json
```

## CLI Reference

### `s2v build [dir]`

Full pipeline: import → TTS → annotate → QA → render.

```bash
s2v build                                    # Build from current directory
s2v build my-video                           # Build from subdirectory
s2v build --voice en-US-GuyNeural            # Override voice
s2v build --transition wipeleft              # Override transition
s2v build --crf 15                           # Higher quality
s2v build --skip-import                      # Skip slide import step
s2v build --skip-qa                          # Skip QA checks
s2v build --subtitles --thumbnail            # Generate extras
s2v build --watch                            # Rebuild on changes
s2v build -o ~/Desktop/final.mp4             # Custom output path
```

### `s2v import [dir]`

Import slides from PPTX or Google Slides to PNGs.

```bash
s2v import my-video
```

### `s2v narrate [dir]`

Generate TTS audio only (without full build).

```bash
s2v narrate my-video
s2v narrate --voice en-US-JennyNeural --rate "-3%"
```

### `s2v qa [dir]`

Run QA validation checks.

```bash
s2v qa my-video
s2v qa my-video --internal          # Flag "your" usage
s2v qa my-video --strict            # Treat warnings as failures
s2v qa my-video --custom-rules rules.json
```

### `s2v voices`

Browse available TTS voices.

```bash
s2v voices                          # Show recommended + full list
s2v voices --lang en                # English voices only
s2v voices --lang fr --gender Female
s2v voices --json                   # Machine-readable output
```

### `s2v transitions`

List all 45+ xfade transition types with descriptions.

```bash
s2v transitions
```

### `s2v init [name]`

Scaffold a new project.

```bash
s2v init my-video
s2v init my-video --voice en-US-GuyNeural
s2v init my-video --source pptx
s2v init my-video --source google-slides
s2v init my-video --resolution 1920x1080
```

### `s2v subtitles [dir]`

Generate subtitle files from narration + timings.

```bash
s2v subtitles my-video
s2v subtitles my-video --format srt     # SRT only
s2v subtitles my-video --format vtt     # VTT only
```

### `s2v thumbnail [dir]`

Extract poster frame from first slide.

```bash
s2v thumbnail my-video
s2v thumbnail my-video --width 320
s2v thumbnail my-video -o poster.png
```

## Podcast / Dialogue Mode

Two cartoon hosts, two voices, lip-synced mouths — a podcast-style video from a plain dialogue script. Zero ML dependencies: mouth animation is driven by the audio envelope (closed / half / open) and composited by FFmpeg.

```bash
s2v init my-podcast --podcast   # scaffold dialogue script + placeholder avatars + slides
s2v build my-podcast
```

Write the script with `Speaker: line` turns (one turn per line, blank line = new slide):

```
A: 欢迎收听本期播客，我是主持人小蓝。
B: 我是搭档小橘。今天聊聊自动化做视频。

A: 先说结论，只要三步。
B: 第二步最有意思，文字自动转成语音。
```

While one host talks (full brightness, lifted with a livelier bob, lip-synced mouth), the other automatically dims onto a `listen.png` listening pose — so the frame always shows who is speaking. A generated desk bar + mic silhouettes ground the hosts into a studio scene (`podcast.avatar.desk: false` to disable).

Pick from 5 built-in placeholder styles — `classic` (headset host), `cat`, `panda`, `robot`, `bunny`:

```bash
s2v avatars my-podcast --list                 # browse styles
s2v avatars my-podcast --style cat            # one style for every speaker
s2v avatars my-podcast --style "A:cat,B:panda" --force   # per speaker
```

Podcast projects default to vertical 1080x1920 (Douyin); avatar size/positions adapt to portrait vs landscape automatically.

The same avatar system also supports a single-person English blog. Set
`podcast.mode: solo` and keep `narration.txt` as ordinary one-paragraph-per-slide
English narration. The English karaoke line stays centered and the optional
`narration.zh.txt` line stays at the bottom, while the host, desk, mic, name tag,
mouth movement, blink, and gesture use the same visual treatment as dialogue mode.

```yaml
podcast:
  mode: solo
  speakers:
    A:
      name: Xiaolan
      accent: '#42A5F5'
      voice: en-US-ChristopherNeural
```

Want your own characters instead of the placeholders? Generate a consistent set with any image model (your 8GB GPU runs SDXL/FLUX fine): fix the seed, prompt e.g. "flat cartoon podcast host, bust shot, front view, headphones, [pose description], simple background", then batch-remove the background (rembg) and export 800x1000 transparent PNGs as `idle/listen/blink/gesture.png`. Same file names, zero code changes.

While speaking, hosts randomly blink (`blink.png`) and raise a hand (`gesture.png`) on a deterministic timeline. Replace the placeholder art in `avatars/A/` and `avatars/B/` with your own transparent PNGs (`idle.png`, optional `listen.png` listening pose, `blink.png` closed-eye frame, `gesture.png` raised-hand frame). Keep mouths OUT of the pose frames — the mouth overlay (`mouth-open/half/closed.png`, art centered on a 240x140 canvas) is the single mouth source; tune its position with `podcast.speakers.<label>.mouth: {x, y, w}` (fractions of the avatar image). Key options in `demo.yaml`:

```yaml
podcast:
  layout: duo          # duo = both hosts in frame | switch = full view of current speaker
  gap_ms: 300          # pause between turns
  speakers:
    A: { voice: zh-CN-YunxiNeural }      # per-speaker voice / rate / pitch / pos / height
    B: { voice: zh-CN-XiaoxiaoNeural }   # mouth: {x, y, w} tweaks mouth placement
subtitles:
  enabled: true
  burn_in: true        # captions pair naturally with dialogue
  bilingual_lang: 'en' # English translation layer (great for the empty middle band on 9:16)
  bilingual_position: { x: 0.5, y: 0.42 }
  bilingual_size: 54
```

The English layer reads `narration.en.txt` (one paragraph per page; lines prefixed `A:`/`B:` align 1:1 with dialogue turns for exact sync) — hand-write it or generate with AI:

```bash
s2v translate my-podcast                       # needs DEEPSEEK_API_KEY (or --provider/--api-key)
s2v translate my-podcast --provider openai
```

Chinese-narration projects thus get Chinese captions + English translation; English-narration projects keep the existing
`narration.zh.txt` Chinese layer (`bilingual_lang: 'zh'`). Both translation layers align 1:1 with dialogue turns when the
lines carry `A:`/`B:` prefixes, support their own size/width/position/max-lines (`bilingual_size`, `bilingual_width`,
`bilingual_position`, `bilingual_max_lines`), and get the same karaoke highlight when `karaoke: true`.

Dialogue requires `voice_provider: edge-tts` (per-speaker voices). Works with multi-shot pacing, Ken Burns, BGM ducking, subtitles, and every other pipeline feature — the dialogue audio is stitched back into the same `pXX.wav` the rest of the pipeline expects.

## Narration Tips

### One paragraph = one slide

```
This is slide one. Write naturally, as if presenting to a colleague.

This is slide two. Each blank line separates slides.

This is slide three. Keep paragraphs focused on one idea.
```

### TTS-friendly writing

| Avoid | Use Instead | Why |
|-------|-------------|-----|
| PRs | pull requests | TTS reads "PRs" as "pee-arr-ess" |
| APIs | A P I endpoints | Spell out abbreviations |
| e.g. | for example | Reads better aloud |
| 42% | 42 percent | Auto-converted, but explicit is clearer |
| Jira | Jeera | Matches pronunciation |
| : | . | Colons create awkward pauses |

### Callout Annotations

Add `callouts.json` to highlight specific regions on slides:

```json
[
  {
    "slide": 0,
    "label": "Click here",
    "x": 100,
    "y": 200,
    "w": 300,
    "h": 50
  },
  {
    "slide": 2,
    "label": "New feature",
    "x": 500,
    "y": 100,
    "w": 400,
    "h": 200
  }
]
```

Coordinates are in pixels from the top-left of the slide.

## Voice Providers

s2v supports four TTS backends. Select with `voice_provider` in `demo.yaml` or `--voice-provider` on the CLI.

### `edge-tts` — default, free, no account

Uses the unauthenticated Microsoft Edge endpoint via the `edge-tts` Python CLI. 400+ voices, 50+ languages, no API key, no gate. Great default for demos and narrations.

```yaml
voice_provider: edge-tts
voice: en-GB-RyanNeural
rate: "-5%"
pitch: "-2Hz"
```

### `azure-personal` — clone your own voice

Uses Azure AI Speech **Personal Voice**: a zero-shot clone trained from a consent recording + ~60s sample. Best-in-class fidelity but gated.

**Before you can use it:**

1. **Apply for Custom Neural Voice access** at https://aka.ms/customneural. Internal/employee use cases approve fastest (days–weeks). You need an Azure Speech resource in a supported region (East US, West Europe, etc.).
2. **Enrol in Speech Studio** — https://speech.microsoft.com → Custom Voice → Personal Voice. Record the consent statement it displays, upload a clean 60 s+ voice sample, and copy the resulting **speaker profile ID**.
3. **Set the env var** with your Speech resource key:
   ```bash
   export AZURE_SPEECH_KEY=your-key-here
   ```

Then in `demo.yaml`:

```yaml
voice_provider: azure-personal
azure:
  region: eastus
  base_voice: DragonLatestNeural   # or PhoenixLatestNeural
  speaker_profile_id: 11111111-2222-3333-4444-555555555555
```

Synthesis uses SSML with `<mstts:ttsembedding speakerProfileId="…">`. Per-character cost applies (Azure pricing). No local GPU needed.

### `vibevoice` — local, open-source, preset speakers

Uses Microsoft's [VibeVoice-Realtime-0.5B](https://github.com/microsoft/VibeVoice) locally. Fully self-hosted, no cloud, no per-character cost. Ships with a fixed set of preset speakers (Carter, Wayne, …) — custom voice cloning requires contacting the VibeVoice team.

**Setup:**

```bash
# Clone and install VibeVoice (requires Python 3.10+, PyTorch)
git clone https://github.com/microsoft/VibeVoice
cd VibeVoice
pip install -e .[streamingtts]
```

Apple Silicon uses MPS, NVIDIA uses CUDA, CPU works but is slow (~5–10× real time).

```yaml
voice_provider: vibevoice
vibevoice:
  model_path: microsoft/VibeVoice-Realtime-0.5B
  speaker: Carter                  # preset name — see demo/voices/streaming_model/*.pt
  device: auto                     # auto | cuda | mps | cpu
  python: python3                  # path to python with vibevoice installed
  cfg_scale: 1.5
```

If s2v can't find the preset voices, point to them explicitly:

```bash
export VIBEVOICE_VOICES_DIR=/path/to/VibeVoice/demo/voices/streaming_model
```

### `kokoro` — local, open-source, best free English quality

Uses [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0) via the [`kokoro-js`](https://www.npmjs.com/package/kokoro-js) npm package — pure Node.js ONNX inference, **no Python, no API key, fully offline** once the model is cached. Topped the open-source TTS Arena leaderboard; English voices are its strongest suit, making it the go-to for fluent English narration on a $0 budget.

**Setup:**

```bash
npm install kokoro-js
s2v voices --provider kokoro        # browse the 15 curated English voices
```

The model (~92 MB, q8) downloads once on first use to `~/.cache/s2v-kokoro`, then everything runs locally. On huggingface.co-unreachable networks it automatically falls back to the hf-mirror.com mirror (or force it with `kokoro.remote_host`).

```yaml
voice_provider: kokoro
kokoro:
  voice: af_heart                   # top female pick; am_michael for male
  speed: 1.0                        # 0.5 – 2.0
  dtype: q8                         # q8 (~92 MB) | fp32 (~330 MB, best quality)
  gap_ms: 60                        # pause inserted between sentence segments
```

Or on the CLI: `s2v build --voice-provider kokoro --kokoro-voice af_heart`.

Long paragraphs are split into sentence-sized chunks (Kokoro's transformer takes ~510 phonemes per pass) and stitched with a configurable gap. Subtitles use the punctuation-split proportional fallback — Kokoro exposes no word-boundary timings.

### Comparison

| Provider | Voice clone | Setup cost | Per-use cost | Needs GPU | Needs cloud |
|----------|-------------|------------|--------------|-----------|-------------|
| `edge-tts` | No | None | Free | No | Yes (Edge) |
| `kokoro` | No (preset only) | `npm install kokoro-js` + 92 MB model | Free | No | No (offline after first download) |
| `azure-personal` | **Yes** | RAI application + enrolment | Paid per char | No | Yes (Azure) |
| `vibevoice` | No (preset only) | Python + 2 GB weights | Free | Recommended | No |

## AI Image Generation

`s2v gen-images` turns `narration.txt` (one paragraph per page) into slide images, so you can produce a complete video without designing any slides:

```
narration.txt → [LLM writes English image prompts] → text-to-image API → slide-XX.png → s2v build
```

```bash
# Access and rate limits depend on the provider.
s2v gen-images my-video --image-provider pollinations
# Access and rate limits depend on the provider.
export SILICONFLOW_API_KEY=sk-...
s2v gen-images my-video --image-provider siliconflow

# Then build as usual (e.g. with kokoro voice)
s2v build my-video --voice-provider kokoro
```

The LLM step rewrites each narration paragraph into a concise English image prompt (uses the same providers as narration AI: `--ai-provider xiaomi|deepseek|openai|claude`). Skip it with `--no-ai` to use the narration text directly. Existing PNGs newer than narration.txt are skipped, so re-runs only fill missing pages.

**Style presets** — `--image-style` / `image_gen.style` accepts a preset name or any raw style text; the same prefix is applied to every page so the deck stays coherent:

| Preset | Look | Notes |
|--------|------|-------|
| `cinematic` (default) | Soft cinematic photography, warm light, shallow depth of field | Reads best on free models; pairs well with a recurring character + fixed `seed` |
| `flat` | Modern flat editorial illustration | Cleaner graphic look, less forgiving on weak models |
| `cozy3d` | Cozy pastel 3d diorama | Cute channel aesthetic |

A fixed seed (`--image-seed 2026`) plus the shared style prefix keeps characters consistent across pages. Quality tips: SiliconFlow's real FLUX.1-schnell is a clear step up from Pollinations' anonymous tier; the prompt rules already avoid the classic failure modes (on-image text, screen close-ups, split compositions), and Pollinations output is auto-cropped to remove its forced watermark.

Options live in `demo.yaml` under `image_gen:` (`provider`, `model`, `style`, `seed`, `size`, `use_ai_prompts`).

In the web platform, create a project with the **AI 配图（无需素材）** tab: it scaffolds placeholder pages, then the editor's **🎨 AI 全部配图 / 配图本页** buttons replace them from each page's script (same provider auto-selection).

## HTML Animation Videos (`s2v anim`)

The one-command explainer factory — give it a topic, get a finished animated teaching video (the "动效讲解" style popular on Douyin/YouTube):

```
话题 → [AI 编导写分镜: 每页模板+数据+口播] → edge-tts 逐句朗读
     → headless Chromium 逐帧渲染动画页（GSAP 时间轴 seek）→ xfade 合成 → MP4
```

```bash
# 需要 AI Key（.env 里配置 XIAOMI_API_KEY / DEEPSEEK_API_KEY 等其一）
s2v anim "三分钟搞懂 RAG"                  # 6 页 16:9，抖音风格
s2v anim "What is RAG?" --pages 5 --lang en --portrait   # 英文竖屏

# 只生成分镜项目，不渲染（可手改 anim/scenes.json 后再 build）
s2v anim "为什么天空是蓝的" --skip-build
s2v build 为什么天空是蓝的
```

How it works:

1. **AI 分镜** — the storyboard LLM picks one of 13 animation templates per page (`title` / `bullets` / `chart` / `echarts` / `lottie` / `sketch` / `steps` / `compare` / `three` / `stat` / `code` / `cards` / `outro`), fills its data payload, and writes one narration paragraph per page. Bullet/step/card pages get one sentence per item, so the animation lights items up **in sync with the voice** (edge-tts sentence SRTs drive the cues).
2. **逐帧渲染** — every frame is a pure function of time: a headless Chromium seeks the page's GSAP timeline (`window.__seek(t)`) and screenshots each frame, piped straight into ffmpeg. Deterministic — previews and renders match.
3. **合成** — pre-rendered page segments go through the same xfade/SFX/BGM-ducking/loudnorm/karaoke-subtitle chain as slide projects.

Production polish built in:

- **Theme skins** — `anim_theme: midnight | mono | daylight | sunset | aurora | pixel` in demo.yaml (or `s2v anim "<topic>" --theme pixel`). Every color in all 9 templates comes from CSS variables (`lib/anim-styles.js`), so one line reskins the whole video — light "paper" mode gets dark-text-with-white-outline subtitles automatically, and the **pixel** skin is a full "pixel game screen" (xiaobai-debug style): cream dotted canvas, dark-navy component panels, Ark Pixel font (OFL) everywhere including subtitles, a title banner with orange side tabs, JRPG dialog frames with lit-state markers, a hearts/stage HUD pill, golden viewfinder corners, an achievement popup, outlined walking robot mascots that react to the narration cues, and a thin progress line with an orange cursor; page transitions use the pixelize mosaic dissolve.
- MiSans is optional. On systems without a local copy, select a system font with the right language coverage.
- **GSAP full plugin suite** (SplitText / DrawSVG / MorphSVG / MotionPath / CustomEase — see the GSAP license): arrows and chart gridlines draw themselves, cards land in 3D, titles stagger per character; entrances use long `expo.out` tails so nothing snaps.
- **Persistent layer**: a chapter progress bar along the bottom and a topic HUD capsule top-left on every page (injected by the renderer, identical across templates) — the "whole-film" feel.
- **Living background**: the renderer injects a drifting ambient-blob layer (pure sine functions of t, deterministic) plus a slow camera push on every page — no frozen frames anywhere; 30 fps for smooth motion.
- **Chiptune audio** — `background_music: chiptune` (default for the pixel theme) generates real FC-style 8-bit music with a pure-JS synth (`lib/chiptune.js`: pulse lead walking a pentatonic scale, triangle bass, noise drums, I-V-vi-IV loop, seeded & reproducible). Element SFX (`anim_sfx: true`) use the same chip voice: pitch-ladder blips on each item entrance (C5→E5→G5→C6 combo feel), Mario-coin ding when numbers land, a power-up arpeggio synced to the achievement popup — all mixed ~13 dB under the narration.

### 素材与运行时：GSAP / Lottie / ECharts / Three.js

Four runtimes are wired into the renderer (`lib/anim-runtimes.js`), injected on demand per template — templates stay dependency-free, and the same page can be previewed standalone in a browser.

| Runtime | Role | Deterministic-seek strategy |
|---|---|---|
| **GSAP** (core) | The timeline engine every template is built on — same architecture as HyperFrames: one paused timeline, `timeline.seek(t)`. Full plugin suite (SplitText / DrawSVG / MorphSVG / MotionPath / CustomEase, all free since 3.13). | `gsap.timeline({paused:true})` + `seek(t, false)` |
| **Lottie** (`lottie-web`) | Vector motion assets exported from AE — icon animations, illustrations. 5 built-in teaching icons in `templates/anim/assets/lottie/`. | `autoplay:false` + `anim.goToAndStop(frame, true)` (synchronous SVG write) |
| **ECharts** | Real charts for data-heavy teaching pages — bar / line / area / pie with axes, grid, value labels. | `animation:false` + per-frame `setOption(interpolated)` + `chart.getZr().refreshImmediately()` |
| **Three.js** | 3D scenes — vectors, embeddings, spatial relations, coordinates. `three.html` ships a vector-angle scene with orbiting camera and projected HTML labels. | Pure function: set camera/mesh state from `t`, then `renderer.render()` |
| **rough.js** + kit | Hand-drawn sketch look — paper background, wobbly ink lines, highlighter, circling, sticky notes, gears/pipes/gauges. `sketch.html` is the mechanism-breakdown page. Full spec: [`docs/STYLE-HANDDRAWN.md`](STYLE-HANDDRAWN.md). | Paths generated once with fixed seeds, then GSAP DrawSVG strokes them in |

Three engineering problems had to be solved to make this work frame-exactly:

1. **ESM over `file://`** — three r150+ ships ESM only (`three.module.js` → `./three.core.js`), and Chrome blocks ES modules on `file://`. The renderer therefore serves pages from a **virtual static server** (`http://s2v.local/**`, intercepted via `context.route`) instead of opening files directly. Bonus: `fetch()` for Lottie JSON and same-origin fonts now work too.
2. **WebGL in headless** — pages that need WebGL launch Chromium with `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader` (software rasterizer: deterministic, no GPU required). Other pages keep `--disable-gpu` for speed and pixel stability.
3. **Lottie colors are hard-coded** — a Lottie JSON bakes its fills in, so a dark asset is invisible on a dark theme. `recolor()` rewrites every fill/stroke (including color keyframes) to the active theme's `--a1`/`--a2`, driven by a per-asset `tint` policy in `manifest.json` (`mono` / `duotone` / `keep`). Assets are pre-recolored and inlined into `window.__ANIM__.lottie`, so templates just do `lottie.loadAnimation({animationData: A.lottie[data.icon]})`.

**Gotcha worth knowing:** Lottie keyframes *must* carry `i`/`o` bezier handles. Without them `lottie-web` interpolates `NaN`, marks the whole layer `display:none`, and the asset silently renders as nothing. `scripts/make-lottie-assets.js` always emits the AE-standard `{i,o,t,s}` / `{t,s}` form.

Adding your own Lottie asset: drop the JSON in `templates/anim/assets/lottie/`, add an entry to `manifest.json` (`name`, `tint`, `frames`, `license`), then reference it from data as `icon: "<name>"`. AE exports work as-is (Bodymovin, "Glyphs" off, SVG renderer compatible). License note: Lottie files carry their own license — the 5 bundled icons are original CC0; GSAP is now free for commercial use (Webflow), ECharts is Apache-2.0, Three.js is MIT.

A hand-drawn example (narration + burned subtitles, cue-aligned) lives at `examples/handdrawn-demo` — no AI key needed:

```bash
node bin/s2v.js build examples/handdrawn-demo
# → examples/handdrawn-demo/output/handdrawn-demo.mp4 (20s, 1080p, with sound + subtitles)
```

A three-page example with full audio (narration + element SFX + ducked BGM + burned karaoke subtitles) lives at `examples/anim-runtimes` — no AI key needed:

```bash
node bin/s2v.js build examples/anim-runtimes
# → examples/anim-runtimes/output/anim-runtimes.mp4 (35s, 1080p, with sound)
```

Each page's narration sentence count matches its on-screen items, so items light up exactly when the voice reaches them.

Rendering needs `playwright-core` + its Chromium (`npx playwright-core install chromium`) and `gsap`; `lottie-web` / `echarts` / `three` / `roughjs` are only loaded when a page asks for them. The hand-drawn style also needs `lxgw-wenkai-webfont` (OFL, subset woff2 loaded on demand). The CLI prints install hints when missing. Templates are plain HTML in `templates/anim/` — copy one, keep the `__buildAnim()/__seek(t)` contract, register it in `lib/generate-anim.js` `TEMPLATES`. A prewritten example lives at `examples/anim-demo` (no AI key needed: `s2v build examples/anim-demo`).


## Web Workbench (per-page control)

The editing desk is a full creation workbench — everything is per-page:

1. **Create** — upload a PPT/images, or pick「AI 配图（无需素材）」with a topic + page count
2. **Write** — type each page's script; or let AI fill them (per page or all)
3. **中→英** — write in Chinese, then one click converts it to spoken-style English narration (per page or all, uses the AI model selected in the left bar)
4. **🎨 配图** — generate/re-generate the image of any page from its script; only that page is re-run, so you can iterate shot by shot
5. **🔊 试听** — preview each page with the selected voice (Edge cloud or local Kokoro voices, including the whispery `af_nicole`), with live sentence highlighting
6. **合成** — burn subtitles, transitions, music, and render

Voice settings live in「配音与转场」: 音源 (edge-tts / kokoro) switches the voice list and the speed control (Edge uses `rate`, Kokoro uses `speed` 0.85–1.1).

| Provider | Key | Rate | Notes |
|----------|-----|------|-------|
| `siliconflow` | `SILICONFLOW_API_KEY` | Fast | FLUX.1-schnell, direct CN access, recommended |
| `pollinations` | none | ~1 image/min | Availability depends on the provider |

## Douyin Mode (9:16 short-video quality)

Everything the Douyin workflow needs is built in — select **1080 × 1920（抖音竖屏）** as the resolution and the whole pipeline follows:

- **Multi-shot pacing** (`multi_shot: true`, default) — each page is hard-cut into 2.2s+ shots at sentence-cue boundaries (a 45s video becomes 12+ shots instead of 3 static slides). Per-page Ken Burns motion still applies inside every shot.
- **Transition SFX** (`sfx: true`, default) — a soft procedural whoosh (filtered brown noise, no asset files) at every page boundary.
- **Ken Burns motion** (`kenburns: true`, default) — every shot gets a slow zoom/pan (alternating directions via ffmpeg zoompan, 2x supersampled for sharpness).
- **Douyin karaoke subtitles** — presets `douyin` / `douyin-gold` render word-by-word highlight (`\k` tags): unsung words are dimmed white, sung words fill in the style colour, big centered type that auto-scales with resolution. Word timings derive per sentence cue by display width (works for both English and Chinese; edge-tts word boundaries would be a future refinement).
- **Bilingual subtitles (中英对照)** — keep the Chinese source as `narration.zh.txt` (one paragraph per page; the web workbench writes it automatically when you use 中→英, since translation keeps the original in the draft) and the burned-in subtitles gain a smaller Chinese line under the English karaoke text. The Chinese is **sentence-aligned to the English cues**: as the narration moves to the next sentence, the Chinese line switches to that sentence's translation (a long Chinese sentence rides across several English caption cards, so it never shows text before it's spoken). Disable with `subtitles.bilingual: false`.
- **Audio mixing** — background music auto-ducks under narration (`music_ducking: true`, sidechaincompress) and the final mix normalizes to **-14 LUFS** (`loudnorm: true`), the streaming loudness standard.
- **Portrait image generation** — image prompts auto-pick generation size by target aspect (768×1344 for 9:16), so slides are natively portrait.
- **Douyin script style + target duration** — AI narration style「抖音爆款」(hook first line, short sentences, open loops, CTA) plus a 目标时长 control (30/45/60/90s) that budgets words per page (~4 chars/sec Chinese) so the final cut lands near the target length.

Vertical demos built with kokoro `af_nicole` + cinematic images + bilingual karaoke subtitles: `.douyin-test/output/douyin-test.mp4` (13 shots), and the web workbench flow (`web-workspace/jobs/49a084bd`).

## Recommended Voices

| Voice | Gender | Language | Best For |
|-------|--------|----------|----------|
| en-US-AndrewMultilingualNeural | Male | English (US) | Most natural free English male — podcasts, blog narration |
| en-US-AvaMultilingualNeural | Female | English (US) | Most natural free English female — conversational |
| en-GB-RyanNeural | Male | English (UK) | Professional demos (default) |
| en-GB-SoniaNeural | Female | English (UK) | Executive presentations |
| en-US-GuyNeural | Male | English (US) | Casual tutorials |
| en-US-JennyNeural | Female | English (US) | Training, onboarding |

**Gentle / healing narration** — with `voice_provider: kokoro`, use `af_nicole` (soft close-mic whisper tone) at `speed: 0.9`, or `af_heart` / `af_sky` slightly slowed (`speed: 0.95`), paired with the `calm` music preset. On Edge TTS, the closest match is `Ava`/`Emma` multilingual at `rate: "-12%"`.
| en-US-AriaNeural | Female | English (US) | Marketing, announcements |
| en-US-DavisNeural | Male | English (US) | Technical deep-dives |
| en-AU-WilliamNeural | Male | English (AU) | Relaxed, friendly |
| en-IN-PrabhatNeural | Male | English (IN) | Clear articulation |
| es-ES-AlvaroNeural | Male | Spanish | Warm, engaging |
| fr-FR-HenriNeural | Male | French | Smooth, natural |
| de-DE-ConradNeural | Male | German | Clear, professional |
| pt-BR-AntonioNeural | Male | Portuguese (BR) | Natural flow |
| it-IT-DiegoNeural | Male | Italian | Warm, expressive |
| ja-JP-KeitaNeural | Male | Japanese | Clear pronunciation |
| zh-CN-YunxiNeural | Male | Chinese (CN) | Natural, authoritative |
| ar-SA-HamedNeural | Male | Arabic | Formal, clear |

Run `s2v voices` for the full list or `s2v browse` to preview them live.
