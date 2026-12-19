# 手绘草图风格规范 · v2

> 一句话：**像一个人在草稿本上边画边讲。**
> 纸上没有完美直线，重点靠圈不靠加粗，错误靠划掉不靠隐藏。

![风格板](./style-handdrawn-board.png)

---

## 0. 为什么是这个风格

同类技术讲解视频大多走"深色 + 发光 + 数据流"（赛博）或"像素游戏"。这两种都很成熟，但也意味着**观众记不住你是谁**。

手绘草图的差异点在于：

| 维度 | 常见做法 | 本风格 |
|---|---|---|
| 信息密度 | 一屏塞满 | 一屏一个动作，留白 40% 以上 |
| 权威感 | 精致 = 可信 | 潦草 = 真实，像同事在白板上给你讲 |
| 错误表达 | 红色 × 号 | 手写划掉、涂改，保留"改过"的痕迹 |
| 重点表达 | 加粗、变色块 | 手绘圈注、荧光笔、引线拉出去 |
| 节奏 | 匀速出现 | 落笔有快慢，画完会"停一下" |

**核心原则：画面要能看出"被画出来"的过程，而不是"被播放"的结果。**

---

## 1. 色彩系统

只有五个颜色，多一个都不加。

| 角色 | 色值 | 用途 | 占比 |
|---|---|---|---|
| 纸 | `#FAF7F0` | 底色 | 60%+ |
| 墨 | `#2B2B2B` | 线条、正文 | 25% |
| 淡墨 | `#5A5A5A` | 次要说明、标注 | 8% |
| 荧光黄 | `#FFE066` | 高亮（半透明，压字下面） | 4% |
| 强调橙 | `#F0973F` | 关键结论、下划线 | 2% |
| 警示红 | `#E8504F` | 错误、问题、划掉 | ≤1% |
| 结果青 | `#3AA6A6` | 正确结果、稳态 | ≤1% |

**铁律**：
- 红色**只**表示"出问题了"，绝不用来强调重点（那是橙色/黄色的活）。
- 同一屏最多出现两种强调色，三种就是没重点。
- 不允许渐变、不允许发光、不允许阴影超过 `0 10px 22px rgba(43,43,43,.12)`。

---

## 2. 字体系统

**霞鹜文楷 LXGW WenKai**（SIL OFL 1.1，可商用），只用一个字重 400。

| 层级 | 字号(1080p) | 用法 |
|---|---|---|
| 大标题 | 56–72px | 每页一句，不超过 12 字 |
| 小标题 | 32–38px | 分点标题 |
| 正文 | 26–30px | 说明文字 |
| 标注 | 20–22px | 物件旁的注释、单位 |
| 手写数字 | 40–96px | 关键数值（用同字体，不加粗） |

**铁律**：
- **永远不用 bold**。粗体会抹平楷体的笔锋，一眼变"黑体"。要强调就换字号或加下划线。
- 需要"写得更用力"时，用 `text-shadow: 0 0 .6px currentColor` 叠两次，模拟墨迹加重。
- 英文与数字同样用 LXGW（它自带西文），不要混排无衬线。

---

## 3. 线条语言

用 `rough.js` 生成，不是给直线加滤镜。每条线的控制点都是重新算的，所以粗看是直线、细看每笔都不一样。

```js
// 默认笔触（1080p）
roughness: 1.5      // 手抖幅度。**必须随图形尺寸放大**，见下方说明
bowing: 1.1         // 线本身的弯曲
strokeWidth: 2.2    // 主线；辅助线 1.6，强调线 3.4
stroke: '#2B2B2B'
seed: 固定          // 每条线固定种子 → 同一帧永远同一张图（逐帧渲染必须）
```

**roughness 要跟着尺寸走**（实测结论）：

| 图形尺寸 | roughness | 说明 |
|---|---|---|
| < 150px（图标、小标记） | 1.2–1.5 | 太大就糊成一团 |
| 150–300px（常规框） | 1.6–1.9 | |
| > 300px（大面板、全屏框） | 2.0–2.4 | 用 1.5 会看起来像矢量图，完全没手绘感 |
| 圈注 / 划掉 | 2.4–2.8 | 这类"情绪动作"要更潦草 |

`bowing` 控制在 1.0–1.3；超过 1.6 矩形边会明显鼓出来，像画歪了。

**填充方式**（按语义选，不要全用实色）：

| fillStyle | 视觉 | 用在 |
|---|---|---|
| `hachure` | 单向斜线 | 普通物件、容器 |
| `cross-hatch` | 交叉排线 | 需要"更重"的物件（实心感） |
| `solid` | 实色 | 小面积色块、数据包 |
| `zigzag` | 锯齿 | 危险/异常区域 |
| `dots` | 点阵 | 半透明区域、阴影 |

`hachureGap: 7`（1080p）是密度基准，物件越小 gap 越小。

**铁律**：
- 图形**不要完全闭合**——留 1–3px 缺口更像手画。
- 同屏线条粗细不超过三档。
- 不要给线条加圆角端点（`stroke-linecap` 保持默认 butt）。

---

## 4. 纸面语法（这是风格的灵魂）

这六个动作构成了"有人在讲"的证据。每页至少用两个。

### 4.1 荧光笔高亮
半透明黄色粗带，**压在文字下面**，两端不齐。
```js
HD.highlight(st, x, y, w, h, { fill: C.yellow, opacity: .55 })
```
动画：从左到右划过，`0.4s`，`power2.inOut`。

### 4.2 手绘圈注
两圈不完全重合的椭圆，圈住要强调的**整个物件**（不是文字）。
```js
HD.circleMark(st, cx, cy, rx, ry, { stroke: C.red })
```
动画：第一圈先画，第二圈延迟 0.08s 补上，像"再描一遍"。

### 4.3 划掉
一道快速斜线，从左上到右下，`0.22s` 完成。
```js
HD.strike(st, x1, y1, x2, y2, { stroke: C.red })
```
**划掉后不要删除内容**——保留被否定的东西，观众才知道你在反驳什么。

### 4.4 便利贴
黄色方块，微旋转（-6°~+4°），硬阴影。
```js
HD.sticky(container, '一句话结论', x, y, { rotate: -3 })
```
动画：从上方落下 + 回弹（`back.out(2.2)`），落地有"啪"的音效。

### 4.5 引线标注
从物件边缘拉一条折线到空白处，末端一个小圆点。
```js
HD.leader(st, [fromX, fromY], [toX, toY], { mid: [x, y] })
```
动画：线先画，圆点最后"点"上去。

### 4.6 涂改
用 `zigzag` 填充覆盖写错的内容，或画几道波浪线。
**只在讲"常见误区"时用**，一集不超过两次。

---

## 5. 物件库

**没有角色**。让物件自己表演——这是本风格和"像素小人"路线的关键区别：观众注意力在**机制**上，不在角色情绪上。

### 基础件
`box` / `circle` / `ellipse` / `line` / `poly` / `curve` / `arrow`

### 领域件
| 物件 | 隐喻 | 用在 |
|---|---|---|
| `gear` | 机制、传动、耦合 | 系统如何运转 |
| `pipe` | 数据流、链路、通道 | 请求怎么走 |
| `packet` | 数据包、消息、任务 | 流动的单位 |
| `gauge` | 当前值、压力、偏差 | 实时状态 |
| `tank` | 容量、缓冲、队列 | 堆积与排空 |

新增物件时遵守：**能用三个笔画完的，不要画五个**。

### 涂鸦库（短视频的"情绪标点"）

画面趣味不来自"更多方框"，而来自这些随手画的批注符号。它们像纸上的批注，一眼传达情绪，比再加一行文字有效得多。

![涂鸦库](./style-doodle-board.png)

| 符号 | 名称 | 传达 | 推荐用法 |
|---|---|---|---|
| `star` | 星标 | 这条重要 | 贴在最关键项的右上角 |
| `spark` | 火花 | 灵感、突然想到 | 标题右侧（模板已自动加） |
| `bolt` | 闪电 | 快、性能、能量 | 讲"提速/优化"时 |
| `question` | 问号 | 疑问、为什么 | 抛出问题的那一项 |
| `exclaim` | 感叹号 | 警告、注意 | 讲"坑"之前 |
| `cross` | 叉 | 否定、错误 | 划掉旧方案 |
| `burst` | 爆炸框 | 重点、崩溃 | 包住"出问题"的项（模板自动加） |
| `fast` | 双箭头 | 加速、越来越快 | 趋势变陡 |
| `sweat` | 汗滴 | 紧张、吃力 | 讲"难/扛不住" |
| `wave` | 波浪 | 省略、说不清 | 中间省略一段 |
| `spiral` | 螺旋 | 绕、循环、复杂 | 讲"绕不出来" |
| `clock` | 时钟 | 耗时、等待 | 讲延迟 |
| `skull` | 骷髅 | 挂了、崩了 | 讲宕机（慎用，一集一次） |

```js
HD.doodle(st, 'bolt', cx, cy, 72, { stroke: C.orange, rotate: -10 })
HD.popIn(tl, doodleShape, at)   // 涂鸦是"拍"上去的，不是画出来的
```

**两条铁律**：
- **同一项不要叠两种强调**。圈注 + 星标会糊成一团——问题项用爆炸框，正常末项用圈注，二选一。
- 一屏涂鸦不超过 2 个。超过就变成"贴纸墙"，注意力被分散。


---

## 6. 动效语法

手绘动画的说服力全在"落笔节奏"。

| 动作 | 时长 | 缓动 | 说明 |
|---|---|---|---|
| 画一条线 | 0.45–0.6s | `power2.inOut` | 起笔稍快，收笔略慢 |
| 画一个形状 | 0.55–0.7s | `power2.inOut` | 多条 path 错开 0.03s，像笔顺 |
| 高亮划过 | 0.4s | `power2.inOut` | 比画线快 |
| 划掉 | 0.22s | `power2.out` | 要"狠"，不能犹豫 |
| 便利贴落下 | 0.42s | `back.out(2.2)` | 有回弹 |
| 圈注 | 0.5s + 0.08s | `power2.inOut` | 两圈 |

**铁律**：
- **画完要停**。一个物件画完到下一个开始，至少留 0.15s 空白，观众需要时间"看见"。
- 不要所有元素同时入场。**同一时刻最多 1.5 个元素在动**。
- 整页加一个极缓慢的呼吸（`scale 1.012→1`，`rotate -0.15°→0.15°`），避免死帧，但幅度小到察觉不到。
- **箭头必须在目标物件出现之前画完**。否则观众会看到一支箭头指向空白（实测最容易犯的时序错误）：
  ```js
  const arrowAt = Math.max(times[i] + 0.72, times[i + 1] - 0.42);
  ```
- 圈注第二圈的偏移控制在 `rx * 0.03` 以内。偏太多会变成两圈交叉的乱线，而不是"又描了一遍"。

### 时序：画面要"抢"在语音前面

这是最容易翻车的地方。手绘的落笔需要 0.4–0.6s，如果等语音说到才开始画，观众会觉得**画面永远慢半拍**。

| 元素 | 相对 cue 的时间 | 说明 |
|---|---|---|
| 方框 | `cue.start - 0.18` | 提前起笔，语音落下时框已基本成形 |
| 框内文字 | 起笔后 +0.20 | 框画到一半文字就出现，不要等框画完 |
| 箭头 | `max(上一项+0.5, 下一项-0.36)` | 必须在目标框出现**之前**画完 |
| 圈注 | 最后一项 `cue.start + 0.62` | 讲完最后一项再圈 |
| 便利贴 | 结论那句的 `cue.start` | 说到结论时"啪"地贴上 |

**焦点切换**：一句旁白往往有 4 秒，而画面 0.5 秒就画完了——剩下 3.5 秒静止，这就是"不流畅"的来源。解决办法不是加动效，而是**让焦点跟着语音移动**：当前讲的那一项用实墨（`#2B2B2B`），其余退到 `#9A9488`；讲结论时全部恢复。观众的眼睛被牵着走，就不觉得停。

---

## 7. 镜头语言

| 手法 | 实现 | 用在 |
|---|---|---|
| 推近 | 当前项 `scale 1.022` + 框 `1.008` | 讲到哪一项就托起哪一项 |
| 圈选 | `circleMark` | 指认某个部件 |
| 拉线 | `leader` | 物件 → 文字说明 |
| 对比 | 左右分屏，同一时间轴两套动画 | A vs B |

**焦点推近是短视频的关键**。一条 20 秒的片子，如果三个方框从头到尾一样大、一样黑，观众 5 秒就划走了。做法：当前讲的项放大 2%、框线加粗到 3.1、其余退到 `#9A9488`，再加一点笔尖似的微抖（`sin(t*26)*0.7px`）——像有根手指点在那一格上。

**不要做**：3D 旋转、镜头晃动、景深虚化——都破坏"纸面"的平面性。

---

## 8. 声音设计

手绘风格的音效必须是"纸面上的声音"，不能用电子音。

| 动作 | 音色 | 音量 |
|---|---|---|
| 画线 | 铅笔沙沙（短、干） | -22dB |
| 高亮 | 马克笔 squeak | -20dB |
| 划掉 | 快速划纸 | -18dB |
| 便利贴 | 纸拍桌面 | -16dB |
| 翻页（转场） | 纸张翻动 | -14dB |

BGM：轻钢琴 / lo-fi，音量 -28dB 以下，**不能有鼓点**（会和落笔节奏打架）。

### 8.1 纸面音效已经接进管线

手绘页不再用芯片音（blip/coin/powerup）——电子音一响，"纸"的质感立刻塌掉。
`lib/sfx.js` 里用 ffmpeg `lavfi` **合成**了三种纸面音，不依赖任何素材文件：

| 合成函数 | 做法 | 实测音量 | 用在哪 |
|---|---|---|---|
| `generatePencil` | 白噪声 → 带通 1.8–7kHz + 26Hz 颤音 | -25.3dB | 每句旁白落笔一次 |
| `generateMarker` | 2.6kHz + 14Hz 扫频 + 指数衰减 | -22.0dB | 标题火花 / 涂鸦点缀 |
| `generatePaperTap` | 130Hz 闷响 + 指数衰减 | -20.7dB | 贴便利贴的结论句 |

路由规则在 `lib/ffmpeg-builder.js`：`template` 以 `sketch` 开头的页面自动走纸面音，
其余页面仍走芯片音。**关键：声音落在 `cue.start - 0.15s`**，跟着"起笔"走而不是跟着"说完"走，
否则观众会先听见话、再看见笔画，又变成"画面慢半拍"。

> 判断模板是否手绘页必须用 `startsWith('sketch')`，只写 `=== 'sketch'` 会漏掉 `sketch-compare`，
> 导致纯对比页项目一个纸面音都不响。

---

## 9. 版面栅格

```
安全边距：左右 8%（154px @1920），上下 7%
标题区：顶部 8%–18%
内容区：18%–82%
字幕区：底部 10%（y=0.9）→ 内容不要进 82% 以下
```

单页最多：
- 1 个标题
- 3 个物件
- 2 条标注
- 1 个结论（便利贴或下划线）

超了就拆页。

---

## 10. 反模式（做了就不像手绘）

| ❌ 不要 | 为什么 |
|---|---|
| 给线条加 `filter: blur` 做"柔和" | 手绘是锐利的，模糊像失焦照片 |
| 用渐变填充 | 马克笔没有渐变 |
| 圆角矩形（`border-radius`） | 手画不出完美圆角 |
| 元素淡入淡出 | 手绘应该是"画出来/擦掉"，不是透明度变化 |
| 每页都满版 | 留白是这个风格的可信度来源 |
| 用 bold 强调 | 抹平笔锋 |
| 三种以上强调色 | 没有重点 |
| 让所有元素同时动 | 观众不知道该看哪 |

---

## 11. 技术实现

### 运行时
渲染器检测到模板里有 `__HD` 就自动注入：
- `rough.js`（MIT）— 手抖路径生成
- `templates/anim/handdrawn-kit.js` — 纸面语法 + 物件库
- 霞鹜文楷（OFL）— 按需分片加载，`font-display: block`

### 最小模板骨架

```html
<!DOCTYPE html>
<html lang="zh"><head><meta charset="UTF-8">
<style>
  html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#FAF7F0}
  body{font-family:'LXGW WenKai',sans-serif;color:#2B2B2B}
  .stage{position:relative;width:100vw;height:100vh;overflow:hidden}
  .cv{position:absolute;inset:0}
</style></head>
<body><div class="stage"><div class="cv" id="cv"></div></div>
<script>
window.__buildAnim = async function () {
  const A = window.__ANIM__ || {};
  const HD = window.__HD, C = HD.C;
  const D = Math.max(1.5, A.duration || 6);
  const st = HD.stage(document.getElementById('cv'), A.width, A.height);

  // 1. 画物件
  const box = HD.box(st, 200, 300, 420, 260, { fill: C.ink, fillStyle: 'hachure' });
  const mark = HD.circleMark(st, 410, 430, 250, 160, { stroke: C.red });

  // 2. 排时间轴（落笔节奏）
  const tl = gsap.timeline({ paused: true });
  HD.drawIn(tl, box, 0.2, 0.6);
  HD.drawIn(tl, mark, 1.0, 0.5);

  // 3. 字体就绪（分片字体必须显式等）
  try {
    await document.fonts.load('16px "LXGW WenKai"', document.body.textContent);
    await document.fonts.ready;
  } catch (e) {}

  window.__seek = t => tl.seek(Math.max(0, Math.min(t, D)), false);
  window.__seek(0);
  window.__ready = true;
};
</script></body></html>
```

### API 速查

```js
const st = HD.stage(container, W, H)     // 建画布，返回 {svg, rc, layers}
HD.box(st, x, y, w, h, opts)             // 矩形
HD.circle(st, cx, cy, r, opts)           // 圆
HD.ellipse(st, cx, cy, rx, ry, opts)
HD.line(st, x1, y1, x2, y2, opts)
HD.arrow(st, x1, y1, x2, y2, opts)       // 手绘箭头（含两翼）
HD.curve(st, points, opts)               // 平滑曲线
HD.poly(st, points, opts)                // 多边形

HD.highlight(st, x, y, w, h, opts)       // 荧光笔
HD.underline(st, x, y, w, opts)          // 手绘下划线
HD.circleMark(st, cx, cy, rx, ry, opts)  // 圈注
HD.strike(st, x1, y1, x2, y2, opts)      // 划掉
HD.leader(st, from, to, opts)            // 引线标注
HD.sticky(container, text, x, y, opts)   // 便利贴（HTML）

HD.gear(st, cx, cy, r, teeth, opts)      // 齿轮
HD.pipe(st, points, opts)                // 管道
HD.packet(st, size, opts)                // 数据包
HD.gauge(st, cx, cy, r, opts)            // 仪表盘（返回 .needle）
HD.tank(st, x, y, w, h, opts)            // 容器（返回 .liquid）

HD.doodle(st, name, cx, cy, size, opts)  // 涂鸦符号（见第 5 节表格）
HD.DOODLES                               // 原始 path 字典，可自行扩展

HD.drawIn(tl, shape, at, dur)            // 逐笔画出
HD.popIn(tl, shape, at)                  // 涂鸦/贴纸"拍"上来（回弹）
HD.stickIn(tl, el, at)                   // 便利贴落下
HD.paperBreathe(tl, sel, D)              // 纸面呼吸
```

**返回对象**：`{ g, strokePaths, fillPaths, stroke, fill }`
`drawIn` 内部遍历 `strokePaths` 逐条动画 —— **绝不能把 DrawSVG 作用在 `<g>` 上**，
它会把 `stroke-dasharray` 写到组上，而该属性可继承，整组图形会瞬间消失。

### 三个已经踩过的坑（照抄会崩，务必避开）

**① GSAP 不要给 flex 容器做 `opacity + y` 的 fromTo**
```js
// ❌ 这个会让 Chromium 渲染进程直接崩溃（Target crashed），且没有任何 JS 报错
tl.fromTo(el, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: .38 }, at);
```
`el` 是 `.item`（`display:flex` + 固定宽高 + `gap`）时必崩。改成在 `__seek` 里手算：
```js
// ✅ 纯 t 函数，确定性更好，也不会崩
const p = Math.max(0, Math.min(1, (t - (times[i] + 0.32)) / 0.38));
el.style.opacity = String(p);
el.style.transform = `translateY(${((1 - p) * 8).toFixed(2)}px)`;
```

**② 字体必须显式等，且不能改 `font-display: block`**
- 分片字体（582 片 woff2）是"用到哪个字才下哪片"，`document.fonts.ready` 在 DOM 有文字**之前**会立即 resolve，首帧就拍到回退字形。
- 但改成 `font-display: block` 更糟：字体没到位时浏览器**每帧阻塞最多 3 秒**，72 帧的页会假死。
- 正确做法：保持 `swap`，在 `__buildAnim` 末尾按页面实际文字显式加载：
```js
await document.fonts.load('16px "LXGW WenKai"', document.body.innerText);
await document.fonts.ready;
```
- 取文本**必须用 `innerText` 或遍历可见元素**：`textContent` 会把 `<script>` 里的代码也算进来，触发几百个分片下载，直接把渲染拖死。

**③ 手绘页要 `bare`（不注入持久层）**
渲染器检测到模板用了 `__HD` 会自动跳过光斑/HUD/进度条 —— 深色主题的持久层压在米色纸面上非常违和。页面靠纸纹和翻页转场建立"整片感"。

### 现成模板
`templates/anim/sketch.html` —— 机制拆解页（2–4 个手绘框 + 箭头 + 圈注 + 便利贴结论）。
已注册到 `TEMPLATES.sketch`，AI 分镜可直接用：```json
{
  "template": "sketch",
  "data": {
    "kicker": "经典控制器",
    "title": "PID 的*三件套*",
    "items": [
      { "label": "比例 P", "note": "看现在：误差越大，纠得越狠" },
      { "label": "积分 I", "note": "清过去：把残留误差一点点抹平" },
      { "label": "微分 D", "note": "猜未来：提前刹车", "state": "bad" }
    ],
    "verdict": "三项互相打架 → 调参难"
  }
}
```
`state: "bad"` 会让该项变红笔 + 右上角打叉，用于讲"问题项"。

**便利贴和字幕要分工**：便利贴写"提炼"（箭头、符号、≤12 字），旁白说"完整句子"。两者内容重复会让画面显得啰嗦。

`templates/anim/sketch-compare.html` —— 左右对比页（两条手绘曲线 + VS + 便利贴）。
`templates/anim/sketch-stat.html` —— 数据页（**大数字像被笔尖写出来** + 手绘长条 + 便利贴）。
三者都注册在 `TEMPLATES` 里，AI 分镜可直接指定 `template` 字段。

### 8.2 手写体字幕（重要）

画面的字是霞鹜文楷，字幕如果用黑体，两套字放在一起会立刻"出戏"——
观众能看出画面是手画的、字幕是排版贴上去的。**字幕必须也用手写体。**

libass（ffmpeg 的字幕渲染器）**只认 TTF/OTF，不认网页分片 woff2**，
而项目里的 `lxgw-wenkai-webfont` 只有 582 个 woff2 分片（那是给浏览器用的）。
所以 `templates/anim/fonts/` 里另外放了一份 `LXGWWenKai-Regular.ttf`（4.2MB，
简体子集 8233 字，family name = `LXGW WenKai`），专门给 libass 用。

> 换字体/加字体时注意两点：① 必须是 TTF/OTF；② 家族名要和配置里的
> `font:` 完全一致，libass 是按名字匹配的。装好后 ffmpeg 日志里会打印
> `fontselect: (LXGW WenKai, 400, 0) -> LXGWWenKai-Regular`，看到这行才算生效。
>
> 拿不到 TTF 时的办法（GitHub 直连被墙时）：从 npm 的 `lxgw-wenkai-subset`
> 包里取 —— `package/ttf/lxgwwenkai-regular.subset.*.standard.ttf`。
> jsDelivr 会因为仓库超过 50MB 拒绝整个仓库，走不通。

### 字幕配置（走 `s2v build` 才有）

手绘页的底色是米白，默认的"白字黑边"字幕会完全看不见。必须改成墨字 + 纸色描边：

```yaml
subtitles:
  enabled: true
  burn_in: true
  preset: handwritten      # 内置预设：墨字 + 纸色描边 + 手写体
  position: { x: 0.5, y: 0.885 }
  max_chars_per_line: 24
  fontsdir: '../../templates/anim/fonts'
  style:
    font: LXGW WenKai      # 霞鹜文楷，TTF 在 fontsdir 里
    size: 50
    color: '#2B2B2B'          # 墨色字
    outline_color: '#FAF7F0'  # 纸色描边，压在深色物件上也读得清
    outline: 3
    shadow: 0
    background: none
    bold: false               # 手写风不要粗体
```

`handwritten` 预设已内置在 `lib/subtitles.js` 的 `PRESETS` 里，网页工作台会自动出现这个选项。

注意 `background: box` **不能用**——它的底色在代码里写死成半透明黑，在纸面上是一块脏灰。要底色得改 `lib/subtitles.js` 的 `backColour`。

完整可跑示例：`node bin/s2v.js build examples/handdrawn-demo`（42s，3 页，带旁白、纸面音效、手写体字幕）。

---

## 12. 生产流程

1. **写旁白**（一句话一个动作，句子数 = 画面动作数）
2. **拆动作**：每句旁白对应"画什么 + 用什么纸面语法"
3. **填模板**：物件按第 5 节选，语法按第 4 节选
4. **排节奏**：按第 6 节的时长表，画完留 0.15s
5. **过审**：对照第 10 节反模式清单逐条检查
6. **渲染**：`s2v build <项目>`（TTS + 逐帧 + 混音 + 字幕一条龙）

---

## 13. v2 已实现的能力（`window.__HD`）

以下三个是本轮加进 `templates/anim/handdrawn-kit.js` 的，模板直接取用：

| API | 作用 | 用法要点 |
|---|---|---|
| `HD.paperTexture(container, o)` | 真实纸纹：`feTurbulence` 噪声纤维，铺成贴图平铺 | 用 background-image + data URI，**不要**把 `<filter>` 挂全屏元素上（每帧重算会拖慢渲染） |
| `HD.writeOn(el, st, o)` | 手写显现：文字像被笔尖写出来，笔尖跟着走 | 内部用 clip-path 毛边 + 笔尖符号，全部在 `update(t)` 里手算成纯函数，保证 `__seek` 可任意跳帧 |
| `HD.eraseAway(el, st, o)` | 橡皮擦：把一个元素擦掉 | SVG mask（白底 + 黑色擦痕线），黑线用 DrawSVG 画，橡皮块位置手算同步 |

`writeOn` 的毛边偏移用的是**固定伪随机**（`sin(i*12.9898+78.233)` 派生），
所以同一页每次渲染毛边完全一样 —— 确定性渲染的前提。

---

## 14. 待办（v3 候选）

- [ ] 翻页转场（3D 翻页 + 纸张弯曲）
- [ ] 多页"草稿本"感（上一页的痕迹隐约透出来）
- [ ] 手绘曲线模板（讲函数/波形/频响，不只是对比两条线）
- [ ] 荧光笔逐字扫过（比整体高亮更像手写标注）
