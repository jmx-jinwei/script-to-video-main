/* 冒烟测试：渲染全部动画模板为短视频片段（开发用，可随时删除） */
const { renderAnimPage } = require('../lib/render-html');
const path = require('path');
const T = n => path.join(__dirname, '..', 'templates', 'anim', n);

(async () => {
  const jobs = [
    { htmlPath: T('title.html'),   data: { kicker:'AI 教程', title:'*3 分钟*搞懂大模型', subtitle:'从 Transformer 到应用落地', index:'01' }, dur: 4 },
    { htmlPath: T('bullets.html'), data: { title:'为什么它*这么快*？', items:['批处理并行计算','KV 缓存复用','量化压缩模型'] }, dur: 5, cues: [{start:1.1,end:2.4,text:'a'},{start:2.5,end:3.6,text:'b'},{start:3.7,end:4.9,text:'c'}] },
    { htmlPath: T('chart.html'),   data: { title:'训练成本对比', unit:'万美元', series:[{label:'GPT-3',value:46},{label:'Llama2',value:24},{label:'Mistral',value:11},{label:'Qwen',value:5}] }, dur: 5 },
    { htmlPath: T('steps.html'),   data: { title:'微调四步法', steps:[{title:'准备数据',desc:'清洗标注'},{title:'选基座',desc:'匹配场景'},{title:'训练',desc:'控制轮数'},{title:'评估上线',desc:'持续迭代'}] }, dur: 5 },
    { htmlPath: T('compare.html'), data: { title:'RAG vs 微调', left:{label:'RAG', points:['知识可实时更新','成本低的离谱','可溯源引用']}, right:{label:'微调', points:['风格深度定制','推理更快','一次训练长期用']} }, dur: 5 },
    { htmlPath: T('stat.html'),    data: { label:'效率提升', value:83, suffix:'%', caption:'自动化管线让单条视频制作时间从 3 小时压缩到 30 分钟' }, dur: 4 },
    { htmlPath: T('code.html'),    data: { title:'三行代码调用', file:'app.py', lines:['import torch','model = load("qwen")','out = model(prompt)'] }, dur: 5 },
    { htmlPath: T('cards.html'),   data: { title:'四种玩法', cards:[{icon:'📄',title:'文档转视频',desc:'PPT 直接生成讲解'},{icon:'🎙️',title:'播客对话',desc:'双人脱口秀'},{icon:'✨',title:'AI 配图',desc:'自动生成分镜'},{icon:'🎬',title:'动画教学',desc:'本功能'}] }, dur: 5 },
    { htmlPath: T('outro.html'),   data: { title:'学会了吗？', points:['点赞收藏','下期更硬核'], cta:'关注不迷路' }, dur: 4 },
  ];
  const t0 = Date.now();
  for (const j of jobs) {
    const r = await renderAnimPage({ ...j, duration: j.dur, fps: 30, width: 1280, height: 720, outPath: 'output/animtest/' + path.basename(j.htmlPath, '.html') + '.mp4' });
    console.log('done', path.basename(j.htmlPath), r.frames + 'f', Math.round((Date.now() - t0) / 1000) + 's');
  }
})().catch(e => { console.error(e); process.exit(1); });
