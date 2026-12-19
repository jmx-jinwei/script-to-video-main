/**
 * 手绘草图引擎（hand-drawn sketch kit）—— 由渲染器注入，模板用 window.__HD 取用。
 *
 * 设计目标：让画面像"一个人在纸上边画边讲"，而不是"矢量图形在动"。
 * 三根支柱：
 *   1) rough.js（MIT）生成带手抖的路径 —— 不是给直线加滤镜，是重新生成
 *      每条线的控制点，所以粗看是直线、细看每笔都不一样；
 *   2) GSAP DrawSVG 逐笔绘制 —— 线是一笔一笔"长"出来的，不是淡入；
 *   3) LXGW WenKai（OFL）手写感中文 + 荧光笔/便利贴/圈注等纸面语法。
 *
 * 返回的每个图形对象都带 { g, stroke, fill }：
 *   - stroke 是描边路径组，可直接 drawSVG 动画
 *   - fill   是排线填充组（hachure），通常先淡入再画线
 *
 * 一切几何在初始化时算好，动画只改属性 —— 与逐帧 seek 契约兼容。
 */

(function () {
  if (window.__HD) return;

  // ---------- 调色板：纸、墨、荧光笔 ----------
  const C = {
    paper: '#FAF7F0',
    paperDeep: '#F2ECDF',
    ink: '#2B2B2B',
    inkSoft: '#5A5A5A',
    inkFaint: '#9A9488',
    pencil: '#6B6B6B',
    yellow: '#FFE066',
    orange: '#F0973F',
    teal: '#3AA6A6',
    red: '#E8504F',
    blue: '#4A7FD9',
    green: '#5AA469',
    sticky: '#FFF3B0',
  };

  // ---------- 默认笔触 ----------
  const PEN = {
    roughness: 1.5,      // 手抖幅度
    bowing: 1.1,         // 线本身的弯曲
    stroke: C.ink,
    strokeWidth: 2.2,
    fill: null,
    fillStyle: 'hachure',
    hachureGap: 7,
    fillWeight: 1.4,
    seed: 1,             // 固定种子 → 每次渲染同一张图（确定性）
  };

  let seedSeq = 1;
  const nextSeed = () => (seedSeq = (seedSeq * 9301 + 49297) % 233280, seedSeq);

  /** 合并选项 + 分配种子 */
  function opts(o) {
    return Object.assign({}, PEN, o || {}, {
      seed: (o && o.seed != null) ? o.seed : nextSeed(),
    });
  }

  /** 建一块 SVG 画布（自动铺纸纹底） */
  function stage(container, w, h, o) {
    const oo = Object.assign({ paper: true, grid: false }, o || {});
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;overflow:visible';
    container.appendChild(svg);
    const rc = rough.svg(svg);

    // 图层：填充在底，线条在上，标记最上
    const mk = (z) => {
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('data-z', z);
      svg.appendChild(g);
      return g;
    };
    const layers = { fill: mk(1), stroke: mk(2), mark: mk(3) };

    return { svg, rc, layers, w, h, paper: oo.paper };
  }

  /**
   * 把 rough 生成的 <g> 挂到图层，并**拆出每条 path 的引用**。
   *
   * 关键：GSAP DrawSVG 只能作用于单个 path/line/rect 等图元，绝不能作用于 <g> ——
   * 它会把 stroke-dasharray: 0px,999999px 写到组上，而 stroke-dasharray 是可继承
   * 属性，组内所有子路径会一起变成"零长度"，整块图形彻底消失。所以这里保留
   * 组的结构（transform 仍有效），但把 path 数组单独暴露给 drawIn 逐条动画。
   */
  function splitPaths(root) {
    const strokePaths = [];
    const fillPaths = [];
    root.querySelectorAll('path').forEach(p => {
      const hasStroke = (p.getAttribute('stroke') || 'none') !== 'none';
      const hasFill = (p.getAttribute('fill') || 'none') !== 'none';
      if (hasFill && !hasStroke) fillPaths.push(p);
      else strokePaths.push(p);
    });
    return { strokePaths, fillPaths };
  }

  function mount(rc, node, layer, o) {
    layer.stroke.appendChild(node);
    const sp = splitPaths(node);
    return {
      g: node,
      strokePaths: sp.strokePaths,
      fillPaths: sp.fillPaths,
      stroke: sp.strokePaths[0] || null,
      fill: sp.fillPaths[0] || null,
      opts: o,
    };
  }

  // ---------- 基础图形 ----------

  function box(st, x, y, w, h, o) {
    const oo = opts(o);
    const node = st.rc.rectangle(x, y, w, h, oo);
    return mount(st.rc, node, st.layers, oo);
  }

  function circle(st, cx, cy, r, o) {
    const oo = opts(o);
    const node = st.rc.circle(cx, cy, r * 2, oo);
    return mount(st.rc, node, st.layers, oo);
  }

  function ellipse(st, cx, cy, rx, ry, o) {
    const oo = opts(o);
    const node = st.rc.ellipse(cx, cy, rx * 2, ry * 2, oo);
    return mount(st.rc, node, st.layers, oo);
  }

  function line(st, x1, y1, x2, y2, o) {
    const oo = opts(Object.assign({ fill: null }, o || {}));
    const node = st.rc.line(x1, y1, x2, y2, oo);
    return mount(st.rc, node, st.layers, oo);
  }

  function poly(st, points, o) {
    const oo = opts(o);
    const node = st.rc.polygon(points, oo);
    return mount(st.rc, node, st.layers, oo);
  }

  function curve(st, points, o) {
    const oo = opts(Object.assign({ fill: null }, o || {}));
    const node = st.rc.curve(points, oo);
    return mount(st.rc, node, st.layers, oo);
  }

  /** 手绘箭头：主线 + 两条箭头翼（分别成组，可分别画） */
  function arrow(st, x1, y1, x2, y2, o) {
    const oo = opts(Object.assign({ fill: null }, o || {}));
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const head = oo.head || 18;
    const spread = oo.headAngle || 0.42;
    const main = st.rc.line(x1, y1, x2, y2, oo);
    const h1 = st.rc.line(
      x2, y2,
      x2 - Math.cos(ang - spread) * head, y2 - Math.sin(ang - spread) * head,
      Object.assign({}, oo, { seed: nextSeed() })
    );
    const h2 = st.rc.line(
      x2, y2,
      x2 - Math.cos(ang + spread) * head, y2 - Math.sin(ang + spread) * head,
      Object.assign({}, oo, { seed: nextSeed() })
    );
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    [main, h1, h2].forEach(n => g.appendChild(n));
    st.layers.stroke.appendChild(g);
    const sp = splitPaths(g);
    return { g, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, opts: oo };
  }

  // ---------- 纸面语法（高亮 / 圈注 / 划掉 / 便利贴） ----------

  /** 荧光笔块：一条粗的、两端不齐的半透明色带（画在文字下面） */
  function highlight(st, x, y, w, h, o) {
    const oo = opts(Object.assign({
      fill: C.yellow, stroke: null, opacity: .62,
      hachureGap: 2.2, fillWeight: 6, roughness: 2.2, bowing: 2.6,
    }, o || {}));
    const node = st.rc.rectangle(x, y, w, h, oo);
    node.setAttribute('opacity', String(oo.opacity));
    st.layers.fill.appendChild(node);
    const sp = splitPaths(node);
    return { g: node, strokePaths: [], fillPaths: sp.fillPaths.length ? sp.fillPaths : [node], stroke: null, fill: node, opts: oo };
  }

  /** 手绘下划线（强调用，一笔划过） */
  function underline(st, x, y, w, o) {
    const oo = opts(Object.assign({
      fill: null, stroke: C.orange, strokeWidth: 3.4, roughness: 1.9, bowing: 2.2,
    }, o || {}));
    const pts = [[x, y]];
    const n = 5;
    for (let i = 1; i <= n; i++) {
      pts.push([x + (w * i) / n, y + Math.sin(i * 1.7) * 1.6]);
    }
    const node = st.rc.curve(pts, oo);
    st.layers.mark.appendChild(node);
    const sp = splitPaths(node);
    return { g: node, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, opts: oo };
  }

  /** 圈注：两圈不完全重合的椭圆，像随手圈的重点 */
  function circleMark(st, cx, cy, rx, ry, o) {
    const oo = opts(Object.assign({
      fill: null, stroke: C.red, strokeWidth: 2.6, roughness: 2.4, bowing: 2.8,
    }, o || {}));
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    const a = st.rc.ellipse(cx, cy, rx * 2, ry * 2, oo);
    // 第二圈明显偏一点、扁一点，才像"又描了一遍"，而不是一条粗边
    const b = st.rc.ellipse(
      cx + rx * 0.028, cy - ry * 0.024,
      rx * 2.06, ry * 2.04,
      Object.assign({}, oo, { seed: nextSeed(), strokeWidth: oo.strokeWidth * 0.62, roughness: oo.roughness * 1.5 })
    );
    g.appendChild(a); g.appendChild(b);
    st.layers.mark.appendChild(g);
    const sp = splitPaths(g);
    return { g, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, opts: oo };
  }

  /** 划掉：一道快速斜线（配 strike 动画） */
  function strike(st, x1, y1, x2, y2, o) {
    const oo = opts(Object.assign({
      fill: null, stroke: C.red, strokeWidth: 3.6, roughness: 1.2, bowing: .8,
    }, o || {}));
    const node = st.rc.line(x1, y1, x2, y2, oo);
    st.layers.mark.appendChild(node);
    const sp = splitPaths(node);
    return { g: node, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, opts: oo };
  }

  /** 引线标注：从物件拉一条折线到文字，末端带小圆点 */
  function leader(st, from, to, o) {
    const oo = opts(Object.assign({
      fill: null, stroke: C.inkSoft, strokeWidth: 1.8, roughness: 1.4, bowing: 1.4,
    }, o || {}));
    const mid = o && o.mid ? o.mid : [(from[0] + to[0]) / 2, from[1]];
    const node = st.rc.linearPath([from, mid, to], oo);
    const dot = st.rc.circle(from[0], from[1], 7, Object.assign({}, oo, { fill: C.inkSoft, fillStyle: 'solid', seed: nextSeed() }));
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.appendChild(node); g.appendChild(dot);
    st.layers.mark.appendChild(g);
    const sp = splitPaths(g);
    return { g, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, opts: oo };
  }

  /** 便利贴（HTML 元素，便于放文字与微旋转） */
  function sticky(container, text, x, y, o) {
    const oo = Object.assign({ w: 220, h: 150, rotate: -3, color: C.sticky, font: 22 }, o || {});
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = `
      position:absolute;left:${x}px;top:${y}px;width:${oo.w}px;height:${oo.h}px;
      background:${oo.color};color:${C.ink};
      font-family:'LXGW WenKai','MiSans',sans-serif;font-size:${oo.font}px;line-height:1.5;
      padding:18px 16px;box-sizing:border-box;
      box-shadow:3px 4px 0 rgba(43,43,43,.13), 0 3px 8px rgba(43,43,43,.06);
      transform:rotate(${oo.rotate}deg);transform-origin:50% 0%;
      display:flex;align-items:center;justify-content:center;text-align:center;`;
    container.appendChild(el);
    return el;
  }

  // ---------- 领域物件（无角色，靠物件自身表演） ----------

  /** 齿轮：外圈 + 齿 + 轴孔，返回可独立旋转的组 */
  function gear(st, cx, cy, r, teeth, o) {
    const oo = opts(Object.assign({ fill: C.paperDeep, fillStyle: 'solid' }, o || {}));
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('transform', `translate(${cx} ${cy})`);

    const toothH = r * 0.26;
    const toothW = (2 * Math.PI * r) / teeth * 0.52;
    for (let i = 0; i < teeth; i++) {
      const a = (i / teeth) * Math.PI * 2;
      const tx = Math.cos(a) * (r + toothH * 0.5);
      const ty = Math.sin(a) * (r + toothH * 0.5);
      const t = st.rc.rectangle(-toothW / 2, -toothH / 2, toothW, toothH,
        Object.assign({}, oo, { seed: nextSeed() }));
      t.setAttribute('transform', `translate(${tx} ${ty}) rotate(${(a * 180) / Math.PI + 90})`);
      g.appendChild(t);
    }
    const body = st.rc.circle(0, 0, r * 2, oo);
    const hole = st.rc.circle(0, 0, r * 0.5, Object.assign({}, oo, { fill: C.paper, fillStyle: 'solid', seed: nextSeed() }));
    g.appendChild(body); g.appendChild(hole);
    st.layers.stroke.appendChild(g);
    const sp = splitPaths(g);
    return { g, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, opts: oo };
  }

  /** 管道：双线 + 沿路径流动的光点（flow(t) 驱动） */
  function pipe(st, points, o) {
    const oo = opts(Object.assign({
      fill: null, stroke: C.ink, strokeWidth: 2.4, roughness: 1.3, bowing: 1.2,
    }, o || {}));
    const width = (o && o.width) || 26;
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');

    // 两条平行线（沿法线偏移）
    const offsetLine = (sign) => {
      const pts = points.map((p, i) => {
        const prev = points[Math.max(0, i - 1)];
        const next = points[Math.min(points.length - 1, i + 1)];
        const dx = next[0] - prev[0], dy = next[1] - prev[1];
        const len = Math.hypot(dx, dy) || 1;
        return [p[0] - (dy / len) * width / 2 * sign, p[1] + (dx / len) * width / 2 * sign];
      });
      return st.rc.linearPath(pts, Object.assign({}, oo, { seed: nextSeed() }));
    };
    g.appendChild(offsetLine(1));
    g.appendChild(offsetLine(-1));
    st.layers.stroke.appendChild(g);
    const sp = splitPaths(g);
    return { g, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, opts: oo, points, width };
  }

  /** 数据包：小方块（沿路径运动，用 MotionPath 或手算位置） */
  function packet(st, size, o) {
    const oo = opts(Object.assign({
      fill: C.orange, fillStyle: 'solid', stroke: C.ink, strokeWidth: 1.8,
    }, o || {}));
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.appendChild(st.rc.rectangle(-size / 2, -size / 2, size, size, oo));
    st.layers.mark.appendChild(g);
    const sp = splitPaths(g);
    return { g, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, opts: oo };
  }

  /** 仪表盘：半圆刻度 + 指针 */
  function gauge(st, cx, cy, r, o) {
    const oo = opts(Object.assign({ fill: null, stroke: C.ink, strokeWidth: 2.2 }, o || {}));
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('transform', `translate(${cx} ${cy})`);
    // 半圆
    const arcPts = [];
    for (let i = 0; i <= 12; i++) {
      const a = Math.PI + (Math.PI * i) / 12;
      arcPts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    g.appendChild(st.rc.curve(arcPts, Object.assign({}, oo, { seed: nextSeed() })));
    // 刻度
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI + (Math.PI * i) / 8;
      const inner = i % 2 === 0 ? r * 0.82 : r * 0.9;
      g.appendChild(st.rc.line(
        Math.cos(a) * inner, Math.sin(a) * inner,
        Math.cos(a) * r, Math.sin(a) * r,
        Object.assign({}, oo, { seed: nextSeed(), strokeWidth: 1.6 })
      ));
    }
    // 指针（独立组，便于旋转）
    const needle = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    needle.appendChild(st.rc.line(0, 0, 0, -r * 0.78,
      Object.assign({}, oo, { stroke: C.red, strokeWidth: 3, seed: nextSeed() })));
    needle.appendChild(st.rc.circle(0, 0, 12,
      Object.assign({}, oo, { fill: C.ink, fillStyle: 'solid', seed: nextSeed() })));
    g.appendChild(needle);
    st.layers.stroke.appendChild(g);
    const sp = splitPaths(g);
    return { g, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, needle, opts: oo };
  }

  /** 容器/水槽：矩形 + 液面（液面高度可动） */
  function tank(st, x, y, w, h, o) {
    const oo = opts(Object.assign({ fill: null, stroke: C.ink, strokeWidth: 2.4 }, o || {}));
    const body = st.rc.rectangle(x, y, w, h, oo);
    const liquid = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    liquid.setAttribute('x', x + 4);
    liquid.setAttribute('y', y + h - 4);
    liquid.setAttribute('width', w - 8);
    liquid.setAttribute('height', 0);
    liquid.setAttribute('fill', C.teal);
    liquid.setAttribute('opacity', '.28');
    st.layers.fill.appendChild(liquid);
    st.layers.stroke.appendChild(body);
    const sp = splitPaths(body);
    return { g: body, strokePaths: sp.strokePaths, fillPaths: sp.fillPaths, stroke: sp.strokePaths[0] || null, fill: null, liquid, rect: { x, y, w, h }, opts: oo };
  }

  // ---------- 涂鸦符号（短视频的"情绪标点"） ----------
  //
  // 手绘画面的趣味不来自"更多方框"，而来自这些随手画的小符号：
  // 强调用星号、疑问用问号、出错用爆炸框、紧张用汗滴。它们像纸上的批注，
  // 一眼就传达情绪，比再加一行文字有效得多。
  //
  // 坐标系统一 100x100、以 (0,0) 为中心，用 scale 适配任意尺寸。

  const DOODLES = {
    // 五角星：强调"这条重要"
    star: 'M0,-46 L13,-15 L46,-15 L19,5 L29,38 L0,19 L-29,38 L-19,5 L-46,-15 L-13,-15 Z',
    // 火花：灵感、突然想到
    spark: 'M0,-46 L0,-20 M-38,-26 L-17,-9 M38,-26 L17,-9 M-22,14 L-10,30 M22,14 L10,30',
    // 闪电：快、能量、性能提升
    bolt: 'M12,-48 L-20,4 L2,4 L-12,48 L24,-6 L2,-6 Z',
    // 问号：疑问、为什么
    question: 'M-20,-24 C-20,-46 20,-46 20,-22 C20,-4 0,-2 0,14 M0,32 L0,34',
    // 感叹号：警告、注意
    exclaim: 'M0,-44 L0,12 M0,30 L0,33',
    // 叉：否定、错误
    cross: 'M-30,-30 L30,30 M30,-30 L-30,30',
    // 双箭头：加速、越来越快
    fast: 'M-34,-26 L-6,0 L-34,26 M2,-26 L30,0 L2,26',
    // 汗滴：紧张、吃力
    sweat: 'M0,-34 C13,-10 18,2 18,10 A18,18 0 1 1 -18,10 C-18,2 -13,-10 0,-34 Z',
    // 波浪：省略、继续、说不清
    wave: 'M-42,0 Q-31,-13 -20,0 T2,0 T24,0 T46,0',
    // 螺旋：绕、复杂、循环
    spiral: 'M0,0 C0,-8 12,-8 12,2 C12,14 -4,16 -10,6 C-18,-8 -4,-24 12,-22 C30,-20 34,0 26,16',
    // 时钟：耗时、等待
    clock: 'M0,-44 A44,44 0 1 1 -0.1,-44 M0,0 L0,-26 M0,0 L18,10',
    // 骷髅：崩溃、挂了
    skull: 'M-30,-10 C-30,-40 30,-40 30,-10 C30,2 24,6 24,14 L-24,14 C-24,6 -30,2 -30,-10 Z ' +
           'M-18,-20 A7,7 0 1 0 -17.9,-20 M18,-20 A7,7 0 1 0 18.1,-20 ' +
           'M-24,20 L24,20 M-16,14 L-16,26 M0,14 L0,26 M16,14 L16,26',
  };

  /** 爆炸框：外径 50、内径 36 的锯齿多边形，用于"重点/警告" */
  function burstPath(points = 12) {
    const pts = [];
    for (let i = 0; i < points * 2; i++) {
      const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 === 0 ? 50 : 36;
      pts.push(`${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`);
    }
    return 'M' + pts.join(' L') + ' Z';
  }
  DOODLES.burst = burstPath(11);

  /**
   * 贴一个涂鸦符号。
   * @param name  star|spark|bolt|question|exclaim|cross|fast|sweat|wave|spiral|clock|skull|burst
   * @param cx,cy 中心坐标
   * @param size  外接尺寸（px）
   * @param o     { rotate, stroke, strokeWidth, fill, fillStyle }
   */
  function doodle(st, name, cx, cy, size, o) {
    const d = DOODLES[name];
    if (!d) return null;
    const oo = opts(Object.assign({
      fill: null, stroke: C.ink, strokeWidth: 2.8, roughness: 1.7, bowing: 1.4,
    }, o || {}));
    const g = st.rc.path(d, oo);
    const k = (size || 60) / 100;
    g.setAttribute('transform',
      `translate(${cx} ${cy}) rotate(${oo.rotate || 0}) scale(${k})`);
    st.layers.mark.appendChild(g);
    const sp = splitPaths(g);
    return {
      g,
      strokePaths: sp.strokePaths,
      fillPaths: sp.fillPaths,
      stroke: sp.strokePaths[0] || null,
      fill: null,
      opts: oo,
    };
  }

  // ---------- 动画助手（统一节奏） ----------

  /**
   * 逐笔画出：填充先淡入，线条再用 DrawSVG 从 0 画到满。
   * @param tl    gsap timeline
   * @param shape __HD 返回的图形对象
   * @param at    起始时间（秒）
   * @param dur   绘制时长（默认 0.55）
   */
  function drawIn(tl, shape, at, dur) {
    const d = dur == null ? 0.55 : dur;
    if (shape.fillPaths && shape.fillPaths.length) {
      tl.fromTo(shape.fillPaths, { opacity: 0 }, { opacity: 1, duration: d * 0.7, ease: 'power1.out' }, at);
    } else if (shape.fill) {
      tl.fromTo(shape.fill, { opacity: 0 }, { opacity: 1, duration: d * 0.7, ease: 'power1.out' }, at);
    }
    const paths = shape.strokePaths || [];
    paths.forEach((p, i) => {
      // 同组多条 path 略微错开，像"笔顺"一样依次落笔
      tl.fromTo(p, { drawSVG: '0%' }, { drawSVG: '100%', duration: d, ease: 'power2.inOut' }, at + 0.04 + i * 0.03);
    });
    return tl;
  }

  /** 贴上：便利贴/卡片从上方落下并回弹 */
  function stickIn(tl, el, at, o) {
    const oo = Object.assign({ from: -18, rotate: -6, dur: .42 }, o || {});
    tl.fromTo(el,
      { y: oo.from, rotate: oo.rotate, opacity: 0, scale: 1.06 },
      { y: 0, rotate: 0, opacity: 1, scale: 1, duration: oo.dur, ease: 'back.out(2.2)' }, at);
    return tl;
  }

  /**
   * 涂鸦"拍"上来：scale 1.5→1 + 旋转回正 + 回弹。
   * 涂鸦不是画出来的，是随手拍在纸上的，所以用 pop 而不是 drawSVG。
   */
  function popIn(tl, shape, at, o) {
    const oo = Object.assign({ from: 1.5, rotate: -18, dur: .34 }, o || {});
    if (!shape || !shape.g) return tl;
    tl.fromTo(shape.g,
      { scale: oo.from, rotation: oo.rotate, opacity: 0, transformOrigin: '50% 50%' },
      { scale: 1, rotation: 0, opacity: 1, duration: oo.dur, ease: 'back.out(2.6)' }, at);
    return tl;
  }

  /** 纸面微动：整页极缓慢的呼吸（避免死帧，纯 t 函数） */
  function paperBreathe(tl, sel, D) {
    tl.fromTo(sel, { scale: 1.012, rotate: -0.15 },
      { scale: 1, rotate: 0.15, duration: D, ease: 'sine.inOut' }, 0);
    return tl;
  }

  // ---------- v2：纸纹 / 手写显现 / 橡皮擦 ----------

  /**
   * 真实纸纹：feTurbulence 生成的纸纤维噪声，铺成 320px 贴图平铺。
   *
   * 为什么不直接用 CSS 渐变：渐变是"规则的"，看久了像塑料。
   * 噪声才有纸浆的随机纤维感，跟 rough.js 的手抖线条是同一种"人手做的"气质。
   * 用 background-image + data URI（而不是 <filter> 挂在全屏元素上）——
   * 浏览器只栅格化一次，逐帧渲染时不会每帧重算滤镜。
   */
  function paperTexture(container, o) {
    const oo = Object.assign({ opacity: 0.5, freq: 0.85, octaves: 4, size: 320 }, o || {});
    const seed = nextSeed() % 100;
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${oo.size}' height='${oo.size}'>` +
      `<filter id='f'><feTurbulence type='fractalNoise' baseFrequency='${oo.freq}' ` +
      `numOctaves='${oo.octaves}' seed='${seed}'/>` +
      `<feColorMatrix type='saturate' values='0'/></filter>` +
      `<rect width='100%' height='100%' filter='url(%23f)' opacity='${oo.opacity}'/></svg>`;
    const el = document.createElement('div');
    el.className = 'paper-tex';
    el.style.cssText = `position:absolute;inset:0;pointer-events:none;` +
      `background-image:url("data:image/svg+xml,${encodeURIComponent(svg)}");` +
      `background-repeat:repeat;mix-blend-mode:multiply;opacity:.55`;
    container.appendChild(el);
    return el;
  }

  /**
   * 手写显现：文字像被笔尖"写"出来 —— 右侧出现毛边，笔尖跟着走。
   *
   * 做法：给元素加 clip-path，裁切口的 x 随进度推进，边缘的 10 个采样点
   * 各带一点固定偏移（确定性伪随机），形成手抖的毛边；再画一个笔尖符号
   * 骑在切口上，笔尖有轻微倾斜，视觉上就是"正在写"。
   *
   * 全部在 update(t) 里手算成 t 的纯函数 —— 不依赖 GSAP tween，
   * 保证 __seek 契约（任意时刻可跳）成立。
   *
   * @param el   要显现的 HTML 元素（必须是 .stage 的定位子元素）
   * @param st   stage
   * @param o    { at, dur, wobble, pen, penColor }
   * @returns { update(t), penShape }
   */
  function writeOn(el, st, o) {
    const oo = Object.assign({ at: 0, dur: 1.15, wobble: 5, pen: true, penColor: C.ink, tilt: -18 }, o || {});
    // 固定伪随机：同一页每次渲染毛边完全一致（确定性）
    const N = 10;
    const offs = [];
    for (let i = 0; i <= N; i++) {
      const r = Math.sin((i + 1) * 12.9898 + 78.233) * 43758.5453;
      offs.push(((r - Math.floor(r)) * 2 - 1) * oo.wobble);
    }

    // 笔尖：一小段斜线，像铅笔头
    let penShape = null;
    if (oo.pen) {
      const pn = st.rc.line(-7, 7, 7, -7, opts({
        fill: null, stroke: oo.penColor, strokeWidth: 3.2, roughness: 0.7, bowing: 0.5,
      }));
      const pg = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      pg.appendChild(pn);
      st.layers.mark.appendChild(pg);
      penShape = pg;
    }

    const update = (t) => {
      const p = Math.max(0, Math.min(1, (t - oo.at) / (oo.dur || 1)));
      const w = el.offsetWidth || 0, h = el.offsetHeight || 0;
      if (!w) return;
      const bx = w * p;
      // 毛边：把裁切口拆成 11 段，每段带固定偏移
      const pts = ['0px 0px'];
      for (let i = 0; i <= N; i++) {
        const y = (h * i) / N;
        // 写完以后毛边收窄（笔离开纸），写的时候最毛
        const amp = 1 - p * 0.35;
        pts.push(`${(bx + offs[i] * amp).toFixed(1)}px ${y.toFixed(1)}px`);
      }
      pts.push('0px ' + h.toFixed(1) + 'px');
      el.style.clipPath = 'polygon(' + pts.join(',') + ')';

      if (penShape) {
        const lx = (el.offsetLeft || 0) + bx;
        const ly = (el.offsetTop || 0) + h * 0.5;
        penShape.setAttribute('transform',
          `translate(${lx.toFixed(1)} ${ly.toFixed(1)}) rotate(${oo.tilt})`);
        // 笔尖在开始前/结束后淡出
        const vis = p > 0 && p < 1 ? 1 : (p >= 1 ? 0 : 0);
        penShape.setAttribute('opacity', String(vis));
      }
    };
    update(oo.at);
    return { update, penShape };
  }

  /**
   * 橡皮擦：擦掉一个元素（"划掉错误说法"的视觉表达）。
   *
   * 用 SVG mask 实现：mask 里先铺一张白色矩形（= 全部可见），
   * 再加一条黑色粗线作为"擦过的轨迹"，黑线随进度画出，被扫过的地方变透明。
   * 同时画一个橡皮块（浅灰方块）沿着同一条线推进。
   *
   * 黑线用 GSAP DrawSVG 画（mask 内部是普通 path，seek 有效），
   * 橡皮块的位置在 update(t) 里手算，保证与黑线同步。
   *
   * @param el  要被擦掉的元素
   * @param st  stage
   * @param o   { at, dur, dir, angle, color, block }
   */
  function eraseAway(el, st, o) {
    const oo = Object.assign({ at: 0, dur: 0.9, dir: 1, angle: -6, color: '#E8E1D3', block: 46 }, o || {});
    const maskId = 'er' + (nextSeed() % 100000);
    const W = st.w, H = st.h;

    // 轨迹：从元素左边缘扫到右边缘（dir=-1 则反向）
    const x1 = oo.dir > 0 ? (el.offsetLeft || 0) - 20 : (el.offsetLeft || 0) + (el.offsetWidth || 0) + 20;
    const x2 = oo.dir > 0 ? (el.offsetLeft || 0) + (el.offsetWidth || 0) + 20 : (el.offsetLeft || 0) - 20;
    const y = (el.offsetTop || 0) + (el.offsetHeight || 0) * 0.5;

    const mask = document.createElementNS('http://www.w3.org/2000/svg', 'mask');
    mask.setAttribute('id', maskId);
    mask.setAttribute('maskUnits', 'userSpaceOnUse');
    mask.setAttribute('x', -W); mask.setAttribute('y', -H);
    mask.setAttribute('width', W * 3); mask.setAttribute('height', H * 3);
    const white = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    white.setAttribute('x', -W); white.setAttribute('y', -H);
    white.setAttribute('width', W * 3); white.setAttribute('height', H * 3);
    white.setAttribute('fill', '#fff');
    mask.appendChild(white);
    const trail = st.rc.line(x1, y, x2, y, opts({
      fill: null, stroke: '#000', strokeWidth: (el.offsetHeight || 40) * 1.25, roughness: 1.1, bowing: 0.8,
    }));
    mask.appendChild(trail);
    st.svg.appendChild(mask);
    el.style.mask = `url(#${maskId})`;
    el.style.webkitMask = `url(#${maskId})`;

    // 橡皮块：浅色方块，边角不规则
    const blk = st.rc.rectangle(0, 0, oo.block, oo.block * 0.78, opts({
      fill: oo.color, fillStyle: 'solid', stroke: '#C9C0AE', strokeWidth: 1.8, roughness: 1.3,
    }));
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    bg.appendChild(blk);
    st.layers.mark.appendChild(bg);

    const update = (t) => {
      const p = Math.max(0, Math.min(1, (t - oo.at) / (oo.dur || 1)));
      const cx = x1 + (x2 - x1) * p;
      bg.setAttribute('transform', `translate(${cx.toFixed(1)} ${y.toFixed(1)}) rotate(${oo.angle})`);
      bg.setAttribute('opacity', String(p > 0 && p < 1 ? 1 : 0));
    };
    update(oo.at);
    return { update, mask, trail, block: bg };
  }

  window.__HD = {
    C, PEN, stage,
    box, circle, ellipse, line, poly, curve, arrow,
    highlight, underline, circleMark, strike, leader, sticky,
    gear, pipe, packet, gauge, tank,
    doodle, DOODLES,
    drawIn, stickIn, popIn, paperBreathe,
    paperTexture, writeOn, eraseAway,
    // 供模板自算抖动种子
    nextSeed,
  };
})();
