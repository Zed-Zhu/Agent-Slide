const { app, BrowserWindow, ipcMain, dialog, shell, screen, Menu, clipboard, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const store = require('./lib/store');
const { createServer } = require('./lib/server');

app.setName('AgentSlide');
const APP_DIR = __dirname;
const PREFERRED_PORT = 47123;
const token = crypto.randomBytes(16).toString('hex');
let mainWin = null;
let presentWin = null;
let pendingOpen = [];
let server;

if (!app.requestSingleInstanceLock()) app.quit();

// ---------------- 窗口 ----------------
function webPrefs() {
  return { preload: path.join(APP_DIR, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: !process.env.AGENTSLIDE_TEST_HIDDEN };
}
function guardNavigation(win) {
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !url.startsWith(`http://127.0.0.1:${server.port}`)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 1480, height: 920, minWidth: 980, minHeight: 620, title: 'AgentSlide',
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 }, backgroundColor: '#f5f5f7', show: false,
    webPreferences: webPrefs(),
  });
  guardNavigation(mainWin);
  mainWin.loadFile(path.join(APP_DIR, 'app', 'index.html'));
  // AGENTSLIDE_TEST_HIDDEN 仅用于自动化测试：窗口不显示
  if (!process.env.AGENTSLIDE_TEST_HIDDEN) mainWin.once('ready-to-show', () => mainWin.show());
  mainWin.on('closed', () => { mainWin = null; if (presentWin) presentWin.close(); });
}

function send(cmd, payload) { if (mainWin) mainWin.webContents.send(cmd, payload); }

// ---------------- 打开文件 / 目录 ----------------
function openPath(p) {
  p = path.resolve(p);
  let dir;
  const inLib = (d) => d.startsWith(store.ROOT + '/') && store.isDeckDir(d);
  if (fs.statSync(p).isDirectory()) dir = inLib(p) ? p : store.adoptFolder(p);
  else if (path.basename(p) === 'deck.json' && inLib(path.dirname(p))) dir = path.dirname(p);
  else if (inLib(path.dirname(path.dirname(p))) && path.basename(path.dirname(p)) === 'slides') dir = path.dirname(path.dirname(p));
  else dir = store.deckFromFile(p);
  store.touchRecent(dir);
  return dir;
}

app.on('open-file', (e, file) => {
  e.preventDefault();
  if (!mainWin || mainWin.webContents.isLoading()) { pendingOpen.push(file); return; }
  try { send('open-deck', { dir: openPath(file) }); } catch (err) { dialog.showErrorBox('无法打开', err.message); }
});
app.on('second-instance', (e, argv) => {
  if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); }
  const f = argv.slice(1).find((a) => !a.startsWith('-') && fs.existsSync(a) && a !== APP_DIR && a !== '.');
  if (f) try { send('open-deck', { dir: openPath(f) }); } catch {}
});

// ---------------- 文件监听 ----------------
let watchers = [];
let watchTimer = null;
function unwatch() { for (const w of watchers) try { w.close(); } catch {} watchers = []; }
function watchDeck(dir) {
  unwatch();
  const fire = (why) => {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      if (store.isDeckDir(dir)) server.allowDeck(dir);
      send('deck:changed', { dir, why });
      if (presentWin) presentWin.webContents.send('deck:changed', { dir });
    }, 150);
  };
  try {
    watchers.push(fs.watch(dir, { recursive: true }, (ev, f) => { if (f && /\.tmp$/.test(f)) return; fire(f); }));
  } catch {}
  // 引用的外部文件：监听其所在目录
  try {
    const deck = store.loadDeck(dir);
    const ext = new Map();
    for (const s of deck.slides) for (const b of s.blocks) {
      if (b.src && path.isAbsolute(b.src) && !b.src.startsWith(dir + '/')) {
        const d = path.dirname(b.src);
        if (!ext.has(d)) ext.set(d, new Set());
        ext.get(d).add(path.basename(b.src));
      }
    }
    for (const [d] of ext) {
      try { watchers.push(fs.watch(d, { recursive: true }, (ev, f) => { if (f && !/\.tmp$|^\.|\.swp$/.test(f)) fire(f); })); } catch {}
    }
  } catch {}
}

function bundle(dir) {
  server.allowDeck(dir);
  const deck = store.loadDeck(dir);
  const mtimes = {};
  for (const s of deck.slides) {
    mtimes[s.id] = s.blocks.map((b) => { const p = store.blockPath(dir, b); try { return p ? fs.statSync(p).mtimeMs : 0; } catch { return -1; } });
  }
  return { dir, deck, comments: store.loadComments(dir), layouts: store.allLayouts(deck), mtimes, presets: store.PRESETS };
}

// ---------------- 运行代码 ----------------
const procs = new Map();
const RUNNERS = {
  python: ['py', 'python3 -u "$F"'], py: ['py', 'python3 -u "$F"'],
  javascript: ['js', 'NODE'], js: ['js', 'NODE'], node: ['js', 'NODE'],
  typescript: ['ts', 'npx -y tsx "$F"'], ts: ['ts', 'npx -y tsx "$F"'],
  bash: ['sh', 'bash "$F"'], sh: ['sh', 'bash "$F"'], shell: ['sh', 'bash "$F"'], zsh: ['zsh', 'zsh "$F"'],
  swift: ['swift', 'swift "$F"'], ruby: ['rb', 'ruby "$F"'], go: ['go', 'go run "$F"'],
};
function runCode(sender, { runId, lang, code, dir }) {
  const r = RUNNERS[(lang || '').toLowerCase()];
  const out = (stream, chunk) => { if (!sender.isDestroyed()) sender.send('code:output', { runId, stream, chunk }); };
  const done = (payload) => { if (!sender.isDestroyed()) sender.send('code:done', { runId, ...payload }); };
  if (!r) return done({ error: `不支持运行 ${lang}` });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentslide-run-'));
  const file = path.join(tmp, `main.${r[0]}`);
  fs.writeFileSync(file, code);
  const env = { ...process.env, F: file, PYTHONUNBUFFERED: '1', FORCE_COLOR: '0', PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || '/usr/bin:/bin'}` };
  let child;
  const cwd = dir && fs.existsSync(dir) ? dir : os.homedir();
  if (r[1] === 'NODE') child = spawn(process.execPath, [file], { cwd, env: { ...env, ELECTRON_RUN_AS_NODE: '1' } });
  else child = spawn('/bin/zsh', ['-lc', r[1]], { cwd, env });
  procs.set(runId, child);
  const timer = setTimeout(() => { out('stderr', '\n[超时 120s，已终止]\n'); child.kill('SIGKILL'); }, 120000);
  child.stdout.on('data', (d) => out('stdout', d.toString()));
  child.stderr.on('data', (d) => out('stderr', d.toString()));
  child.on('error', (e) => { clearTimeout(timer); procs.delete(runId); done({ error: e.message }); });
  child.on('close', (codeNum, sig) => {
    clearTimeout(timer);
    procs.delete(runId);
    fs.rm(tmp, { recursive: true, force: true }, () => {});
    done({ code: codeNum ?? sig });
  });
}

// ---------------- 截图（给 MCP 用） ----------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function screenshot({ deck, slide, page = 0, width = 1280 }) {
  const dir = store.resolveDeck(deck);
  const d = store.loadDeck(dir);
  if (!d.slides.length) throw new Error('文稿还没有页面');
  const s = slide !== undefined && slide !== null && slide !== '' ? store.findSlide(d, slide) : d.slides[0];
  const size = s.viewport || d.size;
  server.allowDeck(dir);
  // 与导出 PDF 同一套渲染：离屏窗口按 2 倍像素建，再用 zoomFactor 把 CSS 视口还原成画布尺寸（否则 Retina 屏上视口只有一半）
  const scale = Math.min(2, 4096 / Math.max(size.width, size.height));
  const win = new BrowserWindow({
    show: false, width: Math.round(size.width * scale), height: Math.round(size.height * scale), useContentSize: true, enableLargerThanScreen: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, zoomFactor: scale },
  });
  try {
    win.webContents.setFrameRate(30);
    await win.loadURL(server.frameUrl(dir, s.id, { mode: 'shot', page: String(page) }));
    win.webContents.setZoomFactor(scale);
    for (let i = 0; i < 100; i++) {
      if (await win.webContents.executeJavaScript('!!window.__adReady').catch(() => false)) break;
      await sleep(100);
    }
    await sleep(500);
    const count = await win.webContents.executeJavaScript('window.__adCount || 1').catch(() => 1);
    const vp = await win.webContents.executeJavaScript('[innerWidth, innerHeight]').catch(() => null);
    if (vp && (Math.abs(vp[0] - size.width) > 2 || Math.abs(vp[1] - size.height) > 2)) console.warn('[screenshot] viewport mismatch', vp, size);
    const img = await win.webContents.capturePage();
    const sized = img.getSize().width !== width ? img.resize({ width: Math.round(width), quality: 'best' }) : img;
    return { png: sized.toPNG(), pageCount: count };
  } finally {
    win.destroy();
  }
}

// ---------------- 导出 PDF ----------------
// 每一屏按画布尺寸离屏渲染成 2x 图片，逐页写进 PDF（所见即所得，HTML 里的动画/Canvas/视频首帧都能保留）。
// 可选：在页面上画出划线 / 框选，并在末尾附上评论汇总（文字可选中）。
const escHtml = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
async function exportPdf({ deck, out, annotations = false, onProgress }) {
  const { PDFDocument } = require('pdf-lib');
  const dir = store.resolveDeck(deck);
  const d = store.loadDeck(dir);
  if (!d.slides.length) throw new Error('文稿还没有页面');
  server.allowDeck(dir);
  out = out || path.join(os.homedir(), 'Downloads', `${d.title.replace(/[\/\\:*?"<>|]/g, ' ').trim() || 'slides'}.pdf`);
  const comments = store.loadComments(dir).map((c, i) => ({ ...c, n: i + 1 }));
  const pdf = await PDFDocument.create();
  pdf.setTitle(d.title);
  pdf.setCreator('AgentSlide');
  let done = 0;
  const pageMap = [];
  for (let si = 0; si < d.slides.length; si++) {
    const s = d.slides[si];
    const size = s.viewport || d.size;
    const scale = Math.min(2, 4096 / Math.max(size.width, size.height));
    const win = new BrowserWindow({
      show: false, width: Math.round(size.width * scale), height: Math.round(size.height * scale), useContentSize: true, enableLargerThanScreen: true,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, zoomFactor: scale },
    });
    try {
      win.webContents.setFrameRate(30);
      await win.loadURL(server.frameUrl(dir, s.id, { mode: 'shot', page: '0' }));
      win.webContents.setZoomFactor(scale);
      for (let i = 0; i < 150; i++) {
        if (await win.webContents.executeJavaScript('!!window.__adReady').catch(() => false)) break;
        await sleep(100);
      }
      await sleep(300);
      const count = await win.webContents.executeJavaScript('window.__adCount || 1').catch(() => 1);
      const mine = comments.filter((c) => c.slideId === s.id && c.status !== 'resolved');
      if (annotations && mine.length) {
        await win.webContents.executeJavaScript(`(() => { const m = (o) => window.postMessage(Object.assign({ __ad: true }, o), '*');
          m({ type: 'scale', scale: ${1 / 1.6} }); m({ type: 'showAnn', show: true }); m({ type: 'comments', comments: ${JSON.stringify(mine)} }); })()`);
      }
      for (let p = 0; p < count; p++) {
        await win.webContents.executeJavaScript(`window.postMessage({ __ad: true, type: 'page', page: ${p} }, '*')`);
        await sleep(p === 0 && !annotations ? 150 : 350);
        const img = await win.webContents.capturePage();
        const jpg = await pdf.embedJpg(img.toJPEG(90));
        const page = pdf.addPage([size.width * 0.75, size.height * 0.75]);
        page.drawImage(jpg, { x: 0, y: 0, width: size.width * 0.75, height: size.height * 0.75 });
        pageMap.push({ slide: si + 1, screen: p + 1, count });
        if (onProgress) onProgress({ slide: si + 1, slides: d.slides.length, pages: pageMap.length });
      }
    } finally {
      win.destroy();
    }
    done++;
  }
  // 评论汇总附录
  const listed = comments.filter((c) => c.status !== 'resolved' || c.replies.length);
  if (annotations && listed.length) {
    const rows = listed.map((c) => {
      const si = d.slides.findIndex((x) => x.id === c.slideId);
      const a = c.anchor || {};
      const where = si < 0 ? '页面已删除' : `第 ${si + 1} 页` + (a.page ? ` · 第 ${a.page + 1} 屏` : '');
      const target = a.kind === 'text' ? `“${escHtml(a.text)}”` : a.kind === 'rect' ? `框选区域${a.time !== undefined ? ` · 视频 ${Math.floor(a.time / 60)}:${String(Math.floor(a.time % 60)).padStart(2, '0')}` : ''}` : '整页';
      const replies = c.replies.map((r) => `<div class="r"><b>${r.author === 'agent' ? 'Agent' : '我'}</b>：${escHtml(r.body)}</div>`).join('');
      return `<div class="c${c.status === 'resolved' ? ' done' : ''}"><div class="h"><span class="n">${c.n}</span>${where}<span class="t">${target}</span>${c.status === 'resolved' ? '<span class="ok">已解决</span>' : ''}</div><div class="b">${escHtml(c.body || '（仅划线）')}</div>${replies}</div>`;
    }).join('');
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{font:13px/1.6 -apple-system,"PingFang SC",sans-serif;color:#1c1d21;margin:0}h1{font-size:20px;margin:0 0 16px}
      .c{border:1px solid #e3e4e8;border-radius:8px;padding:10px 12px;margin-bottom:10px;break-inside:avoid}.c.done{opacity:.6}
      .h{display:flex;gap:8px;align-items:center;color:#687080;font-size:12px}.n{background:#e0a800;color:#fff;border-radius:9px;min-width:18px;text-align:center;font-weight:700}
      .t{color:#1c1d21;flex:1;overflow:hidden}.ok{color:#23963d}.b{margin-top:4px;white-space:pre-wrap}.r{margin-top:4px;padding:4px 8px;background:#f4f5f8;border-radius:6px;white-space:pre-wrap}
      </style><h1>${escHtml(d.title)} · 评论汇总（${listed.length} 条）</h1>${rows}`;
    const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
    try {
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const buf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
      const extra = await PDFDocument.load(buf);
      for (const pg of await pdf.copyPages(extra, extra.getPageIndices())) pdf.addPage(pg);
    } finally { w.destroy(); }
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, await pdf.save());
  return { path: out, pages: pageMap.length, slides: d.slides.length, appendix: annotations && listed.length > 0 };
}

// ---------------- 设置（每个用户自己的，存在 userData） ----------------
const agents = require('./lib/agents');
const { buildAdaptPrompt, buildRevisePrompt, MARK } = require('./lib/prompts');
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() { return { agent: null, presenter: false, agentStatus: {}, launchers: {}, ...(readJsonSafe(SETTINGS_FILE()) || {}) }; }
function saveSettings(patch) { const st = { ...loadSettings(), ...patch }; fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true }); fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(st, null, 2)); return st; }
const mcpEntry = () => agents.mcpEntry(process.execPath, path.join(app.getAppPath(), 'mcp', 'server.js'));

// ---------------- Agent 连接：写配置 + 实测自动运行 ----------------
let testing = null;
async function connectAgent(sender, { id, custom, model, launcher, install = true }) {
  if (launcher !== undefined && id !== 'custom') { const st0 = loadSettings(); st0.launchers = { ...(st0.launchers || {}), [id]: String(launcher || '').trim() }; saveSettings(st0); }
  launcher = (loadSettings().launchers || {})[id] || '';
  if (testing) throw new Error('正在测试另一个 Agent');
  const emit = (e) => { if (!sender.isDestroyed()) sender.send('agent:test', { id, ...e }); };
  testing = id;
  try {
    let installed = null;
    if (install && id !== 'custom') {
      emit({ step: 'install', state: 'run', text: '写入 MCP 配置…' });
      try { installed = await agents.installMcp(id, mcpEntry(), launcher); emit({ step: 'install', state: 'ok', text: installed }); }
      catch (e) { emit({ step: 'install', state: 'warn', text: '写入配置失败：' + e.message + '（不影响自动功能，可手动配置）' }); }
    }
    emit({ step: 'run', state: 'run', text: '无界面运行并调用 AgentSlide 工具…' });
    const r = await agents.test({ agent: id, entry: mcpEntry(), custom, launcher, preferModel: model, onStep: (x) => emit({ step: 'run', state: 'run', text: x.step === 'retry' ? `「${x.model}」${x.text}` : x.text }) });
    const st = loadSettings();
    st.agentStatus[id] = { ok: r.ok, model: r.ok ? r.model : null, actualModel: r.actualModel || null, at: new Date().toISOString(), tried: r.tried, installed };
    if (r.ok) st.agent = { id, model: r.model, custom: id === 'custom' ? custom : undefined };
    saveSettings(st);
    emit({ step: 'done', state: r.ok ? 'ok' : 'fail', result: r, text: r.ok ? `可以自动运行（模型：${r.model || '默认'}${r.actualModel ? ' → ' + r.actualModel : ''}）` : '没有跑通：' + r.tried.map((t) => `${t.model}：${t.error}`).join('；') });
    return r;
  } finally { testing = null; }
}

// ---------------- 自动任务（按文稿独立）：适配 / 按评论改写 ----------------
const jobs = new Map(); // dir -> job
function jobView(j) { return j && { id: j.id, dir: j.dir, kind: j.kind, status: j.status, startedAt: j.startedAt, endedAt: j.endedAt, steps: j.steps.slice(-200), pages: j.pages, total: j.total, handled: j.handled, newDir: j.newDir, version: j.version, error: j.error, result: j.result, agent: j.agentName, model: j.model }; }
function pushJob(j, patch) {
  Object.assign(j, patch || {});
  const v = jobView(j);
  if (mainWin) mainWin.webContents.send('job:update', v);
}
function stepLabel(e) {
  const n = e.name;
  const i = e.input || {};
  const map = { get_canvas: '读取画布规范', read_slide: '读取内容', get_deck: '读取文稿结构', create_deck: '新建文稿', add_slide: '写入页面', update_slide: '改写页面', patch_slide: '修改内容', screenshot_slide: '截图检查', open_in_app: '打开新文稿', list_comments: '读取评论', reply_comment: '回复评论', resolve_comment: '标记已解决', get_app_state: '读取应用状态' };
  let extra = '';
  if (i.page) extra = ` · 第 ${i.page} 屏`;
  else if (i.slide !== undefined && n !== 'patch_slide') extra = ` · 第 ${i.slide} 页`;
  if (n === 'create_deck' && i.title) extra = ` · ${i.title}`;
  if (n === 'patch_slide' && Array.isArray(i.edits) && i.edits.some((x) => String(x.old).includes('AGENTSLIDE:NEXT'))) return '追加页面';
  if (n === 'reply_comment' && i.resolve) return '回复并解决评论';
  return (map[n] || n) + extra;
}
function countPages(file) {
  try {
    const t = fs.readFileSync(file, 'utf8');
    if (/\.md$/i.test(file)) return t.split(/\n\s*---\s*\n/).filter((x) => x.replace(/<!--[^>]*-->/g, '').trim()).length;
    return (t.match(/<section\b/gi) || []).length || 1;
  } catch { return 0; }
}
function startJob({ dir, kind, prompt, opts = {} }) {
  if (jobs.get(dir) && jobs.get(dir).status === 'running') throw new Error('这份文稿已经有任务在运行');
  const st = loadSettings();
  const a = st.agent;
  if (!a || !a.id) throw Object.assign(new Error('还没有连接可自动运行的 Agent，请先在「连接 Agent」里测试通过'), { code: 'NO_AGENT' });
  const det = agents.detect(st.launchers || {}).find((x) => x.id === a.id);
  const j = { id: crypto.randomBytes(4).toString('hex'), dir, kind, status: 'running', startedAt: Date.now(), steps: [], pages: 0, total: 0, handled: 0, agentName: det ? det.name : a.id, model: a.model || '默认模型' };
  jobs.set(dir, j);
  if (kind === 'revise') {
    const targets = store.loadComments(dir).filter((c) => c.status !== 'resolved' && (!opts.slideId || c.slideId === opts.slideId));
    j.targets = targets.map((c) => c.id);
    j.total = targets.length;
    const f = store.forkVersion(dir, { kind: 'revise', note: `按 ${targets.length} 条评论改写（进行中）` });
    j.version = f.v;
    j.files = f.files;
    j.prevHashes = f.files.map((x) => { try { return fs.readFileSync(x, 'utf8'); } catch { return ''; } });
    prompt = prompt.replace(/v\d+(?=[，,。\s）)])/g, (m) => m); // 用户编辑过的 prompt 原样使用
  }
  const step = (text, type = 'step') => { j.steps.push({ t: Date.now(), type, text }); pushJob(j); };
  step(`启动 ${j.agentName}（${j.model}）`);
  const h = agents.start({
    agent: a.id, model: a.model, custom: a.custom, launcher: (st.launchers || {})[a.id], entry: mcpEntry(), prompt, cwd: dir,
    onEvent: (e) => {
      if (e.type === 'init') step(`已连接 MCP：${(e.mcp || []).map((x) => x.name + (x.ok ? '' : '（' + x.status + '）')).join('、') || 'agentslide'}${e.model ? ' · 模型 ' + e.model : ''}`);
      else if (e.type === 'tool') step(stepLabel(e), 'tool');
      else if (e.type === 'text') step(e.text, 'text');
      else if (e.type === 'retry') step(`服务异常，重试中：${e.text}${e.max ? `（${e.attempt}/${e.max}）` : ''}`, 'warn');
    },
  });
  j.child = h.child;
  // 进度：适配数新文稿里的页数，改写数已解决的评论
  const poll = setInterval(() => {
    try {
      if (kind === 'adapt') {
        const nd = j.newDir || store.listDecks().map((x) => x.dir).find((d) => { try { const dd = store.loadDeck(d); return dd.adaptedFrom === dir && new Date(dd.createdAt).getTime() >= j.startedAt - 1000; } catch { return false; } });
        if (nd) {
          j.newDir = nd;
          const dd = store.loadDeck(nd);
          const pages = dd.slides.reduce((n, s) => n + s.blocks.filter((b) => store.TEXT_TYPES.includes(b.type)).reduce((m, b) => m + countPages(store.blockPath(nd, b)), 0), 0);
          if (pages !== j.pages) pushJob(j, { pages });
        }
      } else {
        const handled = store.loadComments(dir).filter((c) => j.targets.includes(c.id) && (c.status === 'resolved' || (c.replies || []).some((r) => r.author === 'agent' && new Date(r.createdAt).getTime() >= j.startedAt))).length;
        if (handled !== j.handled) pushJob(j, { handled });
      }
    } catch {}
  }, 1500);
  h.done.then((r) => {
    clearInterval(poll);
    j.endedAt = Date.now();
    const cancelled = j.cancelled;
    j.status = cancelled ? 'cancelled' : r.ok ? 'done' : 'error';
    j.result = r.text;
    j.error = cancelled ? null : r.error;
    try {
      if (kind === 'adapt' && j.newDir) {
        // 收尾：去掉没删的追加标记，单文件命名为 -v1
        const dd = store.loadDeck(j.newDir);
        for (const s of dd.slides) for (const b of s.blocks) { const p = store.blockPath(j.newDir, b); if (p && store.TEXT_TYPES.includes(b.type)) { try { const t = fs.readFileSync(p, 'utf8'); if (t.includes(MARK)) fs.writeFileSync(p, t.split(MARK).join('')); } catch {} } }
        if (j.status === 'done') store.finalizeAdapted(j.newDir, `适配生成 · ${j.pages || '?'} 页 · ${j.model}`);
      }
      if (kind === 'revise' && j.version) {
        const now = j.files.map((x) => { try { return fs.readFileSync(x, 'utf8'); } catch { return ''; } });
        const changed = now.some((t, k) => t !== j.prevHashes[k]);
        if (!changed && j.status !== 'done') {
          // 失败且没有任何改动：撤掉这个空版本
          const d = store.loadDeck(dir);
          const prev = d.versions.filter((x) => x.v < j.version).pop();
          if (prev) store.switchVersion(dir, prev.v);
          const d2 = store.loadDeck(dir);
          d2.versions = d2.versions.filter((x) => x.v !== j.version);
          store.saveDeck(dir, d2);
          for (const f of j.files) fs.rm(f, { force: true }, () => {});
          j.version = null;
        } else store.finishVersion(dir, j.version, { note: firstLine(r.text) || `按评论改写`, failed: j.status !== 'done' });
      }
    } catch (e) { j.error = (j.error ? j.error + '；' : '') + e.message; }
    step(cancelled ? '已停止' : r.ok ? '完成' : '出错：' + (r.error || ''), cancelled ? 'warn' : r.ok ? 'ok' : 'error');
    pushJob(j);
    if (mainWin && !mainWin.isFocused() && j.status !== 'cancelled') {
      const { Notification } = require('electron');
      try { new Notification({ title: 'AgentSlide', body: `${kind === 'adapt' ? '适配' : '按评论改写'}${j.status === 'done' ? '完成' : '失败'}` }).show(); } catch {}
    }
  });
  pushJob(j);
  return jobView(j);
}
const firstLine = (t) => String(t || '').replace(/[*`#>]/g, '').split('\n').map((x) => x.trim()).filter(Boolean)[0]?.slice(0, 120) || '';

// ---------------- 已连接服务 ----------------
const CLIENT_NAMES = { 'claude-code': 'Claude Code', 'claude-ai': 'Claude 桌面版', 'cursor-vscode': 'Cursor', cursor: 'Cursor', 'codex-mcp-client': 'Codex', windsurf: 'Windsurf', 'Visual Studio Code': 'VS Code', 'vscode': 'VS Code', 'cline': 'Cline', 'zed': 'Zed', 'gemini-cli-mcp-client': 'Gemini CLI' };
function prettyClient(c, parent) {
  if (c && c.name) return CLIENT_NAMES[c.name] || c.title || c.name;
  if (parent) return CLIENT_NAMES[parent] || parent;
  return '未知客户端';
}
function readJsonSafe(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function isOurServer(key, cfg) {
  const txt = JSON.stringify(cfg || {});
  return /agentslide/i.test(key) || /AgentSlide\.app|agentslide\/mcp/i.test(txt);
}
function configuredAgents() {
  const home = os.homedir();
  const out = [];
  const check = (app, file, servers, scope) => {
    for (const [k, v] of Object.entries(servers || {})) {
      if (!isOurServer(k, v)) continue;
      const args = [v.command, ...(v.args || [])].join(' ');
      const stale = (v.args && v.args[0] && !fs.existsSync(v.args[0]) && /\.js$/.test(v.args[0]));
      out.push({ app, file: file.replace(home, '~'), key: k, scope, stale });
    }
  };
  const cj = readJsonSafe(path.join(home, '.claude.json'));
  if (cj) {
    check('Claude Code', path.join(home, '.claude.json'), cj.mcpServers, '全局');
    for (const [proj, pv] of Object.entries(cj.projects || {})) check('Claude Code', path.join(home, '.claude.json'), pv && pv.mcpServers, '项目 ' + proj.replace(home, '~'));
  }
  const mj = readJsonSafe(path.join(home, '.mcp.json'));
  if (mj) check('Claude Code', path.join(home, '.mcp.json'), mj.mcpServers, '~/.mcp.json');
  const desk = readJsonSafe(path.join(home, 'Library/Application Support/Claude/claude_desktop_config.json'));
  if (desk) check('Claude 桌面版', path.join(home, 'Library/Application Support/Claude/claude_desktop_config.json'), desk.mcpServers);
  const cur = readJsonSafe(path.join(home, '.cursor/mcp.json'));
  if (cur) check('Cursor', path.join(home, '.cursor/mcp.json'), cur.mcpServers);
  const ws = readJsonSafe(path.join(home, '.codeium/windsurf/mcp_config.json'));
  if (ws) check('Windsurf', path.join(home, '.codeium/windsurf/mcp_config.json'), ws.mcpServers);
  try {
    const toml = fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8');
    if (/agentslide/i.test(toml)) out.push({ app: 'Codex', file: '~/.codex/config.toml', key: 'agentslide' });
  } catch {}
  return out;
}
function mcpStatus() {
  const dir = path.join(store.ROOT, '.clients');
  const online = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const r = readJsonSafe(path.join(dir, f));
      let alive = false;
      try { process.kill(r.pid, 0); alive = true; } catch {}
      if (!r || !alive) { try { fs.unlinkSync(path.join(dir, f)); } catch {} continue; }
      online.push({ name: prettyClient(r.client, r.parent), version: r.client && r.client.version, pid: r.pid, startedAt: r.startedAt, lastSeen: r.lastSeen, lastTool: r.lastTool, calls: r.calls, cwd: r.cwd && r.cwd.replace(os.homedir(), '~'), auto: [...jobs.values()].some((j) => j.status === 'running' && r.cwd === j.dir) });
    }
  } catch {}
  online.sort((a, b) => String(b.lastSeen || b.startedAt).localeCompare(String(a.lastSeen || a.startedAt)));
  return { online, configured: configuredAgents() };
}

// ---------------- 演示 ----------------
function startPresentation({ dir, slide, page, presenter }) {
  if (presentWin) { presentWin.focus(); return { external: false }; }
  if (presenter === undefined) presenter = !!loadSettings().presenter;
  const displays = screen.getAllDisplays();
  const here = mainWin ? screen.getDisplayMatching(mainWin.getBounds()) : screen.getPrimaryDisplay();
  // 演讲者视图默认关闭：在当前屏幕全屏放映（在线会议共享这块屏即可）；开启且有外接屏时，外屏放映、本屏显示演讲者视图
  const external = presenter ? displays.find((d) => d.id !== here.id) : null;
  const target = external || here;
  presentWin = new BrowserWindow({
    x: target.bounds.x, y: target.bounds.y, width: target.bounds.width, height: target.bounds.height,
    backgroundColor: '#000000', show: false, title: 'AgentSlide 演示', webPreferences: webPrefs(),
  });
  guardNavigation(presentWin);
  presentWin.loadFile(path.join(APP_DIR, 'app', 'present.html'), { query: { dir, slide: String(slide || 0), page: String(page || 0) } });
  // AGENTSLIDE_PRESENT_HIDDEN 仅用于自动化测试：不弹出全屏窗口
  if (!process.env.AGENTSLIDE_PRESENT_HIDDEN) presentWin.once('ready-to-show', () => { presentWin.show(); presentWin.setFullScreen(true); });
  presentWin.on('closed', () => { presentWin = null; send('present:ended'); });
  return { external: !!external };
}

// ---------------- IPC ----------------
function mcpConfig() {
  return { command: process.execPath, args: [path.join(app.getAppPath(), 'mcp', 'server.js')], env: { ELECTRON_RUN_AS_NODE: '1' } };
}
let stateTimer;
function registerIpc() {
  const h = (name, fn) => ipcMain.handle(name, async (e, ...args) => fn(...args, e));
  h('mcp:status', () => mcpStatus());
  h('app:info', () => ({ port: server.port, root: store.ROOT, mcp: mcpConfig(), version: app.getVersion() }));
  h('decks:list', () => store.listDecks());
  h('deck:create', (o) => store.createDeck(o));
  h('deck:open', (dir) => { store.touchRecent(dir); watchDeck(dir); return bundle(dir); });
  h('deck:load', (dir) => bundle(dir));
  h('deck:openPath', (p) => openPath(p));
  h('deck:openDialog', async () => {
    const r = await dialog.showOpenDialog(mainWin, {
      title: '打开文稿、文件夹，或 HTML / Markdown / 视频 / 代码文件',
      properties: ['openFile', 'openDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return openPath(r.filePaths[0]);
  });
  h('deck:update', (dir, patch) => store.updateDeck(dir, patch));
  h('deck:save', (dir, deck) => store.saveDeck(dir, deck));
  h('deck:delete', async (dir) => {
    const r = await dialog.showMessageBox(mainWin, { type: 'warning', message: '把这份文稿移到废纸篓？', detail: dir, buttons: ['移到废纸篓', '取消'], defaultId: 1, cancelId: 1 });
    if (r.response !== 0) return false;
    await shell.trashItem(dir);
    return true;
  });
  h('slide:add', (dir, opts) => store.addSlide(dir, opts));
  h('slide:update', (dir, id, opts) => store.updateSlide(dir, id, opts));
  h('slide:delete', (dir, id) => store.deleteSlide(dir, id));
  h('slide:move', (dir, id, pos) => store.moveSlide(dir, id, pos));
  h('slide:duplicate', (dir, id) => {
    const deck = store.loadDeck(dir);
    const s = store.findSlide(deck, id);
    const i = deck.slides.indexOf(s);
    const blocks = s.blocks.map((b) => {
      const p = store.blockPath(dir, b);
      if (store.TEXT_TYPES.includes(b.type) && p && p.startsWith(dir)) return { type: b.type, lang: b.lang, region: b.region, content: store.readBlock(dir, b) };
      return p ? { type: b.type, lang: b.lang, region: b.region, file: p, link: !p.startsWith(dir) } : { type: b.type, url: b.src, region: b.region };
    });
    return store.addSlide(dir, { blocks, title: s.title, layout: s.layout, notes: s.notes, paginate: s.paginate, viewport: s.viewport, position: i + 2 });
  });
  h('slide:importDialog', async (dir, position) => {
    const r = await dialog.showOpenDialog(mainWin, {
      title: '导入为新页面（复制进文稿）', properties: ['openFile', 'multiSelections'],
      filters: [{ name: '支持的内容', extensions: ['md', 'markdown', 'html', 'htm', 'mp4', 'mov', 'webm', 'm4v', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'py', 'js', 'ts', 'sh', 'swift', 'rb', 'go', 'rs', 'java', 'json', 'sql', 'css', 'c', 'cpp'] }, { name: '全部', extensions: ['*'] }],
    });
    if (r.canceled) return [];
    return importPaths(dir, r.filePaths, position, false);
  });
  h('slide:importPaths', (dir, paths, position, link) => importPaths(dir, paths, position, link));
  h('block:pickFile', async () => {
    const r = await dialog.showOpenDialog(mainWin, { properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  });
  h('file:read', (dir, block) => store.readBlock(dir, block));
  h('file:write', (dir, block, text) => { const p = store.blockPath(dir, block); if (!p) throw new Error('该内容块不是本地文件'); store.writeText(p, text); return true; });
  h('layout:save', (dir, def) => store.saveLayout(dir, def));
  h('layout:delete', (dir, id) => store.deleteLayout(dir, id));
  h('comment:add', (dir, c) => store.addComment(dir, c));
  h('comment:reply', (dir, id, r) => store.replyComment(dir, id, r));
  ipcMain.on('comment:addSync', (e, dir, c) => { try { e.returnValue = store.addComment(dir, c); } catch (err) { e.returnValue = { error: err.message }; } });
  h('comment:status', (dir, id, st) => store.setCommentStatus(dir, id, st));
  h('comment:edit', (dir, id, patch) => store.editComment(dir, id, patch));
  h('comment:delete', (dir, id) => store.deleteComment(dir, id));
  h('shell:reveal', (p) => shell.showItemInFolder(p));
  h('ui:confirm', async ({ message, detail, ok }) => process.env.AGENTSLIDE_TEST_HIDDEN ? true : (await dialog.showMessageBox(mainWin, { type: 'warning', message, detail, buttons: [ok || '确定', '取消'], defaultId: 0, cancelId: 1 })).response === 0);
  h('comment:shiftPages', (dir, slideId, removed) => store.shiftCommentPages(dir, slideId, removed));
  // 撤销用：保存 deck.json、comments.json 和所有文本内容文件
  h('deck:snapshot', (dir) => {
    const files = {};
    const deck = store.loadDeck(dir);
    for (const s of deck.slides) for (const b of s.blocks) { const p = store.blockPath(dir, b); if (p && store.TEXT_TYPES.includes(b.type) && p.startsWith(dir + '/')) { try { files[p] = fs.readFileSync(p, 'utf8'); } catch {} } }
    const rd = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
    return { dir, deck: rd('deck.json'), comments: rd('comments.json'), files };
  });
  h('deck:restore', (snap) => {
    if (!snap || !snap.dir || !snap.dir.startsWith(store.ROOT + '/')) throw new Error('无法撤销');
    for (const [p, t] of Object.entries(snap.files || {})) if (p.startsWith(snap.dir + '/')) store.writeText(p, t);
    if (snap.comments !== null) store.writeText(path.join(snap.dir, 'comments.json'), snap.comments);
    if (snap.deck !== null) store.writeText(path.join(snap.dir, 'deck.json'), snap.deck);
    return true;
  });
  h('shell:open', (p) => shell.openPath(p));
  h('clipboard:write', (t) => clipboard.writeText(t));
  h('present:start', (o) => startPresentation(o));
  h('settings:get', () => loadSettings());
  h('settings:set', (patch) => saveSettings(patch));
  h('agents:detect', () => { const st = loadSettings(); return { agents: agents.detect(st.launchers || {}), known: agents.DEFS.map((d) => ({ id: d.id, name: d.name, login: d.login })), settings: st, entry: mcpEntry() }; });
  h('agents:connect', (o, e) => connectAgent(e.sender, o));
  h('prompt:adapt', (o) => buildAdaptPrompt(o.dir, o));
  h('prompt:revise', (o) => buildRevisePrompt(o.dir, o));
  h('job:start', (o) => startJob(o));
  h('job:stop', (dir) => { const j = jobs.get(dir); if (j && j.status === 'running') { j.cancelled = true; try { j.child.kill('SIGTERM'); } catch {} } return true; });
  h('job:list', () => [...jobs.values()].map(jobView));
  h('job:dismiss', (dir) => { const j = jobs.get(dir); if (j && j.status !== 'running') jobs.delete(dir); return true; });
  h('version:switch', (dir, v) => store.switchVersion(dir, v));
  h('export:pdf', async ({ dir, annotations }) => {
    const d = store.loadDeck(dir);
    const r = await dialog.showSaveDialog(mainWin, {
      title: '导出 PDF', defaultPath: path.join(os.homedir(), 'Downloads', `${d.title.replace(/[\/\\:*?"<>|]/g, ' ').trim() || 'slides'}${d.versions && d.versions.length ? ' v' + store.currentVersion(d) : ''}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (r.canceled || !r.filePath) return null;
    const res = await exportPdf({ deck: dir, out: r.filePath, annotations, onProgress: (p) => send('export:progress', p) });
    shell.showItemInFolder(res.path);
    return res;
  });
  ipcMain.on('present:cmd', (e, cmd) => { if (presentWin) presentWin.webContents.send('present:cmd', cmd); });
  ipcMain.on('present:pos', (e, pos) => send('present:pos', pos));
  ipcMain.on('present:end', () => { if (presentWin) { presentWin.setFullScreen(false); presentWin.close(); } });
  ipcMain.on('code:run', (e, req) => runCode(e.sender, req));
  ipcMain.on('code:stop', (e, runId) => { const c = procs.get(runId); if (c) c.kill('SIGTERM'); });
  ipcMain.on('state:update', (e, st) => {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(() => { try { store.writeState(st); } catch {} }, 250);
  });
}

function importPaths(dir, paths, position, link) {
  const added = [];
  let pos = position;
  for (const p of paths) {
    const t = store.typeOfFile(p);
    if (!t) continue;
    const s = store.addSlide(dir, { type: t.type, lang: t.lang, file: p, link: !!link, position: pos });
    added.push(s);
    if (pos) pos++;
  }
  return added;
}

// ---------------- 菜单 ----------------
function buildMenu() {
  const m = (cmd) => () => send('menu', cmd);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: '文件', submenu: [
      { label: '打开文件…', accelerator: 'CmdOrCtrl+O', click: m('open') },
      { label: '所有文稿', accelerator: 'CmdOrCtrl+Shift+O', click: m('home') },
      { type: 'separator' },
      { label: '导入文件为新页面…', accelerator: 'CmdOrCtrl+I', click: m('import') },
      { label: '导出 PDF…', accelerator: 'CmdOrCtrl+P', click: m('export-pdf') },
      { label: '适配成演示文稿…', accelerator: 'CmdOrCtrl+Shift+F', click: m('adapt') },
      { label: '让 Agent 处理评论…', accelerator: 'CmdOrCtrl+Shift+R', click: m('revise') },
      { label: '在 Finder 中显示文稿', click: m('reveal') },
      { type: 'separator' },
      { role: 'close' },
    ] },
    { label: '编辑', submenu: [
      { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: m('undo') },
      { role: 'redo', label: '重做' }, { type: 'separator' },
      { role: 'cut', label: '剪切' }, { role: 'copy', label: '拷贝' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' },
    ] },
    { label: '页面', submenu: [
      { label: '新建 Markdown 页', accelerator: 'CmdOrCtrl+Shift+M', click: m('new-md') },
      { label: '新建 HTML 页', accelerator: 'CmdOrCtrl+Shift+H', click: m('new-html') },
      { label: '新建代码页', accelerator: 'CmdOrCtrl+Shift+K', click: m('new-code') },
      { label: '复制当前页', accelerator: 'CmdOrCtrl+D', click: m('duplicate') },
      { label: '编辑源文件', accelerator: 'CmdOrCtrl+E', click: m('edit-source') },
      { type: 'separator' },
      { label: '删除选中的屏', click: m('delete-screen') },
      { label: '删除当前页', accelerator: 'CmdOrCtrl+Backspace', click: m('delete-slide') },
    ] },
    { label: '显示', submenu: [
      { label: '开始演示', accelerator: 'CmdOrCtrl+Return', click: m('present') },
      { label: '从当前页演示', accelerator: 'CmdOrCtrl+Shift+Return', click: m('present-here') },
      { type: 'separator' },
      { label: '划线评论', accelerator: 'CmdOrCtrl+1', click: m('mode-text') },
      { label: '框选评论', accelerator: 'CmdOrCtrl+2', click: m('mode-rect') },
      { label: '浏览（不批注）', accelerator: 'CmdOrCtrl+3', click: m('mode-off') },
      { label: '显示 / 隐藏批注', accelerator: 'CmdOrCtrl+Shift+A', click: m('toggle-ann') },
      { label: '显示 / 隐藏侧栏', accelerator: 'CmdOrCtrl+Alt+S', click: m('toggle-side') },
      { type: 'separator' },
      { role: 'reload' }, { role: 'toggleDevTools' }, { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
    { label: '帮助', submenu: [
      { label: '连接 Agent…', click: m('connect') },
      { label: '复制 MCP 配置（给 Agent）', click: () => { clipboard.writeText(JSON.stringify({ mcpServers: { agentslide: mcpConfig() } }, null, 2)); send('toast', 'MCP 配置已复制'); } },
      { label: '打开文稿库目录', click: () => shell.openPath(store.ROOT) },
    ] },
  ]));
}

// ---------------- 启动 ----------------
app.whenReady().then(async () => {
  fs.mkdirSync(store.ROOT, { recursive: true });
  try { const moved = store.migrateExternal(); if (moved.length) console.log('[migrate] moved', moved); } catch (e) { console.error('[migrate]', e); }
  server = createServer({
    appDir: APP_DIR, token,
    api: {
      screenshot: (a) => screenshot(a),
      open: async ({ deck, slide, page }) => {
        const dir = store.resolveDeck(deck);
        if (!mainWin) createMainWindow();
        const d = store.loadDeck(dir);
        const s = slide !== undefined && slide !== null && slide !== '' ? store.findSlide(d, slide) : null;
        send('open-deck', { dir, slideId: s ? s.id : null, page: page || 0 });
        mainWin.show();
        app.focus({ steal: true });
        return { ok: true, dir };
      },
      state: async () => store.readState() || {},
      exportPdf: async ({ deck, path: out, annotations }) => exportPdf({ deck, out, annotations: !!annotations }),
    },
  });
  const port = await server.listen(process.env.AGENTSLIDE_TEST_HIDDEN ? 0 : PREFERRED_PORT);
  store.writeRuntime({ port, token, pid: process.pid, startedAt: new Date().toISOString() });
  if (process.platform === 'darwin' && !app.isPackaged) {
    const icon = path.join(APP_DIR, 'build', 'icon.png');
    if (fs.existsSync(icon)) app.dock.setIcon(nativeImage.createFromPath(icon));
  }
  registerIpc();
  buildMenu();
  createMainWindow();
  mainWin.webContents.once('did-finish-load', () => {
    const argFile = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-') && fs.existsSync(a));
    if (argFile) pendingOpen.push(argFile);
    for (const f of pendingOpen.splice(0)) try { send('open-deck', { dir: openPath(f) }); } catch {}
  });
  app.on('activate', () => { if (!mainWin) createMainWindow(); });
});

app.on('window-all-closed', () => { app.quit(); });
app.on('will-quit', () => {
  try { const rt = store.readRuntime(); if (rt && rt.pid === process.pid) fs.unlinkSync(path.join(store.ROOT, '.runtime.json')); } catch {}
  for (const c of procs.values()) try { c.kill(); } catch {}
  for (const j of jobs.values()) if (j.status === 'running') try { j.child.kill(); } catch {}
});
