/* 自动功能界面：连接 Agent、适配、按评论改写、任务进度、版本、风格、演示选项 */
const PALETTES = {
  classic: ['经典蓝', '#2b59e8', '#7a4ce0', '#f1f4fd'], violet: ['紫罗兰', '#7a4ce0', '#e8368f', '#f3eefd'], forest: ['森林', '#1f7a5a', '#c9a227', '#eef4ef'], coral: ['珊瑚', '#f25c3c', '#f5a524', '#fff0ea'],
  teal: ['青碧', '#0e9f9e', '#65a30d', '#e8f6f5'], burgundy: ['酒红', '#9f1d35', '#c08a4b', '#f5ece8'], graphite: ['石墨', '#111111', '#8a8a8a', '#f2f2f2'], morandi: ['莫兰迪', '#6f839c', '#b7967f', '#ece6df'],
};
const PALETTES_DARK = { classic: ['#7aa2ff', '#a58bff', '#0e1015'], violet: ['#a58bff', '#ff6bb0', '#110e1a'], forest: ['#4cc38a', '#e3c15a', '#0f1612'], coral: ['#ff7a5c', '#ffc867', '#16100e'], teal: ['#2dd4bf', '#a3e635', '#0b1416'], burgundy: ['#e0546c', '#e0b072', '#150d0f'], graphite: ['#ffffff', '#8a8a8a', '#0a0a0a'], morandi: ['#9aabc2', '#cdae97', '#1a1817'] };
const FONTS = { sans: ['苹方（无衬线）', '"PingFang SC", -apple-system, sans-serif'], geometric: ['几何现代', '"Avenir Next", "PingFang SC", sans-serif'], serif: ['宋体（衬线）', '"Songti SC", Georgia, serif'], rounded: ['圆体', '"Yuanti SC", "SF Pro Rounded", "PingFang SC", sans-serif'], kai: ['楷体', '"Kaiti SC", "STKaiti", serif'] };
const KIND_LABEL = { adapt: '适配', revise: '按评论改写', initial: '初始版本' };
S.jobs = {};
S.settings = null;
const fmtDur = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const cleanErr = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function swatchGrid(box, mode, selected, onPick) {
  box.innerHTML = '';
  for (const [id, [name, a1, a2, soft]] of Object.entries(PALETTES)) {
    const [d1, d2, dbg] = PALETTES_DARK[id];
    const dark = mode === 'dark';
    box.append(h('button', { class: 'swatch' + (id === selected ? ' on' : ''), title: name, onclick: () => onPick(id) },
      h('span', { class: 'sw-chips', style: { background: dark ? dbg : '#fff' } }, h('i', { style: { background: dark ? d1 : a1 } }), h('i', { style: { background: dark ? d2 : a2 } }), h('i', { style: { background: dark ? '#ffffff22' : soft } })),
      h('span', { class: 'sw-name', text: name })));
  }
}
function fillFontSelect(sel, v) {
  sel.innerHTML = '';
  for (const [id, [name]] of Object.entries(FONTS)) sel.append(h('option', { value: id, text: name }));
  sel.value = v;
}
function segSet(seg, v) { $$('button', seg).forEach((b) => b.classList.toggle('on', b.dataset.v === v)); }
function segBind(seg, fn) { $$('button', seg).forEach((b) => (b.onclick = () => { segSet(seg, b.dataset.v); fn(b.dataset.v); })); }
function agentLine(el) {
  const a = S.settings && S.settings.agent;
  el.innerHTML = '';
  if (a && a.id) {
    const st = (S.settings.agentStatus || {})[a.id] || {};
    el.append(h('span', { class: 'dot on' }), `自动运行使用：${agentName(a.id)} · ${a.model || '默认模型'}`, h('button', { class: 'link-btn', text: '更换', onclick: openConnect }));
    if (st.at) el.title = '测试通过于 ' + new Date(st.at).toLocaleString();
  } else el.append(h('span', { class: 'dot warn' }), '还没有可自动运行的 Agent', h('button', { class: 'link-btn', text: '连接 Agent…', onclick: openConnect }));
}
let AGENTS = [];
let KNOWN = [];
const agentName = (id) => (id === 'custom' ? '自定义命令' : (AGENTS.find((x) => x.id === id) || KNOWN.find((x) => x.id === id) || {}).name || id);
async function refreshSettings() {
  const r = await A.detectAgents();
  AGENTS = r.agents;
  KNOWN = r.known || [];
  S.settings = r.settings;
  return r;
}

// ---------------- 进度面板 ----------------
function renderProgress(box, job) {
  box.innerHTML = '';
  if (!job) { box.append(h('div', { class: 'muted small', text: '还没有运行。' })); return; }
  const head = h('div', { class: 'pg-head' },
    h('span', { class: 'pg-state ' + job.status, text: { running: '运行中', done: '已完成', error: '失败', cancelled: '已停止' }[job.status] }),
    h('span', { class: 'muted', text: `${job.agent} · ${job.model}` }), h('span', { class: 'spacer' }),
    h('span', { class: 'pg-time', text: fmtDur((job.endedAt || Date.now()) - job.startedAt) }));
  box.append(head);
  if (job.kind === 'adapt') box.append(h('div', { class: 'pg-count', text: job.pages ? `已生成 ${job.pages} 页` : '正在规划页面…' }));
  else box.append(h('div', { class: 'pg-count', text: `已处理 ${job.handled}/${job.total} 条评论${job.version ? ` · 写入 v${job.version}` : ''}` }));
  const list = h('div', { class: 'pg-steps' });
  job.steps.forEach((st, i) => {
    const last = i === job.steps.length - 1 && job.status === 'running';
    list.append(h('div', { class: `pg-step ${st.type}${last ? ' cur' : ''}` }, h('span', { class: 'pg-ic' }), h('span', { class: 'pg-tx', text: st.text })));
  });
  if (job.status === 'error' && job.error) list.append(h('div', { class: 'pg-step error' }, h('span', { class: 'pg-ic' }), h('span', { class: 'pg-tx', text: job.error })));
  box.append(list);
  list.scrollTop = list.scrollHeight;
  if (job.status !== 'running' && job.result) box.append(h('div', { class: 'pg-result', text: job.result }));
}

// ---------------- 任务条 ----------------
let bannerTimer = null;
function renderJobBanner() {
  const el = $('#job-banner');
  const j = S.dir && S.jobs[S.dir];
  clearInterval(bannerTimer);
  if (!j) { el.hidden = true; $('#btn-adapt').classList.remove('running'); $('#btn-adapt').textContent = '✦ 适配'; return; }
  el.hidden = false;
  el.className = 'jb ' + j.status;
  const what = j.kind === 'adapt' ? '适配' : '按评论改写';
  const running = j.status === 'running';
  $('#btn-adapt').classList.toggle('running', running && j.kind === 'adapt');
  $('#btn-adapt').textContent = running && j.kind === 'adapt' ? '✦ 适配中…' : '✦ 适配';
  const lastStep = [...j.steps].reverse().find((s) => s.type !== 'text') || j.steps[j.steps.length - 1];
  const title = running ? `正在${what}` : j.status === 'done' ? `${what}完成` : j.status === 'cancelled' ? `${what}已停止` : `${what}失败`;
  const count = j.kind === 'adapt' ? (j.pages ? `已生成 ${j.pages} 页` : '') : `已处理 ${j.handled}/${j.total} 条评论`;
  $('.jb-title', el).textContent = [title, count, j.kind === 'revise' && j.version ? `v${j.version}` : ''].filter(Boolean).join(' · ');
  const sub = () => { $('.jb-sub', el).textContent = (running ? (lastStep ? lastStep.text : '启动中…') : j.status === 'error' ? (j.error || '') : (j.result ? j.result.split('\n').find((x) => x.trim()) || '' : '')).slice(0, 160) + (running ? `  ·  ${fmtDur(Date.now() - j.startedAt)}` : ''); };
  sub();
  if (running) bannerTimer = setInterval(sub, 1000);
  const bar = $('.jb-bar i', el);
  bar.style.width = j.kind === 'revise' && j.total ? Math.round((j.handled / j.total) * 100) + '%' : '';
  $('.jb-bar', el).classList.toggle('indet', running && !(j.kind === 'revise' && j.total));
  $('.jb-bar', el).hidden = !running;
  const acts = $('.jb-actions', el);
  acts.innerHTML = '';
  const detail = () => (j.kind === 'adapt' ? openAdapt('progress') : openRevise('progress'));
  acts.append(h('button', { class: 'btn small', text: '详情', onclick: detail }));
  if (running) acts.append(h('button', { class: 'btn small danger', text: '停止', onclick: () => A.stopJob(j.dir) }));
  else {
    if (j.kind === 'adapt' && j.newDir && j.status === 'done') acts.append(h('button', { class: 'btn small primary', text: '打开新文稿', onclick: () => openDeck(j.newDir) }));
    if (j.status === 'error' || j.status === 'cancelled') acts.append(h('button', { class: 'btn small', text: '重试', onclick: detail }));
    acts.append(h('button', { class: 'icon-btn', text: '×', title: '关闭', onclick: async () => { await A.dismissJob(j.dir); delete S.jobs[j.dir]; renderJobBanner(); } }));
  }
}
function onJob(j) {
  const prev = S.jobs[j.dir];
  S.jobs[j.dir] = j;
  if (j.dir === S.dir) renderJobBanner();
  if (AD.dir === j.dir && $('#dlg-adapt').open && j.kind === 'adapt') { renderProgress($('#ad-progress'), j); syncTaskButtons('ad', j); }
  if (RV.dir === j.dir && $('#dlg-revise').open && j.kind === 'revise') { renderProgress($('#rv-progress'), j); syncTaskButtons('rv', j); }
  if (!$('#home').hidden) markHomeJobs();
  if (prev && prev.status === 'running' && j.status !== 'running') {
    if (j.status === 'done') toast(j.kind === 'adapt' ? '适配完成' : `按评论改写完成，已生成 v${j.version}`, 3500);
    else if (j.status === 'error') toast(`${j.kind === 'adapt' ? '适配' : '改写'}失败：${(j.error || '').slice(0, 80)}`, 5000);
    if (j.dir === S.dir) reload();
  }
}
function syncTaskButtons(p, j) {
  const running = j && j.status === 'running';
  $(`#${p}-run`).hidden = running;
  $(`#${p}-stop`).hidden = !running;
}
function markHomeJobs() {
  $$('.deck-card').forEach((c) => {
    const j = S.jobs[c.dataset.dir];
    let b = $('.job-badge', c);
    if (j && j.status === 'running') {
      if (!b) { b = h('span', { class: 'job-badge' }); c.append(b); }
      b.innerHTML = '';
      b.append(h('i', { class: 'spin' }), j.kind === 'adapt' ? '适配中' : '改写中');
    } else if (b) b.remove();
  });
}

// ---------------- 适配对话框 ----------------
const AD = { dir: null, dirty: false, opts: null };
function adOpts() {
  const v = $('#ad-size').value;
  let width, height;
  if (v === '__custom') { width = +$('#ad-w').value; height = +$('#ad-h').value; }
  else if (v === '__deck') ({ width, height } = S.b.deck.size);
  else [width, height] = S.b.presets[v];
  const o = AD.opts;
  return { dir: S.dir, width, height, format: $('#ad-format').value, style: o.mode === 'source' ? 'source' : { mode: o.mode, palette: o.palette, font: o.font } };
}
async function adRegen(force) {
  const o = adOpts();
  LS.set('adaptOpts', { ...AD.opts, format: o.format });
  if (AD.dirty && !force) { $('#ad-note').hidden = false; return; }
  $('#ad-prompt').value = await A.adaptPrompt(o);
  AD.dirty = false;
  $('#ad-note').hidden = true;
  $('#dlg-adapt .dirty').hidden = true;
  $('#ad-reset').hidden = true;
}
function adStyleUi() {
  const o = AD.opts;
  segSet($('#ad-mode'), o.mode);
  const disabled = o.mode === 'source';
  swatchGrid($('#ad-palette'), o.mode === 'dark' ? 'dark' : 'light', o.palette, (id) => { AD.opts.palette = id; adStyleUi(); adRegen(); });
  $('#ad-palette').classList.toggle('disabled', disabled);
  $('#ad-font').disabled = disabled;
  fillFontSelect($('#ad-font'), o.font);
  const pv = $('#ad-font-preview');
  const pal = PALETTES[o.palette], dk = PALETTES_DARK[o.palette];
  Object.assign(pv.style, { fontFamily: FONTS[o.font][1], background: o.mode === 'dark' ? dk[2] : '#fff', color: o.mode === 'dark' ? '#eee' : '#222', borderLeftColor: o.mode === 'dark' ? dk[0] : pal[1] });
  pv.hidden = disabled;
}
function taskTab(dlg, tab) {
  $$('.td-tabs button[data-tab]', dlg).forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $('textarea', dlg).hidden = tab !== 'prompt';
  $('.td-progress', dlg).hidden = tab !== 'progress';
  const note = $('.td-note', dlg);
  if (note && tab !== 'prompt') note.hidden = true;
}
async function openAdapt(tab) {
  if (!S.dir || !slides().length) { toast('文稿还没有页面'); return; }
  commitPopover();
  await refreshSettings();
  const dlg = $('#dlg-adapt');
  const job = S.jobs[S.dir];
  if (AD.dir !== S.dir) {
    AD.dir = S.dir;
    AD.dirty = false;
    const saved = LS.get('adaptOpts', null) || {};
    const ds = S.b.deck.style || {};
    AD.opts = { mode: saved.mode || ds.mode || (S.b.deck.theme === 'dark' ? 'dark' : 'light'), palette: saved.palette || ds.palette || 'classic', font: saved.font || ds.font || 'sans' };
    const sel = $('#ad-size');
    sel.innerHTML = '';
    const sz = S.b.deck.size;
    sel.append(h('option', { value: '__deck', text: `当前画布 ${sz.width}×${sz.height}` }));
    for (const [k, [w, hh]] of Object.entries(S.b.presets)) sel.append(h('option', { value: k, text: `${k}  ${w}×${hh}` }));
    sel.append(h('option', { value: '__custom', text: '自定义…' }));
    $('#ad-custom').hidden = true;
    $('#ad-w').value = sz.width;
    $('#ad-h').value = sz.height;
    $('#ad-format').value = saved.format || 'auto';
    adStyleUi();
    await adRegen(true);
  }
  agentLine($('#ad-agent'));
  renderProgress($('#ad-progress'), job && job.kind === 'adapt' ? job : null);
  syncTaskButtons('ad', job && job.kind === 'adapt' ? job : null);
  taskTab(dlg, tab || (job && job.kind === 'adapt' && job.status === 'running' ? 'progress' : 'prompt'));
  if (!dlg.open) dlg.showModal();
}
async function runAdaptJob() {
  if (!(S.settings && S.settings.agent)) { openConnect(); return; }
  try {
    const j = await A.startJob({ dir: AD.dir, kind: 'adapt', prompt: $('#ad-prompt').value });
    onJob(j);
    taskTab($('#dlg-adapt'), 'progress');
  } catch (e) { toast(cleanErr(e), 5000); if (/连接/.test(cleanErr(e))) openConnect(); }
}

// ---------------- 按评论改写 ----------------
const RV = { dir: null, dirty: false, scope: 'all' };
async function rvRegen(force) {
  if (RV.dirty && !force) return;
  const s = curSlide();
  const d = S.b.deck;
  RV.next = Math.max(d.version || 1, ...(d.versions || []).map((x) => x.v), 1) + 1;
  $('#rv-next').textContent = 'v' + RV.next;
  $('#rv-prompt').value = await A.revisePrompt({ dir: S.dir, scope: RV.scope, slideId: s && s.id, nextVersion: RV.next });
  RV.dirty = false;
  $('#dlg-revise .dirty').hidden = true;
  $('#rv-reset').hidden = true;
  const list = $('#rv-list');
  list.innerHTML = '';
  const all = numberedComments().filter((c) => c.status !== 'resolved' && (RV.scope === 'all' || (s && c.slideId === s.id)));
  list.append(h('div', { class: 'lbl', text: `将处理 ${all.length} 条评论` }));
  for (const c of all.slice(0, 30)) list.append(h('div', { class: 'rv-item' }, h('b', { text: c.n }), h('span', { text: (c.anchor && c.anchor.text ? `「${c.anchor.text.slice(0, 18)}」` : '') + (c.body || '（仅划线）') })));
  $('#rv-run').disabled = !all.length;
}
async function openRevise(tab) {
  if (!S.dir) return;
  commitPopover();
  await refreshSettings();
  const dlg = $('#dlg-revise');
  const job = S.jobs[S.dir];
  const running = job && job.kind === 'revise' && job.status === 'running';
  if (RV.dir !== S.dir || !running) { RV.dir = S.dir; if (!running) { RV.dirty = false; segSet($('#rv-scope'), RV.scope); await rvRegen(true); } }
  agentLine($('#rv-agent'));
  renderProgress($('#rv-progress'), job && job.kind === 'revise' ? job : null);
  syncTaskButtons('rv', job && job.kind === 'revise' ? job : null);
  taskTab(dlg, tab || (running ? 'progress' : 'prompt'));
  if (!dlg.open) dlg.showModal();
}
async function runReviseJob() {
  if (!(S.settings && S.settings.agent)) { openConnect(); return; }
  try {
    const s = curSlide();
    const j = await A.startJob({ dir: RV.dir, kind: 'revise', prompt: $('#rv-prompt').value, opts: { slideId: RV.scope === 'slide' && s ? s.id : null } });
    onJob(j);
    taskTab($('#dlg-revise'), 'progress');
  } catch (e) { toast(cleanErr(e), 5000); }
}

// ---------------- 连接 Agent ----------------
let CN_running = null;
async function openConnect() {
  await refreshSettings();
  renderConnect();
  $('#cn-custom-cmd').value = (S.settings.agent && S.settings.agent.custom) || LS.get('customCmd', '');
  const dlg = $('#dlg-connect');
  if (!dlg.open) dlg.showModal();
}
function renderConnect() {
  const box = $('#cn-list');
  box.innerHTML = '';
  const launchers = S.settings.launchers || {};
  for (const k of KNOWN) {
    const a = AGENTS.find((x) => x.id === k.id);
    const st = (S.settings.agentStatus || {})[k.id];
    const isDefault = S.settings.agent && S.settings.agent.id === k.id;
    const model = h('input', { class: 'cn-model', placeholder: '模型（可选，留空自动选择）', value: (isDefault && S.settings.agent.model) || (st && st.model) || '' });
    const launch = h('input', { class: 'cn-model', placeholder: `启动命令（可选，默认 ${k.id}）`, value: launchers[k.id] || '', title: '如果你通过包装命令启动这个 Agent（例如公司内部的启动器），把完整命令填在这里，例如「my-wrapper claude」' });
    const status = !a ? h('span', { class: 'chip', text: '未检测到' }) : !st ? h('span', { class: 'chip', text: '未测试' }) : st.ok ? h('span', { class: 'chip ok', text: `可自动运行 · ${st.model || '默认模型'}` }) : h('span', { class: 'chip bad', text: '上次未跑通' });
    box.append(h('div', { class: 'cn-row' + (isDefault ? ' on' : '') },
      h('div', { class: 'cn-main' }, h('b', { text: k.name }), status, isDefault ? h('span', { class: 'chip page', text: '当前使用' }) : null,
        a ? h('small', { text: a.path.replace(/^\/Users\/[^/ ]+/, '~') }) : h('small', { text: `没有在 PATH 里找到 ${k.id}；已安装但用包装命令启动的话，在右侧填启动命令` }),
        st && !st.ok && st.tried ? h('small', { class: 'err', text: st.tried.map((t) => `${t.model}：${t.error}`).join('；').slice(0, 300) }) : null,
        st && !st.ok ? h('small', { class: 'muted', text: '提示：' + k.login }) : null),
      h('div', { class: 'cn-inputs' }, launch, model),
      h('div', { class: 'cn-acts' },
        st && st.ok && !isDefault ? h('button', { class: 'btn small', text: '设为使用', onclick: async () => { S.settings = await A.setSettings({ agent: { id: k.id, model: st.model } }); renderConnect(); } }) : null,
        h('button', { class: 'btn small primary', text: CN_running === k.id ? '测试中…' : st ? '重新测试' : '连接并测试', disabled: !!CN_running || (!a && !launch.value.trim()), onclick: () => connectRun(k.id, model.value.trim() || null, undefined, launch.value.trim()) }))));
    launch.addEventListener('input', () => { const b = launch.closest('.cn-row').querySelector('.btn.primary'); if (!a) b.disabled = !!CN_running || !launch.value.trim(); });
  }
  const cur = S.settings.agent;
  $('#cn-status').textContent = cur ? `自动功能使用：${agentName(cur.id)} · ${cur.model || '默认模型'}` : '还没有跑通的 Agent';
}
async function connectRun(id, model, custom, launcher) {
  CN_running = id;
  const log = $('#cn-log');
  log.hidden = false;
  log.innerHTML = '';
  log.append(h('div', { class: 'pg-head' }, h('span', { class: 'pg-state running', text: '测试中' }), h('span', { class: 'muted', text: agentName(id) })));
  log.append(h('div', { class: 'pg-steps' }));
  renderConnect();
  try { await A.connectAgent({ id, model, custom, launcher }); } catch (e) { addCnStep({ state: 'fail', text: cleanErr(e) }); }
  CN_running = null;
  await refreshSettings();
  renderConnect();
  renderAutoStatus();
  if (window.renderMcp) renderMcp();
}
function addCnStep(e) {
  const list = $('#cn-log .pg-steps');
  if (!list) return;
  const cls = { run: 'tool', ok: 'ok', warn: 'warn', fail: 'error' }[e.state] || 'tool';
  $$('.pg-step.cur', list).forEach((x) => x.classList.remove('cur'));
  list.append(h('div', { class: `pg-step ${cls}${e.state === 'run' ? ' cur' : ''}` }, h('span', { class: 'pg-ic' }), h('span', { class: 'pg-tx', text: e.text })));
  list.scrollTop = list.scrollHeight;
  if (e.step === 'done') { const st = $('#cn-log .pg-state'); st.className = 'pg-state ' + (e.state === 'ok' ? 'done' : 'error'); st.textContent = e.state === 'ok' ? '已跑通' : '未跑通'; }
}
function renderAutoStatus() {
  const el = $('#auto-status');
  if (!el || !S.settings) return;
  el.innerHTML = '';
  const a = S.settings.agent;
  el.append(h('span', { class: 'dot ' + (a ? 'on' : 'warn') }), a ? `自动适配 / 处理评论：${agentName(a.id)} · ${a.model || '默认模型'}` : '自动适配 / 处理评论：还没有连接可自动运行的 Agent');
}

// ---------------- 版本 ----------------
function renderVersionChip() {
  const chip = $('#ver-chip');
  const d = S.b && S.b.deck;
  if (!d || !d.versions || !d.versions.length) { chip.hidden = true; return; }
  chip.hidden = false;
  chip.textContent = `v${d.version || d.versions[d.versions.length - 1].v} ▾`;
}
function openVersionMenu() {
  const m = $('#ver-menu');
  const d = S.b.deck;
  m.innerHTML = '';
  for (const v of [...d.versions].reverse()) {
    const cur = (d.version || 1) === v.v;
    m.append(h('button', { class: cur ? 'cur' : '', onclick: async () => { m.hidden = true; if (cur) return; await safe(() => A.switchVersion(S.dir, v.v), `已切换到 v${v.v}`); S.counts = {}; clearThumbs(); await reload(); } },
      h('b', { text: `v${v.v}` }), h('span', { text: ` ${KIND_LABEL[v.kind] || v.kind || ''}${v.failed ? '（未完成）' : ''} · ${ago(v.at)}` }), cur ? h('span', { class: 'ver-cur', text: '当前' }) : null,
      v.note ? h('small', { text: v.note }) : null));
  }
  m.hidden = false;
}

// ---------------- 文稿风格（文稿页签） ----------------
const _renderDeckTab = renderDeckTab;
renderDeckTab = function () {
  _renderDeckTab();
  const box = $('#tab-deck');
  const d = S.b.deck;
  const st = { mode: (d.style && d.style.mode) || (d.theme === 'dark' ? 'dark' : 'light'), palette: (d.style && d.style.palette) || 'classic', font: (d.style && d.style.font) || 'sans' };
  const save = (patch) => safe(() => A.updateDeck(S.dir, { style: { ...st, ...patch } })).then(reload);
  const seg = h('div', { class: 'seg' }, h('button', { 'data-v': 'light', text: '浅色' }), h('button', { 'data-v': 'dark', text: '深色' }));
  segSet(seg, st.mode);
  segBind(seg, (v) => save({ mode: v }));
  const grid = h('div', { class: 'swatches small' });
  swatchGrid(grid, st.mode, st.palette, (id) => save({ palette: id }));
  const font = h('select');
  fillFontSelect(font, st.font);
  font.onchange = () => save({ font: font.value });
  const hasHtml = d.slides.some((s) => s.blocks.some((b) => b.type === 'html'));
  const sec = h('div', { class: 'section' }, h('h4', { text: '风格' }), seg, grid, h('label', {}, '字体', font),
    hasHtml ? h('p', { class: 'muted small', style: { margin: 0 }, text: 'HTML 页的配色由页面自己决定；想按新风格重排，用顶栏「✦ 适配」。' }) : h('p', { class: 'muted small', style: { margin: 0 }, text: 'Markdown 和代码页立即按这里的风格渲染。' }));
  box.insertBefore(sec, box.children[1] || null);
  if (d.versions && d.versions.length) {
    const vs = h('div', { class: 'section' }, h('h4', { text: '版本' }));
    for (const v of [...d.versions].reverse()) {
      const cur = (d.version || 1) === v.v;
      vs.append(h('div', { class: 'ver-row' + (cur ? ' cur' : '') }, h('b', { text: 'v' + v.v }), h('div', {}, h('span', { text: `${KIND_LABEL[v.kind] || ''} · ${ago(v.at)}${v.failed ? ' · 未完成' : ''}` }), v.note ? h('small', { text: v.note }) : null),
        cur ? h('span', { class: 'chip ok', text: '当前' }) : h('button', { class: 'btn small', text: '切换', onclick: async () => { await safe(() => A.switchVersion(S.dir, v.v), `已切换到 v${v.v}`); S.counts = {}; clearThumbs(); await reload(); } })));
    }
    box.insertBefore(vs, sec.nextSibling);
  }
};

// ---------------- 评论区：一键处理 ----------------
const _renderComments = renderComments;
renderComments = function () {
  _renderComments();
  $$('#cm-list .cm-auto').forEach((x) => x.remove());
  const tb = $('#cm-list .cm-toolbar');
  if (!tb || !S.b) return;
  const open = S.b.comments.filter((c) => c.status !== 'resolved').length;
  const j = S.jobs[S.dir];
  const running = j && j.kind === 'revise' && j.status === 'running';
  const btn = h('button', { class: 'btn small agent-btn' + (running ? ' running' : ''), disabled: !open && !running, onclick: () => openRevise() },
    running ? h('i', { class: 'spin' }) : '✦', running ? ` 处理中 ${j.handled}/${j.total}` : ` 让 Agent 处理评论${open ? `（${open}）` : ''}`);
  tb.parentNode.insertBefore(h('div', { class: 'cm-auto' }, btn), tb);
};

// ---------------- 首页 ----------------
const _showHome = showHome;
showHome = async function () { await _showHome(); markHomeJobs(); renderAutoStatus(); };

// ---------------- 绑定 ----------------
(function bindAgentUi() {
  $$('dialog [data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()));
  $('#btn-adapt').onclick = () => openAdapt();
  $('#home-connect').onclick = openConnect;
  // 适配
  $('#ad-size').onchange = () => { $('#ad-custom').hidden = $('#ad-size').value !== '__custom'; adRegen(); };
  $('#ad-format').onchange = () => adRegen();
  $('#ad-w').onchange = () => adRegen();
  $('#ad-h').onchange = () => adRegen();
  segBind($('#ad-mode'), (v) => { AD.opts.mode = v; adStyleUi(); adRegen(); });
  $('#ad-font').onchange = () => { AD.opts.font = $('#ad-font').value; adStyleUi(); adRegen(); };
  $('#ad-prompt').addEventListener('input', () => { AD.dirty = true; $('#dlg-adapt .dirty').hidden = false; $('#ad-reset').hidden = false; });
  $('#ad-reset').onclick = () => adRegen(true);
  $('#ad-regen').onclick = () => adRegen(true);
  $('#ad-copy').onclick = () => { A.copy($('#ad-prompt').value); toast('Prompt 已复制，粘贴给连了 AgentSlide MCP 的 Agent 即可'); };
  $('#ad-run').onclick = runAdaptJob;
  $('#ad-stop').onclick = () => A.stopJob(AD.dir);
  $$('#dlg-adapt .td-tabs button[data-tab]').forEach((b) => (b.onclick = () => taskTab($('#dlg-adapt'), b.dataset.tab)));
  // 改写
  segBind($('#rv-scope'), (v) => { RV.scope = v; rvRegen(true); });
  $('#rv-prompt').addEventListener('input', () => { RV.dirty = true; $('#dlg-revise .dirty').hidden = false; $('#rv-reset').hidden = false; });
  $('#rv-reset').onclick = () => rvRegen(true);
  $('#rv-copy').onclick = () => { A.copy($('#rv-prompt').value); toast('Prompt 已复制'); };
  $('#rv-run').onclick = runReviseJob;
  $('#rv-stop').onclick = () => A.stopJob(RV.dir);
  $$('#dlg-revise .td-tabs button[data-tab]').forEach((b) => (b.onclick = () => taskTab($('#dlg-revise'), b.dataset.tab)));
  for (const id of ['#ad-prompt', '#rv-prompt', '#cn-custom-cmd']) $(id).addEventListener('keydown', (e) => e.stopPropagation());
  // 连接
  A.onAgentTest(addCnStep);
  $('#cn-custom-test').onclick = () => { const c = $('#cn-custom-cmd').value.trim(); if (!c) return; LS.set('customCmd', c); connectRun('custom', null, c); };
  // 版本
  $('#ver-chip').onclick = (e) => { e.stopPropagation(); if ($('#ver-menu').hidden) openVersionMenu(); else $('#ver-menu').hidden = true; };
  // 演示选项
  $('#btn-present-opt').onclick = (e) => { e.stopPropagation(); $('#present-menu').hidden = !$('#present-menu').hidden; $('#opt-presenter').checked = !!(S.settings && S.settings.presenter); };
  $('#present-menu').addEventListener('click', (e) => e.stopPropagation());
  $('#opt-presenter').onchange = async (e) => { S.settings = await A.setSettings({ presenter: e.target.checked }); toast(e.target.checked ? '已开启演讲者视图（接外接屏时生效）' : '已关闭演讲者视图'); };
  $$('#present-menu button[data-present]').forEach((b) => (b.onclick = () => { $('#present-menu').hidden = true; present(b.dataset.present === 'here'); }));
  document.addEventListener('click', () => { $('#ver-menu').hidden = true; $('#present-menu').hidden = true; });
  A.onJobUpdate(onJob);
  A.listJobs().then((list) => { for (const j of list) S.jobs[j.dir] = j; renderJobBanner(); markHomeJobs(); });
  refreshSettings().then(renderAutoStatus);
})();
