/**
 * 像素主题的动态图案层（sprite decor）—— 由渲染器在 pixel 主题下注入。
 *
 * 风格基准：米色画布 + 深蓝像素元件（"小白debug"式）——
 *   - 四角金色取景框（L 形），页首滑入
 *   - 右上 HUD 深色胶囊：❤️❤️❤️ + 进度 ×n/n + 栏目名
 *   - 标题页左上「成就解锁」弹窗（金框奖杯，滑入停留滑出）
 *   - 带描边的大像素机器人（吉祥物），脚底椭圆影
 *   - 彩色像素纸屑（橙/青/粉）在画布上缓慢明灭
 *
 * 页面契约：定义 window.__installDecor()，在持久层之后调用；内部把
 * window.__seek 再包一层，每帧先走动画时间轴、再按 t 重绘整层。
 * 一切位置/帧/粒子都是 t 的纯函数（与逐帧渲染契约一致，可复现）。
 *
 * 图案与旁白联动：
 *   - bullets   金币在 cue 点亮的条目上弹出；小机器人在底部巡逻
 *   - steps     信号点沿箭头在节点间流动（讲到哪步，脉冲跑到哪步）
 *   - compare   左右两台大机器人各自在"自己被讲到"的 cue 窗口里弹跳
 *   - code      两枚齿轮反向转动（速度随 cue 换挡）
 *   - chart     当前柱顶闪烁星标
 *   - stat      大数字旁的心跳随 cue 收缩
 *   - cards     当前卡片上方蹦跳星星
 *   - outro     每个 cue 时刻放一发像素烟花；机器人挥手
 */

window.__installDecor = function () {
  const A = window.__ANIM__ || {};
  if (A.pageIndex === undefined) return;
  const stage = document.querySelector('.stage');
  if (!stage) return;

  const W = A.width || 1920, H = A.height || 1080;
  function makeCanvas(z, idx) {
    const cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:' + z;
    cv.width = W; cv.height = H;
    if (idx < 0) stage.appendChild(cv); else stage.insertBefore(cv, stage.children[idx] || null);
    return cv;
  }
  const back = makeCanvas('auto', 1);  // 纸屑层：垫在内容后
  const front = makeCanvas(3, -1);     // 精灵/HUD 层：盖在内容前
  const bctx = back.getContext('2d');
  const ctx = front.getContext('2d');

  // 参考图调色板
  const C = {
    cream: '#F5EFD7', canvas: '#F2EBD9', dark: '#2B2B3A', darker: '#1F1F2C',
    orange: '#F0973F', gold: '#E9B44C', teal: '#3AA6A6', red: '#E8504F',
    blue: '#4A90D9', pink: '#F2A2C0', brown: '#8A8171', shadow: 'rgba(43,43,58,.25)',
  };
  const S = Math.max(3, Math.round(H / 180));

  // Kenney CC0 游戏精灵（templates/anim/assets/kenney/）：异步加载，
  // 全部就绪后渲染器才开始出帧（window.__decorReady）
  const KENNEY_NAMES = ['alien0', 'alien1', 'coin', 'gem', 'heart', 'key', 'crate', 'flag', 'mushroom', 'sprout'];
  const imgs = {};
  window.__decorReady = Promise.all(KENNEY_NAMES.map(name => new Promise(res => {
    const im = new Image();
    im.onload = () => { imgs[name] = im; res(); };
    im.onerror = () => res();
    im.src = '/templates/anim/assets/kenney/' + name + '.png';
  })));
  /** Kenney 精灵：按目标高度绘制（关闭平滑保持像素感）；无图返回 false */
  function drawKenney(g, name, x, y, hPx) {
    const im = imgs[name];
    if (!im) return false;
    g.imageSmoothingEnabled = false;
    g.drawImage(im, Math.round(x), Math.round(y), Math.round(im.width * (hPx / im.height)), Math.round(hPx));
    return true;
  }
  /** 引导员：Kenney 外星人（2 帧行走）优先，ASCII 机器人兜底 */
  function drawGuide(g, frame, x, y, sc, ol, t) {
    const hPx = 11 * sc * 1.15;
    if (drawKenney(g, 'alien' + (Math.floor(t * 4) % 2), x, y, hPx)) {
      // 嘴型同步：A.words 词级 span 内张合（70ms 一帧的说话感）
      if (A.words && A.words.length) {
        const speaking = A.words.some(w => t >= w.s && t < w.e);
        if (speaking) {
          const open = Math.abs(Math.sin(t * 22)) > 0.4;
          g.fillStyle = open ? C.orange : C.dark;
          g.fillRect(Math.round(x + hPx * 0.38), Math.round(y + hPx * 0.42), Math.round(hPx * 0.24), Math.round(hPx * (open ? 0.10 : 0.04)));
        }
      }
      return;
    }
    sprite(g, ROBOT[frame], ROBOT_PAL, x, y, false, sc, ol);
  }

  function px(g, x, y, c, s) {
    g.fillStyle = c;
    g.fillRect(Math.round(x), Math.round(y), (s || 1) * S, (s || 1) * S);
  }

  /** ASCII 像素图：'.' 透明，其余字符查调色板；sc = 单格边长；ol = 描边色 */
  function sprite(g, art, pal, gx, gy, flip, sc, ol) {
    const cell = sc || S;
    const rows = art.length, cols = art[0].length;
    const draw = (pal2, ox, oy) => {
      for (let r = 0; r < rows; r++) {
        for (let q = 0; q < cols; q++) {
          const ch = art[r][flip ? cols - 1 - q : q];
          if (ch === '.' || ch === ' ') continue;
          const c = pal2[ch];
          if (c) px(g, gx + q * cell + ox, gy + r * cell + oy, c, cell / S);
        }
      }
    };
    if (ol) {
      const dark = {}; for (const k in pal) dark[k] = ol;
      for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        draw(dark, ox * cell * 0.22, oy * cell * 0.22);
      }
    }
    draw(pal, 0, 0);
  }

  // ── 精灵图 ────────────────────────────────────────────────────────────────
  const ROBOT = [
    [
      '...HHHHHH...',
      '...HAAAAH...',
      '...HADAAD...',
      '...HAAAAH...',
      '....HHHH....',
      '.HHAAAAAAHH.',
      '.HAAAAAAAAH.',
      '..HHHHHHHH..',
      '..HH....HH..',
      '..HH....HH..',
      '.HHH....HHH.',
    ],
    [
      '...HHHHHH...',
      '...HAAAAH...',
      '...HADAAD...',
      '...HAAAAH...',
      '....HHHH....',
      '.HHAAAAAAHH.',
      '.HAAAAAAAAH.',
      '..HHHHHHHH..',
      '..HH....HH..',
      '.HH......HH.',
      'HH........HH',
    ],
  ];
  const ROBOT_PAL = { H: C.cream, A: C.orange, D: C.dark };
  const ROBOT_RED = { H: C.cream, A: C.red, D: C.dark };

  const COIN = [
    ['.YYYY.', 'YYyYYY', 'YYoYYY', 'YYoYYY', 'YYyYYY', '.YYYY.'],
    ['.YYY..', 'YyoYY.', 'YyoYY.', 'YyoYY.', 'YyoYY.', '.YYY..'],
    ['..YY..', '..Yy..', '..Yy..', '..Yy..', '..Yy..', '..YY..'],
    ['.YYY..', '.YoYY.', '.YoYY.', '.YoYY.', '.YoYY.', '.YYY..'],
  ];
  const COIN_PAL = { Y: C.gold, y: C.orange, o: C.cream };

  const HEART = [
    '.RR.RR.',
    'RRRRRRR',
    'RWRRRRR',
    '.RRRRR.',
    '..RRR..',
    '...R...',
  ];
  const HEART_PAL = { R: C.red, W: C.cream };

  const TROPHY = [
    '.GGGG.',
    'GyGGyG',
    '.GGGG.',
    '..GG..',
    '..GG..',
    '.GGGG.',
  ];
  const TROPHY_PAL = { G: C.gold, y: C.brown };

  // 内容像素道具（AI 分镜 props 声明，画在 HUD 下方一排）
  const PROPS_ART = {
    doc: ['WWWWW', 'WgggW', 'WggWW', 'WgggW', 'WWWWW'],
    battery: ['DDDD', 'DGGG', 'DGGG', 'DGGG', 'DDDD'],
  };
  const PROPS_PAL = { W: C.cream, g: C.brown, D: C.dark, G: '#7BB661' };
  // Kenney CC0 精灵优先（templates/anim/assets/kenney/），ASCII 兜底
  function drawProp(g, name, x, y, sc) {
    const kenney = { coin: 3.4 * S, heart: 3.2 * S, gem: 3.4 * S, key: 3.6 * S, crate: 3.4 * S, mushroom: 3.4 * S, sprout: 3.2 * S }[name];
    if (kenney && drawKenney(g, name, x, y, kenney)) return;
    const art = PROPS_ART[name];
    if (name === 'doc' && art) return sprite(g, art, PROPS_PAL, x, y, false, sc);
    if (name === 'battery' && art) return sprite(g, art, PROPS_PAL, x, y, false, sc);
    if (name === 'coin') return sprite(g, COIN[0], COIN_PAL, x, y, false, sc);
    if (name === 'heart') return sprite(g, HEART, HEART_PAL, x, y, false, sc);
    if (name === 'star') { px(g, x + 1.2 * sc, y, C.gold, 2.6 / S); px(g, x + 1.2 * sc, y - 1.4 * sc, C.gold, 1.4 / S); px(g, x + 1.2 * sc, y + 1.4 * sc, C.gold, 1.4 / S); return; }
    if (name === 'brick') {
      px(g, x, y, C.orange, 4.6 / S);
      g.fillStyle = C.dark;
      g.font = Math.round(2.6 * sc) + "px 'Ark Pixel 12px Prop zh-Hans','MiSans',sans-serif";
      g.fillText('?', x + 1.5 * sc, y + 3.4 * sc);
      return;
    }
  }

  function star(g, x, y, c) {
    px(g, x - S, y, c); px(g, x + S, y, c); px(g, x, y - S, c); px(g, x, y + S, c); px(g, x, y, C.cream);
  }
  function gear(g, cx, cy, r, ang, c) {
    const teeth = 6;
    for (let i = 0; i < teeth; i++) {
      const a = ang + (i / teeth) * Math.PI * 2;
      px(g, cx + Math.cos(a) * r - S / 2, cy + Math.sin(a) * r - S / 2, c, 2);
    }
    for (let i = -r; i <= r; i += S) for (let j = -r; j <= r; j += S) {
      if (Math.abs(i) + Math.abs(j) <= r) px(g, cx + i, cy + j, c);
    }
    px(g, cx - S, cy - S, C.cream, 2);
  }
  function firework(g, cx, cy, t0, t, color) {
    const age = t - t0;
    if (age < 0 || age > 1.4) return;
    const n = 14, v = H * 0.16;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + t0;
      const d = v * age;
      const grav = 60 * age * age;
      const x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d + grav;
      const fade = 1 - age / 1.4;
      if (fade > 0.15) px(g, x, y, i % 3 === 0 ? C.cream : color, Math.max(1, Math.round(fade * 2)));
    }
  }
  function shadow(g, cx, cy, w) { // 脚底椭圆影（三段矩形拼）
    px(g, cx - w / 2, cy, C.shadow, w / S);
    px(g, cx - w / 3, cy + S * 0.4, C.shadow, w / (S * 1.6));
  }

  // ── 布局测量（相对 .stage，尺度无关）────────────────────────────────────
  function rel(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect(), s = stage.getBoundingClientRect();
    if (!s.width) return null;
    return { x: (r.left - s.left) / s.width * W, y: (r.top - s.top) / s.height * H, w: r.width / s.width * W, h: r.height / s.height * H };
  }
  const layout = {};
  ['.plot', '.list', '.flow', '.duel', '.grid', '.ringbox'].forEach(sel => {
    layout[sel] = rel(document.querySelector(sel));
  });

  // 讲解引导员：返回 {x, i} —— 站到当前 cue 对应内容的下方（cue 间平滑滑移）
  function follower(centers, t, cts) {
    if (!centers.length) return { x: W / 2, i: 0 };
    const times = cts.slice(0, centers.length).map(c => c.start);
    if (!times.length || t < times[0]) return { x: centers[0], i: 0 };
    let i = 0;
    for (let k = 0; k < times.length; k++) if (t >= times[k]) i = k;   // 正在讲的条目
    const prev = centers[Math.max(0, i - 1)];
    const p = Math.min(1, (t - times[i]) / 0.45);                      // 切换后 0.45s 滑到位
    const ease = p * p * (3 - 2 * p);
    const x = i === 0 ? centers[0] : prev + (centers[i] - prev) * ease;
    return { x, i };
  }
  /** 头顶跳动指示三角（指向正上方内容） */
  function pointer(g, x, y, t) {
    const b = Math.abs(Math.sin(t * 5)) * 0.8 * S;
    const yy = y - b;
    px(g, x, yy - 2 * S, C.orange);
    px(g, x - S, yy - S, C.orange); px(g, x, yy - S, C.orange); px(g, x + S, yy - S, C.orange);
    px(g, x - 2 * S, yy, C.orange, 5 / S); px(g, x, yy + S, C.orange);
  }
  const kind = A.template || '';
  const cues = A.cues || [];
  const data = A.data || {};
  const D = A.duration || 6;

  // ── 每帧重绘（纯 t 函数）────────────────────────────────────────────────
  function draw(t) {
    ctx.clearRect(0, 0, W, H);
    bctx.clearRect(0, 0, W, H);

    // 纸屑：橙/青/粉小像素块缓慢明灭
    const confetti = [
      [0.08, 0.18, C.orange], [0.2, 0.32, C.teal], [0.3, 0.12, C.pink],
      [0.45, 0.24, C.teal], [0.62, 0.14, C.orange], [0.75, 0.3, C.pink],
      [0.88, 0.2, C.teal], [0.93, 0.4, C.orange], [0.12, 0.55, C.pink], [0.9, 0.62, C.pink],
    ];
    confetti.forEach(([fx, fy, c], i) => {
      const tw = (Math.sin(t * (0.9 + i * 0.23) + i * 2.1) + 1) / 2;
      bctx.globalAlpha = 0.25 + tw * 0.5;
      px(bctx, fx * W, fy * H, c, 0.6);
      bctx.globalAlpha = 1;
    });

    // 四角取景框（页首从外滑入）
    const k = Math.min(1, t / 0.5), ease = 1 - Math.pow(1 - k, 3);
    const inset = 2.4 * S + (1 - ease) * 6 * S, len = 3.4 * S, th = 0.8 * S;
    ctx.fillStyle = C.gold;
    // 左上 / 右上 / 左下 / 右下
    ctx.fillRect(inset, inset, len, th); ctx.fillRect(inset, inset, th, len);
    ctx.fillRect(W - inset - len, inset, len, th); ctx.fillRect(W - inset - th, inset, th, len);
    ctx.fillRect(inset, H - inset - th, len, th); ctx.fillRect(inset, H - inset - len, th, len);
    ctx.fillRect(W - inset - len, H - inset - th, len, th); ctx.fillRect(W - inset - th, H - inset - len, th, len);

    // ── 右上 HUD 胶囊：❤️❤️❤️ ❙ ×n/n 栏目名 ──
    const title = String(A.videoTitle || '');
    ctx.font = Math.round(3 * S) + "px 'Ark Pixel 12px Prop zh-Hans','MiSans',sans-serif";
    const label = '×' + ((A.pageIndex || 0) + 1) + '/' + (A.pageCount || 1) + ' ' + title;
    const tw2 = ctx.measureText(label).width;
    const pillW = 3 * 5.6 * S + tw2 + 9 * S, pillH = 6.6 * S;
    const px1 = W - pillW - 3.4 * S, py1 = 3.2 * S;
    ctx.fillStyle = C.dark;
    ctx.fillRect(px1 + S * 0.4, py1, pillW - S * 0.8, pillH);
    ctx.fillRect(px1, py1 + S * 0.4, pillW, pillH - S * 0.8); // 像素圆角
    for (let i = 0; i < 3; i++) {
      const beat = i === 2 && Math.sin(t * 5) > 0 ? 1.15 : 1;
      const h = 3.6 * S * beat;
      const x = px1 + (2 + i * 5.6) * S;
      const y = py1 + (pillH - h) / 2;
      if (!drawKenney(ctx, 'heart', x, y, h)) sprite(ctx, HEART, HEART_PAL, x, y, false, h / 6);
    }
    ctx.fillStyle = C.orange;
    ctx.fillRect(px1 + (2 + 3 * 5.6) * S, py1 + 1.4 * S, 0.5 * S, pillH - 2.8 * S);
    ctx.fillStyle = C.cream;
    ctx.textAlign = 'left';
    ctx.fillText(label, px1 + (2 + 3 * 5.6 + 1.6) * S, py1 + pillH / 2 + 1.05 * S);

    // 内容像素道具（分镜 props）：HUD 下方一排
    const props = (data.props || []).slice(0, 3);
    props.forEach((p, i) => {
      drawProp(ctx, p, W - 4.6 * S - (props.length - i) * 5.4 * S, 12.2 * S, 1.0 * S);
    });

    if (kind === 'title') {
      // 吉祥物安静地站在右下（只眨眼），不抢内容
      const sc = 1.7 * S, gx = W * 0.8, gy = H * 0.72;
      shadow(ctx, gx + 6 * sc, gy + 11.4 * sc, 13 * S);
      drawGuide(ctx, 0, gx, gy, sc, C.darker, t);
      const blink = Math.sin(t * 2.2) > 0.86;
      if (blink) px(ctx, gx + 5.4 * sc, gy + 2.2 * sc, C.orange, 0.8);
      // 成就弹窗：滑入停留滑出
      if (t > 0.9 && t < 3.1) {
        const tt = t - 0.9;
        const slide = tt < 0.35 ? (1 - Math.pow(1 - tt / 0.35, 3)) : (tt > 1.9 ? 1 - (tt - 1.9) / 0.3 : 1);
        const bw = 34 * S, bh = 11 * S;
        const bx = W * 0.06 - (1 - slide) * bw * 1.2, by = H * 0.1;
        ctx.fillStyle = C.dark;
        ctx.fillRect(bx + S * 0.4, by, bw - S * 0.8, bh);
        ctx.fillRect(bx, by + S * 0.4, bw, bh - S * 0.8);
        ctx.strokeStyle = C.gold; ctx.lineWidth = 0.5 * S;
        ctx.strokeRect(bx + 0.9 * S, by + 0.9 * S, bw - 1.8 * S, bh - 1.8 * S);
        sprite(ctx, TROPHY, TROPHY_PAL, bx + 2.4 * S, by + 2.4 * S, false, 1.1 * S);
        ctx.fillStyle = C.gold;
        ctx.font = Math.round(3.4 * S) + "px 'Ark Pixel 12px Prop zh-Hans','MiSans',sans-serif";
        ctx.fillText('成就解锁！', bx + 10.5 * S, by + 4.6 * S);
        ctx.fillStyle = C.cream;
        ctx.font = Math.round(2.8 * S) + "px 'Ark Pixel 12px Prop zh-Hans','MiSans',sans-serif";
        ctx.fillText('PIXEL MODE', bx + 10.5 * S, by + 8.6 * S);
      }
    }

    if (kind === 'bullets') {
      // 引导员滑到当前讲解的条目下方，头顶 ▲ 指示
      const L = layout['.list'];
      const sc = 1.15 * S, botY = (L ? L.y + L.h + 3.2 * S : H * 0.78) - 11 * sc;
      const items = (data.items || []).length || Math.max(1, cues.length);
      const centers = items > 0 && L
        ? Array.from({ length: items }, (_, i) => L.x + (i + 0.5) * (L.w / items))
        : [W / 2];
      const f = follower(centers, t, cues);
      const frame = Math.floor(t * 5) % 2;
      shadow(ctx, f.x + 6 * sc, botY + 11.4 * sc, 11 * S);
      drawGuide(ctx, frame, f.x, botY + (frame ? -S : 0), sc, C.darker, t);
      pointer(ctx, f.x + 6 * sc, botY - 1.2 * S, t);
      // cue 点亮的条目上弹金币
      for (let i = 0; i < Math.min(cues.length, items); i++) {
        if (t > cues[i].start + 0.15) {
          const cy = L ? L.y + (i + 0.5) * (L.h / Math.max(1, items)) : H * 0.5;
          const f = COIN[Math.floor(t * 6) % 4];
          sprite(ctx, f, COIN_PAL, W * 0.955, cy - 3 * S + Math.sin(t * 6 + i) * S, false);
        }
      }
    }

    if (kind === 'steps') {
      // 信号点沿节点连线流动
      const F = layout['.flow'];
      const steps = (data.steps || []).length || 3;
      if (F) {
        const lineY = F.y + F.h * 0.42;
        const active = Math.min(steps - 1, cues.findIndex(c => t >= c.start && t < c.end));
        const seg = active >= 0 ? active : Math.floor((t * 0.8) % steps);
        const x0 = F.x + (seg + 0.12) * (F.w / steps), x1 = F.x + (seg + 0.88) * (F.w / steps);
        const p = (Math.sin(t * 2.4) + 1) / 2;
        const dx = x0 + (x1 - x0) * p;
        for (let k = 0; k < 5; k++) {
          px(ctx, dx - k * 2.2 * S * (1 - p * 0.2), lineY, k === 0 ? C.cream : C.orange, 1);
        }
      }
      // 当前步骤下方跳动的 ▲ 指示（页面空间有限，不放机器人）
      const steps2 = (data.steps || []).length || 3;
      const act = Math.min(steps2 - 1, cues.findIndex(c => t >= c.start && t < c.end));
      if (F && act >= 0) {
        pointer(ctx, F.x + (act + 0.5) * (F.w / steps2) + S * 2, F.y + F.h + 1.4 * S, t);
      }
    }

    if (kind === 'compare') {
      // 双大机器人：哪一侧被讲到，哪一侧弹跳
      const leftN = ((data.left || {}).points || []).length || 1;
      const li = cues.slice(0, leftN).findIndex(c => t >= c.start && t < c.end);
      const ri = cues.slice(leftN).findIndex(c => t >= c.start && t < c.end);
      const sc = 1.2 * S, botY = H * 0.855 - 11 * sc;
      const jumpL = li >= 0 ? Math.abs(Math.sin(t * 7)) * 5 * S : 0;
      const jumpR = ri >= 0 ? Math.abs(Math.sin(t * 7 + 1)) * 5 * S : 0;
      const wf = Math.floor(t * 6) % 2;
      shadow(ctx, W * 0.2 + 6 * sc, botY + 11.4 * sc, 13 * S);
      shadow(ctx, W * 0.8 - 6 * sc, botY + 11.4 * sc, 13 * S);
      drawGuide(ctx, wf, W * 0.2, botY - jumpL, sc, C.darker, t);
      drawGuide(ctx, wf, W * 0.8, botY - jumpR, sc, C.darker, t);
    }

    // code 页：行高亮已由模板完成，不再叠加装饰（避免遮挡代码）

    if (kind === 'chart') {
      const P = layout['.plot'];
      const n = (data.series || []).length || cues.length || 1;
      const act = cues.findIndex(c => t >= c.start && t < c.end);
      if (P && act >= 0) {
        const cx = P.x + (act + 0.5) * (P.w / n);
        const cy = P.y + P.h * 0.18 + Math.sin(t * 6) * 0.4 * S;
        star(ctx, cx, cy, C.orange);
      }
    }

    if (kind === 'stat') {
      const R = layout['.ringbox'];
      const lastEnd = cues.length ? cues[cues.length - 1].end : D * 0.5;
      const beat = t > lastEnd && t < lastEnd + 1.2 ? Math.abs(Math.sin(t * 14)) : Math.abs(Math.sin(t * 4));
      const sc = 0.8 + beat * 0.5;
      if (R) sprite(ctx, HEART, HEART_PAL, R.x + R.w * 0.86, R.y + R.h * 0.1 + (1 - sc) * 3 * S, false);
    }

    if (kind === 'cards') {
      const G = layout['.grid'];
      const n = (data.cards || []).length || cues.length || 1;
      const act = cues.findIndex(c => t >= c.start && t < c.end);
      if (G && act >= 0) {
        const colI = act % 2, row = Math.floor(act / 2);
        const cx = G.x + (colI + 0.5) * (G.w / 2);
        const cy = G.y + row * (G.h / Math.max(1, Math.ceil(n / 2)));
        star(ctx, cx, cy - Math.abs(Math.sin(t * 5)) * 3 * S, C.orange);
      }
    }

    if (kind === 'outro') {
      for (let i = 0; i < cues.length; i++) {
        firework(ctx, W * (0.22 + 0.28 * (i % 2)), H * (0.2 + 0.08 * (i % 3)), cues[i].start, t, i % 2 ? C.pink : C.teal);
      }
      if (cues.length && t > cues[cues.length - 1].end) {
        const sc = 1.3 * S, gx = W * 0.86, gy = H * 0.68;
        shadow(ctx, gx + 6 * sc, gy + 11.4 * sc, 12 * S);
        drawGuide(ctx, Math.floor(t * 3) % 2, gx, gy, sc, C.darker, t);
      }
    }
  }

  // 挂到 __seek 链尾（进度条/HUD 之后）：每帧重画图案层
  const rawSeek = window.__seek;
  window.__seek = function (t) {
    rawSeek(t);
    draw(t);
  };
};
