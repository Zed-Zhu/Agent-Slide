/* AgentSlide 主窗口 */
const A = window.agentslide;
const { SlideFrame, sigOf, sizeOf } = window.FrameHost;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
};

const COLORS = { yellow: '#e0a800', green: '#28a745', blue: '#0a84ff', pink: '#e8368f', red: '#e5372c' };
const PAGINATE_MD = [['auto', '自动（--- 分隔，否则按 # / ## 标题）'], ['headings', '按 # / ## 标题分页'], ['separator', '只按 --- 分隔'], ['overflow', '只在放不下时分页'], ['none', '不分页（区域内滚动）']];
const PAGINATE_HTML = [['auto', '自动（多个 section 逐个翻，否则按屏高切）'], ['sections', '按 section / .slide 翻页'], ['scroll', '按屏高切页'], ['none', '不分页（可滚动）']];
const TYPE_LABEL = { markdown: 'MD', html: 'HTML', code: '代码', video: '视频', image: '图片' };

const S = {
  info: null, b: null, dir: null, cur: { i: 0, page: 0 }, counts: {}, annotate: 'text', showAnn: true,
  sideTab: 'comments', cmScope: 'page', showResolved: true, missing: null, focus: null, pending: null, color: 'yellow',
  stage: null, thumbs: new Map(), sel: new Set(), navFollow: true, runs: new Map(), presenting: false,
};

// ---------------- 工具 ----------------
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), ms);
}
async function safe(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast('出错：' + (e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 4000); throw e; }
}
function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  return new Date(iso).toLocaleDateString();
}
const slides = () => (S.b ? S.b.deck.slides : []);
const curSlide = () => slides()[S.cur.i];
const layoutOf = (slide) => S.b.layouts.find((l) => l.id === slide.layout) || S.b.layouts[0];
const regionsOf = (L) => { const o = []; for (const r of L.areas) for (const n of r.trim().split(/\s+/)) if (n !== '.' && n !== 'title' && !o.includes(n)) o.push(n); return o; };
const isDirectHtml = (s) => s.blocks.length === 1 && s.blocks[0].type === 'html' && s.layout === 'bleed';
const presetName = (size) => { for (const [k, [w, hh]] of Object.entries(S.b.presets)) if (w === size.width && hh === size.height) return k; return 'custom'; };
function numberedComments() {
  return S.b.comments.map((c, i) => ({ ...c, n: i + 1 }));
}

// ---------------- 文稿库 ----------------
async function showHome() {
  commitPopover();
  S.dir = null;
  S.b = null;
  destroyStage();
  clearThumbs();
  $('#editor').hidden = true;
  $('#home').hidden = false;
  document.title = 'AgentSlide';
  renderMcp();
  clearInterval(mcpTimer);
  mcpTimer = setInterval(renderMcp, 3000);
  A.updateState({ dir: null });
  const list = await A.listDecks();
  const grid = $('#deck-grid');
  grid.querySelectorAll('.slide-frame').forEach((f) => f.remove());
  grid.innerHTML = '';
  $('#home-empty').hidden = list.length > 0;
  for (const d of list) {
    const thumb = h('div', { class: 'deck-thumb', style: { aspectRatio: `${d.size.width} / ${d.size.height}` } });
    const card = h('div', { class: 'deck-card', 'data-dir': d.dir, onclick: () => openDeck(d.dir) },
      thumb,
      h('div', { class: 'deck-meta' }, h('strong', { text: d.title }), h('span', { text: `${d.slides} 页 · ${d.size.width}×${d.size.height} · ${ago(d.updatedAt)}` })),
      d.openComments ? h('span', { class: 'pill badge', text: d.openComments, title: '未解决评论' }) : null,
      h('button', { class: 'del', text: '移到废纸篓', onclick: async (e) => { e.stopPropagation(); if (await A.deleteDeck(d.dir)) showHome(); } }));
    grid.append(card);
    // 首页缩略图
    A.loadDeck(d.dir).then((b) => {
      const s = b.deck.slides[0];
      if (!s) { thumb.append(h('div', { class: 'stage-empty', text: '空白文稿' })); return; }
      const size = sizeOf(b, s);
      const f = new SlideFrame({ port: S.info.port, dir: d.dir, slide: s, size, mode: 'thumb', page: 0, sig: sigOf(b, s), lazy: true });
      thumb.append(f.el);
      const fit = () => f.setScale(thumb.clientWidth / size.width);
      requestAnimationFrame(fit);
      new ResizeObserver(fit).observe(thumb);
    }).catch(() => {});
  }
}

// ---------------- 已连接服务 ----------------
let mcpTimer = null;
async function renderMcp() {
  if ($('#home').hidden) return;
  let st;
  try { st = await A.mcpStatus(); } catch { return; }
  const on = $('#mcp-online');
  on.innerHTML = '';
  if (st.online.length) {
    on.append(h('div', { class: 'svc-sub', text: `在线 · ${st.online.length} 个会话` }));
    for (const c of st.online) {
      const detail = [c.version ? 'v' + c.version : null, c.lastTool ? `最近调用 ${c.lastTool} · ${ago(c.lastSeen)}` : `连接于 ${ago(c.startedAt)}，还没有调用`, c.calls ? `共 ${c.calls} 次调用` : null].filter(Boolean).join(' · ');
      on.append(h('div', { class: 'svc' }, h('span', { class: 'dot on' }), h('div', {}, h('b', { text: c.name + (c.adapt ? '（适配任务）' : '') }), h('small', { text: detail }), c.cwd ? h('small', { text: c.cwd }) : null)));
    }
  } else {
    on.append(h('div', { class: 'svc-empty', text: '当前没有 Agent 会话连着 AgentSlide。Agent 启动并加载 MCP 后会出现在这里。' }));
  }
  const cf = $('#mcp-configured');
  cf.innerHTML = '';
  if (st.configured.length) {
    cf.append(h('div', { class: 'svc-sub', text: '已配置' }));
    const byApp = {};
    for (const c of st.configured) (byApp[c.app] = byApp[c.app] || []).push(c);
    for (const [app, list] of Object.entries(byApp)) {
      const stale = list.some((x) => x.stale);
      const live = st.online.some((o) => o.name === app);
      cf.append(h('div', { class: 'svc' }, h('span', { class: 'dot' + (stale ? ' warn' : live ? ' on' : '') }),
        h('div', {}, h('b', { text: app }), ...list.map((x) => h('small', { text: `${x.file}${x.scope ? ' · ' + x.scope : ''}${x.stale ? ' · ⚠️ 指向旧版路径，需要更新' : ''}` })))));
    }
  }
  $('#mcp-setup').open = !st.configured.length && !st.online.length;
}

// ---------------- 打开文稿 ----------------
async function openDeck(dir, slideId, page) {
  commitPopover();
  const b = await safe(() => A.openDeck(dir));
  S.dir = dir;
  S.b = b;
  S.counts = {};
  S.sel = new Set();
  S.undo = null;
  S.focus = null;
  S.missing = null;
  const comp = $('#cm-compose');
  if (comp) comp.parentNode.innerHTML = '';
  clearThumbs();
  destroyStage();
  clearInterval(mcpTimer);
  $('#home').hidden = true;
  $('#editor').hidden = false;
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  document.title = b.deck.title + ' — AgentSlide';
  let i = 0;
  if (slideId) i = Math.max(0, b.deck.slides.findIndex((s) => s.id === slideId));
  S.cur = { i, page: page || 0 };
  renderAll();
}

async function reload(why) {
  if (!S.dir) return;
  let b;
  try { b = await A.loadDeck(S.dir); } catch { return showHome(); }
  const prevId = curSlide() && curSlide().id;
  S.b = b;
  // 当前页被删或移动：按 id 找回
  let i = b.deck.slides.findIndex((s) => s.id === prevId);
  if (i < 0) i = Math.min(S.cur.i, b.deck.slides.length - 1);
  S.cur.i = Math.max(0, i);
  document.title = b.deck.title + ' — AgentSlide';
  renderAll();
}

function renderAll() {
  renderTopbar();
  if (window.renderVersionChip) renderVersionChip();
  if (window.renderJobBanner) renderJobBanner();
  renderNav();
  renderStage();
  renderSide();
  pushState();
}

function pushState() {
  const s = curSlide();
  A.updateState({ dir: S.dir, deckTitle: S.b && S.b.deck.title, slideId: s ? s.id : null, slideIndex: S.cur.i + 1, page: S.cur.page, pageCount: s ? S.counts[s.id] || null : null });
}

// ---------------- 顶栏 ----------------
function renderTopbar() {
  const d = S.b.deck;
  const t = $('#deck-title');
  if (document.activeElement !== t) t.value = d.title;
  const sel = $('#size-select');
  sel.innerHTML = '';
  const cur = presetName(d.size);
  for (const [k, [w, hh]] of Object.entries(S.b.presets)) sel.append(h('option', { value: k, text: `${k}  ${w}×${hh}` }));
  if (cur === 'custom') sel.append(h('option', { value: 'custom', text: `自定义 ${d.size.width}×${d.size.height}` }));
  sel.append(h('option', { value: '__custom', text: '自定义尺寸…' }));
  sel.value = cur;
  $$('#mode-seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.annotate));
  $('#btn-ann').classList.toggle('on', S.showAnn);
  $('#size-label').textContent = `${d.size.width} × ${d.size.height}`;
  const hints = { text: '选中文字即可划线、评论', rect: '在页面上拖出一个框来评论（适合视频、图片、图表）', off: '浏览模式：可以直接操作页面里的交互' };
  $('#mode-hint').textContent = hints[S.annotate];
}

// ---------------- 缩略图 ----------------
function clearThumbs() { for (const t of S.thumbs.values()) t.frame.destroy(); S.thumbs.clear(); $('#nav').innerHTML = ''; }

function renderNav() {
  const nav = $('#nav');
  const list = slides();
  if (!list.length) {
    clearThumbs();
    nav.append(h('div', { class: 'nav-empty', html: '还没有页面<br>点右上角「＋ 新页面」<br>或把文件拖进来' }));
    return;
  }
  const empty = $('.nav-empty', nav);
  if (empty) empty.remove();
  const cms = numberedComments().filter((c) => c.status !== 'resolved');
  const want = [];
  list.forEach((s, i) => {
    const count = S.counts[s.id] || 1;
    for (let p = 0; p < count; p++) want.push({ s, i, p, count, key: `${s.id}:${p}:${sigOf(S.b, s)}` });
  });
  const keep = new Set(want.map((w) => w.key));
  for (const [k, t] of S.thumbs) if (!keep.has(k)) { t.frame.destroy(); t.el.remove(); S.thumbs.delete(k); }
  let child = nav.firstElementChild;
  for (const w of want) {
    let t = S.thumbs.get(w.key);
    if (!t) t = makeThumb(w);
    // 更新状态
    t.el.classList.toggle('cur', w.i === S.cur.i && w.p === S.cur.page);
    t.el.classList.toggle('sub', w.p > 0);
    t.num.textContent = w.count > 1 ? (w.p === 0 ? `${w.i + 1}` : `${w.i + 1}.${w.p + 1}`) : `${w.i + 1}`;
    t.i = w.i;
    const n = w.p === 0 ? cms.filter((c) => c.slideId === w.s.id).length : 0;
    t.cm.textContent = n || '';
    if (child !== t.el) nav.insertBefore(t.el, child);
    else child = child.nextElementSibling;
  }
  // 只在切页后跟随一次；缩略图懒加载回报页数引起的重绘不滚动（否则用户滚着滚着会被拉回当前页）
  if (S.navFollow) {
    S.navFollow = false;
    const curEl = $('.thumb.cur', nav);
    if (curEl) {
      const r = curEl.getBoundingClientRect(), nr = nav.getBoundingClientRect();
      if (r.top < nr.top || r.bottom > nr.bottom) curEl.scrollIntoView({ block: 'nearest' });
    }
  }
  for (const t of S.thumbs.values()) t.el.classList.toggle('sel', S.sel.has(`${t.slideId}:${t.p}`));
}

function makeThumb(w) {
  const size = sizeOf(S.b, w.s);
  const boxW = 168;
  const box = h('div', { class: 'box', style: { height: Math.round(boxW * size.height / size.width) + 'px' } });
  const frame = new SlideFrame({
    port: S.info.port, dir: S.dir, slide: w.s, size, mode: 'thumb', page: w.p, sig: sigOf(S.b, w.s), lazy: true,
    onMessage: (m) => { if (m.type === 'ready' && w.p === 0) setCount(w.s.id, m.count); },
  });
  frame.setScale(boxW / size.width);
  box.append(frame.el);
  const kinds = [...new Set(w.s.blocks.map((b) => TYPE_LABEL[b.type] || b.type))].join('+');
  if (w.p === 0 && kinds) box.append(h('span', { class: 'kind', text: kinds }));
  const cm = h('span', { class: 'pill cm' });
  box.append(cm);
  const num = h('span', { class: 'num' });
  const el = h('div', { class: 'thumb', draggable: w.p === 0 ? 'true' : 'false' }, num, box);
  const t = { el, frame, num, cm, i: w.i, p: w.p, slideId: w.s.id };
  el.addEventListener('click', (e) => thumbClick(t, e));
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!S.sel.has(`${t.slideId}:${t.p}`)) { S.sel = new Set([`${t.slideId}:${t.p}`]); renderNav(); } thumbMenu(e.clientX, e.clientY); });
  box.append(h('button', { class: 'th-del', title: '删除', text: '×', onclick: (e) => { e.stopPropagation(); if (!S.sel.has(`${t.slideId}:${t.p}`)) S.sel = new Set([`${t.slideId}:${t.p}`]); deleteSelection(); } }));
  if (w.p === 0) {
    el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/agentslide-slide', w.s.id); e.dataTransfer.effectAllowed = 'move'; });
    el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/agentslide-slide')) { e.preventDefault(); el.classList.add('drop-before'); } });
    el.addEventListener('dragleave', () => el.classList.remove('drop-before'));
    el.addEventListener('drop', async (e) => {
      el.classList.remove('drop-before');
      const id = e.dataTransfer.getData('text/agentslide-slide');
      if (!id || id === w.s.id) return;
      e.preventDefault();
      e.stopPropagation();
      const from = slides().findIndex((s) => s.id === id);
      let to = slides().findIndex((s) => s.id === w.s.id);
      if (from < to) to -= 1;
      await safe(() => A.moveSlide(S.dir, id, to + 1));
      await reload();
    });
  }
  S.thumbs.set(w.key, t);
  return t;
}

function setCount(slideId, count) {
  if (!count || S.counts[slideId] === count) return;
  S.counts[slideId] = count;
  const s = curSlide();
  if (s && s.id === slideId) { if (S.cur.page >= count) S.cur.page = count - 1; updatePageLabel(); }
  clearTimeout(setCount.t);
  setCount.t = setTimeout(renderNav, 30);
}

// ---------------- 选择与删除页面 ----------------
let lastClicked = null;
function thumbClick(t, e) {
  const key = `${t.slideId}:${t.p}`;
  if (e.metaKey || e.ctrlKey) {
    if (!S.sel.size) S.sel.add(`${curSlide().id}:${S.cur.page}`);
    S.sel.has(key) ? S.sel.delete(key) : S.sel.add(key);
  } else if (e.shiftKey && lastClicked) {
    const order = [...$('#nav').querySelectorAll('.thumb')].map((el) => [...S.thumbs.values()].find((x) => x.el === el)).filter(Boolean);
    const a = order.findIndex((x) => `${x.slideId}:${x.p}` === lastClicked), b = order.indexOf(t);
    S.sel = new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => `${x.slideId}:${x.p}`));
  } else {
    S.sel.clear();
    lastClicked = key;
    setPos(t.i, t.p);
    return;
  }
  lastClicked = key;
  renderNav();
  if (S.sel.size) toast(`已选 ${S.sel.size} 屏 · ⌫ 删除 · Esc 取消`, 1800);
}
function thumbMenu(x, y) {
  $$('.ctx-menu').forEach((m) => m.remove());
  const n = S.sel.size;
  const m = h('div', { class: 'menu ctx-menu', style: { left: x + 'px', top: y + 'px', position: 'fixed' } },
    h('button', { text: n > 1 ? `删除选中的 ${n} 屏` : '删除这一屏', onclick: () => { m.remove(); deleteSelection(); } }),
    h('button', { text: '删除整页（所有屏）', onclick: () => { m.remove(); const ids = new Set([...S.sel].map((k) => k.split(':')[0])); S.sel = new Set(); for (const id of ids) for (let p = 0; p < (S.counts[id] || 1); p++) S.sel.add(`${id}:${p}`); deleteSelection(); } }),
    h('hr'), h('button', { text: '复制这一页', onclick: () => { m.remove(); duplicateSlide(); } }));
  document.body.append(m);
  setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0);
}
async function deleteSelection() {
  if (!S.dir) return;
  if (!S.sel.size && curSlide()) S.sel.add(`${curSlide().id}:${S.cur.page}`);
  const groups = new Map();
  for (const k of S.sel) { const [id, p] = k.split(':'); if (!groups.has(id)) groups.set(id, []); groups.get(id).push(+p); }
  const whole = [], partial = [];
  for (const [id, pages] of groups) {
    const s = slides().find((x) => x.id === id);
    if (!s) continue;
    const count = S.counts[id] || 1;
    if (pages.length >= count) whole.push(s); else partial.push([s, pages]);
  }
  const nScreens = [...groups.values()].reduce((a, b) => a + b.length, 0);
  const desc = [whole.length ? `${whole.length} 整页` : '', partial.length ? `${partial.reduce((a, [, p]) => a + p.length, 0)} 屏` : ''].filter(Boolean).join(' + ');
  if (!(await A.confirm({ message: `删除 ${desc}？`, detail: '只改动 AgentSlide 库里的副本，你的原始文件不受影响。删除后可以按 ⌘Z 撤销。', ok: '删除' }))) return;
  const snap = await A.snapshotDeck(S.dir);
  try {
    for (const [s, pages] of partial) await removeScreens(s, pages);
    for (const s of whole) await A.deleteSlide(S.dir, s.id);
    S.undo = snap;
    S.sel.clear();
    for (const [s] of partial) delete S.counts[s.id];
    await reload();
    toast(`已删除 ${nScreens} 屏 · ⌘Z 撤销`, 3500);
  } catch (e) {
    toast(cleanMsg(e), 6000);
    await A.restoreDeck(snap);
    await reload();
  }
}
const cleanMsg = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
async function removeScreens(s, pages) {
  const i = slides().findIndex((x) => x.id === s.id);
  if (!S.stage || S.stage.slideId !== s.id) setPos(i, 0);
  const f = S.stage.frame;
  if (!f.ready) await new Promise((r) => { const t = setInterval(() => { if (f.ready) { clearInterval(t); r(); } }, 50); setTimeout(() => { clearInterval(t); r(); }, 8000); });
  const reqId = 'rm' + Date.now();
  const res = await new Promise((resolve) => {
    const on = (e) => { const m = e.data; if (m && m.__ad && m.type === 'removePagesResult' && m.reqId === reqId) { removeEventListener('message', on); resolve(m); } };
    addEventListener('message', on);
    f.post('removePages', { pages, reqId });
    setTimeout(() => { removeEventListener('message', on); resolve({ ok: false, error: '页面没有响应' }); }, 10000);
  });
  if (!res.ok) throw new Error(res.error);
  await A.writeFile(S.dir, s.blocks[res.blockIndex], res.content);
  await A.shiftCommentPages(S.dir, s.id, res.removedPages);
  if (res.removedPages.length > pages.length) toast(`同一段内容占了 ${res.removedPages.length} 屏，已一起删除`, 3000);
}
async function undoDelete() {
  if (!S.undo || S.undo.dir !== S.dir) return;
  await A.restoreDeck(S.undo);
  S.undo = null;
  S.counts = {};
  clearThumbs();
  await reload();
  toast('已撤销删除');
}

// ---------------- 舞台 ----------------
function destroyStage() { if (S.stage) { S.stage.frame.destroy(); S.stage.wrap.remove(); S.stage = null; } hidePopover(true); }

function renderStage() {
  const canvas = $('#stage-canvas');
  const s = curSlide();
  if (!s) {
    destroyStage();
    canvas.innerHTML = '';
    canvas.append(h('div', { class: 'stage-empty', html: '<div><h2>空白文稿</h2><p>点「＋ 新页面」，或把 HTML / Markdown / 视频 / 代码文件拖进来<br>也可以让 Agent 通过 MCP 直接往这里写页面</p></div>' }));
    updatePageLabel();
    return;
  }
  const empty = $('.stage-empty', canvas);
  if (empty) empty.remove();
  const sig = sigOf(S.b, s);
  if (!S.stage || S.stage.slideId !== s.id || S.stage.sig !== sig) {
    const keepPage = S.stage && S.stage.slideId === s.id ? S.cur.page : S.cur.page;
    destroyStage();
    const size = sizeOf(S.b, s);
    const frame = new SlideFrame({ port: S.info.port, dir: S.dir, slide: s, size, mode: 'edit', page: keepPage, sig, onMessage: onStageMessage });
    const wrap = h('div', { class: 'stage-wrap' }, frame.el);
    canvas.append(wrap);
    S.stage = { frame, wrap, slideId: s.id, sig, size };
    sendStageState();
  } else {
    S.stage.frame.post('page', { page: S.cur.page });
  }
  layoutStage();
  updatePageLabel();
}

function sendStageState() {
  if (!S.stage) return;
  const f = S.stage.frame;
  f.post('annotate', { mode: S.annotate });
  f.post('showAnn', { show: S.showAnn });
  sendComments();
}
function sendComments() {
  if (!S.stage) return;
  const list = numberedComments().filter((c) => c.slideId === S.stage.slideId && (S.showResolved || c.status !== 'resolved'));
  S.stage.frame.post('comments', { comments: list, focus: S.focus });
}

function layoutStage() {
  if (!S.stage) return;
  const canvas = $('#stage-canvas');
  const pad = 36;
  const cw = canvas.clientWidth - pad * 2, ch = canvas.clientHeight - pad * 2;
  const { width, height } = S.stage.size;
  const scale = Math.max(0.05, Math.min(cw / width, ch / height));
  const w = width * scale, hh = height * scale;
  Object.assign(S.stage.wrap.style, { width: w + 'px', height: hh + 'px', left: (canvas.clientWidth - w) / 2 + 'px', top: (canvas.clientHeight - hh) / 2 + 'px' });
  S.stage.scale = scale;
  S.stage.frame.setScale(scale);
}

function updatePageLabel() {
  const s = curSlide();
  if (!s) { $('#page-label').textContent = '–'; return; }
  const count = S.counts[s.id];
  $('#page-label').textContent = count > 1 ? `${S.cur.i + 1} / ${slides().length} · 第 ${S.cur.page + 1}/${count} 屏` : `${S.cur.i + 1} / ${slides().length}`;
}

function onStageMessage(m) {
  const s = curSlide();
  switch (m.type) {
    case 'ready':
      setCount(m.slideId, m.count);
      if (s && s.id === m.slideId) { S.cur.page = m.page; updatePageLabel(); renderNav(); pushState(); }
      sendStageState();
      break;
    case 'page':
      setCount(m.slideId, m.count);
      if (S.cur.page !== m.page) { S.cur.page = m.page; S.navFollow = true; renderNav(); pushState(); }
      updatePageLabel();
      break;
    case 'select': case 'rect': showPopover(m); break;
    case 'deselect': hidePopover(); break;
    case 'annStatus': S.missing = { slideId: m.slideId, ids: m.missing || [] }; if (S.sideTab === 'comments') renderComments(); break;
    case 'focusComment': focusComment(m.id, false); break;
    case 'run': {
      S.runs.set(m.runId, S.stage.frame);
      A.runCode({ runId: m.runId, lang: m.lang, code: m.code, dir: S.dir });
      break;
    }
    case 'runStop': A.stopCode(m.runId); break;
    case 'key': handleKey(m); break;
  }
}

// ---------------- 翻页 ----------------
function setPos(i, page) {
  const list = slides();
  if (!list.length) return;
  i = Math.max(0, Math.min(list.length - 1, i));
  const s = list[i];
  const count = S.counts[s.id];
  if (page === 'last') page = count ? count - 1 : 'last';
  else page = count ? Math.max(0, Math.min(count - 1, page | 0)) : Math.max(0, page | 0);
  const slideChanged = i !== S.cur.i;
  S.navFollow = true;
  S.cur = { i, page: page === 'last' ? 0 : page };
  hidePopover(true);
  if (slideChanged || !S.stage) {
    renderStage();
    if (page === 'last' && S.stage) S.stage.frame.post('page', { page: 'last' });
    renderSide();
  } else {
    S.stage.frame.post('page', { page });
  }
  renderNav();
  updatePageLabel();
  pushState();
}
function go(delta) {
  const s = curSlide();
  if (!s) return;
  const count = S.counts[s.id] || 1;
  if (delta > 0) {
    if (S.cur.page < count - 1) setPos(S.cur.i, S.cur.page + 1);
    else if (S.cur.i < slides().length - 1) setPos(S.cur.i + 1, 0);
  } else {
    if (S.cur.page > 0) setPos(S.cur.i, S.cur.page - 1);
    else if (S.cur.i > 0) setPos(S.cur.i - 1, 'last');
  }
}

function handleKey(k) {
  if (S.presenting) { presenterKey(k.key); return; }
  if ((k.meta || k.ctrl) && k.key === 'z' && S.undo) { undoDelete(); return; }
  if (k.meta || k.ctrl) return;
  if (k.key === 'Backspace' || k.key === 'Delete') { if (S.sel.size) deleteSelection(); return; }
  if (k.key === 'Escape' && S.sel.size) { S.sel.clear(); renderNav(); return; }
  switch (k.key) {
    case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ': go(1); break;
    case 'ArrowLeft': case 'ArrowUp': case 'PageUp': go(-1); break;
    case 'Home': setPos(0, 0); break;
    case 'End': setPos(slides().length - 1, 'last'); break;
    case 'Escape': cancelPopover(); break;
    case 't': setAnnotate('text'); break;
    case 'r': setAnnotate('rect'); break;
    case 'v': setAnnotate('off'); break;
  }
}

function setAnnotate(mode) {
  S.annotate = mode;
  renderTopbar();
  if (S.stage) S.stage.frame.post('annotate', { mode });
  hidePopover(true);
}

// ---------------- 划线 / 评论输入 ----------------
// 草稿策略：只有「取消」/ Esc 会丢弃；切页、点别处、关窗口时，写了字的草稿都会自动存成评论。
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
function showPopover(m) {
  if (!S.stage) return;
  commitPopover();
  S.pending = { slideId: m.slideId, anchor: m.anchor, dir: S.dir };
  const pop = $('#popover');
  const colors = $('.pop-colors', pop);
  colors.innerHTML = '';
  colors.append(h('span', { class: 'lbl', text: m.anchor.kind === 'rect' ? '框选' : '划线' }));
  for (const [k, c] of Object.entries(COLORS)) {
    colors.append(h('button', { class: k === S.color ? 'on' : '', style: { background: c }, title: k, onclick: () => { S.color = k; $$('button', colors).forEach((b) => b.classList.toggle('on', b.title === k)); renderComposer(); } }));
  }
  $('#pop-hint').textContent = m.anchor.kind === 'rect' && m.anchor.time !== undefined ? `视频 ${fmtTime(m.anchor.time)}` : '';
  $('#pop-text').value = '';
  pop.hidden = false;
  const wrap = S.stage.wrap;
  const sc = S.stage.scale;
  const stageRect = $('#stage').getBoundingClientRect();
  const wr = wrap.getBoundingClientRect();
  let x = wr.left - stageRect.left + m.rect.x * sc;
  let y = wr.top - stageRect.top + (m.rect.y + m.rect.h) * sc + 10;
  const pw = 300, ph = pop.offsetHeight || 150;
  x = Math.max(10, Math.min(stageRect.width - pw - 10, x));
  if (y + ph > stageRect.height - 50) y = Math.max(10, wr.top - stageRect.top + m.rect.y * sc - ph - 10);
  pop.style.left = x + 'px';
  pop.style.top = y + 'px';
  renderComposer();
  setTimeout(() => $('#pop-text').focus(), 0);
}
// 关闭输入框：写了字就保存，没写就只是关掉
function commitPopover() {
  const pop = $('#popover');
  if (!pop || pop.hidden) return;
  const body = $('#pop-text').value.trim();
  const pending = S.pending;
  pop.hidden = true;
  $('#pop-text').value = '';
  S.pending = null;
  renderComposer();
  if (body && pending) createComment({ dir: pending.dir, slideId: pending.slideId, anchor: pending.anchor, body }, { quiet: true }).then(() => toast('评论已保存'));
}
// 明确放弃（取消 / Esc）
function cancelPopover() {
  const pop = $('#popover');
  if (pop) { pop.hidden = true; $('#pop-text').value = ''; }
  S.pending = null;
  if (S.stage) S.stage.frame.post('clearSelection');
  renderComposer();
}
// 兼容旧调用：hidePopover(true) = 切页等场景，保存草稿；hidePopover() = 点别处且没写字时关掉
function hidePopover(force) {
  if (force) return commitPopover();
  if (!$('#pop-text').value.trim()) { $('#popover').hidden = true; S.pending = null; renderComposer(); }
}
const fmtTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

async function createComment({ dir, slideId, anchor, body }, { quiet } = {}) {
  dir = dir || S.dir;
  if (!dir) return null;
  const c = await safe(() => A.addComment(dir, { slideId, anchor, body, color: S.color, author: 'user' }));
  if (S.dir !== dir || !S.b) return c;
  S.b.comments.push(c);
  if (!quiet) S.focus = c.id;
  sendComments();
  renderSide();
  renderNav();
  return c;
}

async function savePending() {
  if (!S.pending) return;
  const body = $('#pop-text').value.trim();
  const pending = S.pending;
  $('#popover').hidden = true;
  $('#pop-text').value = '';
  S.pending = null;
  if (S.stage) S.stage.frame.post('clearSelection');
  await createComment({ slideId: pending.slideId, anchor: pending.anchor, body });
  if (body) { S.sideTab = 'comments'; $('#side').hidden = false; renderSide(); }
}

// 侧栏评论输入框：有选区时评论选中内容，否则评论当前页（当前屏）
function renderComposer() {
  const box = $('#cm-compose');
  if (!box || !S.b) return;
  const s = curSlide();
  const ctx = $('.cmp-ctx', box);
  ctx.innerHTML = '';
  if (S.pending) {
    const a = S.pending.anchor;
    ctx.append(h('span', { class: 'cmp-quote', text: a.kind === 'rect' ? `▭ 框选区域${a.time !== undefined ? ' · 视频 ' + fmtTime(a.time) : ''}` : `“${a.text}”` }),
      h('button', { class: 'link-btn', text: '✕', title: '改为评论整页', onclick: () => { cancelPopover(); } }));
  } else if (s) {
    const count = S.counts[s.id] || 1;
    ctx.append(h('span', { class: 'muted', text: `评论第 ${S.cur.i + 1} 页${count > 1 ? `（第 ${S.cur.page + 1} 屏）` : ''}` }));
  } else ctx.append(h('span', { class: 'muted', text: '先添加一页再评论' }));
  $$('.cmp-colors button', box).forEach((b) => b.classList.toggle('on', b.dataset.color === S.color));
  $('textarea', box).disabled = !s;
  $('.cmp-send', box).disabled = !s;
}
function buildComposer() {
  const ta = h('textarea', { rows: 2, placeholder: '直接写评论…（⌘↩ 发送）\n在页面上选中文字可以评论那一段' });
  const send = async () => {
    const body = ta.value.trim();
    const s = curSlide();
    if (!body || !s) { ta.focus(); return; }
    const pending = S.pending;
    const anchor = pending ? pending.anchor : { kind: 'page', page: S.cur.page };
    const slideId = pending ? pending.slideId : s.id;
    ta.value = '';
    LS.set('draft:' + S.dir, '');
    if (pending) { $('#popover').hidden = true; $('#pop-text').value = ''; S.pending = null; if (S.stage) S.stage.frame.post('clearSelection'); }
    ta.blur();
    await createComment({ slideId, anchor, body });
    renderComposer();
  };
  ta.addEventListener('input', () => LS.set('draft:' + S.dir, ta.value));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
    e.stopPropagation();
  });
  const colors = h('div', { class: 'cmp-colors' });
  for (const [k, c] of Object.entries(COLORS)) colors.append(h('button', { 'data-color': k, style: { background: c }, title: k, onclick: () => { S.color = k; renderComposer(); } }));
  return h('div', { id: 'cm-compose', class: 'cm-compose' },
    h('div', { class: 'cmp-ctx' }), ta,
    h('div', { class: 'cmp-actions' }, colors, h('span', { class: 'spacer' }), h('button', { class: 'btn small primary cmp-send', text: '发送', onclick: send })));
}

// ---------------- 侧栏 ----------------
function renderSide() {
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.sideTab));
  for (const t of ['comments', 'page', 'deck']) $('#tab-' + t).hidden = S.sideTab !== t;
  const open = S.b ? S.b.comments.filter((c) => c.status !== 'resolved').length : 0;
  $('#cm-count').textContent = open || '';
  if (!S.b) return;
  if (S.sideTab === 'comments') renderComments();
  if (S.sideTab === 'page') renderPageTab();
  if (S.sideTab === 'deck') renderDeckTab();
}

function renderComments() {
  const tab = $('#tab-comments');
  if (!$('#cm-compose')) {
    tab.innerHTML = '';
    const comp = buildComposer();
    tab.append(comp, h('div', { id: 'cm-list' }));
    $('textarea', comp).value = LS.get('draft:' + S.dir, '') || '';
  }
  renderComposer();
  const box = $('#cm-list');
  const keepInput = document.activeElement && box.contains(document.activeElement) && document.activeElement.value;
  if (keepInput) return; // 正在输入回复时不刷新
  box.innerHTML = '';
  const s = curSlide();
  const all = numberedComments();
  let list = all;
  if (S.cmScope === 'page' && s) list = list.filter((c) => c.slideId === s.id);
  const openList = list.filter((c) => c.status !== 'resolved');
  const doneList = list.filter((c) => c.status === 'resolved');
  const seg = h('div', { class: 'seg' },
    h('button', { class: S.cmScope === 'page' ? 'on' : '', text: '本页', onclick: () => { S.cmScope = 'page'; renderComments(); } }),
    h('button', { class: S.cmScope === 'all' ? 'on' : '', text: '全部', onclick: () => { S.cmScope = 'all'; renderComments(); } }));
  const cb = h('input', { type: 'checkbox' });
  cb.checked = S.showResolved;
  cb.onchange = () => { S.showResolved = cb.checked; LS.set('showResolved', S.showResolved); renderComments(); sendComments(); };
  box.append(h('div', { class: 'cm-toolbar' }, seg, h('span', { class: 'spacer' }), h('label', {}, cb, '显示已解决')));
  if (!openList.length && !(S.showResolved && doneList.length)) {
    box.append(h('div', { class: 'cm-empty', html: (doneList.length ? `${doneList.length} 条评论已解决（勾选「显示已解决」查看）<br><br>` : '') + '在上面的输入框直接写评论，<br>或在页面上选中文字（框选区域）划线评论<br><br>评论存在文稿的 comments.json 里，<br>Agent 通过 MCP 能读到并回复你' }));
    return;
  }
  for (const c of openList) box.append(commentCard(c));
  if (doneList.length) {
    if (S.showResolved) {
      box.append(h('div', { class: 'cm-sep', text: `已解决 · ${doneList.length}` }));
      for (const c of doneList) box.append(commentCard(c));
    } else box.append(h('div', { class: 'cm-sep link', text: `还有 ${doneList.length} 条已解决（点击显示）`, onclick: () => { cb.checked = true; cb.onchange(); } }));
  }
}

function commentCard(c) {
  const slideIdx = slides().findIndex((s) => s.id === c.slideId);
  const a = c.anchor || {};
  const quote = a.kind === 'rect' ? `▭ 框选区域${a.time !== undefined ? ' · 视频 ' + fmtTime(a.time) : ''}` : a.kind === 'text' ? a.text : null;
  const missing = S.missing && S.missing.slideId === c.slideId && S.missing.ids.includes(c.id);
  const count = S.counts[c.slideId] || 1;
  const pageText = slideIdx < 0 ? null : `第 ${slideIdx + 1} 页` + (count > 1 && a.page !== undefined ? ` · ${a.page + 1} 屏` : '');
  const input = h('input', { placeholder: '回复…（↩ 发送）', onclick: (e) => e.stopPropagation() });
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && !e.isComposing && input.value.trim()) {
      const body = input.value.trim();
      input.value = '';
      await safe(() => A.replyComment(S.dir, c.id, { body, author: 'user' }));
      input.blur();
      await reload();
    }
    e.stopPropagation();
  });
  const card = h('div', { class: 'cm-card' + (S.focus === c.id ? ' focus' : '') + (c.status === 'resolved' ? ' resolved' : ''), 'data-id': c.id, onclick: () => focusComment(c.id, true) },
    h('div', { class: 'cm-head' },
      h('span', { class: 'cm-num', style: { background: COLORS[c.color] || COLORS.yellow }, text: c.n }),
      h('span', { class: 'who' + (c.author === 'agent' ? ' agent' : ''), text: c.author === 'agent' ? 'Agent' : '我' }),
      h('span', { class: 'cm-time', text: ago(c.createdAt) }),
      h('span', { class: 'spacer' }),
      pageText ? h('span', { class: 'chip page', text: pageText }) : h('span', { class: 'chip', text: '页面已删除' }),
      c.status === 'resolved' ? h('span', { class: 'chip ok', text: '已解决' }) : null),
    quote ? h('div', { class: 'cm-quote', text: quote }) : (a.kind === 'page' || !c.anchor ? h('div', { class: 'cm-quote page', text: '整页评论' }) : null),
    missing ? h('div', { class: 'cm-warn', text: '页面上已找不到这段原文（内容可能已被修改）' }) : null,
    h('div', { class: 'cm-body' + (c.body ? '' : ' empty'), text: c.body || '（仅划线）' }),
    c.replies && c.replies.length ? h('div', { class: 'cm-replies' }, c.replies.map((r) => h('div', { class: 'cm-reply' + (r.author === 'agent' ? ' agent' : '') },
      h('div', { class: 'cm-head' }, h('span', { class: 'who' + (r.author === 'agent' ? ' agent' : ''), text: r.author === 'agent' ? 'Agent' : '我' }), h('span', { class: 'cm-time', text: ago(r.createdAt) })),
      h('div', { class: 'cm-body', text: r.body })))) : null,
    h('div', { class: 'cm-foot' }, input,
      h('button', { class: 'link-btn', text: c.status === 'resolved' ? '重新打开' : '解决', onclick: async (e) => { e.stopPropagation(); await safe(() => A.setCommentStatus(S.dir, c.id, c.status === 'resolved' ? 'open' : 'resolved')); await reload(); } }),
      h('button', { class: 'link-btn', text: '删除', onclick: async (e) => { e.stopPropagation(); await safe(() => A.deleteComment(S.dir, c.id)); if (S.focus === c.id) S.focus = null; await reload(); } })));
  return card;
}

function focusComment(id, navigate) {
  const c = S.b.comments.find((x) => x.id === id);
  if (!c) return;
  S.focus = id;
  if (navigate) {
    const i = slides().findIndex((s) => s.id === c.slideId);
    if (i >= 0 && (i !== S.cur.i || (c.anchor && c.anchor.page !== undefined && c.anchor.page !== S.cur.page))) setPos(i, (c.anchor && c.anchor.page) || 0);
  }
  if ($('#side').hidden) $('#side').hidden = false;
  if (S.sideTab !== 'comments') { S.sideTab = 'comments'; }
  if (c.status === 'resolved') S.showResolved = true;
  if (S.cmScope === 'page' && curSlide() && curSlide().id !== c.slideId) S.cmScope = 'all';
  renderSide();
  sendComments();
  const el = $(`.cm-card[data-id="${id}"]`);
  if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function field(label, el) { return h('label', {}, label, el); }

function renderPageTab() {
  const box = $('#tab-page');
  box.innerHTML = '';
  const s = curSlide();
  if (!s) { box.append(h('div', { class: 'cm-empty', text: '没有选中的页面' })); return; }
  const direct = isDirectHtml(s);
  const save = (patch, msg) => safe(() => A.updateSlide(S.dir, s.id, patch), msg).then(reload);

  const title = h('input', { value: s.title, placeholder: '（可选）布局含标题区时显示' });
  title.onchange = () => save({ title: title.value });
  const layoutSel = h('select');
  for (const L of S.b.layouts) layoutSel.append(h('option', { value: L.id, text: L.name + (L.custom ? '（自定义）' : '') }));
  layoutSel.value = s.layout;
  layoutSel.onchange = () => save({ layout: layoutSel.value });
  const pag = h('select');
  for (const [v, t] of direct ? PAGINATE_HTML : PAGINATE_MD) pag.append(h('option', { value: v, text: t }));
  pag.value = s.paginate || 'auto';
  pag.onchange = () => save({ paginate: pag.value });

  box.append(h('div', { class: 'section' }, h('h4', { text: `第 ${S.cur.i + 1} 页` }), field('标题', title),
    h('div', { class: 'row' }, field('布局', layoutSel), h('button', { class: 'btn small', style: { alignSelf: 'flex-end', height: '28px' }, text: '编辑布局…', onclick: () => openLayoutEditor(s.layout) })),
    field('分页方式', pag),
    direct ? h('p', { class: 'muted small', style: { margin: 0 }, text: 'HTML 页以「满版」布局直接渲染（含分页、划线）。换成其它布局时，HTML 会作为内嵌区块显示。' }) : null));

  // 内容块
  const L = layoutOf(s);
  const regions = regionsOf(L);
  const blocksBox = h('div', { class: 'section' }, h('h4', { text: '内容' }));
  s.blocks.forEach((b, bi) => {
    const p = b.src && (b.src.startsWith('/') ? b.src : S.dir + '/' + b.src);
    const regionSel = h('select', { class: 'select', style: { height: '24px', fontSize: '12px' } });
    for (const r of regions) regionSel.append(h('option', { value: r, text: '区域 ' + r }));
    regionSel.value = regions.includes(b.region) ? b.region : regions[Math.min(bi, regions.length - 1)];
    regionSel.onchange = () => { const blocks = s.blocks.map((x, k) => (k === bi ? { ...x, region: regionSel.value } : x)); saveBlocksRaw(s, blocks); };
    blocksBox.append(h('div', { class: 'block-item' },
      h('div', { class: 'bh' }, h('span', { class: 'type', text: TYPE_LABEL[b.type] + (b.lang ? ' · ' + b.lang : '') }), h('span', { class: 'src', title: p || b.src, text: b.src, onclick: () => p && A.reveal(p) })),
      h('div', { class: 'acts' },
        regions.length > 1 ? regionSel : null,
        ['markdown', 'html', 'code'].includes(b.type) && p ? h('button', { class: 'btn small', text: '编辑源文件', onclick: () => openEditor(s, bi) }) : null,
        h('button', { class: 'btn small', text: '换文件…', onclick: async () => { const f = await A.pickFile(); if (f) await safe(() => A.updateSlide(S.dir, s.id, { blocks: s.blocks.map((x, k) => (k === bi ? { file: f, region: x.region } : keepBlock(x))) })).then(reload); } }),
        s.blocks.length > 1 ? h('button', { class: 'link-btn', text: '移除', onclick: () => saveBlocksRaw(s, s.blocks.filter((_, k) => k !== bi)) }) : null)));
  });
  const addSel = h('select', { class: 'select' }, h('option', { value: '', text: '＋ 添加内容块到本页…' }), h('option', { value: 'markdown', text: 'Markdown' }), h('option', { value: 'code', text: '代码（Python）' }), h('option', { value: 'file', text: '选择文件（HTML/视频/图片/代码…）' }));
  addSel.onchange = async () => {
    const v = addSel.value;
    addSel.value = '';
    let nb;
    if (v === 'markdown') nb = { type: 'markdown', content: '## 小标题\n\n- 要点\n' };
    else if (v === 'code') nb = { type: 'code', lang: 'python', content: 'print("hello")\n' };
    else if (v === 'file') { const f = await A.pickFile(); if (!f) return; nb = { file: f }; }
    if (!nb) return;
    let layout = s.layout;
    if (regionsOf(L).length < s.blocks.length + 1) layout = s.blocks.length + 1 >= 3 ? 'three-col' : 'two-col';
    nb.region = regionsOf(S.b.layouts.find((x) => x.id === layout))[s.blocks.length] || 'main';
    await safe(() => A.updateSlide(S.dir, s.id, { layout, blocks: [...s.blocks.map(keepBlock), nb] }));
    await reload();
  };
  blocksBox.append(addSel);
  box.append(blocksBox);

  // HTML 设计尺寸
  if (s.blocks.some((b) => b.type === 'html')) {
    const vw = h('input', { type: 'number', placeholder: String(S.b.deck.size.width), value: s.viewport ? s.viewport.width : '' });
    const vh = h('input', { type: 'number', placeholder: String(S.b.deck.size.height), value: s.viewport ? s.viewport.height : '' });
    const apply = () => save({ viewport: vw.value && vh.value ? { width: +vw.value, height: +vh.value } : null });
    vw.onchange = apply;
    vh.onchange = apply;
    box.append(h('div', { class: 'section' }, h('h4', { text: 'HTML 设计尺寸' }), h('div', { class: 'row' }, field('宽', vw), field('高', vh)),
      h('p', { class: 'muted small', style: { margin: 0 }, text: '这页 HTML 按固定尺寸（如 1280×720）写死时填上，会等比缩放到画布；留空 = 跟随画布尺寸。' })));
  }

  const notes = h('textarea', { rows: 5, placeholder: '演讲备注（演示者视图可见）' });
  notes.value = s.notes || '';
  notes.onchange = () => save({ notes: notes.value });
  box.append(h('div', { class: 'section' }, h('h4', { text: '演讲备注' }), notes));
  box.append(h('div', { class: 'section' }, h('h4', { text: '操作' }), h('div', { class: 'row' },
    h('button', { class: 'btn small', text: '复制本页', onclick: () => duplicateSlide() }),
    h('button', { class: 'btn small', text: '从本页演示', onclick: () => present(true) }),
    h('span', { class: 'spacer' }),
    (S.counts[s.id] || 1) > 1 ? h('button', { class: 'btn small danger', text: '删除当前屏', onclick: () => { S.sel = new Set([`${s.id}:${S.cur.page}`]); deleteSelection(); } }) : null,
    h('button', { class: 'btn small danger', text: '删除本页', onclick: () => { S.sel = new Set(); for (let p = 0; p < (S.counts[s.id] || 1); p++) S.sel.add(`${s.id}:${p}`); deleteSelection(); } }))));
}

// 保留原内容块（只改区域 / 顺序时用）：直接写 deck.json
function keepBlock(b) {
  const p = b.src && (b.src.startsWith('/') ? b.src : null);
  if (/^https?:/.test(b.src || '')) return { type: b.type, url: b.src, region: b.region, lang: b.lang };
  return { type: b.type, file: p || S.dir + '/' + b.src, link: true, region: b.region, lang: b.lang };
}
async function saveBlocksRaw(s, blocks) {
  const deck = JSON.parse(JSON.stringify(S.b.deck));
  const t = deck.slides.find((x) => x.id === s.id);
  t.blocks = blocks.map((b) => ({ ...b }));
  await safe(() => A.saveDeck(S.dir, deck));
  await reload();
}

function renderDeckTab() {
  const box = $('#tab-deck');
  box.innerHTML = '';
  const d = S.b.deck;
  const theme = h('select');
  for (const [v, t] of [['light', '浅色'], ['dark', '深色'], ['paper', '纸张']]) theme.append(h('option', { value: v, text: t }));
  theme.value = d.theme;
  theme.onchange = () => safe(() => A.updateDeck(S.dir, { theme: theme.value })).then(reload);
  const fs = h('select');
  for (const v of [0.8, 0.9, 1, 1.1, 1.2, 1.35]) fs.append(h('option', { value: v, text: Math.round(v * 100) + '%' }));
  fs.value = d.fontScale || 1;
  fs.onchange = () => safe(() => A.updateDeck(S.dir, { fontScale: +fs.value })).then(reload);
  const w = h('input', { type: 'number', value: d.size.width });
  const hh = h('input', { type: 'number', value: d.size.height });
  const applySize = () => { if (+w.value > 100 && +hh.value > 100) safe(() => A.updateDeck(S.dir, { width: +w.value, height: +hh.value })).then(reload); };
  w.onchange = applySize;
  hh.onchange = applySize;
  box.append(h('div', { class: 'section' }, h('h4', { text: '画布' }), h('div', { class: 'row' }, field('宽', w), field('高', hh)),
    h('div', { class: 'row' }, field('主题', theme), field('字号', fs)),
    h('p', { class: 'muted small', style: { margin: 0 }, text: '改尺寸后，Markdown / 代码页自动重新分页；HTML 页按新视口重新排版。Agent 用 get_canvas 读取这里的尺寸来画页面。' })));
  const open = S.b.comments.filter((c) => c.status !== 'resolved').length;
  box.append(h('div', { class: 'section' }, h('h4', { text: '信息' }),
    h('div', { class: 'kv' }, h('span', { text: '页数' }), h('span', { text: d.slides.length })),
    h('div', { class: 'kv' }, h('span', { text: '评论' }), h('span', { text: `${S.b.comments.length}（未解决 ${open}）` })),
    h('div', { class: 'kv' }, h('span', { text: '位置' }), h('code', { text: S.dir })),
    h('div', { class: 'row' }, h('button', { class: 'btn small', text: '在 Finder 中显示', onclick: () => A.reveal(S.dir + '/deck.json') }), h('button', { class: 'btn small', text: '管理布局…', onclick: () => openLayoutEditor(curSlide() ? curSlide().layout : 'full') }))));
  const cfg = JSON.stringify({ mcpServers: { agentslide: S.info.mcp } }, null, 2);
  box.append(h('div', { class: 'section' }, h('h4', { text: '给 Agent 的提示' }),
    h('p', { class: 'muted small', style: { margin: 0, userSelect: 'text' }, text: `让 Agent 用 MCP 操作「${d.title}」：读评论 list_comments → 改页 update_slide → 回复 reply_comment(resolve=true)。新页面先 get_canvas 拿尺寸再 add_slide。` }),
    h('button', { class: 'btn small', text: '复制 MCP 配置', onclick: () => { A.copy(cfg); toast('已复制'); } })));
}

// ---------------- 页面操作 ----------------
const TEMPLATES = {
  markdown: () => '# 新页面\n\n- 第一点\n- 第二点\n- 第三点\n',
  html: () => {
    const { width, height } = S.b.deck.size;
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<!-- 画布 ${width}×${height}：按这个尺寸设计。多个 <section class="slide"> 会被逐个翻页。 -->
<style>
  html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; }
  body { font-family: -apple-system, "PingFang SC", sans-serif; background: #0f1115; color: #fff; }
  .slide { width: ${width}px; height: ${height}px; box-sizing: border-box; padding: ${Math.round(height * 0.1)}px ${Math.round(width * 0.07)}px; display: flex; flex-direction: column; justify-content: center; }
  h1 { font-size: ${Math.round(height / 11)}px; margin: 0 0 24px; letter-spacing: -.02em; }
  p { font-size: ${Math.round(height / 30)}px; color: #a9b0bf; margin: 0; }
</style>
</head>
<body>
  <section class="slide">
    <h1>新的 HTML 页</h1>
    <p>按画布尺寸 ${width}×${height} 设计</p>
  </section>
</body>
</html>
`;
  },
  code: (lang) => ({
    python: 'import math\n\nfor i in range(1, 6):\n    print(f"{i}! = {math.factorial(i)}")\n',
    javascript: 'const xs = [3, 1, 4, 1, 5, 9, 2, 6];\nconsole.log("sorted:", [...xs].sort((a, b) => a - b));\nconsole.log("sum:", xs.reduce((a, b) => a + b, 0));\n',
    typescript: 'const greet = (name: string): string => `Hello, ${name}`;\nconsole.log(greet("AgentSlide"));\n',
    bash: 'echo "今天是 $(date +%F)"\nsw_vers\n',
    swift: 'let xs = [3, 1, 4, 1, 5]\nprint(xs.sorted())\n',
    html: '<h1 style="font-family:sans-serif">Hello</h1>\n<button onclick="this.textContent=Date()">点我</button>\n',
    go: 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hello")\n}\n',
    ruby: 'puts [3,1,4].sort.inspect\n',
    sql: 'SELECT name, count(*) AS n\nFROM events\nGROUP BY name\nORDER BY n DESC\nLIMIT 10;\n',
    json: '{\n  "hello": "world"\n}\n',
  }[lang] || ''),
};

async function addSlideOf(type) {
  if (!S.dir) return;
  if (type === 'import') {
    const added = await safe(() => A.importDialog(S.dir, S.cur.i + 2));
    if (added && added.length) { await reload(); setPos(slides().findIndex((s) => s.id === added[0].id), 0); toast(`导入了 ${added.length} 页`); }
    return;
  }
  let lang;
  if (type === 'code') {
    const dlg = $('#dlg-code');
    dlg.returnValue = '';
    dlg.showModal();
    await new Promise((r) => (dlg.onclose = r));
    if (dlg.returnValue !== 'ok') return;
    lang = new FormData(dlg.querySelector('form')).get('lang');
  }
  const content = type === 'code' ? TEMPLATES.code(lang) : TEMPLATES[type]();
  const pos = slides().length ? S.cur.i + 2 : 1;
  const s = await safe(() => A.addSlide(S.dir, { type, content, lang, position: pos }));
  await reload();
  setPos(slides().findIndex((x) => x.id === s.id), 0);
  openEditor(curSlide(), 0);
}

async function duplicateSlide() {
  const s = curSlide();
  if (!s) return;
  const n = await safe(() => A.duplicateSlide(S.dir, s.id));
  await reload();
  setPos(slides().findIndex((x) => x.id === n.id), 0);
}
async function deleteSlide() {
  const s = curSlide();
  if (!s) return;
  await safe(() => A.deleteSlide(S.dir, s.id), '已删除（内容文件保留在 slides/ 目录）');
  await reload();
}

// ---------------- 源文件编辑 ----------------
let editing = null;
async function openEditor(s, bi) {
  if (!s) return;
  const b = s.blocks[bi || 0];
  if (!b || !['markdown', 'html', 'code'].includes(b.type)) { toast('这一页没有可编辑的文本内容'); return; }
  const text = await A.readFile(S.dir, b);
  editing = { s, b };
  const p = b.src.startsWith('/') ? b.src : S.dir + '/' + b.src;
  $('#edit-name').textContent = b.src.split('/').pop();
  $('#edit-path').textContent = p;
  $('#edit-text').value = text || '';
  $('#dlg-edit').showModal();
  $('#edit-text').focus();
}
async function saveEditor(close) {
  if (!editing) return;
  await safe(() => A.writeFile(S.dir, editing.b, $('#edit-text').value), '已保存');
  if (close) $('#dlg-edit').close();
}

// ---------------- 布局编辑器 ----------------
let layoutSel = null;
function openLayoutEditor(id) {
  layoutSel = id;
  renderLayoutList();
  fillLayoutForm(S.b.layouts.find((l) => l.id === id) || S.b.layouts[0]);
  $('#dlg-layout').showModal();
}
function miniGrid(L, cls) {
  const g = h('div', { class: cls });
  g.style.gridTemplateAreas = L.areas.map((r) => `"${r}"`).join(' ');
  g.style.gridTemplateColumns = L.columns || '1fr';
  g.style.gridTemplateRows = L.rows || '1fr';
  const seen = new Set();
  for (const r of L.areas) for (const n of r.trim().split(/\s+/)) {
    if (n === '.' || seen.has(n)) continue;
    seen.add(n);
    g.append(h('div', { class: n === 'title' ? 't' : '', style: { gridArea: n }, text: cls === 'mini' ? '' : n }));
  }
  return g;
}
function renderLayoutList() {
  const list = $('#layout-list');
  list.innerHTML = '';
  for (const L of S.b.layouts) {
    let g;
    try { g = miniGrid(L, 'mini'); } catch { g = h('div', { class: 'mini' }); }
    list.append(h('button', { class: L.id === layoutSel ? 'on' : '', onclick: () => { layoutSel = L.id; renderLayoutList(); fillLayoutForm(L); } }, g, h('div', {}, L.name, h('small', { text: L.custom ? `自定义 · ${L.id}` : `内置 · ${L.id}` }))));
  }
  list.append(h('button', { onclick: () => { layoutSel = null; renderLayoutList(); fillLayoutForm({ id: 'my-layout', name: '我的布局', areas: ['title title', 'left right'], columns: '1fr 1fr', rows: 'auto 1fr' }); } }, h('div', { class: 'mini', style: { placeItems: 'center', display: 'grid' }, text: '＋' }), h('div', {}, '新建布局')));
}
function fillLayoutForm(L) {
  const f = $('#layout-form');
  f.id.value = L.custom || !S.b.layouts.some((x) => x.id === L.id) ? L.id : L.id + '-custom';
  f.name.value = L.custom ? L.name : L.name + (S.b.layouts.some((x) => x.id === L.id) ? '（改）' : '');
  f.areas.value = L.areas.join('\n');
  f.columns.value = L.columns || '';
  f.rows.value = L.rows || '';
  f.gap.value = L.gap ?? '';
  f.padding.value = L.padding ?? '';
  f.align.value = L.align || '';
  $('#layout-delete').hidden = !L.custom;
  $('#layout-delete').dataset.id = L.id;
  previewLayout();
}
function readLayoutForm() {
  const f = $('#layout-form');
  const num = (v) => (v === '' ? undefined : /^\d+$/.test(v.trim()) ? +v : v.trim());
  return { id: f.id.value.trim(), name: f.name.value.trim(), areas: f.areas.value.split('\n').map((x) => x.trim()).filter(Boolean), columns: f.columns.value.trim(), rows: f.rows.value.trim(), gap: num(f.gap.value), padding: num(f.padding.value), align: f.align.value || undefined };
}
function previewLayout() {
  const L = readLayoutForm();
  const pv = $('#layout-preview');
  pv.replaceWith(Object.assign(miniGrid({ ...L, areas: L.areas.length ? L.areas : ['main'] }, 'layout-preview'), { id: 'layout-preview' }));
  const widths = L.areas.map((r) => r.split(/\s+/).length);
  $('#layout-err').textContent = new Set(widths).size > 1 ? '每一行的区域数量要一致' : '';
  const d = S.b.deck.size;
  $('#layout-preview').style.aspectRatio = `${d.width} / ${d.height}`;
  $('#layout-preview').style.gap = '6px';
  $('#layout-preview').style.padding = '8px';
}
async function saveLayout(apply) {
  const L = readLayoutForm();
  const saved = await safe(() => A.saveLayout(S.dir, L), '布局已保存');
  if (apply && curSlide()) await A.updateSlide(S.dir, curSlide().id, { layout: saved.id });
  await reload();
  layoutSel = saved.id;
  renderLayoutList();
  if (apply) $('#dlg-layout').close();
}

// ---------------- 演示 ----------------
let pv = { cur: null, next: null, t0: 0, timer: null, black: false };
async function present(fromHere) {
  if (!S.dir || !slides().length) return;
  hidePopover(true);
  const r = await A.startPresent({ dir: S.dir, slide: fromHere ? S.cur.i : 0, page: fromHere ? S.cur.page : 0, presenter: !!(S.settings && S.settings.presenter) });
  if (r && r.external) {
    S.presenting = true;
    $('#presenter').hidden = false;
    pv.t0 = Date.now();
    clearInterval(pv.timer);
    pv.timer = setInterval(() => { const s = Math.floor((Date.now() - pv.t0) / 1000); $('#pv-timer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }, 500);
  }
}
function presenterKey(key) {
  const map = { ArrowRight: 'next', ArrowDown: 'next', PageDown: 'next', ' ': 'next', Enter: 'next', ArrowLeft: 'prev', ArrowUp: 'prev', PageUp: 'prev', Home: 'first', End: 'last', b: 'black', '.': 'black', Escape: 'end' };
  if (map[key]) A.presentCmd(map[key]);
}
function pvFrame(boxSel, slot, slide, page, mode) {
  const box = $(boxSel);
  if (!slide) { if (pv[slot]) { pv[slot].destroy(); pv[slot] = null; } box.innerHTML = '<div class="stage-empty">（最后一页）</div>'; return; }
  const sig = sigOf(S.b, slide);
  if (!pv[slot] || pv[slot].slideId !== slide.id || pv[slot].sig !== sig) {
    if (pv[slot]) pv[slot].destroy();
    box.innerHTML = '';
    const size = sizeOf(S.b, slide);
    pv[slot] = new SlideFrame({ port: S.info.port, dir: S.dir, slide, size, mode, page, sig });
    box.append(pv[slot].el);
  } else pv[slot].post('page', { page });
  const f = pv[slot];
  const sc = Math.min(box.clientWidth / f.size.width, box.clientHeight / f.size.height);
  f.setScale(sc);
  f.el.style.left = (box.clientWidth - f.size.width * sc) / 2 + 'px';
  f.el.style.top = (box.clientHeight - f.size.height * sc) / 2 + 'px';
}
function onPresentPos(p) {
  if (!S.presenting || !S.b) return;
  const list = slides();
  const s = list[p.i];
  pvFrame('#pv-cur', 'cur', s, p.page, 'present');
  let ns = s, np = p.page + 1;
  if (np >= (p.count || 1)) { ns = list[p.i + 1]; np = 0; }
  pvFrame('#pv-next', 'next', ns, np, 'thumb');
  $('#pv-notes').textContent = (s && s.notes) || '（这一页没有备注）';
  $('#pv-pos').textContent = `${p.i + 1} / ${list.length}${p.count > 1 ? ` · ${p.page + 1}/${p.count}` : ''}`;
  $('#pv-black').textContent = p.black ? '取消黑屏' : '黑屏';
  // 同步编辑器位置
  S.cur = { i: p.i, page: p.page };
}
function onPresentEnded() {
  S.presenting = false;
  $('#presenter').hidden = true;
  clearInterval(pv.timer);
  for (const k of ['cur', 'next']) if (pv[k]) { pv[k].destroy(); pv[k] = null; }
  if (S.b) { renderStage(); renderNav(); updatePageLabel(); }
}

// ---------------- 导出 PDF ----------------
let exporting = false;
async function exportPdfDialog() {
  if (!S.dir || !slides().length) { toast('文稿还没有页面'); return; }
  if (exporting) { toast('正在导出，请稍候'); return; }
  commitPopover();
  const dlg = $('#dlg-export');
  $('#exp-size').textContent = `${S.b.deck.size.width}×${S.b.deck.size.height}`;
  dlg.querySelector('[name=ann]').checked = LS.get('exportAnn', S.b.comments.some((c) => c.status !== 'resolved'));
  dlg.returnValue = '';
  dlg.showModal();
  await new Promise((r) => (dlg.onclose = r));
  if (dlg.returnValue !== 'ok') return;
  const annotations = dlg.querySelector('[name=ann]').checked;
  LS.set('exportAnn', annotations);
  exporting = true;
  $('#btn-export').disabled = true;
  $('#btn-export').textContent = '导出中…';
  try {
    const r = await safe(() => A.exportPdf({ dir: S.dir, annotations }));
    if (r) toast(`已导出 ${r.pages} 页${r.appendix ? ' + 评论汇总' : ''}：${r.path.split('/').pop()}`, 4000);
  } finally {
    exporting = false;
    $('#btn-export').disabled = false;
    $('#btn-export').textContent = '导出 PDF';
  }
}

// ---------------- 事件绑定 ----------------
function bind() {
  $('#home-open').onclick = async () => { const dir = await safe(() => A.openDialog()); if (dir) openDeck(dir); };
  $('#mcp-copy').onclick = () => { A.copy($('#mcp-json').textContent); toast('已复制，粘贴到 Agent 的 MCP 配置里'); };
  $('#btn-home').onclick = showHome;
  $('#deck-title').addEventListener('change', (e) => safe(() => A.updateDeck(S.dir, { title: e.target.value.trim() || '未命名演示' })).then(reload));
  $('#deck-title').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  $$('#mode-seg button').forEach((b) => (b.onclick = () => setAnnotate(b.dataset.mode)));
  $('#btn-ann').onclick = () => { S.showAnn = !S.showAnn; renderTopbar(); if (S.stage) S.stage.frame.post('showAnn', { show: S.showAnn }); };
  $('#size-select').onchange = async (e) => {
    const v = e.target.value;
    if (v === '__custom') {
      const dlg = $('#dlg-size');
      dlg.querySelector('[name=w]').value = S.b.deck.size.width;
      dlg.querySelector('[name=h]').value = S.b.deck.size.height;
      dlg.returnValue = '';
      dlg.showModal();
      await new Promise((r) => (dlg.onclose = r));
      if (dlg.returnValue === 'ok') {
        const f = new FormData(dlg.querySelector('form'));
        await safe(() => A.updateDeck(S.dir, { width: +f.get('w'), height: +f.get('h') }));
      }
    } else if (v !== 'custom') await safe(() => A.updateDeck(S.dir, { preset: v }));
    S.counts = {};
    clearThumbs();
    await reload();
  };
  $('#btn-add').onclick = (e) => { e.stopPropagation(); $('#add-menu').hidden = !$('#add-menu').hidden; };
  document.addEventListener('click', () => ($('#add-menu').hidden = true));
  $$('#add-menu button').forEach((b) => (b.onclick = () => { $('#add-menu').hidden = true; addSlideOf(b.dataset.add); }));
  $('#btn-present').onclick = () => present(false);
  $('#btn-export').onclick = exportPdfDialog;

  A.onExportProgress((p) => { $('#btn-export').textContent = `导出中 ${p.slide}/${p.slides}`; });
  $('#btn-side').onclick = () => { $('#side').hidden = !$('#side').hidden; requestAnimationFrame(layoutStage); };
  $$('.tabs button').forEach((b) => (b.onclick = () => { S.sideTab = b.dataset.tab; renderSide(); }));
  $('#prev').onclick = () => go(-1);
  $('#next').onclick = () => go(1);
  // 评论输入框
  $('#pop-save').onclick = savePending;
  $('#pop-cancel').onclick = cancelPopover;
  $('#pop-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); savePending(); }
    if (e.key === 'Escape') { e.preventDefault(); cancelPopover(); }
    e.stopPropagation();
  });
  // 源文件编辑
  $('#edit-save').onclick = () => saveEditor(false);
  $('#edit-cancel').onclick = () => $('#dlg-edit').close();
  $('#edit-external').onclick = () => { if (editing) A.openExternalPath($('#edit-path').textContent); };
  $('#edit-text').addEventListener('keydown', (e) => {
    if (e.key === 's' && e.metaKey) { e.preventDefault(); saveEditor(false); }
    if (e.key === 'Tab') { e.preventDefault(); const t = e.target; const p = t.selectionStart; t.setRangeText('  ', p, t.selectionEnd, 'end'); }
    e.stopPropagation();
  });
  // 布局
  $('#layout-form').addEventListener('input', previewLayout);
  $('#layout-close').onclick = () => $('#dlg-layout').close();
  $('#layout-save').onclick = () => saveLayout(false);
  $('#layout-apply').onclick = () => saveLayout(true);
  $('#layout-delete').onclick = async () => { await safe(() => A.deleteLayout(S.dir, $('#layout-delete').dataset.id), '已删除'); await reload(); layoutSel = 'full'; renderLayoutList(); fillLayoutForm(S.b.layouts[0]); };
  // 演示者视图
  $('#pv-prev').onclick = () => A.presentCmd('prev');
  $('#pv-next-btn').onclick = () => A.presentCmd('next');
  $('#pv-black').onclick = () => A.presentCmd('black');
  $('#pv-end').onclick = () => A.presentCmd('end');
  A.onPresentPos(onPresentPos);
  A.onPresentEnded(onPresentEnded);

  // 键盘
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if ($('dialog[open]')) return;
    if (S.presenting) { presenterKey(e.key); e.preventDefault(); return; }
    if ($('#editor').hidden) return;
    handleKey({ key: e.key, meta: e.metaKey, ctrl: e.ctrlKey });
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'PageUp', 'PageDown'].includes(e.key)) e.preventDefault();
  });

  // 拖文件进来
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; dragDepth++; $('#drop-hint').hidden = $('#editor').hidden; });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('#drop-hint').hidden = true; } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('#drop-hint').hidden = true;
    const paths = [...e.dataTransfer.files].map((f) => A.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    if (!S.dir) {
      // 在文稿库：直接打开（文件夹 → 文稿；单文件 → 引用原文件）
      const dir = await safe(() => A.openPath(paths[0]));
      if (dir) openDeck(dir);
      return;
    }
    const added = await safe(() => A.importPaths(S.dir, paths, slides().length ? S.cur.i + 2 : 1, false));
    if (!added.length) { toast('没有可导入的文件（支持 HTML / MD / 视频 / 图片 / 代码）'); return; }
    await reload();
    setPos(slides().findIndex((s) => s.id === added[0].id), 0);
    toast(`导入了 ${added.length} 页`);
  });

  new ResizeObserver(() => layoutStage()).observe($('#stage-canvas'));
  window.addEventListener('resize', () => { if (S.presenting && S.b) onPresentPos({ i: S.cur.i, page: S.cur.page, count: S.counts[curSlide() && curSlide().id] || 1 }); });

  // 主进程事件
  A.onDeckChanged(({ dir }) => { if (dir === S.dir) reload('fs'); });
  A.onOpenDeck(({ dir, slideId, page }) => {
    if (dir === S.dir && slideId) { const i = slides().findIndex((s) => s.id === slideId); reload().then(() => setPos(i, page || 0)); }
    else openDeck(dir, slideId, page);
  });
  A.onToast((m) => toast(m));
  A.onCodeOutput((m) => { const f = S.runs.get(m.runId); if (f) f.post('runOutput', m); });
  A.onCodeDone((m) => { const f = S.runs.get(m.runId); if (f) f.post('runDone', m); S.runs.delete(m.runId); });
  A.onMenu((cmd) => {
    const inDeck = !!S.dir;
    const acts = {
      open: async () => { const dir = await safe(() => A.openDialog()); if (dir) openDeck(dir); },
      home: showHome,
      import: () => inDeck && addSlideOf('import'),
      reveal: () => inDeck && A.reveal(S.dir + '/deck.json'),
      'new-md': () => inDeck && addSlideOf('markdown'),
      'new-html': () => inDeck && addSlideOf('html'),
      'new-code': () => inDeck && addSlideOf('code'),
      duplicate: () => inDeck && duplicateSlide(),
      'edit-source': () => inDeck && openEditor(curSlide(), 0),
      'delete-slide': () => { if (!inDeck) return; if (!S.sel.size && curSlide()) for (let p = 0; p < (S.counts[curSlide().id] || 1); p++) S.sel.add(`${curSlide().id}:${p}`); deleteSelection(); },
      'delete-screen': () => inDeck && deleteSelection(),
      undo: () => { const t = document.activeElement; if (t && (/^(INPUT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable)) document.execCommand('undo'); else undoDelete(); },
      present: () => inDeck && present(false),
      'export-pdf': () => inDeck && exportPdfDialog(),
      adapt: () => inDeck && openAdapt(),
      revise: () => inDeck && openRevise(),
      connect: () => openConnect(),
      'present-here': () => inDeck && present(true),
      'mode-text': () => setAnnotate('text'),
      'mode-rect': () => setAnnotate('rect'),
      'mode-off': () => setAnnotate('off'),
      'toggle-ann': () => $('#btn-ann').click(),
      'toggle-side': () => $('#btn-side').click(),
    };
    if (acts[cmd]) acts[cmd]();
  });
}

// 关窗口 / 退出时，弹出框里写了字的评论同步保存
window.addEventListener('beforeunload', () => {
  const body = $('#pop-text').value.trim();
  if (body && S.pending && S.pending.dir) { try { A.addCommentSync(S.pending.dir, { slideId: S.pending.slideId, anchor: S.pending.anchor, body, color: S.color, author: 'user' }); } catch {} }
});

(async function init() {
  S.info = await A.info();
  S.showResolved = LS.get('showResolved', true);
  $('#mcp-json').textContent = JSON.stringify({ mcpServers: { agentslide: S.info.mcp } }, null, 2);
  $('#root-path').textContent = '文稿库：' + S.info.root;
  bind();
  await showHome();
})();
