#!/usr/bin/env node
// AgentSlide MCP 服务（stdio）。直接读写文稿文件；截图 / 跳转需要应用在运行（会自动尝试启动）。
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const store = require('../lib/store');
const { regionsOf } = require('../lib/layouts');
const { buildAdaptPrompt, buildRevisePrompt } = require('../lib/prompts');
const { PALETTES, FONTS, resolveStyle } = require('../lib/styles');

const server = new McpServer({ name: 'agentslide', version: '0.1.0' }, {
  instructions: [
    'AgentSlide 是用户本机的演示应用（Mac）。每份文稿是一个文件夹：deck.json + slides/ 内容文件 + comments.json。',
    '用户在应用里对页面划线、框选、写评论；你用 list_comments 读取，改内容用 update_slide（或直接编辑 read_slide 给出的源文件路径），改完用 reply_comment(resolve=true) 回复用户。',
    '新建或重画页面前先 get_canvas 拿到用户设定的画布尺寸，按该尺寸写 HTML；写完用 screenshot_slide 自检。',
    'deck 参数可省略，默认是用户在应用里正打开的那份；slide 参数可以是页面 id、从 1 开始的序号或标题。',
  ].join('\n'),
});

// ---------------- 连接登记：应用首页据此显示「已连接服务」 ----------------
const os = require('os');
const CLIENTS_DIR = path.join(store.ROOT, '.clients');
const regFile = path.join(CLIENTS_DIR, `${process.pid}.json`);
const reg = { pid: process.pid, ppid: process.ppid, startedAt: new Date().toISOString(), lastSeen: null, lastTool: null, calls: 0, client: null, cwd: process.cwd() };
try { reg.parent = require('child_process').execFileSync('ps', ['-o', 'comm=', '-p', String(process.ppid)], { timeout: 2000 }).toString().trim().split('/').pop(); } catch {}
function writeReg() { try { fs.mkdirSync(CLIENTS_DIR, { recursive: true }); fs.writeFileSync(regFile, JSON.stringify(reg)); } catch {} }
function dropReg() { try { fs.unlinkSync(regFile); } catch {} }
process.on('exit', dropReg);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { dropReg(); process.exit(0); });
process.stdin.on('close', () => { dropReg(); process.exit(0); });

const ok = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: '错误：' + (e && e.message || e) }] });
const tool = (name, description, shape, fn) => server.registerTool(name, { description, inputSchema: shape }, async (args) => { reg.lastSeen = new Date().toISOString(); reg.lastTool = name; reg.calls++; writeReg(); try { return await fn(args || {}); } catch (e) { return fail(e); } });
const strip = (s) => String(s || '').replace(/\s+/g, '');

const deckArg = z.string().optional().describe('文稿：目录路径、文件夹名或标题。省略 = 用户在应用里当前打开的文稿');
const slideArg = z.union([z.string(), z.number()]).describe('页面：id、从 1 开始的序号，或标题');
const styleSchema = z.object({
  mode: z.enum(['light', 'dark']).optional(),
  palette: z.enum(Object.keys(PALETTES)).optional().describe(Object.entries(PALETTES).map(([k, v]) => `${k}=${v.name}`).join('，')),
  font: z.enum(Object.keys(FONTS)).optional().describe(Object.entries(FONTS).map(([k, v]) => `${k}=${v.name}`).join('，')),
}).optional().describe('文稿风格：明暗 + 色卡 + 字体（Markdown / 代码页由应用按此渲染）');
const blockSchema = z.object({
  type: z.enum(['markdown', 'html', 'code', 'video', 'image']).optional().describe('内容类型；给 file 时可省略（按扩展名判断）'),
  content: z.string().optional().describe('文本内容（markdown / html / code）'),
  file: z.string().optional().describe('本地文件路径（视频、图片或已有的 html/md/代码文件）'),
  link: z.boolean().optional().describe('已废弃：外部文件一律复制进文稿，原文件不会被修改'),
  url: z.string().optional().describe('网络地址（视频/图片/网页）'),
  lang: z.string().optional().describe('代码语言，如 python / javascript / bash'),
  region: z.string().optional().describe('放到布局的哪个区域，如 main / left / right'),
});

function slideSummary(dir, deck, s, i, comments) {
  const L = store.allLayouts(deck).find((l) => l.id === s.layout);
  return {
    index: i + 1, id: s.id, title: s.title || undefined, layout: s.layout, paginate: s.paginate !== 'auto' ? s.paginate : undefined,
    blocks: s.blocks.map((b) => ({ type: b.type, lang: b.lang, region: b.region, path: store.blockPath(dir, b) || b.src })),
    regions: L ? regionsOf(L) : undefined,
    notes: s.notes || undefined,
    openComments: comments.filter((c) => c.slideId === s.id && c.status !== 'resolved').length || undefined,
  };
}

function describeComment(dir, deck, c, n) {
  const i = deck.slides.findIndex((s) => s.id === c.slideId);
  const s = deck.slides[i];
  const a = c.anchor || {};
  return {
    id: c.id, n, status: c.status, author: c.author, color: c.color, createdAt: c.createdAt,
    slide: s ? { index: i + 1, id: s.id, title: s.title || undefined, files: s.blocks.map((b) => store.blockPath(dir, b) || b.src) } : '（页面已删除）',
    target: a.kind === 'rect'
      ? { kind: '框选区域', page: (a.page || 0) + 1, region_pct: { x: +(a.x * 100).toFixed(1), y: +(a.y * 100).toFixed(1), w: +(a.w * 100).toFixed(1), h: +(a.h * 100).toFixed(1) }, video_time_s: a.time }
      : a.kind === 'text' ? { kind: '划线文字', quote: a.text, context: a.context && a.context !== a.text ? a.context : undefined, page: (a.page || 0) + 1 } : { kind: '整页评论', page: (a.page || 0) + 1 },
    body: c.body || '（仅划线，没有文字评论）',
    replies: (c.replies || []).map((r) => ({ author: r.author, body: r.body, at: r.createdAt })),
  };
}

// ---------------- 应用联动 ----------------
async function callApp(name, args, { launch = true } = {}) {
  let rt = store.readRuntime();
  const attempt = async () => {
    const res = await fetch(`http://127.0.0.1:${rt.port}/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agentslide-token': rt.token }, body: JSON.stringify(args) });
    if (!res.ok) { const t = await res.text(); let msg = t; try { msg = JSON.parse(t).error; } catch {} throw Object.assign(new Error(msg), { appError: true }); }
    return res;
  };
  if (rt) { try { return await attempt(); } catch (e) { if (e.appError) throw e; } }
  if (!launch) throw new Error('AgentSlide 应用没有运行');
  await new Promise((r) => { const p = spawn('open', ['-g', '-a', 'AgentSlide'], { stdio: 'ignore' }); p.on('close', r); p.on('error', r); });
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 400));
    rt = store.readRuntime();
    if (rt) { try { return await attempt(); } catch (e) { if (e.appError) throw e; } }
  }
  throw new Error('AgentSlide 应用没有运行，且自动启动失败。请先打开 AgentSlide。');
}

// ---------------- 工具 ----------------
tool('list_decks', '列出本机所有 AgentSlide 文稿（标题、路径、页数、尺寸、未解决评论数）。', {}, async () => ok(store.listDecks()));

tool('get_app_state', '用户此刻在应用里打开的文稿、正在看的页面（用户说「这页」时用它定位）。', {}, async () => {
  const st = store.readState();
  if (!st || !st.dir) return ok('应用当前没有打开文稿（或应用未运行）。');
  return ok(st);
});

tool('get_deck', '读取文稿结构：画布尺寸、主题、每页的布局 / 内容文件路径 / 备注 / 未解决评论数。', { deck: deckArg }, async ({ deck }) => {
  const dir = store.resolveDeck(deck);
  const d = store.loadDeck(dir);
  const comments = store.loadComments(dir);
  return ok({ dir, title: d.title, size: d.size, theme: d.theme, style: d.style ? resolveStyle(d) : undefined, version: store.currentVersion(d), versions: d.versions.map((x) => ({ v: x.v, kind: x.kind, note: x.note, at: x.at })), fontScale: d.fontScale, slideCount: d.slides.length, openComments: comments.filter((c) => c.status !== 'resolved').length, slides: d.slides.map((s, i) => slideSummary(dir, d, s, i, comments)), customLayouts: d.layouts.map((l) => l.id) });
});

tool('get_canvas', '画页面前必读：用户设定的画布尺寸、主题、可用布局，以及按此尺寸写 HTML / Markdown 的规范。', { deck: deckArg }, async ({ deck }) => {
  const dir = store.resolveDeck(deck);
  const d = store.loadDeck(dir);
  const { width: W, height: H } = d.size;
  const base = Math.round(Math.min(W, H) / 36 * (d.fontScale || 1));
  return ok({
    dir, width: W, height: H, preset: d.size.preset, orientation: W >= H ? 'landscape' : 'portrait', theme: d.theme,
    markdownBaseFontPx: base,
    safeArea: { paddingX: Math.round(W * 0.065), paddingY: Math.round(H * 0.08) },
    layouts: store.allLayouts(d).map((l) => ({ id: l.id, name: l.name, areas: l.areas, regions: regionsOf(l), columns: l.columns, rows: l.rows, custom: !!l.custom })),
    guide: [
      `HTML 页（表现力最强，推荐）：按 ${W}×${H} 像素设计。设 html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden}。`,
      `一个文件一页；或一个文件里放多个 <section class="slide">（每个 ${W}×${H}），应用会逐个翻页。内容超出一屏时会按屏高自动切页。`,
      '可用内联 SVG / canvas / CSS 动画 / JS 交互；相对路径资源相对于 HTML 文件所在目录（文稿的 slides/ 目录）。联网时可用 CDN。',
      `Markdown 页：放不下自动分页（列表、表格、代码块会被拆开续页）；单独一行 --- 手动分页；无 --- 时按 # / ## 标题分页。基准字号约 ${base}px，支持表格、代码高亮、mermaid、内嵌 HTML。`,
      '代码页：type=code + lang。演示时可点「运行」：python / javascript / typescript / bash / swift / go / ruby；lang=html 运行即预览。',
      '视频 / 图片：用 file 指向本地文件（默认复制进文稿；link=true 引用原文件）。',
      '多区域：layout 选带多个区域的布局，blocks 里每块指定 region。也可以 save_layout 新建布局（CSS grid-template-areas）。',
      '写完用 screenshot_slide 看渲染结果，确认没有溢出、对比度足够。',
    ],
  });
});

tool('create_deck', '新建文稿。尺寸用 preset（16:9 / 16:10 / 4:3 / 21:9 / 1:1 / 9:16 / 3:4 / A4）或 width+height。', {
  title: z.string().describe('标题'),
  preset: z.string().optional(), width: z.number().optional(), height: z.number().optional(),
  theme: z.enum(['light', 'dark', 'paper']).optional(),
  open: z.boolean().optional().describe('是否在应用里打开（默认 true）'),
  asset_roots: z.array(z.string()).optional().describe('允许页面用绝对路径引用的资源目录（如源文件所在目录）'),
  style: styleSchema,
  adapted_from: z.string().optional().describe('适配时填源文稿目录'),
}, async (a) => {
  const dir = store.createDeck({ ...a, assetRoots: a.asset_roots, adaptedFrom: a.adapted_from });
  if (a.open !== false) callApp('open', { deck: dir }).catch(() => {});
  return ok({ dir, size: store.loadDeck(dir).size });
});

tool('update_deck', '修改文稿标题 / 画布尺寸 / 主题 / 字号缩放。改尺寸后 Markdown 和代码页会自动重新分页。', {
  deck: deckArg, title: z.string().optional(), preset: z.string().optional(), width: z.number().optional(), height: z.number().optional(),
  theme: z.enum(['light', 'dark', 'paper']).optional(), font_scale: z.number().optional().describe('字号缩放，1 = 默认'), style: styleSchema,
}, async (a) => {
  const dir = store.resolveDeck(a.deck);
  const d = store.updateDeck(dir, { ...a, fontScale: a.font_scale });
  return ok({ dir, title: d.title, size: d.size, theme: d.theme, style: d.style, fontScale: d.fontScale });
});

tool('read_slide', '读取某一页：元数据、每个内容块的源文件路径与文本内容，以及这一页上的评论。', { deck: deckArg, slide: slideArg }, async ({ deck, slide }) => {
  const dir = store.resolveDeck(deck);
  const d = store.loadDeck(dir);
  const s = store.findSlide(d, slide);
  const i = d.slides.indexOf(s);
  const all = store.loadComments(dir);
  return ok({
    index: i + 1, id: s.id, title: s.title, layout: s.layout, paginate: s.paginate, notes: s.notes, viewport: s.viewport,
    blocks: s.blocks.map((b, k) => ({ block_index: k + 1, type: b.type, lang: b.lang, region: b.region, path: store.blockPath(dir, b) || b.src, content: store.readBlock(dir, b) ?? undefined })),
    comments: all.map((c, k) => [c, k + 1]).filter(([c]) => c.slideId === s.id).map(([c, n]) => describeComment(dir, d, c, n)),
  });
});

tool('add_slide', '新增一页。单内容：type + content（或 file / url）。多区域：layout + blocks。HTML 请先 get_canvas 按画布尺寸设计。', {
  deck: deckArg,
  type: z.enum(['markdown', 'html', 'code', 'video', 'image']).optional(),
  content: z.string().optional(), file: z.string().optional(), link: z.boolean().optional(), url: z.string().optional(), lang: z.string().optional(),
  blocks: z.array(blockSchema).optional().describe('多内容块（配合多区域布局）'),
  title: z.string().optional(), layout: z.string().optional().describe('布局 id，默认 HTML/视频用 bleed（满版），其它用 full'),
  notes: z.string().optional().describe('演讲备注'),
  position: z.number().optional().describe('插入位置（从 1 开始），默认追加到末尾'),
  paginate: z.enum(['auto', 'headings', 'separator', 'overflow', 'sections', 'scroll', 'none']).optional(),
  viewport: z.object({ width: z.number(), height: z.number() }).optional().describe('HTML 固定设计尺寸与画布不同时填，会等比缩放'),
}, async (a) => {
  const dir = store.resolveDeck(a.deck);
  if (!a.blocks && !a.type && !a.file && !a.url) throw new Error('需要 type+content，或 file / url，或 blocks');
  const s = store.addSlide(dir, a);
  const d = store.loadDeck(dir);
  return ok({ added: slideSummary(dir, d, s, d.slides.findIndex((x) => x.id === s.id), []), tip: '可用 screenshot_slide 查看效果' });
});

tool('update_slide', '修改一页：content 覆盖第 block_index 个内容块（默认第 1 个）的源文件；也可改标题 / 布局 / 备注 / 分页方式，或用 blocks 整体替换内容块。', {
  deck: deckArg, slide: slideArg,
  content: z.string().optional(), block_index: z.number().optional(),
  blocks: z.array(blockSchema).optional(),
  title: z.string().optional(), layout: z.string().optional(), notes: z.string().optional(),
  paginate: z.enum(['auto', 'headings', 'separator', 'overflow', 'sections', 'scroll', 'none']).optional(),
  viewport: z.object({ width: z.number(), height: z.number() }).nullable().optional(),
}, async (a) => {
  const dir = store.resolveDeck(a.deck);
  const s = store.updateSlide(dir, a.slide, a);
  const d = store.loadDeck(dir);
  return ok({ updated: slideSummary(dir, d, s, d.slides.findIndex((x) => x.id === s.id), store.loadComments(dir)) });
});

tool('patch_slide', '按片段修改某页内容文件：edits 里每项把 old 原文替换成 new（old 必须能唯一定位，或设 replace_all）。改一句话、追加几页时用它，不必整份重写。', {
  deck: deckArg, slide: slideArg, block_index: z.number().optional().describe('第几个内容块，默认 1'),
  edits: z.array(z.object({ old: z.string(), new: z.string(), replace_all: z.boolean().optional() })).min(1),
}, async ({ deck, slide, block_index, edits }) => {
  const dir = store.resolveDeck(deck);
  const r = store.patchBlock(dir, slide, block_index, edits);
  const failed = r.results.filter((x) => !x.ok);
  return failed.length ? { isError: failed.length === r.results.length, content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] } : ok(r);
});

tool('delete_slide', '删除一页（内容文件保留在磁盘上）。', { deck: deckArg, slide: slideArg }, async ({ deck, slide }) => {
  const dir = store.resolveDeck(deck);
  const s = store.deleteSlide(dir, slide);
  return ok({ deleted: s.id });
});

tool('move_slide', '移动一页到新位置（从 1 开始）。', { deck: deckArg, slide: slideArg, position: z.number() }, async ({ deck, slide, position }) => {
  const dir = store.resolveDeck(deck);
  return ok({ order: store.moveSlide(dir, slide, position) });
});

tool('list_comments', '读取用户在应用里的划线与评论：被划的原文 quote、所在页与源文件路径、评论内容、回复。默认只返回未解决的。', {
  deck: deckArg, status: z.enum(['open', 'resolved', 'all']).optional(), slide: slideArg.optional(),
}, async ({ deck, status = 'open', slide }) => {
  const dir = store.resolveDeck(deck);
  const d = store.loadDeck(dir);
  let list = store.loadComments(dir).map((c, k) => [c, k + 1]);
  if (status !== 'all') list = list.filter(([c]) => (status === 'open' ? c.status !== 'resolved' : c.status === 'resolved'));
  if (slide !== undefined) { const s = store.findSlide(d, slide); list = list.filter(([c]) => c.slideId === s.id); }
  if (!list.length) return ok(`没有${status === 'open' ? '未解决的' : status === 'resolved' ? '已解决的' : ''}评论。`);
  return ok({ deck: d.title, dir, count: list.length, comments: list.map(([c, n]) => describeComment(dir, d, c, n)), tip: '在源文件里搜索 quote 定位要改的内容；改完 reply_comment(resolve=true) 告诉用户改了什么。' });
});

tool('reply_comment', '以 Agent 身份回复一条评论，可同时标记为已解决。', {
  deck: deckArg, comment_id: z.string(), body: z.string(), resolve: z.boolean().optional(),
}, async ({ deck, comment_id, body, resolve }) => {
  const dir = store.resolveDeck(deck);
  const c = store.replyComment(dir, comment_id, { body, author: 'agent', resolve });
  return ok({ id: c.id, status: c.status, replies: c.replies.length });
});

tool('resolve_comment', '把评论标记为已解决（reopen=true 重新打开）。', { deck: deckArg, comment_id: z.string(), reopen: z.boolean().optional() }, async ({ deck, comment_id, reopen }) => {
  const dir = store.resolveDeck(deck);
  return ok({ id: comment_id, status: store.setCommentStatus(dir, comment_id, reopen ? 'open' : 'resolved').status });
});

tool('add_comment', '以 Agent 身份在某页留评论（例如提出疑问、标注待确认内容）。给 quote 会在页面上高亮那段文字。', {
  deck: deckArg, slide: slideArg, body: z.string(), quote: z.string().optional().describe('页面上要高亮的原文（需逐字一致）'),
  color: z.enum(['yellow', 'green', 'blue', 'pink', 'red']).optional(),
}, async ({ deck, slide, body, quote, color }) => {
  const dir = store.resolveDeck(deck);
  const s = store.findSlide(store.loadDeck(dir), slide);
  const anchor = quote ? { kind: 'text', page: 0, text: quote, q: strip(quote), pre: '', suf: '' } : null;
  return ok(store.addComment(dir, { slideId: s.id, anchor, body, author: 'agent', color: color || 'blue' }));
});

tool('save_layout', '新建或修改自定义布局（CSS grid）。areas 每个字符串是一行，空格分隔区域名；title 是标题区，. 是空白。', {
  deck: deckArg, id: z.string(), name: z.string().optional(), areas: z.array(z.string()),
  columns: z.string().optional().describe('如 "2fr 1fr"'), rows: z.string().optional().describe('如 "auto 1fr"'),
  gap: z.union([z.number(), z.string()]).optional(), padding: z.union([z.number(), z.string()]).optional(), align: z.enum(['center']).optional(),
}, async (a) => {
  const dir = store.resolveDeck(a.deck);
  const { deck, ...def } = a;
  return ok(store.saveLayout(dir, def));
});

tool('screenshot_slide', '按用户设定的画布尺寸渲染某一页并截图（PNG），用于检查排版。需要 AgentSlide 应用（未运行会自动在后台启动）。', {
  deck: deckArg, slide: slideArg.optional().describe('默认第 1 页'), page: z.number().optional().describe('一页被分成多屏时的第几屏，从 1 开始'),
  width: z.number().optional().describe('输出图片宽度，默认 1280'),
}, async ({ deck, slide, page, width }) => {
  const dir = store.resolveDeck(deck);
  const res = await callApp('screenshot', { deck: dir, slide, page: Math.max(0, (page || 1) - 1), width: width || 1280 });
  const buf = Buffer.from(await res.arrayBuffer());
  const count = +res.headers.get('x-page-count') || 1;
  return { content: [{ type: 'image', data: buf.toString('base64'), mimeType: 'image/png' }, { type: 'text', text: `第 ${page || 1} 屏，共 ${count} 屏${count > 1 ? '（内容自动分成了多屏，用 page 参数看其它屏）' : ''}` }] };
});

tool('export_pdf', '把文稿导出为 PDF：每一屏一页，尺寸与画布一致。annotations=true 时在页面上画出未解决的划线 / 框选，并在末尾附评论汇总。需要 AgentSlide 应用（未运行会自动在后台启动）。', {
  deck: deckArg, path: z.string().optional().describe('输出路径，默认 ~/Downloads/<标题>.pdf'), annotations: z.boolean().optional(),
}, async ({ deck, path: out, annotations }) => {
  const dir = store.resolveDeck(deck);
  const res = await callApp('exportPdf', { deck: dir, path: out ? path.resolve(out.replace(/^~(?=\/)/, require('os').homedir())) : undefined, annotations });
  return ok(await res.json());
});

tool('get_adapt_brief', '「适配」：生成把某份文稿重排成演示文稿的完整要求（按画布尺寸 / 风格、按章节分页，产出一个完整文件）。用户说「适配一下」「做成幻灯片」时先调它，再按返回的步骤执行。', {
  deck: deckArg, width: z.number().optional(), height: z.number().optional(),
  mode: z.enum(['light', 'dark']).optional(), palette: z.enum(Object.keys(PALETTES)).optional(), font: z.enum(Object.keys(FONTS)).optional(),
  keep_source_style: z.boolean().optional().describe('沿用源文件风格'), format: z.enum(['auto', 'html', 'markdown']).optional().describe('auto：MD 源文件仍输出 MD，其它输出 HTML'),
}, async (a) => ok(buildAdaptPrompt(a.deck, { width: a.width, height: a.height, format: a.format, style: a.keep_source_style ? 'source' : { mode: a.mode, palette: a.palette, font: a.font } })));

tool('get_revise_brief', '「按评论改写」：生成根据用户未解决评论修改文稿的完整要求。注意：在应用外执行时请先让用户在应用里点「让 Agent 处理评论」，或自行在当前版本上修改。', {
  deck: deckArg, slide: slideArg.optional().describe('只处理这一页的评论'),
}, async ({ deck, slide }) => {
  const dir = store.resolveDeck(deck);
  const s = slide !== undefined ? store.findSlide(store.loadDeck(dir), slide) : null;
  return ok(buildRevisePrompt(dir, { scope: s ? 'slide' : 'all', slideId: s && s.id }));
});

tool('open_in_app', '在 AgentSlide 应用里打开文稿并跳到指定页（把结果展示给用户）。', { deck: deckArg, slide: slideArg.optional(), page: z.number().optional() }, async ({ deck, slide, page }) => {
  const dir = store.resolveDeck(deck);
  await callApp('open', { deck: dir, slide, page: Math.max(0, (page || 1) - 1) });
  return ok(`已在应用中打开：${dir}`);
});

server.registerPrompt('revise_from_comments', {
  title: '按评论改写',
  description: '读取 AgentSlide 文稿上未解决的评论，逐条修改并回复',
  argsSchema: { deck: z.string().optional().describe('文稿标题或目录，默认应用当前打开的') },
}, ({ deck }) => ({ messages: [{ role: 'user', content: { type: 'text', text: buildRevisePrompt(deck) } }] }));

server.registerPrompt('adapt_deck', {
  title: '适配成演示文稿',
  description: '把 AgentSlide 当前（或指定）文稿按画布尺寸与风格、按章节分页适配成演示文稿',
  argsSchema: { deck: z.string().optional().describe('文稿标题或目录，默认应用当前打开的'), style: z.string().optional().describe('light / dark / paper / source') },
}, ({ deck, style }) => ({ messages: [{ role: 'user', content: { type: 'text', text: buildAdaptPrompt(deck, { style: style === 'source' ? 'source' : undefined }) } }] }));

server.server.oninitialized = () => {
  const v = server.server.getClientVersion();
  reg.client = v ? { name: v.name, version: v.version, title: v.title } : null;
  reg.lastSeen = new Date().toISOString();
  writeReg();
};
server.connect(new StdioServerTransport()).then(writeReg).catch((e) => { console.error(e); process.exit(1); });
