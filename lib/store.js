// AgentSlide 数据层：应用和 MCP 服务共用。一切状态都在磁盘文件里。
//
// <deck>/deck.json      文稿元数据（尺寸、主题、布局、页面列表）
// <deck>/slides/*       内容文件（md / html / 代码 / 视频 / 图片）
// <deck>/comments.json  划线与评论
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { BUILTIN_LAYOUTS, regionsOf, validateLayout } = require('./layouts');

const ROOT = process.env.AGENTSLIDE_ROOT || path.join(os.homedir(), 'Documents', 'AgentSlide');
const RECENT_FILE = path.join(ROOT, '.recent.json');
const STATE_FILE = path.join(ROOT, '.state.json');
const RUNTIME_FILE = path.join(ROOT, '.runtime.json');

const PRESETS = {
  '16:9': [1920, 1080],
  '16:10': [1920, 1200],
  '4:3': [1600, 1200],
  '21:9': [2520, 1080],
  '1:1': [1080, 1080],
  '9:16': [1080, 1920],
  '3:4': [1200, 1600],
  'A4': [1754, 1240],
};

const CODE_LANGS = {
  py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript',
  jsx: 'javascript', sh: 'bash', bash: 'bash', zsh: 'bash', swift: 'swift', rb: 'ruby', go: 'go', rs: 'rust',
  java: 'java', kt: 'kotlin', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', m: 'objectivec', cs: 'csharp', php: 'php',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', sql: 'sql', css: 'css', scss: 'scss', lua: 'lua',
  r: 'r', dart: 'dart', scala: 'scala', txt: 'plaintext', xml: 'xml', vue: 'xml', svelte: 'xml',
};
const LANG_EXT = { python: 'py', javascript: 'js', typescript: 'ts', bash: 'sh', shell: 'sh', swift: 'swift', ruby: 'rb', go: 'go', rust: 'rs', java: 'java', html: 'html.txt', json: 'json', sql: 'sql', css: 'css', yaml: 'yaml', c: 'c', cpp: 'cpp', kotlin: 'kt', plaintext: 'txt' };

function typeOfFile(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (['md', 'markdown', 'mdx'].includes(ext)) return { type: 'markdown' };
  if (['html', 'htm'].includes(ext)) return { type: 'html' };
  if (['mp4', 'mov', 'webm', 'm4v', 'ogv'].includes(ext)) return { type: 'video' };
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp'].includes(ext)) return { type: 'image' };
  if (CODE_LANGS[ext]) return { type: 'code', lang: CODE_LANGS[ext] };
  return null;
}

const uid = (p) => `${p}_${crypto.randomBytes(4).toString('hex')}`;
const now = () => new Date().toISOString();

function ensureRoot() { fs.mkdirSync(ROOT, { recursive: true }); }

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function slugify(title) {
  const s = String(title || '未命名演示').replace(/[\/\\:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || '未命名演示';
}

function isDeckDir(dir) { return !!dir && fs.existsSync(path.join(dir, 'deck.json')); }

// ---------- deck ----------
function normalizeDeck(d) {
  d = d || {};
  d.agentslide = 1;
  d.title = d.title || '未命名演示';
  if (!d.size || !d.size.width || !d.size.height) d.size = { preset: '16:9', width: 1920, height: 1080 };
  d.theme = d.theme || 'light';
  d.fontScale = d.fontScale || 1;
  d.layouts = Array.isArray(d.layouts) ? d.layouts : [];
  d.versions = Array.isArray(d.versions) ? d.versions : [];
  d.slides = Array.isArray(d.slides) ? d.slides : [];
  for (const s of d.slides) {
    s.id = s.id || uid('s');
    s.blocks = Array.isArray(s.blocks) ? s.blocks : [];
    s.layout = s.layout || 'full';
    s.title = s.title || '';
    s.notes = s.notes || '';
    s.paginate = s.paginate || 'auto';
  }
  return d;
}

function loadDeck(dir) {
  const d = readJSON(path.join(dir, 'deck.json'), null);
  if (!d) throw new Error(`不是 AgentSlide 文稿目录（缺少 deck.json）：${dir}`);
  return normalizeDeck(d);
}
function saveDeck(dir, deck) {
  deck.updatedAt = now();
  writeJSON(path.join(dir, 'deck.json'), normalizeDeck(deck));
  return deck;
}

function uniqueDir(base) {
  let dir = base, i = 2;
  while (fs.existsSync(dir)) dir = `${base} ${i++}`;
  return dir;
}

function sizeFrom({ preset, width, height }) {
  if (width && height) return { preset: preset && PRESETS[preset] && PRESETS[preset][0] === +width && PRESETS[preset][1] === +height ? preset : 'custom', width: Math.round(+width), height: Math.round(+height) };
  const p = PRESETS[preset || '16:9'];
  if (!p) throw new Error(`未知尺寸预设：${preset}，可选：${Object.keys(PRESETS).join(' / ')}`);
  return { preset: preset || '16:9', width: p[0], height: p[1] };
}

function createDeck({ title, preset, width, height, theme, dir, assetRoots, adaptedFrom, style } = {}) {
  ensureRoot();
  const target = dir ? path.resolve(dir) : uniqueDir(path.join(ROOT, slugify(title)));
  if (isDeckDir(target)) throw new Error(`目录已经是文稿：${target}`);
  fs.mkdirSync(path.join(target, 'slides'), { recursive: true });
  const deck = normalizeDeck({ title: title || path.basename(target), size: sizeFrom({ preset, width, height }), theme: theme || 'light', createdAt: now() });
  if (Array.isArray(assetRoots) && assetRoots.length) deck.assetRoots = assetRoots.map((r) => path.resolve(String(r).replace(/^~(?=\/)/, os.homedir())));
  if (adaptedFrom) deck.adaptedFrom = adaptedFrom;
  if (style) deck.style = cleanStyle(style);
  if (deck.style) deck.theme = deck.style.mode === 'dark' ? 'dark' : 'light';
  saveDeck(target, deck);
  if (!fs.existsSync(path.join(target, 'comments.json'))) writeJSON(path.join(target, 'comments.json'), { comments: [] });
  touchRecent(target);
  return target;
}

// 打开外部文件 / 文件夹：一律复制进文稿库（成为 v1），用户的源文件只读、永不修改。
// 源文件所在目录记在 deck.sourceDirs，页面里的相对资源（js / 图片）找不到时从那里只读加载。
function addSourceDir(deck, d) { deck.sourceDirs = [...new Set([...(deck.sourceDirs || []), d])]; }
function copyIntoDeck(dir, deck, file, slideId) {
  const ext = path.extname(file).toLowerCase();
  let rel = path.join('slides', path.basename(file));
  if (fs.existsSync(path.join(dir, rel))) rel = path.join('slides', `${slideId}${ext}`);
  fs.mkdirSync(path.join(dir, 'slides'), { recursive: true });
  fs.copyFileSync(file, path.join(dir, rel));
  addSourceDir(deck, path.dirname(file));
  return rel;
}
function findDeckBy(key, value) {
  for (const d of listDecks()) { try { if (loadDeck(d.dir)[key] === value) return d.dir; } catch {} }
  return null;
}
function adoptFolder(src, opts = {}) {
  src = path.resolve(src);
  const existing = findDeckBy('sourceFolder', src);
  if (existing) return existing;
  const files = fs.readdirSync(src).filter((f) => !f.startsWith('.') && f !== 'deck.json' && f !== 'comments.json' && typeOfFile(f) && fs.statSync(path.join(src, f)).isFile())
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!files.length) throw new Error('这个文件夹里没有可演示的文件（HTML / Markdown / 视频 / 图片 / 代码）');
  const dir = createDeck({ title: opts.title || path.basename(src), ...opts });
  const deck = loadDeck(dir);
  deck.sourceFolder = src;
  for (const f of files) {
    const t = typeOfFile(f);
    const sl = makeSlide({ type: t.type, lang: t.lang, src: '' });
    sl.blocks[0].src = copyIntoDeck(dir, deck, path.join(src, f), sl.id);
    deck.slides.push(sl);
  }
  saveDeck(dir, deck);
  return dir;
}
function deckFromFile(file, opts = {}) {
  file = path.resolve(file);
  const t = typeOfFile(file);
  if (!t) throw new Error(`不支持的文件类型：${file}`);
  const existing = findDeckBy('sourceFile', file);
  if (existing) return existing;
  const dir = createDeck({ title: path.basename(file, path.extname(file)), ...opts });
  const deck = loadDeck(dir);
  deck.sourceFile = file;
  const sl = makeSlide({ type: t.type, lang: t.lang, src: '' });
  sl.blocks[0].src = copyIntoDeck(dir, deck, file, sl.id);
  deck.slides.push(sl);
  saveDeck(dir, deck);
  return dir;
}

// 旧数据迁移：库外的文稿（以前直接写进用户文件夹的 deck.json）搬进库；引用外部绝对路径的内容块复制进库
function migrateExternal() {
  ensureRoot();
  const moved = [];
  for (const d of readJSON(RECENT_FILE, []).concat(fs.readdirSync(ROOT).map((n) => path.join(ROOT, n)))) {
    if (!isDeckDir(d)) continue;
    let dir = d;
    try {
      if (!dir.startsWith(ROOT + '/')) {
        const deck = loadDeck(dir);
        const target = uniqueDir(path.join(ROOT, slugify(deck.title)));
        fs.mkdirSync(path.join(target, 'slides'), { recursive: true });
        fs.copyFileSync(path.join(dir, 'deck.json'), path.join(target, 'deck.json'));
        if (fs.existsSync(path.join(dir, 'comments.json'))) fs.copyFileSync(path.join(dir, 'comments.json'), path.join(target, 'comments.json'));
        const nd = loadDeck(target);
        nd.sourceFolder = dir;
        // 原来的相对路径都是相对用户文件夹的：改成绝对路径，下面统一复制
        const abs = (b) => { if (b.src && !path.isAbsolute(b.src) && !/^https?:/.test(b.src)) b.src = path.join(dir, b.src); };
        for (const s of nd.slides) s.blocks.forEach(abs);
        for (const v of nd.versions || []) for (const s of v.slides || []) s.blocks.forEach(abs);
        saveDeck(target, nd);
        // 只删我们自己写进去的两个文件
        for (const f of ['deck.json', 'comments.json']) try { fs.unlinkSync(path.join(dir, f)); } catch {}
        moved.push([dir, target]);
        dir = target;
      }
      const deck = loadDeck(dir);
      const map = new Map();
      const fix = (b) => {
        if (!b.src || !path.isAbsolute(b.src) || b.src.startsWith(dir + '/')) return;
        if (!map.has(b.src)) {
          if (!fs.existsSync(b.src)) return;
          map.set(b.src, copyIntoDeck(dir, deck, b.src, uid('s')));
          if (!deck.sourceFile && deck.slides.length === 1) deck.sourceFile = b.src;
        }
        b.src = map.get(b.src);
      };
      for (const s of deck.slides) s.blocks.forEach(fix);
      for (const v of deck.versions || []) for (const s of v.slides || []) s.blocks.forEach(fix);
      if (map.size) saveDeck(dir, deck);
    } catch (e) { console.error('[migrate]', d, e.message); }
  }
  if (moved.length) {
    const rec = readJSON(RECENT_FILE, []).map((x) => (moved.find(([a]) => a === x) || [null, x])[1]);
    writeJSON(RECENT_FILE, [...new Set(rec)]);
  }
  return moved;
}

function defaultLayoutFor(type) { return type === 'video' || type === 'html' ? 'bleed' : 'full'; }

function makeSlide({ type, lang, src, title, layout, notes, paginate, blocks }) {
  const s = { id: uid('s'), title: title || '', layout: layout || defaultLayoutFor(type), notes: notes || '', paginate: paginate || 'auto', blocks: [] };
  if (blocks) s.blocks = blocks;
  else s.blocks.push({ type, src, region: 'main', ...(lang ? { lang } : {}) });
  return s;
}

// ---------- 查找 ----------
function readRecent() { return readJSON(RECENT_FILE, []).filter((d) => isDeckDir(d)); }
function touchRecent(dir) {
  ensureRoot();
  const list = [dir, ...readJSON(RECENT_FILE, []).filter((d) => d !== dir)].slice(0, 30);
  writeJSON(RECENT_FILE, list);
}

function listDecks() {
  ensureRoot();
  const dirs = new Set(readRecent());
  for (const name of fs.readdirSync(ROOT)) {
    const d = path.join(ROOT, name);
    if (!name.startsWith('.') && isDeckDir(d)) dirs.add(d);
  }
  const out = [];
  for (const dir of dirs) {
    try {
      const deck = loadDeck(dir);
      const comments = loadComments(dir);
      let mtime = 0;
      try { mtime = fs.statSync(path.join(dir, 'deck.json')).mtimeMs; } catch {}
      out.push({ dir, title: deck.title, slides: deck.slides.length, size: deck.size, theme: deck.theme, openComments: comments.filter((c) => c.status !== 'resolved').length, updatedAt: new Date(mtime).toISOString() });
    } catch {}
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function resolveDeck(ref) {
  if (!ref) {
    const st = readState();
    if (st && st.dir && isDeckDir(st.dir)) return st.dir;
    throw new Error('未指定 deck，且应用当前没有打开的文稿。用 list_decks 查看可用文稿。');
  }
  const r = String(ref).trim();
  const expanded = r.startsWith('~') ? path.join(os.homedir(), r.slice(1)) : r;
  if (path.isAbsolute(expanded)) {
    if (isDeckDir(expanded)) return expanded;
    if (fs.existsSync(expanded) && fs.statSync(expanded).isFile() && path.basename(expanded) === 'deck.json') return path.dirname(expanded);
    throw new Error(`路径不是文稿目录：${expanded}`);
  }
  const all = listDecks();
  const low = r.toLowerCase();
  const hit = all.find((d) => path.basename(d.dir).toLowerCase() === low) || all.find((d) => d.title.toLowerCase() === low)
    || all.find((d) => d.title.toLowerCase().includes(low) || path.basename(d.dir).toLowerCase().includes(low));
  if (!hit) throw new Error(`找不到文稿「${r}」。可用：${all.map((d) => d.title).join('、') || '（无）'}`);
  return hit.dir;
}

function findSlide(deck, ref) {
  if (ref === undefined || ref === null || ref === '') throw new Error('需要 slide（id、从 1 开始的序号，或标题）');
  const r = String(ref).trim();
  let s = deck.slides.find((x) => x.id === r);
  if (!s && /^\d+$/.test(r)) s = deck.slides[+r - 1];
  if (!s) s = deck.slides.find((x) => x.title && x.title.toLowerCase() === r.toLowerCase());
  if (!s) throw new Error(`找不到页面「${r}」（共 ${deck.slides.length} 页）`);
  return s;
}

// ---------- 内容块 ----------
function blockPath(dir, block) {
  if (!block || !block.src) return null;
  if (/^https?:\/\//.test(block.src)) return null;
  return path.isAbsolute(block.src) ? block.src : path.join(dir, block.src);
}
const TEXT_TYPES = ['markdown', 'html', 'code'];
function readBlock(dir, block) {
  const p = blockPath(dir, block);
  if (!p || !TEXT_TYPES.includes(block.type)) return null;
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}
function extFor(type, lang) {
  if (type === 'markdown') return 'md';
  if (type === 'html') return 'html';
  if (type === 'code') return LANG_EXT[(lang || '').toLowerCase()] || (lang ? String(lang).toLowerCase().replace(/[^a-z0-9]/g, '') : 'txt') || 'txt';
  return 'bin';
}

// 生成一个内容块：content 写成新文件；file 复制进来（link=true 时引用原文件）；url 直接引用
function materializeBlock(dir, slideId, idx, b) {
  const type = b.type || (b.file ? (typeOfFile(b.file) || {}).type : null) || 'markdown';
  const lang = b.lang || (b.file && typeOfFile(b.file) ? typeOfFile(b.file).lang : undefined);
  const region = b.region || 'main';
  const base = idx ? `${slideId}-${idx + 1}` : slideId;
  if (b.url) return { type, src: b.url, region, ...(lang ? { lang } : {}) };
  if (b.file) {
    const abs = path.resolve(String(b.file).replace(/^~(?=\/)/, os.homedir()));
    if (!fs.existsSync(abs)) throw new Error(`文件不存在：${abs}`);
    if (abs.startsWith(dir + '/')) return { type, src: path.relative(dir, abs), region, ...(lang ? { lang } : {}) };
    // 外部文件一律复制进文稿（不引用、不修改原文件）
    const dest = path.join('slides', `${base}${path.extname(abs).toLowerCase()}`);
    fs.mkdirSync(path.join(dir, 'slides'), { recursive: true });
    fs.copyFileSync(abs, path.join(dir, dest));
    try { const dk = loadDeck(dir); addSourceDir(dk, path.dirname(abs)); saveDeck(dir, dk); } catch {}
    return { type, src: dest, region, ...(lang ? { lang } : {}) };
  }
  if (b.content === undefined || b.content === null) {
    if (['video', 'image'].includes(type)) throw new Error(`${type} 内容块需要 file 或 url`);
    b.content = '';
  }
  const dest = path.join('slides', `${base}.${extFor(type, lang)}`);
  writeText(path.join(dir, dest), String(b.content));
  return { type, src: dest, region, ...(lang ? { lang } : {}) };
}

function addSlide(dir, opts) {
  const deck = loadDeck(dir);
  const id = uid('s');
  const specs = opts.blocks && opts.blocks.length ? opts.blocks : [{ type: opts.type, content: opts.content, file: opts.file, link: opts.link, url: opts.url, lang: opts.lang }];
  const blocks = specs.map((b, i) => materializeBlock(dir, id, i, b));
  const layout = opts.layout || (blocks.length === 1 ? defaultLayoutFor(blocks[0].type) : 'two-col');
  const all = allLayouts(deck);
  const ldef = all.find((l) => l.id === layout);
  if (!ldef) throw new Error(`未知布局：${layout}。可用：${all.map((l) => l.id).join(', ')}`);
  const regions = regionsOf(ldef);
  blocks.forEach((b, i) => { if (!regions.includes(b.region)) b.region = regions[Math.min(i, regions.length - 1)]; });
  const slide = { id, title: opts.title || '', layout, notes: opts.notes || '', paginate: opts.paginate || 'auto', blocks };
  if (opts.viewport) slide.viewport = opts.viewport;
  let pos = opts.position;
  if (pos === undefined || pos === null || pos === '' || +pos > deck.slides.length) deck.slides.push(slide);
  else deck.slides.splice(Math.max(0, +pos - 1), 0, slide);
  saveDeck(dir, deck);
  return slide;
}

function updateSlide(dir, ref, opts) {
  const deck = loadDeck(dir);
  const slide = findSlide(deck, ref);
  if (opts.content !== undefined) {
    const bi = opts.block_index ? +opts.block_index - 1 : 0;
    const b = slide.blocks[bi];
    if (!b) throw new Error(`该页没有第 ${bi + 1} 个内容块`);
    if (!TEXT_TYPES.includes(b.type)) throw new Error(`${b.type} 内容块不能写入文本，请用 replace_blocks 换文件`);
    writeText(blockPath(dir, b), String(opts.content));
  }
  if (opts.blocks) slide.blocks = opts.blocks.map((b, i) => materializeBlock(dir, slide.id + '-r' + Date.now().toString(36), i, b));
  for (const k of ['title', 'notes', 'layout', 'paginate', 'viewport']) if (opts[k] !== undefined) slide[k] = opts[k];
  if (opts.layout) {
    const ldef = allLayouts(deck).find((l) => l.id === opts.layout);
    if (!ldef) throw new Error(`未知布局：${opts.layout}`);
    const regions = regionsOf(ldef);
    slide.blocks.forEach((b, i) => { if (!regions.includes(b.region)) b.region = regions[Math.min(i, regions.length - 1)]; });
  }
  saveDeck(dir, deck);
  return slide;
}

function deleteSlide(dir, ref) {
  const deck = loadDeck(dir);
  const slide = findSlide(deck, ref);
  deck.slides = deck.slides.filter((s) => s !== slide);
  saveDeck(dir, deck);
  return slide;
}

function moveSlide(dir, ref, position) {
  const deck = loadDeck(dir);
  const slide = findSlide(deck, ref);
  deck.slides = deck.slides.filter((s) => s !== slide);
  const p = Math.max(0, Math.min(deck.slides.length, +position - 1));
  deck.slides.splice(p, 0, slide);
  saveDeck(dir, deck);
  return deck.slides.map((s) => s.id);
}

function updateDeck(dir, opts) {
  const deck = loadDeck(dir);
  if (opts.title !== undefined) deck.title = opts.title;
  if (opts.theme !== undefined) deck.theme = opts.theme;
  if (opts.fontScale !== undefined) deck.fontScale = +opts.fontScale || 1;
  if (opts.preset || (opts.width && opts.height)) deck.size = sizeFrom(opts);
  if (opts.style) { deck.style = cleanStyle({ ...(deck.style || {}), ...opts.style }); deck.theme = deck.style.mode === 'dark' ? 'dark' : 'light'; }
  saveDeck(dir, deck);
  return deck;
}

// ---------- 风格 ----------
function cleanStyle(st) {
  const { PALETTES, FONTS } = require('./styles');
  const out = {};
  out.mode = st.mode === 'dark' ? 'dark' : 'light';
  out.palette = PALETTES[st.palette] ? st.palette : 'classic';
  out.font = FONTS[st.font] ? st.font : 'sans';
  return out;
}

// ---------- 版本 ----------
// 每次一键改写 / 适配都是一个完整版本：文本内容文件复制成新文件（单文件文稿命名为「标题-v2.html」），旧版本文件保留。
// deck.versions = [{ v, at, kind, note, slides }]，deck.version = 当前版本号
const clone = (o) => JSON.parse(JSON.stringify(o));
function currentVersion(deck) { return deck.version || (deck.versions.length ? deck.versions[deck.versions.length - 1].v : 1); }
function textBlocks(deck) { const out = []; for (const s of deck.slides) for (const b of s.blocks) if (TEXT_TYPES.includes(b.type) && b.src && !/^https?:/.test(b.src)) out.push(b); return out; }
function versionFileName(deck, b, v, single) {
  const ext = path.extname(b.src) || '.txt';
  if (single) return path.join('slides', `${slugify(deck.title).replace(/（适配）|\(适配\)/g, '').trim().replace(/\s+/g, '-')}-v${v}${ext}`);
  return path.join('slides', `v${v}`, path.basename(b.src));
}
function syncCurrentVersion(deck) {
  const cur = currentVersion(deck);
  let e = deck.versions.find((x) => x.v === cur);
  if (!e) { e = { v: cur, at: now(), kind: 'initial', note: '初始版本' }; deck.versions.push(e); deck.versions.sort((a, b) => a.v - b.v); }
  e.slides = clone(deck.slides);
  deck.version = cur;
  return e;
}
function forkVersion(dir, { kind = 'revise', note = '' } = {}) {
  const deck = loadDeck(dir);
  syncCurrentVersion(deck);
  const v = Math.max(...deck.versions.map((x) => x.v), 1) + 1;
  const tbs = textBlocks(deck);
  const single = tbs.length === 1;
  const used = new Set();
  for (const b of tbs) {
    const src = blockPath(dir, b);
    let rel = versionFileName(deck, b, v, single);
    while (used.has(rel)) rel = rel.replace(/(\.[^.]+)$/, `-${used.size}$1`);
    used.add(rel);
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    try { fs.copyFileSync(src, path.join(dir, rel)); } catch { fs.writeFileSync(path.join(dir, rel), ''); }
    b.src = rel;
  }
  deck.version = v;
  deck.versions.push({ v, at: now(), kind, note, slides: clone(deck.slides) });
  saveDeck(dir, deck);
  return { v, files: tbs.map((b) => path.join(dir, b.src)) };
}
function finishVersion(dir, v, { note, failed } = {}) {
  const deck = loadDeck(dir);
  const e = deck.versions.find((x) => x.v === v);
  if (!e) return null;
  if (note !== undefined) e.note = note;
  if (failed) e.failed = true;
  if (currentVersion(deck) === v) e.slides = clone(deck.slides);
  saveDeck(dir, deck);
  return e;
}
function switchVersion(dir, v) {
  const deck = loadDeck(dir);
  syncCurrentVersion(deck);
  const e = deck.versions.find((x) => x.v === +v);
  if (!e || !e.slides) throw new Error(`没有版本 v${v}`);
  deck.slides = clone(e.slides);
  deck.version = e.v;
  saveDeck(dir, deck);
  return deck;
}
// 适配产物收尾：单文件改名为「标题-v1.ext」，记为 v1
function finalizeAdapted(dir, note) {
  const deck = loadDeck(dir);
  const tbs = textBlocks(deck);
  if (tbs.length === 1 && !path.isAbsolute(tbs[0].src)) {
    const rel = versionFileName(deck, tbs[0], 1, true);
    if (rel !== tbs[0].src && !fs.existsSync(path.join(dir, rel))) { fs.renameSync(path.join(dir, tbs[0].src), path.join(dir, rel)); tbs[0].src = rel; }
  }
  deck.version = 1;
  deck.versions = [{ v: 1, at: now(), kind: 'adapt', note: note || '适配生成', slides: clone(deck.slides) }];
  saveDeck(dir, deck);
  return deck;
}
// 按片段替换内容文件里的文字（给 Agent 做小改动用，免得整份重写）
function patchBlock(dir, ref, blockIndex, edits) {
  const deck = loadDeck(dir);
  const slide = findSlide(deck, ref);
  const b = slide.blocks[(blockIndex || 1) - 1];
  if (!b || !TEXT_TYPES.includes(b.type)) throw new Error('该内容块不是文本文件');
  const p = blockPath(dir, b);
  let text = fs.readFileSync(p, 'utf8');
  const results = [];
  for (const e of edits) {
    const count = e.old ? text.split(e.old).length - 1 : 0;
    if (!count) { results.push({ old: String(e.old).slice(0, 60), ok: false, reason: '没找到这段文字' }); continue; }
    if (count > 1 && !e.replace_all) { results.push({ old: String(e.old).slice(0, 60), ok: false, reason: `出现了 ${count} 次，请提供更长的上下文或设 replace_all` }); continue; }
    text = e.replace_all ? text.split(e.old).join(e.new) : text.replace(e.old, () => e.new);
    results.push({ old: String(e.old).slice(0, 60), ok: true, count });
  }
  writeText(p, text);
  return { path: p, results };
}

// ---------- 布局 ----------
function allLayouts(deck) {
  const custom = (deck && deck.layouts) || [];
  return [...BUILTIN_LAYOUTS.filter((b) => !custom.some((c) => c.id === b.id)), ...custom.map((c) => ({ ...c, custom: true }))];
}
function saveLayout(dir, def) {
  const errs = validateLayout(def);
  if (errs.length) throw new Error(errs.join('；'));
  const deck = loadDeck(dir);
  const clean = { id: def.id, name: def.name || def.id, areas: def.areas.map((r) => r.trim().replace(/\s+/g, ' ')), columns: def.columns || 'repeat(' + def.areas[0].trim().split(/\s+/).length + ', 1fr)', rows: def.rows || `repeat(${def.areas.length}, 1fr)` };
  for (const k of ['gap', 'padding', 'align']) if (def[k] !== undefined && def[k] !== '') clean[k] = def[k];
  deck.layouts = deck.layouts.filter((l) => l.id !== clean.id).concat(clean);
  saveDeck(dir, deck);
  return clean;
}
function deleteLayout(dir, id) {
  const deck = loadDeck(dir);
  deck.layouts = deck.layouts.filter((l) => l.id !== id);
  for (const s of deck.slides) if (s.layout === id) s.layout = 'full';
  saveDeck(dir, deck);
}

// ---------- 评论 ----------
function commentsFile(dir) { return path.join(dir, 'comments.json'); }
function loadComments(dir) { return (readJSON(commentsFile(dir), { comments: [] }).comments || []); }
function saveComments(dir, list) { writeJSON(commentsFile(dir), { comments: list }); }

function addComment(dir, { slideId, anchor, body, author, color }) {
  const list = loadComments(dir);
  const c = { id: uid('c'), slideId, anchor: anchor || null, body: body || '', color: color || 'yellow', author: author || 'user', status: 'open', createdAt: now(), updatedAt: now(), replies: [] };
  list.push(c);
  saveComments(dir, list);
  return c;
}
function mutateComment(dir, id, fn) {
  const list = loadComments(dir);
  const c = list.find((x) => x.id === id);
  if (!c) throw new Error(`找不到评论：${id}`);
  fn(c, list);
  c.updatedAt = now();
  saveComments(dir, list.filter((x) => !x.__deleted));
  return c;
}
function replyComment(dir, id, { body, author, resolve }) {
  return mutateComment(dir, id, (c) => {
    c.replies.push({ id: uid('r'), author: author || 'user', body, createdAt: now() });
    if (resolve) c.status = 'resolved';
  });
}
function shiftCommentPages(dir, slideId, removed) {
  const rm = [...new Set(removed)].sort((x, y) => x - y);
  const list = loadComments(dir);
  for (const c of list) {
    if (c.slideId !== slideId || !c.anchor || c.anchor.page === undefined) continue;
    if (rm.includes(c.anchor.page)) { c.anchor.pageRemoved = true; continue; }
    c.anchor.page -= rm.filter((p) => p < c.anchor.page).length;
  }
  saveComments(dir, list);
}
function setCommentStatus(dir, id, status) { return mutateComment(dir, id, (c) => { c.status = status; }); }
function editComment(dir, id, patch) { return mutateComment(dir, id, (c) => { for (const k of ['body', 'color']) if (patch[k] !== undefined) c[k] = patch[k]; }); }
function deleteComment(dir, id) { return mutateComment(dir, id, (c) => { c.__deleted = true; }); }

// ---------- 应用运行态 ----------
function readState() { return readJSON(STATE_FILE, null); }
function writeState(st) { ensureRoot(); writeJSON(STATE_FILE, { ...st, at: now() }); }
function readRuntime() { return readJSON(RUNTIME_FILE, null); }
function writeRuntime(rt) { ensureRoot(); writeJSON(RUNTIME_FILE, rt); }

module.exports = {
  ROOT, PRESETS, typeOfFile, uid, readJSON, writeJSON, writeText, isDeckDir,
  loadDeck, saveDeck, createDeck, adoptFolder, deckFromFile, updateDeck, listDecks, resolveDeck, touchRecent,
  findSlide, blockPath, readBlock, addSlide, updateSlide, deleteSlide, moveSlide, makeSlide, materializeBlock, TEXT_TYPES,
  allLayouts, saveLayout, deleteLayout, cleanStyle,
  forkVersion, finishVersion, switchVersion, finalizeAdapted, currentVersion, syncCurrentVersion, patchBlock,
  loadComments, saveComments, addComment, shiftCommentPages, migrateExternal, replyComment, setCommentStatus, editComment, deleteComment,
  readState, writeState, readRuntime, writeRuntime, sizeFrom,
};
