/**
 * 动画模板主题注册表 —— "换风格"的开关。
 *
 * 每套主题是一组 CSS 变量（注入页面 :root），模板里所有颜色都从变量取值，
 * 换主题 = 换一组变量，9 套模板整体换皮。取值语义：
 *   bg      页面底色            bgA/bgB  背景径向光晕的两层颜色
 *   grid    背景网格线颜色      fg       主文字
 *   muted   次级文字            card     卡片/面板底
 *   card2   抬升表面（VS徽章/代码窗） border 卡片描边
 *   a1/a2   主题强调色（渐变、进度条、点亮） onaccent 强调色上的文字
 *
 * 用法：demo.yaml 里 `anim_theme: daylight`，或 `s2v anim "<topic>" --theme mono`。
 */

const STYLES = {
  midnight: {
    name: '深空',
    vars: {
      '--s2v-bg': '#0A0F1E',
      '--s2v-bgA': 'rgba(99,102,241,.18)',
      '--s2v-bgB': 'rgba(34,211,238,.13)',
      '--s2v-grid': 'rgba(148,163,184,.07)',
      '--s2v-fg': '#F2F6FF',
      '--s2v-muted': '#8FA3C2',
      '--s2v-card': 'rgba(148,163,184,.07)',
      '--s2v-card2': '#101830',
      '--s2v-border': 'rgba(148,163,184,.14)',
      '--a1': '#22D3EE',
      '--a2': '#A78BFA',
      '--s2v-onaccent': '#0A0F1E',
    },
    subtitle: null,   // 深底白字，用默认
  },

  mono: {
    name: '黑白极简',
    vars: {
      '--s2v-bg': '#0B0B0C',
      '--s2v-bgA': 'rgba(255,255,255,.05)',
      '--s2v-bgB': 'rgba(255,255,255,.03)',
      '--s2v-grid': 'rgba(255,255,255,.05)',
      '--s2v-fg': '#FAFAFA',
      '--s2v-muted': '#9CA3AF',
      '--s2v-card': 'rgba(255,255,255,.06)',
      '--s2v-card2': '#17181A',
      '--s2v-border': 'rgba(255,255,255,.14)',
      '--a1': '#FFFFFF',
      '--a2': '#A1A1AA',
      '--s2v-onaccent': '#0B0B0C',
    },
    subtitle: null,
  },

  daylight: {
    name: '浅色纸感',
    vars: {
      '--s2v-bg': '#F5F7FB',
      '--s2v-bgA': 'rgba(99,102,241,.10)',
      '--s2v-bgB': 'rgba(14,165,233,.10)',
      '--s2v-grid': 'rgba(22,35,59,.07)',
      '--s2v-fg': '#16233B',
      '--s2v-muted': '#5B6B87',
      '--s2v-card': 'rgba(22,35,59,.05)',
      '--s2v-card2': '#FFFFFF',
      '--s2v-border': 'rgba(22,35,59,.12)',
      '--a1': '#0EA5E9',
      '--a2': '#8B5CF6',
      '--s2v-onaccent': '#FFFFFF',
    },
    // 浅底需要深字白边，否则字幕看不清
    subtitle: { color: '#16233B', outline_color: '#FFFFFF', outline: 3 },
  },

  sunset: {
    name: '晚霞',
    vars: {
      '--s2v-bg': '#170F1E',
      '--s2v-bgA': 'rgba(251,113,133,.16)',
      '--s2v-bgB': 'rgba(251,191,36,.10)',
      '--s2v-grid': 'rgba(251,113,133,.08)',
      '--s2v-fg': '#FFF7ED',
      '--s2v-muted': '#C9A7B9',
      '--s2v-card': 'rgba(251,113,133,.07)',
      '--s2v-card2': '#2A1830',
      '--s2v-border': 'rgba(251,113,133,.16)',
      '--a1': '#FB7185',
      '--a2': '#FBBF24',
      '--s2v-onaccent': '#1A1023',
    },
    subtitle: null,
  },

  national: {
    name: '国庆纸影',
    vars: {
      '--s2v-bg': '#24100F',
      '--s2v-bgA': 'rgba(230,73,61,.18)',
      '--s2v-bgB': 'rgba(246,196,83,.12)',
      '--s2v-grid': 'rgba(246,196,83,.06)',
      '--s2v-fg': '#FFF4DA',
      '--s2v-muted': '#D6BCA0',
      '--s2v-card': 'rgba(246,196,83,.08)',
      '--s2v-card2': '#3A1715',
      '--s2v-border': 'rgba(246,196,83,.20)',
      '--a1': '#F6C453',
      '--a2': '#E6493D',
      '--s2v-onaccent': '#32110F',
    },
    subtitle: null,
  },

  aurora: {
    name: '极光',
    vars: {
      '--s2v-bg': '#071418',
      '--s2v-bgA': 'rgba(16,185,129,.14)',
      '--s2v-bgB': 'rgba(45,212,191,.12)',
      '--s2v-grid': 'rgba(148,163,184,.07)',
      '--s2v-fg': '#ECFDF5',
      '--s2v-muted': '#8FB8AC',
      '--s2v-card': 'rgba(148,163,184,.07)',
      '--s2v-card2': '#0D2226',
      '--s2v-border': 'rgba(148,163,184,.16)',
      '--a1': '#34D399',
      '--a2': '#2DD4BF',
      '--s2v-onaccent': '#071418',
    },
    subtitle: null,
  },

  pixel: {
    name: '像素游戏',
    vars: {
      '--s2v-bg': '#F2EBD9',
      '--s2v-bgA': 'rgba(240,151,63,.10)',
      '--s2v-bgB': 'rgba(58,166,166,.10)',
      '--s2v-grid': 'rgba(120,105,70,.16)',
      '--s2v-fg': '#F5EFD7',
      '--s2v-muted': '#B9B29F',
      '--s2v-card': '#2B2B3A',
      '--s2v-card2': '#1F1F2C',
      '--s2v-border': '#1F1F2C',
      '--a1': '#F0973F',
      '--a2': '#3AA6A6',
      '--s2v-onaccent': '#F5EFD7',
    },
    // 像素专属规则：直角、粗边硬投影、平色化、扫描线、分段进度条、像素字体
    extraCSS: `
*{border-radius:0 !important;
  font-family:'Ark Pixel 12px Prop zh-Hans','MiSans','Microsoft YaHei',sans-serif !important;
  font-weight:400 !important}
.grid{background-size:2.6vmin 2.6vmin !important;
  background-image:linear-gradient(var(--s2v-grid) 2px,transparent 2px),
                   linear-gradient(90deg,var(--s2v-grid) 2px,transparent 2px) !important}
.s2v-amb{display:none !important}
.item,.card,.panel,.win,.pt{background:#2B2B3A !important;border:none !important;
  box-shadow:inset 0 0 0 max(2px,.3vmin) #1F1F2C,1vmin 1vmin 0 rgba(43,43,58,.25) !important}
.item.on,.card.on,.node.on .card{box-shadow:inset 0 0 0 max(2px,.3vmin) #E9B44C,1vmin 1vmin 0 rgba(43,43,58,.25) !important}
.item.on::after{content:'▼';position:absolute;right:1.8vmin;bottom:.2vmin;color:#E9B44C;font-size:2.4vmin}
.side.l .pt{box-shadow:inset 0 0 0 max(2px,.3vmin) #E9B44C,1vmin 1vmin 0 rgba(43,43,58,.25) !important}
.side.r .pt{box-shadow:inset 0 0 0 max(2px,.3vmin) #F0973F,1vmin 1vmin 0 rgba(43,43,58,.25) !important}
.title{background:#2B2B3A !important;color:var(--s2v-fg) !important;display:inline-block !important;
  position:relative !important;padding:1.6vmin 3.2vmin !important;
  box-shadow:inset 0 0 0 max(2px,.3vmin) #1F1F2C,1vmin 1vmin 0 rgba(43,43,58,.28) !important}
.title::before,.title::after{content:'';position:absolute;top:18%;bottom:18%;width:1.1vmin;background:#F0973F}
.title::before{left:-1.9vmin}.title::after{right:-1.9vmin}
.title .hl{background:none !important;-webkit-text-fill-color:#E9B44C !important;color:#E9B44C !important}
.kicker{background:#2B2B3A !important;color:var(--s2v-fg) !important;padding:.8vmin 1.8vmin !important;
  box-shadow:.45vmin .45vmin 0 rgba(43,43,58,.25) !important}
.ringbox .center{background:#2B2B3A !important;box-shadow:inset 0 0 0 max(2px,.3vmin) #1F1F2C !important}
.subtitle,.caption{color:#7A7057 !important}

.item.on::after{content:'▼';position:absolute;right:1.8vmin;bottom:.2vmin;color:var(--a1);font-size:2.6vmin}

.num,.ic,.circle,.tag,.cta,.rule,.kicker .bar,.item::before,.ul,.bar{background:var(--a1) !important;box-shadow:none !important}
.card::after{display:none !important}
.side.r .tag{background:#3AA6A6 !important}
.title .hl,.big,.val{background:none !important;-webkit-text-fill-color:var(--a1) !important;color:var(--a1) !important}
.s2v-pbar{height:1vmin !important}
.s2v-pbar-fill{background:repeating-linear-gradient(90deg,var(--a1) 0 1.4vmin,rgba(0,0,0,.4) 1.4vmin 1.8vmin) !important;
  box-shadow:none !important}
`,
    scanlines: false,
    subtitle: { font: 'Ark Pixel 12px Prop zh-Hans', color: '#F5EFD7', outline_color: '#2B2B3A', outline: 2, background: 'box', bold: false },
    transition: 'pixelize',            // 马赛克溶解转场，配合像素观感
    decorScript: 'templates/anim/pixel-decor.js',  // 动态图案层（精灵与旁白联动）
  },
};

const DEFAULT_THEME = 'midnight';

function resolveTheme(name) {
  const key = STYLES[name] ? name : DEFAULT_THEME;
  return { key, ...STYLES[key] };
}

function cssVarsBlock(vars) {
  return ':root{' + Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';') + '}';
}

module.exports = { STYLES, DEFAULT_THEME, resolveTheme, cssVarsBlock };
