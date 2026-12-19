# 讲解视频生成器 · Script to Video

用一份 PPTX 或一组图片，配上逐页讲稿或已有录音，生成带转场、字幕和配乐的 MP4。可以在网页中逐页试听，也可以用命令行批量制作。Windows 桌面版共用同一套渲染代码。

[网页编辑器](#网页编辑器) · [使用自己的录音](#使用自己的录音) · [动画和播客](#动画和播客) · [命令与配置](docs/REFERENCE.md) · [Windows 打包](desktop/README.md)

## 安装与自检

先安装 Node.js 20 或更高版本、npm 和带 libx264、AAC、xfade、libass 的 FFmpeg。推荐使用 Node.js 24。建议安装 Python 3.11 或 3.12，用于 Edge TTS、PPTX 文本提取和 PDF 转图片。

```sh
git clone https://github.com/jmx-jinwei/script-to-video-main.git
cd script-to-video-main
npm ci
python -m pip install -r requirements.txt
npm run doctor
```

若系统命令为 `python3`，将上面的 `python` 换成 `python3`。Windows PowerShell 无法执行 `npm.ps1` 时可使用 `npm.cmd`。安装路径未加入 PATH 时，将 `.env.example` 复制为 `.env`，按需设置 `FFMPEG_PATH`、`PYTHON_PATH`、`EDGE_TTS_PATH` 和 `SOFFICE_PATH`。

| 我想做什么 | 所需组件 |
| --- | --- |
| 先验证视频合成，或用图片配已有录音 | Node.js、npm 和 FFmpeg，依赖装好后可离线运行 |
| 逐页试听和自动配音 | 默认 Edge TTS 需要网络，无需大模型密钥。Kokoro 英语语音首次使用需要下载模型 |
| 导入 PPTX | LibreOffice 配合 Python 的 PyMuPDF、Pillow，或 Windows 上安装的 Microsoft PowerPoint。提取文本使用 python-pptx |
| 自动写讲稿、翻译、AI 配图 | 自选服务及相应配置，详见 `.env.example`。手写讲稿可跳过 |
| 渲染 HTML 动画 | 额外运行 `npx playwright-core install chromium`，或把 `S2V_CHROMIUM_PATH` 设为本机 Chromium / Chrome 可执行文件 |

### 先做一次离线演示

```sh
npm run demo
```

脚本在 `output/offline-demo/` 下生成三张示例图、三个提示音和一份讲稿，调用实际渲染流程，最后解码检查音视频轨道。打开 `output/offline-demo/output/quickstart.mp4` 查看效果。这个演示使用合成提示音，适合检查字幕、转场和编码器。再次运行会更新该演示目录。

## 网页编辑器

在仓库根目录运行 `npm start`，或在 Windows 双击 `start-web.cmd`。默认打开 [本地编辑器](http://127.0.0.1:3765)。首次双击启动时会在缺少依赖的情况下运行 `npm ci`。

1. 上传 PPTX 或多张图片，检查页序和预览。导入 PPTX 会将每页转为静态画面，原有放映动画和嵌入视频不会直接播放。
2. 每页填写讲稿，选择音色和语速，逐页试听。也可按需使用 AI 生成讲稿。
3. 设置字幕位置、转场和背景音乐，开始合成。生成后可在网页预览、拖动进度条和下载 MP4。
4. 结束使用时在启动窗口按 `Ctrl+C`。再次启动可继续编辑已保存的任务。

| 入口 | 默认保存位置 |
| --- | --- |
| 网页 / 开发模式 | 仓库内 `web-workspace/jobs/` 保存草稿，`web-workspace/exports/` 保存成片 |
| Windows 安装版 | `%APPDATA%\讲解视频生成器\workspace` 下的 `jobs` 和 `exports` |
| 命令行 | 所指定视频项目的 `output/` 目录。`--output` 可以另选成片位置 |

如需让网页工作区写入 F 盘，可以在仓库根目录的 `.env` 中设置 `S2V_WORKSPACE=F:\VideoStudio\workspace`，然后重启。已有任务仍留在原来的目录。更改 `PORT` 可处理端口冲突。

## 制作自己的第一个视频

用以下命令创建一个中文讲解项目。

```sh
node bin/s2v.js init my-video --voice zh-CN-XiaoxiaoNeural --resolution 1920x1080
```

把图片按顺序取名为 `01.png`、`02.png` 等放入 `my-video/slides/`，也可使用 JPG 或 WebP。将 `my-video/narration.txt` 的示例文字替换为逐页讲稿。**一页一段，段落之间空一行。** 例如两张图对应下面两段。

```text
首先选择需要讲解的幻灯片，按播放顺序排列。

然后为每一页填写讲稿，确认配音后导出视频。
```

```sh
node bin/s2v.js build my-video --subtitles --burn-subtitles --thumbnail
node bin/s2v.js qa my-video
```

成片位于 `my-video/output/my-video.mp4`。同一个目录还包含字幕、时长明细、封面和可复用的音频缓存。

要直接用 PPTX，可改用 `node bin/s2v.js init ppt-demo --source pptx --voice zh-CN-XiaoxiaoNeural`，把文件放到 `ppt-demo/presentation.pptx`，再编辑讲稿并执行 `node bin/s2v.js build ppt-demo --burn-subtitles`。

## 使用自己的录音

命令行支持 `recorded`。在视频项目的 `demo.yaml` 中写入以下配置，保留其余输入设置。

```yaml
voice_provider: recorded
resolution: [1920, 1080]
transition: fade
transition_duration: 0.4
subtitles:
  enabled: true
  burn_in: true
```

在该视频项目下新建 `audio/`，第一、二页录音依次命名为 `p00.wav`、`p01.wav`。可改用同名 MP3，每页只放一种音频。`narration.txt` 仍需逐页填写，用于校验和字幕。若已有逐句时间码，在录音旁放 `p00.srt`、`p01.srt`。缺少时间码时按讲稿分句分配时长。

执行 `node bin/s2v.js build my-video`。也可以使用 `--voice-provider recorded` 临时覆盖配置。录音输入按页转换到输出目录，原始文件保留。

## 动画和播客

| 示例 | 运行方式 |
| --- | --- |
| 双人对话与口型动画 | `npm run build -- examples/podcast` |
| 单人讲解 | `npm run build -- examples/solo` |
| 预写动画分镜 | `npm run build -- examples/anim-demo` |
| Lottie、ECharts 和 Three.js | `npm run build -- examples/anim-runtimes` |
| 手绘动画 | `npm run build -- examples/handdrawn-demo` |

这些示例已有讲稿，默认通过 Edge TTS 在线配音。动画项目还需 Chromium。创建播客可运行 `node bin/s2v.js init interview --podcast`，使用 `A:` 和 `B:` 标识每轮对话，空行换页。使用本地录音时，第一页前两轮对应 `audio/p00-t00.wav` 和 `audio/p00-t01.wav`。

已配置大模型后，可用 `node bin/s2v.js anim "一分钟认识传感器" --pages 5 --skip-build -o sensors` 生成分镜。检查 `sensors/anim/scenes.json` 和讲稿，再运行 `npm run build -- sensors`。

## 维护与排查

- `npm test` 运行 CLI、录音导入、字幕、网页接口及桌面打包逻辑测试。`python scripts/test_read_pptx.py` 检查中文 PPTX 文本提取。`node bin/s2v.js --help` 列出全部命令。
- PPTX 导出失败时先运行 `npm run doctor`。也可以在演示软件中导出各页 PNG 后直接导入。中文出现方框时，安装支持中文的字体，并将 `subtitles.style.font` 设为其真实字体名称。
- 服务默认仅监听本机。不要直接将无登录保护的编辑器暴露到公网。只打开可信的动画模板和脚本。
- 使用在线配音、AI 写稿或配图时，相关文字或图像会发送给所选服务。密钥使用本地环境变量或个人设置保存。请勿提交 `.env`、工作区、录音和私有素材。
- [完整命令和配置](docs/REFERENCE.md) · [标注坐标](docs/CALLOUTS_GUIDE.md) · [手绘模板](docs/STYLE-HANDDRAWN.md) · [桌面安装包构建](desktop/README.md)

本项目沿用 [MIT 许可证](LICENSE)。第三方素材及字体许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
