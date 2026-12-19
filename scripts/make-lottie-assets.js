/**
 * 生成教学向 Lottie 素材（templates/anim/assets/lottie/*.json + manifest.json）。
 *
 * 为什么用脚本生成而不是手写 JSON：
 *   1) Lottie 的 shape 结构层层嵌套，手写极易漏 ty/tr 字段导致静默不渲染；
 *   2) 统一 200x200 / 30fps / 同一套关键帧写法，改参数可批量重出；
 *   3) 颜色一律写"占位色"，真实颜色由 lib/anim-runtimes.js 的 recolor()
 *      按 anim_theme 重映射 —— 素材不绑死主题。
 *
 * 用法：node scripts/make-lottie-assets.js
 */

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'templates', 'anim', 'assets', 'lottie');
const FR = 30;
const W = 200;
const H = 200;

/* ---------------- 基础构件 ---------------- */

let indSeq = 1;

/**
 * 关键帧数组 → Lottie 动画属性。
 *
 * 必须带 i/o 贝塞尔控制点：lottie-web 对**缺少 i/o 的关键帧**（尤其 opacity）
 * 会插值出 NaN，导致整层被判为不可见（display:none，且 path 不计算）——
 * 表现为"素材完全不渲染"，极难排查。这里统一按 AE 导出格式生成：
 * 中间帧 { i, o, t, s }，末帧只留 { t, s }（终值）。
 */
const EASE_OUT = { i: { x: [0.22], y: [1] }, o: { x: [0.55], y: [0] } };

const kf = (frames, ease = EASE_OUT) => ({
  a: 1,
  k: frames.map(([t, s], i) =>
    i === frames.length - 1 ? { t, s } : { i: ease.i, o: ease.o, t, s }),
});

const kv = (v) => ({ a: 0, k: v });

/** 变换组（每个 group 必须带 tr 收尾） */
const tr = (opts = {}) => ({
  ty: 'tr',
  p: kv(opts.p || [0, 0]),
  a: kv(opts.a || [0, 0]),
  s: opts.s || kv([100, 100]),
  r: opts.r || kv(0),
  o: opts.o || kv(100),
});

const group = (items, opts = {}) => ({ ty: 'gr', it: [...items, tr(opts)] });

const fill = (rgb, opacity = 100) => ({ ty: 'fl', c: kv([...rgb, 1]), o: kv(opacity), r: 1 });
const stroke = (rgb, w, opacity = 100) => ({
  ty: 'st', c: kv([...rgb, 1]), o: kv(opacity), w: kv(w), lc: 2, lj: 2, ml: 4,
});
const ellipse = (x, y, w, h) => ({ ty: 'el', d: 1, p: kv([x, y]), s: kv([w, h]) });
const rect = (x, y, w, h, r = 0) => ({ ty: 'rc', d: 1, p: kv([x, y]), s: kv([w, h]), r: kv(r) });

/** 路径：verts 为 [[x,y],...]，i/o 用相对控制点（直线段填 [0,0]） */
const shapePath = (verts, closed = true) => ({
  ty: 'sh',
  ks: kv({
    i: verts.map(() => [0, 0]),
    o: verts.map(() => [0, 0]),
    v: verts,
    c: closed,
  }),
});

/** trim path：s/e 可传关键帧数组 */
const trim = (sFrames, eFrames = [[0, 100]], offset = 0) => ({
  ty: 'tm', s: kf(sFrames), e: kf(eFrames), o: kv(offset), m: 1,
});

/** 一个 shape layer */
const layer = ({ name, shapes, ks = {}, ip = 0, op }) => ({
  ddd: 0,
  ind: indSeq++,
  ty: 4,
  nm: name,
  sr: 1,
  ks: {
    o: ks.o || kv(100),
    r: ks.r || kv(0),
    p: ks.p || kv([W / 2, H / 2, 0]),
    a: ks.a || kv([0, 0, 0]),
    s: ks.s || kv([100, 100, 100]),
  },
  shapes,
  ip,
  op,
  st: 0,
  bm: 0,
});

const doc = (name, op, layers) => ({
  v: '5.7.4', fr: FR, ip: 0, op, w: W, h: H, nm: name, ddd: 0, assets: [], layers,
});

/** 弹入：scale 58→106→100 + opacity 0→100（过冲回弹） */
const popIn = (t0 = 0, dur = 12) => ({
  s: kf([
    [t0, [58, 58, 100]],
    [t0 + dur * 0.72, [106, 106, 100]],
    [t0 + dur, [100, 100, 100]],
  ]),
  o: kf([[t0, [0]], [t0 + Math.max(3, dur * 0.4), [100]]]),
});

/* ---------------- 素材定义 ---------------- */

const C = [0.5, 0.5, 0.5]; // 占位色，运行时被 recolor 覆盖

/** 灯泡：玻璃球 + 灯颈 + 灯座螺纹 + 环绕光线 */
function bulb() {
  const op = 60;
  const rays = [];
  // 光线起点在球体之外（球半径 39），留出呼吸间隙
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const r1 = 56, r2 = i % 2 === 0 ? 74 : 66;
    rays.push(shapePath([
      [Math.cos(a) * r1, Math.sin(a) * r1],
      [Math.cos(a) * r2, Math.sin(a) * r2],
    ], false));
  }

  return doc('icon-bulb', op, [
    layer({
      name: 'rays',
      shapes: [group([...rays, stroke(C, 6)])],
      ks: {
        ...popIn(6, 10),
        r: kf([[10, [0]], [op, [22]]]),
      },
      ip: 0, op,
    }),
    layer({
      name: 'glass',
      shapes: [group([ellipse(0, -12, 78, 82), fill(C)])],
      ks: { ...popIn(0, 14), p: kv([100, 100, 0]) },
      ip: 0, op,
    }),
    layer({
      name: 'neck',
      shapes: [group([rect(0, 0, 26, 12, 2), fill(C)])],
      ks: { ...popIn(4, 12), p: kv([100, 133, 0]) },
      ip: 0, op,
    }),
    layer({
      name: 'screw1',
      shapes: [group([rect(0, 0, 36, 8, 3), fill(C, 85)])],
      ks: { ...popIn(6, 12), p: kv([100, 146, 0]) },
      ip: 0, op,
    }),
    layer({
      name: 'screw2',
      shapes: [group([rect(0, 0, 30, 8, 3), fill(C, 65)])],
      ks: { ...popIn(8, 12), p: kv([100, 158, 0]) },
      ip: 0, op,
    }),
  ]);
}

/** 齿轮：8 齿 + 描边圆环 + 反向旋转的差速感 */
function gear() {
  const op = 60;
  // 每个齿独立成组并给静态旋转角，齿沿圆周均布；外层 layer 再整体旋转
  const teeth = [];
  for (let i = 0; i < 8; i++) {
    teeth.push(group([rect(0, -50, 24, 22, 3), fill(C)], { r: kv(i * 45) }));
  }
  return doc('icon-gear', op, [
    layer({
      name: 'teeth',
      shapes: teeth,
      ks: { ...popIn(0, 14), r: kf([[8, [0]], [op, [360]]]) },
      ip: 0, op,
    }),
    layer({
      name: 'ring',
      shapes: [group([ellipse(0, 0, 74, 74), stroke(C, 15)])],
      ks: { ...popIn(0, 14), r: kf([[8, [0]], [op, [-360]]]) },
      ip: 0, op,
    }),
  ]);
}

/** 上升箭头：柱 + 箭头，自下而上淡入 */
function arrowUp() {
  const op = 45;
  const arrow = shapePath([
    [0, -46], [30, -14], [12, -14], [12, 44], [-12, 44], [-12, -14], [-30, -14],
  ]);
  return doc('icon-arrow-up', op, [
    layer({
      name: 'arrow',
      shapes: [group([arrow, fill(C)])],
      ks: {
        ...popIn(0, 14),
        p: kf([
          [0, [100, 128, 0]],
          [16, [100, 96, 0]],
          [30, [100, 100, 0]],
        ]),
      },
      ip: 0, op,
    }),
    layer({
      name: 'baseline',
      shapes: [group([shapePath([[-52, 0], [52, 0]], false), stroke(C, 6, 60)])],
      ks: {
        o: kf([[12, [0]], [24, [100]]]),
        p: kv([100, 160, 0]),
      },
      ip: 0, op,
    }),
  ]);
}

/** 勾选：圆环弹入 + 勾线 trim 绘制 */
function check() {
  const op = 40;
  const tick = shapePath([[-26, 2], [-8, 20], [28, -20]], false);
  return doc('icon-check', op, [
    layer({
      name: 'ring',
      shapes: [group([ellipse(0, 0, 132, 132), stroke(C, 8)])],
      ks: { ...popIn(0, 12) },
      ip: 0, op,
    }),
    layer({
      name: 'tick',
      shapes: [
        group([
          trim([[10, 0], [28, 100]]),
          tick,
          stroke(C, 10),
        ]),
      ],
      ks: { o: kf([[8, [0]], [10, [100]]]) },
      ip: 0, op,
    }),
  ]);
}

/** 节点流动：三点两线 + 依次亮起 */
function flow() {
  const op = 60;
  const pts = [[46, 100], [100, 100], [154, 100]];
  const dots = pts.map(([x, y], i) => {
    const t0 = 4 + i * 8;
    return layer({
      name: `node${i}`,
      shapes: [group([ellipse(0, 0, 26, 26), fill(C)])],
      ks: {
        p: kv([x, y, 0]),
        s: kf([
          [t0, [0, 0, 100]],
          [t0 + 8, [118, 118, 100]],
          [t0 + 14, [100, 100, 100]],
        ]),
        o: kf([[t0, [0]], [t0 + 5, [100]]]),
      },
      ip: 0, op,
    });
  });

  const lines = [[0, 1], [1, 2]].map(([a, b], i) => {
    const t0 = 10 + i * 8;
    return layer({
      name: `link${i}`,
      shapes: [
        group([
          trim([[t0, 0], [t0 + 10, 100]]),
          shapePath([pts[a], pts[b]], false),
          stroke(C, 4, 70),
        ]),
      ],
      // 路径用的是画布绝对坐标，layer 必须归零，否则叠加默认 p=[100,100] 会跑出画面
      ks: { p: kv([0, 0, 0]) },
      ip: 0, op,
    });
  });

  // 沿线流动的光点（位置关键帧）
  const flowDot = layer({
    name: 'pulse',
    shapes: [group([ellipse(0, 0, 12, 12), fill(C)])],
    ks: {
      p: kf([
        [30, [46, 100, 0]],
        [44, [154, 100, 0]],
        [46, [154, 100, 0]],
      ]),
      o: kf([[28, [0]], [32, [100]], [44, [100]], [47, [0]]]),
    },
    ip: 0, op,
  });

  return doc('icon-flow', op, [...dots, ...lines, flowDot]);
}

/* ---------------- 输出 ---------------- */

const ASSETS = {
  'icon-bulb': {
    title: '灯泡', tags: ['洞察', '想法', '原理', '启发'], tint: 'mono',
    desc: '灯泡亮起 + 光线呼吸，适合"核心洞察/原理揭示"',
  },
  'icon-gear': {
    title: '齿轮', tags: ['机制', '运转', '配置', '系统'], tint: 'mono',
    desc: '齿轮持续旋转，适合"内部机制/工作流程"',
  },
  'icon-arrow-up': {
    title: '上升箭头', tags: ['增长', '提升', '优化', '趋势'], tint: 'mono',
    desc: '箭头自下而上，适合"提升/增长/优化效果"',
  },
  'icon-check': {
    title: '勾选', tags: ['完成', '正确', '要点', '结论'], tint: 'mono',
    desc: '圆环 + 勾线绘制，适合"结论/要点确认"',
  },
  'icon-flow': {
    title: '节点流动', tags: ['流程', '链路', '数据流', '架构'], tint: 'duotone',
    desc: '三点两线依次点亮 + 光点流动，适合"数据流/调用链"',
  },
};

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const builders = { 'icon-bulb': bulb, 'icon-gear': gear, 'icon-arrow-up': arrowUp, 'icon-check': check, 'icon-flow': flow };
  const manifest = { version: 1, canvas: [W, H], fps: FR, assets: [] };

  for (const [name, build] of Object.entries(builders)) {
    indSeq = 1;
    const json = build();
    fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(json));
    const meta = ASSETS[name];
    manifest.assets.push({
      name,
      file: `${name}.json`,
      title: meta.title,
      desc: meta.desc,
      tags: meta.tags,
      tint: meta.tint,
      w: W, h: H, fps: FR,
      frames: json.op,
      duration: +(json.op / FR).toFixed(2),
      license: 'CC0-1.0（本项目原创，可商用）',
    });
    console.log(`  + ${name}.json  ${json.op}f / ${(json.op / FR).toFixed(1)}s  ${meta.title}`);
  }

  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`  = manifest.json  ${manifest.assets.length} 个素材`);
}

main();
