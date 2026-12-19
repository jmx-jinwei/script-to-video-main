/* global fetch, FormData, setInterval, clearInterval, URL, alert, Audio, document, window */

/** 后端 API 地址 — 由 server.js 托管时同源；也可在 index.html 设置 window.S2V_API */
const API = window.S2V_API || '';

let options = null;
let pptFile = null;
let imageFiles = [];

const editor = {
  id: null,
  projectName: '',
  inputType: null,
  slideCount: 0,
  slides: [],
  scripts: [],
  current: 0,
  optionsLoaded: false,
  pollTimer: null,
  pollMode: null, // 'preparing' | 'render'
  saveTimer: null,
  audio: null,
};

const $ = id => document.getElementById(id);

const STATUS_LABEL = {
  preparing: '转换图片中',
  generating: 'AI 生成中',
  uploaded: '编辑中',
  running: '合成中',
  pending: '进行中',
  done: '已完成',
  error: '失败',
};

// ── 通用 ────────────────────────────────────────────────────────────────────

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(data.error || `请求失败 (HTTP ${res.status})`);
  return data;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function charCount(text) {
  return [...String(text || '')].length;
}

function friendlyFetchError(err) {
  const msg = err.message || String(err);
  if (msg === 'Failed to fetch' || msg === 'fetch failed' || msg.includes('NetworkError')) {
    return '无法连接后端服务。请确认已运行 node server.js，并通过 http://localhost:3765 访问';
  }
  return msg;
}

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

// ── 视图切换 ────────────────────────────────────────────────────────────────

function showView(name) {
  $('view-upload').classList.toggle('hidden', name !== 'upload');
  $('view-editor').classList.toggle('hidden', name !== 'editor');
  if (name === 'upload') {
    stopPolling();
    loadProjects();
  }
}

// ── 上传页 ──────────────────────────────────────────────────────────────────

function renderPptList() {
  const el = $('ppt-file-list');
  if (!pptFile) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="file-item"><span class="name">📊 ${escapeHtml(pptFile.name)}</span><span class="size">${formatSize(pptFile.size)}</span><span class="file-actions"><button type="button" class="file-btn danger" id="ppt-remove" title="移除">✕</button></span></div>`;
  $('ppt-remove').addEventListener('click', () => { pptFile = null; renderPptList(); });
}

function renderImagesList() {
  const el = $('images-file-list');
  if (imageFiles.length === 0) { el.innerHTML = ''; return; }
  el.innerHTML = imageFiles.map((f, i) => `
    <div class="file-item">
      <span class="name">${i + 1}. ${escapeHtml(f.name)}</span>
      <span class="size">${formatSize(f.size)}</span>
      <span class="file-actions">
        <button type="button" class="file-btn" data-act="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="上移">↑</button>
        <button type="button" class="file-btn" data-act="down" data-i="${i}" ${i === imageFiles.length - 1 ? 'disabled' : ''} title="下移">↓</button>
        <button type="button" class="file-btn danger" data-act="del" data-i="${i}" title="删除">✕</button>
      </span>
    </div>
  `).join('');
  el.querySelectorAll('.file-btn[data-act]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = parseInt(btn.dataset.i, 10);
      const act = btn.dataset.act;
      if (act === 'up' && i > 0) {
        [imageFiles[i - 1], imageFiles[i]] = [imageFiles[i], imageFiles[i - 1]];
      } else if (act === 'down' && i < imageFiles.length - 1) {
        [imageFiles[i + 1], imageFiles[i]] = [imageFiles[i], imageFiles[i + 1]];
      } else if (act === 'del') {
        imageFiles.splice(i, 1);
      }
      renderImagesList();
    });
  });
}

/**
 * 累加式添加图片：新选的一批按文件名排序后追加到队尾，同名同大小去重。
 */
function addImageFiles(files) {
  const imgs = files.filter(f => f.type.startsWith('image/'));
  if (imgs.length === 0) return;

  const key = f => `${f.name}|${f.size}`;
  const seen = new Set(imageFiles.map(key));
  const batch = [];
  for (const f of imgs.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    if (!seen.has(key(f))) {
      seen.add(key(f));
      batch.push(f);
    }
  }
  if (batch.length === 0) return;

  imageFiles = imageFiles.concat(batch);
  renderImagesList();
}

function setupDropzone(zoneId, onFiles) {
  const zone = $(zoneId);
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('dragover');
    onFiles([...e.dataTransfer.files]);
  });
}

function switchInputType(type) {
  $('drop-ppt').classList.toggle('hidden', type !== 'ppt');
  $('drop-images').classList.toggle('hidden', type !== 'images');
  $('ai-images-fields').classList.toggle('hidden', type !== 'ai-images');
}

async function handleSubmit(mode) {
  const type = document.querySelector('input[name="inputType"]:checked').value;
  if (type === 'ppt' && !pptFile) { alert('请先上传 PPT 文件'); return; }
  if (type === 'images' && imageFiles.length === 0) { alert('请先上传至少一张图片'); return; }
  if (type === 'images' && imageFiles.length > (options?.maxUploadFiles || 50)) {
    alert(`一次最多上传 ${options?.maxUploadFiles || 50} 张图片，请减少图片数量后重试`);
    return;
  }
  if (type === 'ai-images' && mode === 'auto') {
    alert('AI 配图项目请选择「上传并进入编辑台」：先填写讲解词 → 点「AI 全部配图」→ 再合成');
    return;
  }

  const formData = new FormData();
  formData.append('inputType', type);
  formData.append('mode', mode);
  const name = $('project-name').value.trim();
  if (name) formData.append('projectName', name);

  if (mode === 'auto') {
    const provider = $('auto-provider').value;
    if (!provider) { alert('请先选择 AI 模型（可在右上角「设置」中添加自己的模型）'); return; }
    const p = options && options.providers.find(x => x.id === provider);
    if (type === 'images' && p && !p.vision) {
      alert('图片项目需要支持看图的模型：OpenAI / Claude，或在「设置」里勾选「支持看图生成」的自定义模型');
      return;
    }
    formData.append('provider', provider);
    formData.append('style', $('auto-style').value);
  }

  if (type === 'ppt') {
    formData.append('pptx', pptFile);
  } else if (type === 'images') {
    imageFiles.forEach(f => formData.append('images', f));
  } else {
    formData.append('pageCount', $('ai-images-page-count').value || '5');
    formData.append('topic', $('ai-images-topic').value.trim());
  }

  const buttons = [$('submit-auto'), $('submit-edit')];
  buttons.forEach(b => { b.disabled = true; });
  const autoBtn = $('submit-auto');
  const origText = autoBtn.textContent;
  if (mode === 'auto') autoBtn.textContent = '上传中…';

  try {
    const job = await fetchJson(`${API}/api/projects`, { method: 'POST', body: formData });
    pptFile = null;
    imageFiles = [];
    renderPptList();
    renderImagesList();
    $('upload-form').reset();
    switchInputType('ppt');
    openEditor(job.id);
  } catch (err) {
    alert(friendlyFetchError(err));
  } finally {
    buttons.forEach(b => { b.disabled = false; });
    autoBtn.textContent = origText;
  }
}

// ── 编辑台：打开与轮询 ──────────────────────────────────────────────────────

async function openEditor(id) {
  editor.id = id;
  editor.current = 0;
  editor.optionsLoaded = false;
  editor.imgToken = Date.now();   // 幻灯片图缓存 86400s，进编辑台先换新版本号
  editor.slides = [];
  editor.scriptsZh = [];
  editor.scripts = [];
  editor.options = {};
  editor.slideCount = 0;
  sessionStorage.setItem('s2v_last_project', id);
  showView('editor');

  try {
    const p = await fetchJson(`${API}/api/projects/${id}`);
    applyProject(p);
  } catch (err) {
    alert(friendlyFetchError(err));
    showView('upload');
  }
}

function applyProject(p) {
  editor.projectName = p.projectName || '';
  editor.inputType = p.inputType;
  editor.slideCount = p.slideCount || 0;
  editor.slides = p.slides || [];
  editor.scripts = (p.scripts || []).slice();
  editor.scriptsZh = (p.scriptsZh || []).slice();
  editor.options = p.options || {};
  while (editor.scripts.length < editor.slideCount) editor.scripts.push('');
  while (editor.scriptsZh.length < editor.slideCount) editor.scriptsZh.push('');

  $('editor-name').value = editor.projectName;
  $('editor-meta').textContent = [
    editor.inputType === 'images' ? '图片项目'
      : editor.inputType === 'ai-images' ? 'AI 配图项目' : 'PPT 项目',
    editor.slideCount ? `共 ${editor.slideCount} 页` : '',
    p.status === 'done' && p.sizeMB ? `成片 ${p.sizeMB} MB` : '',
  ].filter(Boolean).join(' · ');

  if (p.status === 'preparing' || p.status === 'generating') {
    $('editor-preparing').classList.remove('hidden');
    $('editor-body').classList.add('hidden');
    $('preparing-error').classList.add('hidden');
    $('preparing-fill').style.width = (p.progress || 0) + '%';
    $('preparing-text').textContent = (p.progress || 0) + '%';
    $('preparing-message').textContent = p.message || '';
    startPolling('preparing');
    return;
  }

  $('editor-preparing').classList.add('hidden');
  if (p.status === 'error' && editor.slideCount === 0) {
    // 素材转换阶段就失败：只有错误提示可看
    $('editor-preparing').classList.remove('hidden');
    $('editor-body').classList.add('hidden');
    $('preparing-fill').style.width = '0%';
    $('preparing-text').textContent = '';
    $('preparing-message').textContent = p.message || '转换失败';
    $('preparing-error').textContent = p.error || '';
    $('preparing-error').classList.remove('hidden');
    stopPolling();
    return;
  }

  $('editor-body').classList.remove('hidden');
  $('slide-count-label').textContent = editor.slideCount ? `共 ${editor.slideCount} 页` : '';
  loadOptionsIntoEditor();
  buildSlideList();
  editor.current = Math.min(editor.current, Math.max(0, editor.slideCount - 1));
  showSlide(editor.current);
  setRenderArea(p);

  if (p.status === 'running' || p.status === 'pending' || p.status === 'generating') {
    startPolling('render');
  } else {
    stopPolling();
  }
}

function startPolling(mode) {
  if (editor.pollTimer && editor.pollMode === mode) return;
  stopPolling();
  editor.pollMode = mode;
  editor.pollTimer = setInterval(async () => {
    if (!editor.id) return;
    try {
      const p = await fetchJson(`${API}/api/projects/${editor.id}`);
      if (p.id !== editor.id || editor.pollMode !== mode) return;
      if (mode === 'preparing') {
        if (p.status === 'preparing' || p.status === 'generating') {
          $('preparing-fill').style.width = (p.progress || 0) + '%';
          $('preparing-text').textContent = (p.progress || 0) + '%';
          $('preparing-message').textContent = p.message || '';
        } else {
          applyProject(p); // uploaded 或 error：整体刷新一次
        }
      } else if (mode === 'render') {
        if (p.status === 'running' || p.status === 'pending' || p.status === 'generating') {
          updateRenderProgress(p);
        } else if (p.status === 'done' || p.status === 'error') {
          setRenderArea(p);
          stopPolling();
          $('editor-meta').textContent = [
            editor.inputType === 'images' ? '图片项目'
              : editor.inputType === 'ai-images' ? 'AI 配图项目' : 'PPT 项目',
            editor.slideCount ? `共 ${editor.slideCount} 页` : '',
            p.status === 'done' && p.sizeMB ? `成片 ${p.sizeMB} MB` : '',
          ].filter(Boolean).join(' · ');
        }
      }
    } catch { /* 轮询失败下次重试 */ }
  }, 2000);
}

function stopPolling() {
  if (editor.pollTimer) {
    clearInterval(editor.pollTimer);
    editor.pollTimer = null;
  }
  editor.pollMode = null;
}

// ── 编辑台：幻灯片列表与讲解词 ──────────────────────────────────────────────

/** 幻灯片图带版本号：AI 配图替换后强刷缓存（服务端 Cache-Control 86400s）。 */
function slideImgUrl(u) {
  if (!u) return u;
  return `${API}${u}${u.includes('?') ? '&' : '?'}v=${editor.imgToken || 0}`;
}

function buildSlideList() {
  const el = $('slide-list');
  el.innerHTML = editor.slides.map(s => `
    <div class="slide-item" data-index="${s.index}">
      <img loading="lazy" src="${slideImgUrl(s.thumbUrl)}" alt="第 ${s.index + 1} 页">
      <span class="slide-item-num">${s.index + 1}</span>
      <span class="slide-item-dot" title="讲解词状态"></span>
    </div>
  `).join('');
  el.querySelectorAll('.slide-item').forEach(item => {
    item.addEventListener('click', () => selectSlide(parseInt(item.dataset.index, 10)));
  });
  updateSlideBadges();
}

function updateSlideBadges() {
  document.querySelectorAll('.slide-item').forEach(item => {
    const i = parseInt(item.dataset.index, 10);
    item.classList.toggle('filled', !!(editor.scripts[i] || '').trim());
    item.classList.toggle('active', i === editor.current);
  });
}

function commitScript() {
  editor.scripts[editor.current] = $('script-input').value;
}

function selectSlide(i) {
  if (i < 0 || i >= editor.slideCount || i === editor.current) return;
  commitScript();
  scheduleSave();
  editor.current = i;
  showSlide(i);
}

function showSlide(i) {
  const s = editor.slides[i];
  if (s) $('slide-preview').src = slideImgUrl(s.url);
  // 翻页时停掉本页试听与逐句字幕
  if (editor.audio) editor.audio.pause();
  editor.pageCues = null;
  editor._lastCueText = null;
  $('script-input').value = editor.scripts[i] || '';
  const zhRef = $('zh-ref');
  const zh = (editor.scriptsZh || [])[i];
  if (zh && zh.trim()) {
    zhRef.hidden = false;
    zhRef.textContent = '中文原稿：' + zh;
  } else {
    zhRef.hidden = true;
  }
  $('page-ind').textContent = `${i + 1} / ${editor.slideCount || 1}`;
  $('char-count').textContent = charCount(editor.scripts[i]) + ' 字';
  updateSlideBadges();
  updateSubsOverlay();
  const active = document.querySelector('.slide-item.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

// ── 编辑台：设置与草稿保存 ──────────────────────────────────────────────────

function loadOptionsIntoEditor() {
  if (editor.optionsLoaded || !options) return;
  const o = editor.options || {};

  // 音源先切换（决定音色列表内容），再恢复具体音色/语速
  applyVoiceProvider(o.voiceProvider || 'edge-tts');
  $('voice-provider').value = o.voiceProvider || 'edge-tts';
  $('voice').value = o.voice || 'zh-CN-YunxiNeural';
  $('rate').value = o.rate || '-5%';
  const speed = (options.kokoroSpeeds || []).find(s => Number(s.id) === Number(o.kokoro?.speed ?? 1));
  if (speed) $('kokoro-speed').value = speed.id;
  $('kenburns').value = o.kenburns === false ? '0' : '1';
  $('transition').value = o.transition || 'fade';
  $('resolution').value = o.resolution || '1920x1080';
  $('music').value = o.music || '';
  setVolumeLabel(Number(o.musicVolume ?? 0.10));
  $('music-volume').value = Math.round(Number(o.musicVolume ?? 0.10) * 100);
  $('ai-style').value = o.style || 'standard';
  $('ai-provider').value = options.providers.find(p => p.id === o.provider)?.id || options.providers[0]?.id || '';

  const sub = o.subtitles || {};
  const st = sub.style || {};
  $('subs-enabled').checked = !!sub.enabled;
  if ($('subs-preset').querySelector(`option[value="${CSS.escape(sub.preset || 'classic')}"]`)) {
    $('subs-preset').value = sub.preset || 'classic';
  }
  if (st.font && $('subs-font').querySelector(`option[value="${CSS.escape(st.font)}"]`)) {
    $('subs-font').value = st.font;
  }
  $('subs-size').value = st.size ?? 56;
  $('subs-size-label').textContent = st.size ?? 56;
  $('subs-color').value = st.color || '#FFFFFF';
  $('subs-outline-color').value = st.outline_color || '#000000';
  $('subs-outline').value = st.outline ?? 2;
  $('subs-outline-label').textContent = st.outline ?? 2;
  $('subs-bg').value = st.background || 'none';
  $('subs-bold').value = st.bold === false ? '0' : '1';
  subsPosition = {
    x: Number(sub.position?.x ?? 0.5),
    y: Number(sub.position?.y ?? 0.88),
  };
  $('subs-width').value = Math.round((Number(sub.width) || 0.8) * 100);
  $('subs-width-label').textContent = $('subs-width').value + '%';

  updateSubsUIState();
  updateSubsOverlay();
  editor.optionsLoaded = true;
}

function collectOptions() {
  const voiceProvider = $('voice-provider').value || 'edge-tts';
  return {
    voiceProvider,
    voice: $('voice').value,
    rate: $('rate').value,
    ...(voiceProvider === 'kokoro'
      ? { kokoro: { voice: $('voice').value, speed: Number($('kokoro-speed').value) || 1.0 } }
      : {}),
    transition: $('transition').value,
    transitionDuration: 0.4,
    kenburns: $('kenburns').value === '1',
    resolution: $('resolution').value,
    music: $('music').value,
    musicVolume: Number($('music-volume').value) / 100,
    style: $('ai-style').value,
    provider: $('ai-provider').value,
    subtitles: {
      enabled: $('subs-enabled').checked,
      preset: $('subs-preset').value,
      style: {
        font: $('subs-font').value,
        size: Number($('subs-size').value),
        color: $('subs-color').value,
        outline_color: $('subs-outline-color').value,
        outline: Number($('subs-outline').value),
        background: $('subs-bg').value,
        bold: $('subs-bold').value === '1',
      },
      position: { ...subsPosition },
      width: Number($('subs-width').value) / 100,
    },
  };
}

// ── 编辑台：字幕设置与拖拽定位 ────────────────────────────────────────────────

// /api/options 拉取失败时的兜底预设（与服务端 lib/subtitles.js 保持一致）
const SUBS_PRESETS_FALLBACK = {
  classic: { label: '经典白字黑边', style: { font: 'Microsoft YaHei', size: 56, color: '#FFFFFF', outline_color: '#000000', outline: 2, shadow: 1, background: 'none', bold: true } },
  yellow: { label: '经典黄字', style: { font: 'Microsoft YaHei', size: 56, color: '#FFD54A', outline_color: '#000000', outline: 2, shadow: 1, background: 'none', bold: true } },
  box: { label: '白字半透明底框', style: { font: 'Microsoft YaHei', size: 52, color: '#FFFFFF', outline_color: '#000000', outline: 2, shadow: 0, background: 'box', bold: true } },
  'bold-title': { label: '粗体大字', style: { font: 'Microsoft YaHei', size: 72, color: '#FFFFFF', outline_color: '#101010', outline: 3, shadow: 2, background: 'none', bold: true } },
};

let subsPosition = { x: 0.5, y: 0.88 };

function subsPresetMap() {
  const map = {};
  (options?.subtitlePresets || []).forEach(p => { map[p.id] = p; });
  return Object.keys(map).length ? map : SUBS_PRESETS_FALLBACK;
}

function applySubsPreset(id) {
  const preset = subsPresetMap()[id];
  if (!preset) return;
  const s = preset.style;
  if ($('subs-font').querySelector(`option[value="${CSS.escape(s.font)}"]`)) $('subs-font').value = s.font;
  $('subs-size').value = s.size;
  $('subs-size-label').textContent = s.size;
  $('subs-color').value = s.color;
  $('subs-outline-color').value = s.outline_color;
  $('subs-outline').value = s.outline;
  $('subs-outline-label').textContent = s.outline;
  $('subs-bg').value = s.background;
  $('subs-bold').value = s.bold ? '1' : '0';
  updateSubsOverlay();
}

function updateSubsUIState() {
  const enabled = $('subs-enabled').checked;
  $('subs-fields').classList.toggle('disabled', !enabled);
}

function clamp01(v, lo = 0.02, hi = 0.98) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 预览图上幻灯片画面实际所在的矩形（容器坐标）。
 * img 是 object-fit: contain，元素框与画面框可能不等（留边）。
 */
function slideContentRect() {
  const img = $('slide-preview');
  const w = img.offsetWidth, h = img.offsetHeight;
  const nw = img.naturalWidth || w, nh = img.naturalHeight || h;
  const s = Math.min(w / nw, h / nh);
  const cw = nw * s, ch = nh * s;
  return {
    left: img.offsetLeft + (w - cw) / 2,
    top: img.offsetTop + (h - ch) / 2,
    width: cw,
    height: ch,
  };
}

/** slideContentRect 的视口坐标版（拖拽时用 clientX/Y 换算）。 */
function slideContentClientRect() {
  const img = $('slide-preview');
  const r = img.getBoundingClientRect();
  const nw = img.naturalWidth || r.width, nh = img.naturalHeight || r.height;
  const s = Math.min(r.width / nw, r.height / nh);
  const cw = nw * s, ch = nh * s;
  return {
    left: r.left + (r.width - cw) / 2,
    top: r.top + (r.height - ch) / 2,
    width: cw,
    height: ch,
  };
}

/** 把当前字幕样式渲染到预览图上的可拖拽字幕块（WYSIWYG）。 */
function updateSubsOverlay(liveText = null) {
  const overlay = $('subs-overlay');
  const img = $('slide-preview');
  if (!img.offsetWidth || !img.naturalWidth) return;

  const enabled = $('subs-enabled').checked;
  overlay.hidden = !enabled;
  if (!enabled) return;

  const rect = slideContentRect();
  const left = rect.left + subsPosition.x * rect.width;
  const top = rect.top + subsPosition.y * rect.height;

  // 视频分辨率高度 → 预览缩放比（字号、描边按同一比例换算）
  const [, vh] = ($('resolution').value || '1920x1080').split('x').map(Number);
  const scale = rect.height / (vh || 1080);

  // 限定区域带宽：与渲染端 resolveBandPx 同一算法（内容宽 × width%）
  const bandPct = Number($('subs-width').value) / 100;
  const bandPx = rect.width * bandPct;

  const size = Number($('subs-size').value);
  const outline = Number($('subs-outline').value);
  const shadow = Number($('subs-outline').value) > 0 ? 1 : 0;
  const oc = $('subs-outline-color').value;
  const o = (outline * scale).toFixed(2);
  const shadows = [];
  if (outline > 0) {
    shadows.push(
      `${o}px 0 0 ${oc}`, `-${o}px 0 0 ${oc}`, `0 ${o}px 0 ${oc}`, `0 -${o}px 0 ${oc}`,
      `${o}px ${o}px 0 ${oc}`, `-${o}px ${o}px 0 ${oc}`, `${o}px -${o}px 0 ${oc}`, `-${o}px -${o}px 0 ${oc}`
    );
  }
  if (shadow > 0) shadows.push(`${shadow * scale}px ${shadow * scale}px 0 rgba(0,0,0,.55)`);

  overlay.style.left = `${left}px`;
  overlay.style.top = `${top}px`;
  overlay.style.maxWidth = `${bandPx}px`;
  overlay.style.fontFamily = `'${$('subs-font').value}', 'Microsoft YaHei', sans-serif`;
  overlay.style.fontSize = `${(size * scale).toFixed(1)}px`;
  overlay.style.fontWeight = $('subs-bold').value === '1' ? '700' : '400';
  overlay.style.color = $('subs-color').value;
  overlay.style.textShadow = shadows.join(', ');
  overlay.classList.toggle('with-box', $('subs-bg').value === 'box');
  overlay.dataset.bandW = String(Math.round(bandPx));

  // 文本：试听时逐句同步 → 否则显示当前页讲解词开头 / 固定示例
  if (liveText !== null) {
    overlay.textContent = liveText;
  } else {
    const raw = (editor.scripts[editor.current] || '').trim();
    overlay.textContent = raw
      ? raw.slice(0, 18) + (raw.length > 18 ? '…' : '')
      : '字幕样式预览 Sample';
  }
}

function initSubsDrag() {
  const overlay = $('subs-overlay');
  let dragging = false;

  // 悬停/拖拽时显示限定区域（虚线框铺满整个带宽）
  const showBand = show => {
    if (show) {
      overlay.style.minWidth = (overlay.dataset.bandW || 0) + 'px';
      overlay.classList.add('show-band');
    } else if (!dragging) {
      overlay.style.minWidth = '0';
      overlay.classList.remove('show-band');
    }
  };
  overlay.addEventListener('mouseenter', () => showBand(true));
  overlay.addEventListener('mouseleave', () => showBand(false));

  overlay.addEventListener('pointerdown', e => {
    if (!$('subs-enabled').checked) return;
    dragging = true;
    overlay.setPointerCapture(e.pointerId);
    overlay.classList.add('dragging', 'show-band');
    overlay.style.minWidth = (overlay.dataset.bandW || 0) + 'px';
    e.preventDefault();
  });
  overlay.addEventListener('pointermove', e => {
    if (!dragging) return;
    const r = slideContentClientRect();
    subsPosition.x = clamp01((e.clientX - r.left) / r.width);
    subsPosition.y = clamp01((e.clientY - r.top) / r.height);
    updateSubsOverlay();
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    overlay.classList.remove('dragging');
    scheduleSave();
  };
  overlay.addEventListener('pointerup', endDrag);
  overlay.addEventListener('pointercancel', endDrag);
}

function setVolumeLabel(v) {
  $('music-volume-label').textContent = Math.round(v * 100) + '%';
}

function setSaveState(text) {
  $('editor-save-state').textContent = text;
}

function scheduleSave() {
  if (!editor.id) return;
  setSaveState('未保存…');
  if (editor.saveTimer) clearTimeout(editor.saveTimer);
  editor.saveTimer = setTimeout(() => saveDraft(true), 800);
}

async function saveDraft(silent = true) {
  if (!editor.id) return null;
  commitScript();
  if (editor.saveTimer) { clearTimeout(editor.saveTimer); editor.saveTimer = null; }
  setSaveState('保存中…');
  try {
    const data = await fetchJson(`${API}/api/projects/${editor.id}/scripts`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scripts: editor.scripts,
        options: collectOptions(),
        projectName: $('editor-name').value,
      }),
    });
    setSaveState(`已保存 ${new Date().toLocaleTimeString()} · ${data.filledCount}/${data.slideCount} 页已填写`);
    return data;
  } catch (err) {
    setSaveState('保存失败');
    if (!silent) alert('保存失败: ' + err.message);
    return null;
  }
}

// ── 编辑台：AI 生成 ─────────────────────────────────────────────────────────

async function generateScripts(index = null) {
  const provider = $('ai-provider').value;
  const p = options && options.providers.find(x => x.id === provider);
  if (editor.inputType === 'images' && p && !p.vision) {
    alert('图片项目需要用 OpenAI 或 Claude（能看图）来生成讲解词');
    return;
  }

  const isAll = index === null;
  if (isAll && editor.scripts.some(s => (s || '').trim()) &&
      !confirm('「AI 一键生成」会覆盖所有页的讲解词（包括已手写的内容），继续吗？')) {
    return;
  }

  if (!await saveDraft(false)) return;

  const btn = isAll ? $('gen-all') : $('gen-one');
  const orig = btn.textContent;
  btn.disabled = true;
  btn.classList.add('loading');
  btn.textContent = isAll ? 'AI 生成中…（页数多时需 1–2 分钟）' : '生成本页中…';

  try {
    const result = await fetchJson(`${API}/api/projects/${editor.id}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider,
        style: $('ai-style').value || 'standard',
        targetSeconds: Number($('target-seconds').value) || 0,
        index,
      }),
    });
    editor.scripts = (result.scripts || []).slice();
    editor.scriptsZh = (result.scriptsZh || []).slice();
    while (editor.scripts.length < editor.slideCount) editor.scripts.push('');
    while (editor.scriptsZh.length < editor.slideCount) editor.scriptsZh.push('');
    showSlide(editor.current);
    setSaveState('AI 已填充，可逐页检查修改');
  } catch (err) {
    alert('AI 生成失败: ' + friendlyFetchError(err));
  } finally {
    btn.disabled = false;
    btn.classList.remove('loading');
    btn.textContent = orig;
  }
}

// ── 编辑台：AI 配图 ─────────────────────────────────────────────────────────

async function generateImages(index = null) {
  const isAll = index === null;
  if (isAll && !editor.scripts.some(s => (s || '').trim())) {
    alert('AI 配图按每页讲解词生成画面：请先填写讲解词，或点「AI 一键生成全部」');
    return;
  }
  if (isAll && !confirm('将为所有已填写讲解词的页面生成 AI 配图，现有画面会被替换，继续吗？')) {
    return;
  }

  if (!await saveDraft(false)) return;

  const btn = isAll ? $('gen-images-all') : $('gen-images-one');
  const orig = btn.textContent;
  btn.disabled = true;
  btn.classList.add('loading');
  btn.textContent = isAll ? 'AI 配图生成中…（每页 5–20 秒）' : '配图生成中…';

  try {
    const result = await fetchJson(`${API}/api/projects/${editor.id}/generate-images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ index, provider: $('ai-provider').value || undefined }),
    });
    editor.imgToken = Date.now();
    if (result.slides) editor.slides = result.slides;
    buildSlideList();
    showSlide(editor.current);
    setSaveState('AI 配图已更新');
  } catch (err) {
    alert('AI 配图失败: ' + friendlyFetchError(err));
  } finally {
    btn.disabled = false;
    btn.classList.remove('loading');
    btn.textContent = orig;
  }
}

// ── 编辑台：中→英 翻译 ──────────────────────────────────────────────────────

async function translateScripts(index = null) {
  const isAll = index === null;
  const texts = isAll ? editor.scripts : [editor.scripts[index]];
  if (!texts.some(s => (s || '').trim())) {
    alert(isAll ? '还没有讲解词可翻译：先填写内容（中文即可）' : '本页讲解词为空，先写点内容');
    return;
  }
  if (isAll && !confirm('把所有已填写的讲稿翻译成英文配音稿？中文原文会被英文替换，继续吗？')) {
    return;
  }

  if (!await saveDraft(false)) return;

  const btn = isAll ? $('translate-all') : $('translate-one');
  const orig = btn.textContent;
  btn.disabled = true;
  btn.classList.add('loading');
  btn.textContent = isAll ? '翻译中…' : '翻译中…';

  try {
    const result = await fetchJson(`${API}/api/projects/${editor.id}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ index, provider: $('ai-provider').value || undefined }),
    });
    editor.scripts = (result.scripts || []).slice();
    editor.scriptsZh = (result.scriptsZh || []).slice();
    while (editor.scripts.length < editor.slideCount) editor.scripts.push('');
    while (editor.scriptsZh.length < editor.slideCount) editor.scriptsZh.push('');
    showSlide(editor.current);
    setSaveState('已翻译为英文配音稿，可直接试听');
  } catch (err) {
    alert('翻译失败: ' + friendlyFetchError(err));
  } finally {
    btn.disabled = false;
    btn.classList.remove('loading');
    btn.textContent = orig;
  }
}

// ── 编辑台：试听 ────────────────────────────────────────────────────────────

/** 试听字幕的逐句同步状态（当前页的句级 cue 列表）。 */
function stopLiveSubs() {
  if (editor.audio) {
    editor.audio.pause();
  }
  editor.pageCues = null;
  updateSubsOverlay();
}

function startLiveSubs(cues) {
  editor.pageCues = Array.isArray(cues) && cues.length ? cues : null;
  if (!editor.pageCues || !editor.audio) return;
  const sync = () => {
    if (!editor.pageCues || !editor.audio) return;
    const t = editor.audio.currentTime;
    let current = null;
    for (const c of editor.pageCues) {
      if (t >= c.start && t < c.end) { current = c; break; }
    }
    // 句间小空隙保留上一句，避免闪烁
    updateSubsOverlay(current ? current.text : (editor._lastCueText || null));
    if (current) editor._lastCueText = current.text;
  };
  editor.audio.addEventListener('timeupdate', sync);
  editor.audio.addEventListener('ended', () => {
    editor.pageCues = null;
    editor._lastCueText = null;
    updateSubsOverlay();
  });
}

/** 音源切换：填充对应音色列表，并切换语速字段（edge 用 rate，kokoro 用 speed）。 */
function applyVoiceProvider(provider) {
  const isKokoro = provider === 'kokoro';
  const list = isKokoro ? (options?.kokoroVoices || []) : (options?.voices || []);
  if (list.length) {
    $('voice').innerHTML = list.map(v => `<option value="${v.id}">${v.label}</option>`).join('');
  }
  $('rate').classList.toggle('hidden', isKokoro);
  $('kokoro-speed').classList.toggle('hidden', !isKokoro);
}

async function previewSlide() {
  commitScript();
  const text = (editor.scripts[editor.current] || '').trim();
  if (!text) { alert('本页还没有讲解词，先写点内容再试听'); return; }

  const btn = $('preview-slide');
  btn.disabled = true;
  btn.textContent = '生成配音中…';
  const isKokoro = $('voice-provider').value === 'kokoro';
  try {
    const body = JSON.stringify({
      index: editor.current,
      text,
      voice: $('voice').value,
      rate: $('rate').value,
      voiceProvider: $('voice-provider').value,
      ...(isKokoro ? { kokoroSpeed: Number($('kokoro-speed').value) || 1.0 } : {}),
    });
    const [audioRes, cuesRes] = await Promise.all([
      fetch(`${API}/api/projects/${editor.id}/preview-audio`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      }),
      fetch(`${API}/api/projects/${editor.id}/preview-cues`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      }).catch(() => null),
    ]);
    if (!audioRes.ok) {
      const d = await audioRes.json().catch(() => ({}));
      throw new Error(d.error || `试听失败 (HTTP ${audioRes.status})`);
    }
    let cues = null;
    if (cuesRes && cuesRes.ok) {
      cues = (await cuesRes.json()).cues || null;
    }
    if (editor.audio) { editor.audio.pause(); URL.revokeObjectURL(editor.audio.src); }
    editor._lastCueText = null;
    editor.audio = new Audio(URL.createObjectURL(await audioRes.blob()));
    startLiveSubs(cues);
    editor.audio.play();
  } catch (err) {
    alert(friendlyFetchError(err));
  } finally {
    btn.disabled = false;
    btn.textContent = '🔊 试听本页';
  }
}

async function previewVoice() {
  const btn = $('preview-voice');
  btn.disabled = true;
  btn.textContent = '生成中…';
  const isKokoro = $('voice-provider').value === 'kokoro';
  try {
    const params = new URLSearchParams({
      voice: $('voice').value,
      provider: $('voice-provider').value,
      ...(isKokoro ? { speed: $('kokoro-speed').value || '1.0' } : {}),
    });
    const res = await fetch(`${API}/api/voice-preview?${params}`);
    if (!res.ok) throw new Error(`试听失败 (HTTP ${res.status})`);
    new Audio(URL.createObjectURL(await res.blob())).play();
  } catch (err) {
    alert(friendlyFetchError(err));
  } finally {
    btn.disabled = false;
    btn.textContent = '试听';
  }
}

// ── 编辑台：合成视频 ────────────────────────────────────────────────────────

async function startRender() {
  const saved = await saveDraft(false);
  if (!saved) return;

  if (saved.filledCount < saved.slideCount) {
    alert(`还有 ${saved.slideCount - saved.filledCount} 页没写讲解词（空白的页无法控制时长），请补全后再合成。`);
    return;
  }

  try {
    const p = await fetchJson(`${API}/api/projects/${editor.id}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    setRenderArea(p);
    startPolling('render');
  } catch (err) {
    alert(friendlyFetchError(err));
  }
}

function updateRenderProgress(p) {
  $('render-progress').classList.remove('hidden');
  $('result-area').classList.add('hidden');
  $('status-error').classList.add('hidden');
  $('progress-fill').style.width = (p.progress || 0) + '%';
  $('progress-text').textContent = (p.progress || 0) + '%';
  $('status-message').textContent = p.message || '';
}

function setRenderArea(p) {
  const renderBtn = $('render-btn');

  if (p.status === 'generating' || p.status === 'running' || p.status === 'pending') {
    renderBtn.disabled = true;
    renderBtn.textContent = p.status === 'generating' ? 'AI 生成讲解词中…' : '合成中…';
    updateRenderProgress(p);
    return;
  }

  renderBtn.disabled = false;
  renderBtn.textContent = p.status === 'done' ? '重新合成视频' : '开始合成视频';

  if (p.status === 'done' && p.videoUrl) {
    $('render-progress').classList.add('hidden');
    $('result-area').classList.remove('hidden');
    $('result-video').src = API + p.videoUrl + '?t=' + Date.now();
    $('result-meta').textContent = [
      p.videoName,
      p.sizeMB ? `${p.sizeMB} MB` : '',
      p.exportPath ? `已保存: ${p.exportPath}` : '',
    ].filter(Boolean).join(' · ');
    const dl = $('download-link');
    dl.href = API + (p.downloadUrl || p.videoUrl);
    dl.download = p.videoName || 'video.mp4';
    return;
  }

  if (p.status === 'error') {
    $('result-area').classList.add('hidden');
    $('render-progress').classList.remove('hidden');
    $('progress-fill').style.width = '0%';
    $('progress-text').textContent = '';
    $('status-message').textContent = p.message || '合成失败';
    $('status-error').textContent = p.error || '未知错误';
    $('status-error').classList.remove('hidden');
    return;
  }

  // uploaded / editing：隐藏进度与结果
  $('render-progress').classList.add('hidden');
  $('result-area').classList.add('hidden');
}

async function saveVideoToLocal() {
  const dl = $('download-link');
  if (!dl.href) return;

  const btn = $('download-btn');
  btn.disabled = true;
  btn.textContent = '下载中…';
  try {
    const res = await fetch(dl.href);
    if (!res.ok) throw new Error('下载失败: HTTP ' + res.status);
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = dl.download || 'video.mp4';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);
    btn.textContent = '已保存到下载文件夹';
  } catch (err) {
    alert('保存失败: ' + err.message);
    btn.textContent = '保存视频到本地';
  } finally {
    btn.disabled = false;
  }
}

// ── 历史项目 ────────────────────────────────────────────────────────────────

async function loadProjects() {
  try {
    const data = await fetchJson(`${API}/api/projects`);
    const el = $('recent-projects');
    if (!data.projects || data.projects.length === 0) {
      el.innerHTML = '<p class="history-empty">暂无项目</p>';
      return;
    }

    el.innerHTML = data.projects.map(j => `
      <div class="recent-job-item ${j.status}" data-id="${j.id}">
        <span class="recent-job-name">${escapeHtml(j.projectName || j.videoName || j.id)}</span>
        <span class="recent-job-meta">${STATUS_LABEL[j.status] || j.status}${j.sizeMB ? ` · ${j.sizeMB} MB` : ''}</span>
      </div>
    `).join('');

    el.querySelectorAll('.recent-job-item').forEach(item => {
      item.addEventListener('click', () => openEditor(item.dataset.id));
    });
  } catch { /* ignore */ }
}

// ── 设置：自定义模型 ────────────────────────────────────────────────────────

let settingsData = { custom: [], builtin: [] };

async function openSettings() {
  $('settings-modal').classList.remove('hidden');
  resetProviderForm();
  await refreshSettings();
}

function closeSettings() {
  $('settings-modal').classList.add('hidden');
}

async function refreshSettings() {
  try {
    settingsData = await fetchJson(`${API}/api/settings`);
  } catch (err) {
    alert('读取设置失败: ' + friendlyFetchError(err));
    return;
  }
  renderCustomProviders();
  renderBuiltinProviders();
}

function renderCustomProviders() {
  const el = $('custom-provider-list');
  if (!settingsData.custom.length) {
    el.innerHTML = '<p class="hint">还没有自定义模型。任何 OpenAI 兼容接口（硅基流动、通义、Kimi、本地 Ollama 等）都可以用下方表单接入。</p>';
    return;
  }
  el.innerHTML = settingsData.custom.map(p => `
    <div class="cp-item" data-id="${escapeHtml(p.id)}">
      <div class="cp-info">
        <strong>${escapeHtml(p.label)}</strong>
        <span class="hint">${escapeHtml(p.model)} · ${escapeHtml(p.baseUrl)}${p.supportsVision ? ' · 支持看图' : ''}${p.envConfigured ? '' : ' · 未配 Key'}</span>
      </div>
      <span class="file-actions">
        <button type="button" class="file-btn" data-act="edit" data-id="${escapeHtml(p.id)}" title="编辑">✎</button>
        <button type="button" class="file-btn danger" data-act="del" data-id="${escapeHtml(p.id)}" title="删除">✕</button>
      </span>
    </div>
  `).join('');
  el.querySelectorAll('.file-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const p = settingsData.custom.find(x => x.id === id);
      if (!p) return;
      if (btn.dataset.act === 'del') {
        if (!confirm(`确定删除自定义模型「${p.label}」？`)) return;
        try {
          await fetchJson(`${API}/api/settings/providers/${id}`, { method: 'DELETE' });
          await refreshSettings();
          await loadOptions();
        } catch (err) {
          alert('删除失败: ' + friendlyFetchError(err));
        }
      } else {
        fillProviderForm(p);
      }
    });
  });
}

function renderBuiltinProviders() {
  const el = $('builtin-list');
  el.innerHTML = settingsData.builtin.map(p => `
    <div class="cp-item" data-id="${p.id}">
      <div class="cp-info">
        <strong>${escapeHtml(p.label)}</strong>
        <span class="hint">${p.vision ? '支持看图' : '文字'} · Key：${p.keySource === '设置' ? '已配置（设置）' : p.keySource === '.env' ? '已配置（.env）' : '未配置'}</span>
      </div>
      <span class="builtin-key-row">
        <input type="password" class="builtin-key-input" data-id="${p.id}" placeholder="填写或更新 Key" autocomplete="off">
        <button type="button" class="file-btn builtin-key-save" data-id="${p.id}" title="保存 Key">💾</button>
      </span>
    </div>
  `).join('');
  el.querySelectorAll('.builtin-key-save').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const input = el.querySelector(`.builtin-key-input[data-id="${id}"]`);
      if (!input.value.trim()) { alert('请输入 API Key（留空保存无意义）'); return; }
      try {
        await fetchJson(`${API}/api/settings/builtin-keys`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ providerId: id, apiKey: input.value.trim() }),
        });
        input.value = '';
        await refreshSettings();
        await loadOptions();
      } catch (err) {
        alert('保存失败: ' + friendlyFetchError(err));
      }
    });
  });
}

function fillProviderForm(p) {
  $('cp-id').value = p.id;
  $('cp-label').value = p.label;
  $('cp-model').value = p.model;
  $('cp-base-url').value = p.baseUrl;
  $('cp-api-key').value = '';
  $('cp-vision').checked = !!p.supportsVision;
  $('cp-save').textContent = '保存修改';
  $('cp-cancel').classList.remove('hidden');
}

function resetProviderForm() {
  $('cp-id').value = '';
  $('custom-provider-form').reset();
  $('cp-save').textContent = '添加模型';
  $('cp-cancel').classList.add('hidden');
}

async function saveProviderForm(e) {
  e.preventDefault();
  const body = {
    id: $('cp-id').value || undefined,
    label: $('cp-label').value.trim(),
    model: $('cp-model').value.trim(),
    baseUrl: $('cp-base-url').value.trim(),
    apiKey: $('cp-api-key').value.trim(),
    supportsVision: $('cp-vision').checked,
  };
  try {
    await fetchJson(`${API}/api/settings/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    resetProviderForm();
    await refreshSettings();
    await loadOptions();
  } catch (err) {
    alert('保存失败: ' + friendlyFetchError(err));
  }
}

// ── 初始化 ──────────────────────────────────────────────────────────────────

async function loadOptions() {
  try {
    options = await fetchJson(`${API}/api/options`);
    // Saving a model in settings refreshes all dropdowns. Keep the draft's
    // current voice, subtitle and rendering selections during that refresh.
    if (editor.id && editor.optionsLoaded) {
      editor.options = collectOptions();
      editor.optionsLoaded = false;
    }

    $('voice-provider').innerHTML = (options.voiceProviders || [{ id: 'edge-tts', label: 'Edge 云端（免费）' }])
      .map(p => `<option value="${p.id}">${p.label}</option>`).join('');
    $('kokoro-speed').innerHTML = (options.kokoroSpeeds || [])
      .map(s => `<option value="${s.id}">${s.label}</option>`).join('');
    $('voice').innerHTML = options.voices.map(v =>
      `<option value="${v.id}">${v.label}</option>`
    ).join('');
    $('rate').innerHTML = options.rates.map(r =>
      `<option value="${r.id}">${r.label}</option>`
    ).join('');
    $('transition').innerHTML = options.transitions.map(t =>
      `<option value="${t.id}">${t.label}</option>`
    ).join('');
    $('music').innerHTML =
      '<option value="">无背景音乐</option>' +
      options.music.map(m => `<option value="${m.id}">${m.label}</option>`).join('');
    $('music').value = 'calm';
    $('ai-provider').innerHTML = options.providers.map(p =>
      `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}${p.envConfigured ? ' ✓' : ''}</option>`
    ).join('');
    $('ai-style').innerHTML = options.styles.map(s =>
      `<option value="${s.id}">${s.label} · ${s.description}</option>`
    ).join('');

    // 字幕样式预设与字体（服务端 lib/subtitles.js 定义）
    $('subs-preset').innerHTML = (options.subtitlePresets || []).map(p =>
      `<option value="${p.id}">${p.label}</option>`
    ).join('');
    $('subs-font').innerHTML = (options.subtitleFonts || []).map(f =>
      `<option value="${f.id}">${f.label}</option>`
    ).join('');

    // 主界面「一键生成」的模型与风格
    $('auto-provider').innerHTML =
      '<option value="">— 选择模型 —</option>' +
      options.providers.map(p =>
        `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}${p.envConfigured ? ' ✓' : ''}</option>`
      ).join('');
    $('auto-style').innerHTML = options.styles.map(s =>
      `<option value="${s.id}">${s.label}</option>`
    ).join('');

    checkBackendHealth();
    loadProjects();
    // 打开编辑台早于本函数完成时，选项下拉刚就绪，补一次回填
    if (editor.id) loadOptionsIntoEditor();
  } catch (err) {
    const banner = $('dep-banner');
    banner.classList.remove('hidden', 'ok');
    banner.textContent = '界面初始化失败: ' + err.message;
  }
}

async function checkBackendHealth() {
  const banner = $('dep-banner');
  try {
    const res = await fetch(`${API}/api/health`);
    if (!res.ok) throw new Error('后端未响应');
    const health = await res.json();

    if (!health.ok) {
      banner.classList.remove('hidden', 'ok');
      banner.innerHTML = `后端缺少依赖: <strong>${health.missing.join(', ')}</strong> — 请在项目 .env 配置 FFMPEG_PATH 等路径后运行 <code>node server.js</code> 重启`;
    } else {
      banner.classList.add('ok');
      banner.textContent = `后端就绪 · FFmpeg ${health.deps.ffmpeg ? 'OK' : '缺'} · TTS ${health.deps.edgeTts ? 'OK' : '缺'} · ${health.deps.soffice ? 'LibreOffice OK' : 'PPT 出图需 LibreOffice 或 Windows 版 PowerPoint'}`;
      setTimeout(() => banner.classList.add('hidden'), 4000);
    }
  } catch {
    banner.classList.remove('hidden', 'ok');
    banner.innerHTML = '无法连接后端。请先运行: <code>node server.js</code>，再通过 <a href="http://localhost:3765" style="color:#fff">http://localhost:3765</a> 访问（不要直接打开 HTML 文件）';
  }
}

// ── 事件绑定 ────────────────────────────────────────────────────────────────

$('submit-auto').addEventListener('click', () => handleSubmit('auto'));
$('submit-edit').addEventListener('click', () => handleSubmit('edit'));
$('editor-back').addEventListener('click', async () => {
  if (editor.saveTimer && !await saveDraft(false)) return;
  if (editor.audio) editor.audio.pause();
  showView('upload');
});
$('save-draft').addEventListener('click', () => saveDraft(false));

document.querySelectorAll('input[name="inputType"]').forEach(r => {
  r.addEventListener('change', () => switchInputType(r.value));
});
$('pick-ppt').addEventListener('click', () => $('pptx-input').click());
$('pptx-input').addEventListener('change', e => {
  if (e.target.files[0]) { pptFile = e.target.files[0]; renderPptList(); }
});
$('pick-images').addEventListener('click', () => $('images-input').click());
$('images-input').addEventListener('change', e => {
  addImageFiles([...e.target.files]);
  e.target.value = ''; // 允许再次选择同一文件继续追加
});
setupDropzone('drop-ppt', files => {
  const ppt = files.find(f => f.name.toLowerCase().endsWith('.pptx'));
  if (ppt) { pptFile = ppt; renderPptList(); } else alert('请上传 .pptx 文件');
});
setupDropzone('drop-images', files => addImageFiles(files));

$('editor-name').addEventListener('input', scheduleSave);
$('script-input').addEventListener('input', () => {
  commitScript();
  $('char-count').textContent = charCount($('script-input').value) + ' 字';
  updateSlideBadges();
  scheduleSave();
});
$('prev-slide').addEventListener('click', () => selectSlide(editor.current - 1));
$('next-slide').addEventListener('click', () => selectSlide(editor.current + 1));

['voice', 'rate', 'transition', 'resolution', 'music', 'ai-style', 'ai-provider', 'kokoro-speed', 'kenburns'].forEach(id => {
  $(id).addEventListener('change', scheduleSave);
});
$('music-volume').addEventListener('input', () => setVolumeLabel(Number($('music-volume').value) / 100));
$('music-volume').addEventListener('change', scheduleSave);

// 字幕设置
$('subs-enabled').addEventListener('change', () => {
  updateSubsUIState();
  updateSubsOverlay();
  scheduleSave();
});
['subs-preset', 'subs-font', 'subs-bg', 'subs-bold', 'subs-color', 'subs-outline-color'].forEach(id => {
  $(id).addEventListener('change', () => {
    if (id === 'subs-preset') applySubsPreset($('subs-preset').value);
    updateSubsOverlay();
    scheduleSave();
  });
});
$('subs-size').addEventListener('input', () => {
  $('subs-size-label').textContent = $('subs-size').value;
  updateSubsOverlay();
});
$('subs-size').addEventListener('change', scheduleSave);
$('subs-width').addEventListener('input', () => {
  $('subs-width-label').textContent = $('subs-width').value + '%';
  updateSubsOverlay();
});
$('subs-width').addEventListener('change', scheduleSave);
$('subs-outline').addEventListener('input', () => {
  $('subs-outline-label').textContent = $('subs-outline').value;
  updateSubsOverlay();
});
$('subs-outline').addEventListener('change', scheduleSave);
$('resolution').addEventListener('change', updateSubsOverlay);
$('slide-preview').addEventListener('load', () => updateSubsOverlay());
window.addEventListener('resize', () => updateSubsOverlay());
initSubsDrag();

$('gen-all').addEventListener('click', () => generateScripts(null));
$('gen-one').addEventListener('click', () => generateScripts(editor.current));
$('gen-images-all').addEventListener('click', () => generateImages(null));
$('gen-images-one').addEventListener('click', () => generateImages(editor.current));
$('translate-all').addEventListener('click', () => translateScripts(null));
$('translate-one').addEventListener('click', () => translateScripts(editor.current));
$('voice-provider').addEventListener('change', e => {
  applyVoiceProvider(e.target.value);
  scheduleSave();
});
$('preview-slide').addEventListener('click', previewSlide);
$('preview-voice').addEventListener('click', previewVoice);

$('render-btn').addEventListener('click', startRender);
$('download-btn').addEventListener('click', saveVideoToLocal);

$('open-settings').addEventListener('click', openSettings);
$('settings-close').addEventListener('click', closeSettings);
$('settings-modal').addEventListener('click', e => {
  if (e.target === $('settings-modal')) closeSettings();
});
$('custom-provider-form').addEventListener('submit', saveProviderForm);
$('cp-cancel').addEventListener('click', resetProviderForm);

loadOptions();
