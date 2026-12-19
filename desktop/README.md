# Windows 桌面版

桌面版用 Electron 显示项目的 Web 编辑器。开发模式和安装版共用仓库根目录中的后端及前端源码。可先在开发模式测试导入、配音、预览和导出，再生成安装程序。

## 在源码中启动

使用 Windows x64、x64 版 Node.js 22.12 或更高版本及 npm。先按 [项目使用说明](../README.md) 准备 FFmpeg、FFprobe、Python、edge-tts 和 PPT 转换工具。在仓库根目录打开 PowerShell 执行以下命令。

```powershell
npm ci
cd desktop
npm ci
npm test
npm start
```

若 PowerShell 拦截了 `npm.ps1`，可以将命令里的 `npm` 写成 `npm.cmd`。首次运行时可能需要下载 Electron。应用仅监听本机 `127.0.0.1`，从 3765 开始查找空闲端口。

开发模式读取仓库根目录的 `.env`，默认把数据写到仓库的 `web-workspace`。安装版默认写到 `%APPDATA%\讲解视频生成器\workspace`，其中 `jobs` 保存任务与编辑内容，`exports` 保存导出的视频。更改进程环境变量 `S2V_WORKSPACE` 可以指定其他数据目录。例如在 `desktop` 目录运行以下命令。

```powershell
$env:S2V_WORKSPACE = 'F:\VideoStudio\workspace'
npm start
```

此设置仅影响从该终端启动的进程。切换目录不会自动迁移旧任务或设置。

## 打包与验收

在 `desktop` 目录运行 `npm run pack:win` 生成 `dist\win-unpacked`。运行其中的 `讲解视频生成器.exe`，导入两张图片，分别填写台词，预览配音并导出视频。退出后再次打开，确认历史项目可见。执行 `npm run dist:win` 生成 `dist\讲解视频生成器-Setup-<版本>.exe`。两个命令都不会发布到远程服务器。

打包脚本 `after-pack.js` 会在 `resources\backend` 中复制根目录的服务、前端、模板和辅助脚本，并根据根目录锁文件单独安装生产依赖。请确保 npm 注册表和 Electron 打包工具下载地址可访问，或提前准备好本地缓存。脚本排除 `.env`、开发机项目数据、本地 MiSans 字体及其许可文件和旧版 `desktop/resources/app` 副本。

## 在 GitHub 上手动生成安装包

1. 确认仓库已启用 GitHub Actions，默认分支包含 [Windows 打包工作流](../.github/workflows/windows-desktop.yml)。
2. 使用有仓库写入权限的账号打开 **Actions → Windows desktop (NSIS) → Run workflow**，选择需要构建的分支并运行。
3. 运行成功后，在该次运行的 **Artifacts** 中下载 `script-to-video-windows-x64`。压缩包内含 Windows x64 安装程序和 `SHA256SUMS.txt`，保留期设为 14 天。

工作流只接受手动触发，仅读取仓库内容，不向 Releases 发布。生成的安装程序未签名。解压后可用 PowerShell 在下载目录运行 `Get-FileHash -Algorithm SHA256 -Path .\*-Setup-*.exe`，与同包的校验值比较。

GitHub 构建使用系统依赖模式。目标电脑无需另装 Node.js，但需按下节准备 FFmpeg、FFprobe、Python 和语音、PPT 转换工具。在线语音和首次下载模型需要网络。若需自带 FFmpeg 或 Python，请在本地按下节配置并打包。

## 运行工具的两种配置

默认安装包使用目标电脑上的工具。将 `ffmpeg`、`ffprobe`、`python`、`edge-tts` 放到系统 PATH 中，或配置 `FFMPEG_PATH`、`FFPROBE_PATH`、`PYTHON_PATH`、`EDGE_TTS_PATH`。转换 PPTX 还需要本机 PowerPoint，或 LibreOffice 配合 PyMuPDF。自动解析讲稿需安装 python-pptx。

如需提供内置工具，可在打包前准备下表所列的 Windows x64 可再分发文件。两个目录都可独立省略。在分发之前，请检查工具及其依赖的许可，并只放入需要的运行文件。

| 相对于 desktop 的目录 | 内容 |
| --- | --- |
| `resources\runtime\ffmpeg` | `ffmpeg.exe`、`ffprobe.exe` 和它们所需的动态库 |
| `resources\runtime\python` | 可迁移的 Python 运行时及 edge-tts、python-pptx，使用 LibreOffice 时加装 PyMuPDF |

内置 Python 通过 `python.exe -m edge_tts` 启动语音合成。建议从 `desktop` 目录验证以下命令，确保模块可导入且解释器不依赖开发机环境。

```powershell
.\resources\runtime\python\python.exe -m edge_tts --version
.\resources\runtime\python\python.exe -c "import pptx"
.\resources\runtime\ffmpeg\ffmpeg.exe -version
.\resources\runtime\ffmpeg\ffprobe.exe -version
```

安装版出现启动错误时，检查 `%APPDATA%\讲解视频生成器\desktop.log` 和同目录的 `server.log`。使用 Edge TTS 需要能访问其在线语音服务。Kokoro 英语语音模型首次使用时需要下载权重。
