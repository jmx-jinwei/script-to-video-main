/**
 * AI 动画教学视频生成器 — "给一个话题，产出一条动画讲解短视频"。
 *
 *   s2v anim "三分钟搞懂 RAG"
 *
 * 流程：话题 → LLM(编导) 输出 JSON 分镜（每页：模板 + 场景数据 + 旁白）
 *   → 落地为标准 s2v 项目（narration.txt + anim/scenes.json + demo.yaml）
 *   → 直接进入 build() 全管线（TTS → 逐帧渲染动画 → xfade 合成 → MP4）。
 *
 * 分镜约束（写进 system prompt，解析后再兜底校验）：
 *   - 每页 narration 一段，bullets/steps/cards/compare 页的旁白句数与条目数
 *     一致 —— TTS 的句级 SRT 会作为动画 cue，逐句点亮对应条目
 *   - 模板名必须在 TEMPLATES 白名单内；数据字段按各模板 schema 兜底修补
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const { callOpenAICompatible, PROVIDERS } = require('./narrate-ai');

/** 模板注册表：模板文件名 + 给 LLM 的 schema 说明 + 数据兜底 */
const TEMPLATES = {
  title: {
    file: 'title.html',
    brief: '开场标题卡。第一页用它。data: {kicker:小标签, title:大标题(可用*星号包住*做渐变高亮), subtitle:副标题, index:角标如"01"}',
    narration: '1-2 句开场钩子',
    fix(d) {
      d.title = String(d.title || '未命名主题');
      d.kicker = String(d.kicker || '知识动画');
      d.subtitle = String(d.subtitle || '');
      d.index = String(d.index || '01');
      return d;
    },
  },
  bullets: {
    file: 'bullets.html',
    brief: '要点列表页。旁白一句对应一条要点（句数=条目数）。data: {kicker?, title, items: 字符串数组 2-5 条，每条≤14字}',
    narration: '句数必须等于 items 数量，一句一条，顺序一致',
    fix(d) {
      d.items = (Array.isArray(d.items) ? d.items : []).slice(0, 5).map(x => String(x)).filter(Boolean);
      if (d.items.length < 2) d.items = ['核心要点一', '核心要点二'].slice(0, Math.max(2, d.items.length));
      d.title = String(d.title || '');
      return d;
    },
  },
  chart: {
    file: 'chart.html',
    brief: '柱状对比页。data: {kicker?, title, unit?:单位文字, series: [{label, value(number), digits?}] 2-6 项}',
    narration: '句数尽量等于 series 数量（每句讲一根柱），或 1-2 句总述',
    fix(d) {
      d.series = (Array.isArray(d.series) ? d.series : []).slice(0, 6).map(s => ({
        label: String(s.label || ''),
        value: Number(s.value) || 0,
        digits: s.digits != null ? Number(s.digits) : undefined,
      })).filter(s => s.label);
      if (!d.series.length) d.series = [{ label: '示例', value: 100 }];
      d.title = String(d.title || '');
      if (d.unit) d.unit = String(d.unit);
      return d;
    },
  },
  steps: {
    file: 'steps.html',
    brief: '流程步骤页（横向节点+箭头）。旁白一句对应一步。data: {kicker?, title, steps: [{title, desc?}] 2-4 步}',
    narration: '句数必须等于 steps 数量，一句一步',
    fix(d) {
      d.steps = (Array.isArray(d.steps) ? d.steps : []).slice(0, 4).map(s => ({
        title: String(s.title || ''),
        desc: s.desc ? String(s.desc) : undefined,
      })).filter(s => s.title);
      if (!d.steps.length) d.steps = [{ title: '第一步' }];
      d.title = String(d.title || '');
      return d;
    },
  },
  compare: {
    file: 'compare.html',
    brief: '左右对比页（VS）。旁白前半句讲左边、后半句讲右边。data: {kicker?, title, left:{label, points:2-4条}, right:{label, points:2-4条}}',
    narration: '总句数 ≈ 左条数 + 右条数，先左后右',
    fix(d) {
      const side = s => ({
        label: String((s && s.label) || ''),
        points: (Array.isArray(s && s.points) ? s.points : []).slice(0, 4).map(String).filter(Boolean),
      });
      d.left = side(d.left);
      d.right = side(d.right);
      if (!d.left.points.length) { d.left.label = d.left.label || '方案 A'; d.left.points = ['优势一']; }
      if (!d.right.points.length) { d.right.label = d.right.label || '方案 B'; d.right.points = ['优势一']; }
      d.title = String(d.title || '');
      return d;
    },
  },
  echarts: {
    file: 'echarts.html',
    brief: '专业图表页（ECharts 真图表，含坐标轴/网格/数值标签）。比 chart 更适合数据多、需要折线/面积/饼图的场景。data: {kicker?, title(可用*星号*高亮), type:"bar"|"line"|"area"|"pie"(默认bar), unit?:单位如"ms", max?:y轴上限(可省), series:[{label, value(number), digits?}] 2-7 项}',
    narration: '句数尽量等于 series 数量（每句讲一个数据点），或 1-2 句总述趋势',
    fix(d) {
      d.type = ['bar', 'line', 'area', 'pie'].includes(d.type) ? d.type : 'bar';
      d.series = (Array.isArray(d.series) ? d.series : []).slice(0, 7).map(s => ({
        label: String((s && s.label) || ''),
        value: Number(s && s.value) || 0,
        digits: s && s.digits != null ? Number(s.digits) : undefined,
      })).filter(s => s.label);
      if (!d.series.length) d.series = [{ label: '示例', value: 100 }];
      d.title = String(d.title || '');
      if (d.unit) d.unit = String(d.unit);
      if (d.max != null) d.max = Number(d.max) || undefined;
      return d;
    },
  },
  sketch: {
    file: 'sketch.html',
    brief: '手绘草图机制拆解页（纸面手写风，非通用版式）：把机制拆成 2-4 个手绘方框，用箭头串起来，最后圈注重点并贴一张便利贴结论。data: {kicker?, title(可用*星号*高亮), items:[{label:短标题, note?:一句话说明, state?:"bad"表示这一项有问题(红笔+叉)}, 2-4 项], verdict?:便利贴结论(≤20字)}',
    narration: '句数 ≈ items 数量，一句一项；verdict 单独一句',
    fix(d) {
      d.items = (Array.isArray(d.items) ? d.items : []).slice(0, 4).map(it => ({
        label: String((it && it.label) || ''),
        note: String((it && it.note) || ''),
        state: it && it.state === 'bad' ? 'bad' : '',
      })).filter(it => it.label);
      if (!d.items.length) d.items = [{ label: '第一步', note: '' }];
      d.title = String(d.title || '');
      if (d.verdict) d.verdict = String(d.verdict);
      return d;
    },
  },
  'sketch-compare': {
    file: 'sketch-compare.html',
    brief: '手绘左右对比页：左右各画一条手绘曲线（震荡/平稳/尖峰）+ 2-3 条要点，中间 VS，底部便利贴结论。适合"两个方案/两种做法"的对撞。data: {kicker?, title(可用*星号*高亮), left:{label, sub?, points:[2-3条], curve:"oscillate"(震荡)|"smooth"(平稳)|"spike"(先冲后回落), state?:"bad"表示这侧是问题方}, right:{同上}, verdict?(≤20字), vs?(默认"VS")}',
    narration: '前半句讲左边、后半句讲右边；verdict 单独一句',
    fix(d) {
      const one = (s2, def) => ({
        label: String((s2 && s2.label) || def),
        sub: String((s2 && s2.sub) || ''),
        points: (Array.isArray(s2 && s2.points) ? s2.points : []).slice(0, 3).map(String).filter(Boolean),
        curve: ['oscillate', 'smooth', 'spike'].includes(s2 && s2.curve) ? s2.curve : 'smooth',
        state: s2 && s2.state === 'bad' ? 'bad' : '',
      });
      d.left = one(d.left, '方案 A');
      d.right = one(d.right, '方案 B');
      if (!d.left.points.length) d.left.points = ['特点一'];
      if (!d.right.points.length) d.right.points = ['特点一'];
      d.title = String(d.title || '');
      if (d.verdict) d.verdict = String(d.verdict);
      if (d.vs) d.vs = String(d.vs);
      return d;
    },
  },
  'sketch-stat': {
    file: 'sketch-stat.html',
    brief: '手绘数据页：一个大数字像被笔尖"写"出来（带笔尖游走），下方 1-4 根手绘长条对比数值，底部便利贴结论。适合"关键指标/前后对比/效果量化"。data: {kicker?, title(可用*星号*高亮), value?:大数字(字符串，支持 87%%、2.4x), unit?:大数字单位, label?:大数字下方的说明, bars?:[{label, value:数字, unit?, state?:"bad"表示问题项}], caption?:一句话点睛, verdict?:便利贴结论(≤20字)}',
    narration: '第一句念大数字，后面每句讲一根条，最后一句给 caption 或 verdict',
    fix(d) {
      d.bars = (Array.isArray(d.bars) ? d.bars : []).slice(0, 4).map(b => ({
        label: String((b && b.label) || ''),
        value: Number((b && b.value) != null ? b.value : 0),
        unit: String((b && b.unit) || ''),
        state: b && b.state === 'bad' ? 'bad' : (b && b.state === 'good' ? 'good' : ''),
      })).filter(b => b.label);
      d.value = d.value != null ? String(d.value) : '';
      d.unit = d.unit != null ? String(d.unit) : '';
      d.label = d.label != null ? String(d.label) : '';
      d.title = String(d.title || '');
      if (d.caption) d.caption = String(d.caption);
      if (d.verdict) d.verdict = String(d.verdict);
      return d;
    },
  },
  lottie: {
    file: 'lottie.html',
    brief: '图标动效页（Lottie 矢量动画 + 要点列表）。讲"一个概念/机制"时最抓眼。data: {icon:素材名, kicker?, title(可用*星号*高亮), points?: 2-4 条短语(每条≤20字), caption?:一句话点睛}。素材名可选：icon-bulb(洞察/原理/启发)、icon-gear(机制/运转/配置)、icon-arrow-up(增长/提升/优化)、icon-check(结论/完成/正确)、icon-flow(流程/链路/数据流)',
    narration: '句数 ≈ points 数量，一句一条；无 points 时 1-2 句',
    fix(d) {
      const ICONS = ['icon-bulb', 'icon-gear', 'icon-arrow-up', 'icon-check', 'icon-flow'];
      d.icon = ICONS.includes(d.icon) ? d.icon : 'icon-bulb';
      d.points = (Array.isArray(d.points) ? d.points : []).slice(0, 4).map(String).filter(Boolean);
      d.title = String(d.title || '');
      if (d.caption) d.caption = String(d.caption);
      return d;
    },
  },
  three: {
    file: 'three.html',
    brief: '三维空间页（Three.js 实时 3D 渲染，带地面网格/环绕镜头/向量箭头/夹角弧线）。讲"向量、嵌入、空间关系、坐标、距离"时用。data: {kicker?, title(可用*星号*高亮), caption?:一句话, vectors?: [{dir:[x,y,z], label, color?:"a1"|"a2"}] 1-3 个}。省略 vectors 时默认演示"查询向量 vs 文档向量"的语义夹角',
    narration: '1-2 句，解释这个空间关系意味着什么',
    fix(d) {
      d.vectors = (Array.isArray(d.vectors) ? d.vectors : []).slice(0, 3).map(v => ({
        dir: Array.isArray(v && v.dir) && v.dir.length === 3
          ? v.dir.map(x => Number(x) || 0)
          : [1, 0.5, 0.5],
        label: String((v && v.label) || ''),
        color: v && v.color === 'a2' ? 'a2' : 'a1',
      })).filter(v => v.label);
      d.title = String(d.title || '');
      if (d.caption) d.caption = String(d.caption);
      return d;
    },
  },
  stat: {
    file: 'stat.html',
    brief: '大数字冲击页。data: {kicker?, label:数字含义, value:number, suffix?:如"%", digits?:小数位, percent?:圆环百分比(默认100), caption?:补充说明}',
    narration: '1-2 句，解释这个数字为什么重要',
    fix(d) {
      d.value = Number(d.value) || 0;
      d.label = String(d.label || '');
      if (d.suffix) d.suffix = String(d.suffix);
      if (d.caption) d.caption = String(d.caption);
      if (d.percent != null) d.percent = Number(d.percent) || 100;
      if (d.digits != null) d.digits = Number(d.digits);
      return d;
    },
  },
  code: {
    file: 'code.html',
    brief: '代码演示页（逐行出现+光标）。旁白一句讲一行。data: {kicker?, title, file?:文件名, lines: 字符串数组 3-10 行，每行≤40字符}',
    narration: '句数 ≈ 行数（可两行合一句）',
    fix(d) {
      d.lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, 10).map(String);
      if (!d.lines.length) d.lines = ['# 示例代码', 'print("hello")'];
      d.title = String(d.title || '');
      if (d.file) d.file = String(d.file);
      return d;
    },
  },
  cards: {
    file: 'cards.html',
    brief: '四宫格卡片页。旁白一句对应一张卡。data: {kicker?, title, cards: [{icon:一个emoji, title, desc}] 2-4 张}',
    narration: '句数必须等于 cards 数量',
    fix(d) {
      d.cards = (Array.isArray(d.cards) ? d.cards : []).slice(0, 4).map(c => ({
        icon: String((c && c.icon) || '•'),
        title: String((c && c.title) || ''),
        desc: String((c && c.desc) || ''),
      })).filter(c => c.title);
      if (!d.cards.length) d.cards = [{ icon: '★', title: '要点', desc: '' }];
      d.title = String(d.title || '');
      return d;
    },
  },
  outro: {
    file: 'outro.html',
    brief: '结尾页。最后一页用它。data: {kicker?, title(可用*高亮*), points?: 0-3 条回顾短语, cta?:行动引导如"关注不迷路"}',
    narration: '1-2 句收尾 + 引导关注',
    fix(d) {
      d.title = String(d.title || '谢谢观看');
      d.points = (Array.isArray(d.points) ? d.points : []).slice(0, 3).map(String).filter(Boolean);
      if (d.cta) d.cta = String(d.cta);
      return d;
    },
  },
};

const SYSTEM_PROMPT = `你是一位顶级的知识类短视频编导，为"动画讲解视频"写分镜。视频由一系列动画页面组成，每页指定一个动画模板、填充场景数据、并配一段口语旁白（旁白由 TTS 朗读，句级时间轴会驱动动画逐条出现）。

可用模板及 data schema：
${Object.entries(TEMPLATES).map(([k, v]) => `- ${k}: ${v.brief}【旁白】${v.narration}`).join('\n')}

硬性规则：
1. 只输出一个 JSON 对象，不要 markdown 代码块、不要解释文字。
2. 结构：{"title":"视频标题","voice":"TTS音色","music":"背景音乐预设","pages":[{"template":"模板名","data":{...},"narration":"本页旁白"}]}
3. 第一页必须是 title 模板，最后一页必须是 outro 模板。
4. 中间页按内容选最合适的模板，同一模板不要连续出现超过 2 次。
5. 每页 narration 为一段口语化中文（或按用户要求的其他语言），短句为主，禁止书面腔、禁止"大家好"。
6. bullets/steps/cards 模板的旁白句数必须等于条目数（句号/问号/叹号分句），动画会逐句点亮条目。
7. 数字用阿拉伯数字写进 data；percent 符号放 suffix，不放进 value。
8. voice 用微软 Edge TTS 音色名：中文用 zh-CN-YunxiNeural(男)或 zh-CN-XiaoxiaoNeural(女)，英文用 en-US-AndrewNeural / en-US-AvaNeural。
9. music 从这些预设选一个：ambient/upbeat/corporate/lofi/minimal/calm。
10. data 里的文字必须精炼：要点≤14字、卡片标题≤8字、desc≤16字、步骤 title≤6字。

【画面规范——每页都会以大字号呈现在深色渐变画布上，文字必须经得起放大】
11. title 页的 title 字段用 *…* 包住 2-6 个字的核心词做渐变高亮；subtitle 写一句悬念或利益点，不要复述标题。
12. 第一页 narration 的第一句必须是钩子（反常识结论/悬念提问/戳痛点），10 秒内不给答案。
13. chart 的 series 按 value 从大到小排列，最多 4 根柱；label 用短名词（产品名/方案名）。
14. code 页的 lines 是"能看懂的伪代码"，每行≤36字符，关键行放后面；不要真实项目长代码。
15. stat 页 value 只放一个最抓人的数字，caption 用一行补充"这个数字意味着什么"。
16. 每页可选 "emotion":"平静|兴奋|悬念|温暖|严肃"（旁白情绪，影响配音语速语调；标题页用兴奋、对比页可用悬念、结尾用温暖）。
17. 每页可选 "props":["doc","brick","coin","heart","star","battery","gear"]（最多 3 个，画面角落的像素道具，选和内容有关的）。`;

function userPrompt(topic, pages, targetSeconds, lang) {
  let p = `请为以下话题创作一条动画讲解短视频分镜（共 ${pages} 页）：
【话题】${topic}
`;
  if (targetSeconds > 0) {
    p += `【时长目标】约 ${targetSeconds} 秒（中文口播约每秒 4 字，据此控制每页旁白字数）\n`;
  }
  if (lang === 'en') {
    p += `【语言】旁白和数据里的文字全部用英文。\n`;
  } else {
    p += `【语言】旁白和数据里的文字全部用中文。\n`;
  }
  p += `【结构建议】开场钩子(title) → 2-4 页干货（混合 bullets/steps/compare/chart/stat/code/cards）→ 总结引导(outro)。只输出 JSON。`;
  return p;
}

/** 从 LLM 输出里抠出 JSON（容忍 ``` 围栏和前后废话） */
function extractJson(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('输出中找不到 JSON 对象');
  return JSON.parse(body.slice(start, end + 1));
}

/** 校验 + 兜底修补 LLM 分镜 */
function normalizeScenes(raw, wantedPages) {
  if (!raw || !Array.isArray(raw.pages) || !raw.pages.length) {
    throw new Error('分镜缺少 pages 数组');
  }
  let pages = raw.pages
    .filter(p => p && typeof p === 'object')
    .map(p => ({
      template: TEMPLATES[p.template] ? p.template : 'bullets',
      data: (p.data && typeof p.data === 'object') ? p.data : {},
      narration: String(p.narration || '').trim(),
    }))
    .filter(p => p.narration);

  if (!pages.length) throw new Error('分镜所有页都缺少 narration');

  // 首尾模板强制归位
  pages[0].template = pages.length > 1 ? 'title' : 'outro';
  if (pages.length > 1) pages[pages.length - 1].template = 'outro';

  // 页数对齐目标（多裁少补，确定性地从中间裁）
  if (wantedPages > 0) {
    if (pages.length > wantedPages) {
      // 保首尾，从中间偏后的页开始裁（保持信息密度分布均匀）
      while (pages.length > wantedPages && pages.length > 2) {
        pages.splice(Math.ceil(pages.length / 2), 1);
      }
    } else if (pages.length < wantedPages) {
      const last = pages[pages.length - 2] || pages[0];
      while (pages.length < wantedPages) {
        pages.splice(pages.length - 1, 0, {
          template: 'bullets',
          data: { title: '补充要点', items: ['要点一', '要点二'] },
          narration: last.narration || '我们再补充两个关键点。',
        });
      }
    }
  }

  // 逐页套用模板兜底 + 给 title 页补角标
  const EMOS = ['平静', '兴奋', '悬念', '温暖', '严肃'];
  const EMO_MAP = { excited: '兴奋', suspense: '悬念', curious: '悬念', warm: '温暖', serious: '严肃', calm: '平静', excited2: '兴奋' };
  const PROPS_OK = ['doc', 'brick', 'coin', 'heart', 'star', 'battery', 'gear'];
  pages.forEach((p, i) => {
    p.data = TEMPLATES[p.template].fix(p.data);
    p.emotion = EMO_MAP[p.emotion] || '平静';
    p.data.props = (Array.isArray(p.data.props) ? p.data.props : []).filter(x => PROPS_OK.includes(x)).slice(0, 3);
    if (p.template === 'title' && !p.data.index) {
      p.data.index = String(i + 1).padStart(2, '0');
    }
  });

  const title = String(raw.title || '动画视频').replace(/[\\/:*?"<>|\n]/g, ' ').trim().slice(0, 40);
  return {
    title: title || '动画视频',
    voice: String(raw.voice || ''),
    music: String(raw.music || ''),
    pages,
  };
}

function resolveProvider(opts) {
  // 显式指定 provider 时优先（--api-key 可只传 key 不依赖环境变量）
  const explicitName = opts.aiProvider && PROVIDERS[opts.aiProvider] ? opts.aiProvider : null;
  if (explicitName) {
    const provider = PROVIDERS[explicitName];
    return { name: explicitName, provider, apiKey: opts.apiKey || process.env[provider.envKey] || null };
  }
  const envName = process.env.S2V_AI_PROVIDER && PROVIDERS[process.env.S2V_AI_PROVIDER]
    ? process.env.S2V_AI_PROVIDER : null;
  const order = envName ? [envName] : Object.keys(PROVIDERS);
  for (const name of order) {
    const provider = PROVIDERS[name];
    if (process.env[provider.envKey]) {
      return { name, provider, apiKey: process.env[provider.envKey] };
    }
  }
  return { name: 'deepseek', provider: PROVIDERS.deepseek, apiKey: opts.apiKey || null };
}

function slugify(name) {
  const s = String(name || 'anim-video')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return s || 'anim-video';
}

const MUSIC_PRESETS = ['ambient', 'upbeat', 'corporate', 'lofi', 'minimal', 'calm'];

/**
 * 生成动画项目并（可选）直接构建成片。
 * @returns {Promise<{dir:string, scenes:Object, built:boolean}>}
 */
async function generateAnimVideo(topic, opts = {}) {
  const out = opts.out || slugify(topic).slice(0, 30) || 'anim-video';
  const projectDir = path.isAbsolute(out) ? out : path.join(process.cwd(), out);
  const pages = Number(opts.pages) || 6;
  const lang = opts.lang === 'en' ? 'en' : 'zh';
  const targetSeconds = Number(opts.duration) || 0;

  const { name: providerName, provider, apiKey } = resolveProvider(opts);
  if (!apiKey) {
    throw new Error(
      `AI 分镜生成需要 API Key。请在 .env 配置其一：\n` +
      `  DEEPSEEK_API_KEY / XIAOMI_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY\n` +
      `或用 --api-key 传入。已有分镜的项目可直接 node bin/s2v.js build <dir>`
    );
  }
  const model = opts.model || provider.defaultModel;
  console.log(chalk.blue(`  AI 编导: ${provider.name} (${model}) · 话题「${topic}」· ${pages} 页`));

  const callLLM = async (userMsg) => callOpenAICompatible(
    apiKey, provider.baseUrl, model, SYSTEM_PROMPT, userMsg, { temperature: 0.8 }
  );

  let raw, scenes;
  const userMsg = userPrompt(topic, pages, targetSeconds, lang);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const text = await callLLM(attempt === 1 ? userMsg : userMsg +
      `\n\n【重试提示】上一次输出不是合法 JSON 或结构不符。只输出一个 JSON 对象：{"title","voice","music","pages":[{"template","data","narration"}]}`);
    try {
      raw = extractJson(text);
      scenes = normalizeScenes(raw, pages);
      break;
    } catch (err) {
      if (attempt === 2) throw new Error(`AI 分镜解析失败: ${err.message}`);
      console.log(chalk.yellow(`  分镜解析失败（${err.message}），重试…`));
    }
  }

  // ── 落地为标准项目 ─────────────────────────────────────────────────────
  fs.mkdirSync(path.join(projectDir, 'anim'), { recursive: true });

  const portrait = !!opts.portrait;
  const resolution = portrait ? [1080, 1920] : [1920, 1080];
  const douyinStyle = (opts.style === 'douyin') || (opts.style !== 'standard' && pages >= 4);
  const voice = opts.voice || scenes.voice ||
    (lang === 'en' ? 'en-US-AndrewNeural' : 'zh-CN-YunxiNeural');
  const music = MUSIC_PRESETS.includes(scenes.music) ? scenes.music
    : (MUSIC_PRESETS.includes(opts.music) ? opts.music : 'upbeat');
  const { resolveTheme, STYLES } = require('./anim-styles');
  const themeKey = STYLES[opts.theme] ? opts.theme : 'midnight';
  const theme = resolveTheme(themeKey);

  const yaml = [
    `# AI 生成的动画讲解视频项目（s2v anim）`,
    `name: ${slugify(scenes.title) || 'anim-video'}`,
    `resolution: [${resolution[0]}, ${resolution[1]}]`,
    `fps: 30                 # 动画模式 30fps，镜头漂移更顺滑`,
    `voice: ${voice}`,
    `rate: ${douyinStyle ? "'+10%'" : "'+4%'"}`,
    `pitch: ${douyinStyle ? "'+2Hz'" : "'+0Hz'"}`,
    ``,
    `# HTML 动画模式：slides 由 templates/anim 场景逐帧渲染`,
    `animation: true`,
    `stage_card: true        # 关卡过场卡`,
    `anim_style: ${douyinStyle ? 'douyin' : 'standard'}`,
    `anim_theme: ${themeKey}   # 主题皮肤: ${Object.keys(STYLES).join('/')}`,
    ``,
    `transition: ${theme.transition || 'smoothleft'}`,
    `transition_duration: 0.5`,
    `kenburns: false        # 页内已有动画，无需 Ken Burns`,
    `multi_shot: false      # 动画页整页一个镜头`,
    `sfx: true`,
    `anim_sfx: true         # 元素级音效：cue 对齐的 pop/ding`,
    `background_music: ${themeKey === 'pixel' && !opts.music ? 'chiptune' : music}`,
    `music_ducking: true`,
    `loudnorm: true`,
    ``,
    `subtitles:`,
    `  enabled: true`,
    `  burn_in: true`,
    `  preset: ${douyinStyle ? 'douyin' : 'bold-title'}`,
    `  karaoke: ${douyinStyle ? 'true' : 'false'}`,
    `  position: { x: 0.5, y: ${portrait ? '0.93' : '0.9'} }`,
    `  max_chars_per_line: ${portrait ? 16 : 22}`,
    `  fontsdir: '${path.join(__dirname, '..', 'templates', 'anim', 'fonts').replace(/\\/g, '/')}'`,
    `  style:`,
    `    font: MiSans`,
    ...(theme.subtitle
      ? Object.entries(theme.subtitle).map(([k, v]) =>
        `    ${k}: ${typeof v === 'number' ? v : `'${v}'`}`)
      : []),
  ].join('\n') + '\n';

  fs.writeFileSync(path.join(projectDir, 'demo.yaml'), yaml, 'utf-8');
  fs.writeFileSync(
    path.join(projectDir, 'narration.txt'),
    scenes.pages.map(p => p.narration).join('\n\n') + '\n',
    'utf-8'
  );
  fs.writeFileSync(
    path.join(projectDir, 'anim', 'scenes.json'),
    JSON.stringify({ title: scenes.title, topic, theme: themeKey, pages: scenes.pages }, null, 2),
    'utf-8'
  );

  console.log(chalk.green(`  ✓ 项目已生成: ${projectDir} (主题: ${theme.name})`));
  scenes.pages.forEach((p, i) => {
    console.log(chalk.dim(`    p${String(i).padStart(2, '0')} [${p.template}] ${p.narration.slice(0, 38)}${p.narration.length > 38 ? '…' : ''}`));
  });

  if (opts.skipBuild) return { dir: projectDir, scenes, built: false };

  const { build } = require('./build');
  await build(projectDir, {
    embedded: opts.embedded,
    skipQa: opts.skipQa !== false,
    thumbnail: opts.thumbnail !== false,
  });
  return { dir: projectDir, scenes, built: true };
}

module.exports = {
  generateAnimVideo,
  normalizeScenes,
  extractJson,
  TEMPLATES,
  SYSTEM_PROMPT,
};
