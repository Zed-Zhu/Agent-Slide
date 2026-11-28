// 本地 HTTP 服务：给幻灯片 iframe 提供内容（与应用界面不同源，内容脚本碰不到应用 API），
// 同时给 MCP 服务提供少量需要应用在线的接口（截图、跳转），用 token 保护。
const http = require('http');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { BUILTIN_LAYOUTS } = require('./layouts');
const { styleCss, resolveStyle } = require('./styles');

const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', md: 'text/markdown; charset=utf-8', txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', pdf: 'application/pdf', wasm: 'application/wasm',
};
const mimeOf = (p) => MIME[path.extname(p).slice(1).toLowerCase()] || 'application/octet-stream';

const encPath = (abs) => '/fs' + abs.split('/').map(encodeURIComponent).join('/');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const jsonForScript = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

function createServer({ appDir, token, api }) {
  const STATIC = path.join(appDir, 'static');
  // 前端库预先拷在 vendor/（npm run vendor），打包时不必带上整个 mermaid 依赖树
  const VDIR = path.join(appDir, 'vendor');
  const VENDOR = Object.fromEntries(['markdown-it.js', 'highlight.js', 'hljs-light.css', 'hljs-dark.css', 'mermaid.js'].map((f) => [f, path.join(VDIR, f)]));
  const roots = new Set([store.ROOT]);
  let port = 0;

  function allow(dir) { if (dir) roots.add(path.resolve(dir)); }
  const fallbacks = new Map(); // 文稿 slides 目录 -> 源文件所在目录（只读）
  function allowDeck(dir) {
    allow(dir);
    try { const dk = store.loadDeck(dir); if (dk.sourceDirs && dk.sourceDirs.length) { fallbacks.set(path.join(dir, 'slides'), dk.sourceDirs); dk.sourceDirs.forEach(allow); } } catch {}
    try {
      const deck = store.loadDeck(dir);
      for (const s of deck.slides) for (const b of s.blocks) if (b.src && path.isAbsolute(b.src)) allow(path.dirname(b.src));
      for (const r of deck.assetRoots || []) allow(r);
      if (deck.sourceFile) allow(path.dirname(deck.sourceFile));
    } catch {}
  }
  function isAllowed(abs) {
    for (const r of roots) if (abs === r || abs.startsWith(r.endsWith('/') ? r : r + '/')) return true;
    return false;
  }

  function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
    res.end(body);
  }

  function serveFile(req, res, abs, inject) {
    let st;
    try { st = fs.statSync(abs); } catch { return send(res, 404, 'Not found: ' + abs); }
    if (st.isDirectory()) {
      const idx = path.join(abs, 'index.html');
      if (fs.existsSync(idx)) return serveFile(req, res, idx, inject);
      return send(res, 404, 'Directory');
    }
    if (inject && /\.html?$/i.test(abs)) {
      const html = fs.readFileSync(abs, 'utf8');
      return send(res, 200, injectRuntime(html, inject), MIME.html);
    }
    const type = mimeOf(abs);
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = m && m[1] ? +m[1] : 0;
      let end = m && m[2] ? +m[2] : st.size - 1;
      if (m && !m[1] && m[2]) { start = st.size - +m[2]; end = st.size - 1; }
      if (start >= st.size || end >= st.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'no-store' });
      return fs.createReadStream(abs, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(abs).pipe(res);
  }

  function injectRuntime(html, data) {
    const tag = `<script>window.__AD__=${jsonForScript(data)}</script><script src="/static/runtime.js"></script>`;
    let m = /<head[^>]*>/i.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
    m = /<html[^>]*>/i.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + '<head>' + tag + '</head>' + html.slice(m.index + m[0].length);
    m = /<!doctype[^>]*>/i.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
    return tag + html;
  }

  function slideContext(dir, slideId) {
    const deck = store.loadDeck(dir);
    const slide = store.findSlide(deck, slideId);
    const layout = store.allLayouts(deck).find((l) => l.id === slide.layout) || BUILTIN_LAYOUTS[0];
    return { deck, slide, layout };
  }

  const isDirectHtml = (slide) => slide.blocks.length === 1 && slide.blocks[0].type === 'html' && slide.layout === 'bleed';

  function baseData(dir, deck, slide, layout, q) {
    return {
      slideId: slide.id, deckDir: dir, size: slide.viewport || deck.size, deckSize: deck.size, theme: deck.theme, fontScale: deck.fontScale,
      paginate: slide.paginate, title: slide.title, layout, theme: deck.style ? resolveStyle(deck).mode : deck.theme, mode: q.get('mode') || 'edit', page: q.get('page') || '0',
    };
  }

  function frame(req, res, q) {
    const dir = q.get('deck');
    if (!dir || !store.isDeckDir(dir)) return send(res, 404, 'deck not found');
    allowDeck(dir);
    let ctx;
    try { ctx = slideContext(dir, q.get('slide')); } catch (e) { return send(res, 404, e.message); }
    const { deck, slide, layout } = ctx;
    if (isDirectHtml(slide)) {
      const b = slide.blocks[0];
      const target = /^https?:/.test(b.src) ? b.src : encPath(store.blockPath(dir, b));
      if (/^https?:/.test(target)) {
        // 外部网页：用合成页包一层 iframe
      } else {
        const params = new URLSearchParams(q);
        params.set('__ad', '1');
        res.writeHead(302, { Location: `${target}?${params}`, 'Cache-Control': 'no-store' });
        return res.end();
      }
    }
    const blocks = slide.blocks.map((b) => {
      const abs = store.blockPath(dir, b);
      return {
        type: b.type, lang: b.lang, region: b.region, name: b.src ? path.basename(b.src) : '',
        url: abs ? encPath(abs) : b.src,
        content: store.TEXT_TYPES.includes(b.type) && b.type !== 'html' ? store.readBlock(dir, b) : undefined,
      };
    });
    const first = slide.blocks.find((b) => store.blockPath(dir, b));
    const baseDir = first ? path.dirname(store.blockPath(dir, first)) : path.join(dir, 'slides');
    const data = { ...baseData(dir, deck, slide, layout, q), kind: 'composed', blocks, layouts: store.allLayouts(deck) };
    const hasMermaid = blocks.some((b) => b.content && /```\s*mermaid/.test(b.content));
    const mode = deck.style ? resolveStyle(deck).mode : deck.theme;
    const dark = mode === 'dark';
    const html = `<!doctype html><html data-theme="${esc(mode)}"><head><meta charset="utf-8">
<base href="${esc(encPath(baseDir) + '/')}">
<link rel="stylesheet" href="/static/frame.css">
<link rel="stylesheet" href="/vendor/${dark ? 'hljs-dark' : 'hljs-light'}.css">
${deck.style ? `<style>${styleCss(deck)}</style>` : ''}
<script src="/vendor/markdown-it.js"></script><script src="/vendor/highlight.js"></script>
${hasMermaid ? '<script src="/vendor/mermaid.js"></script>' : ''}
<script>window.__AD__=${jsonForScript(data)}</script><script src="/static/runtime.js"></script>
</head><body></body></html>`;
    send(res, 200, html, MIME.html);
  }

  async function handleApi(req, res, url) {
    if (req.headers['x-agentslide-token'] !== token) return send(res, 403, 'forbidden');
    let body = '';
    for await (const chunk of req) body += chunk;
    let args = {};
    try { args = body ? JSON.parse(body) : {}; } catch { return send(res, 400, 'bad json'); }
    const name = url.pathname.slice('/api/'.length);
    const fn = api[name];
    if (!fn) return send(res, 404, 'no such api');
    try {
      const out = await fn(args);
      if (out && out.png) return send(res, 200, out.png, 'image/png', { 'X-Page-Count': String(out.pageCount || 1) });
      send(res, 200, JSON.stringify(out || { ok: true }), MIME.json);
    } catch (e) {
      send(res, 500, JSON.stringify({ error: e.message }), MIME.json);
    }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    try {
      if (p.startsWith('/api/')) return handleApi(req, res, url);
      if (p === '/frame') return frame(req, res, url.searchParams);
      if (p.startsWith('/static/')) {
        const abs = path.join(STATIC, path.normalize(decodeURIComponent(p.slice(8))).replace(/^(\.\.[\/\\])+/, ''));
        return serveFile(req, res, abs);
      }
      if (p.startsWith('/vendor/')) {
        const f = VENDOR[p.slice(8)];
        return f ? serveFile(req, res, f) : send(res, 404, 'no vendor');
      }
      if (p.startsWith('/fs/')) {
        const abs = path.resolve('/' + p.slice(4).split('/').map(decodeURIComponent).join('/'));
        if (!isAllowed(abs)) return send(res, 403, 'path not allowed');
        if (!fs.existsSync(abs)) {
          for (const [sd, srcs] of fallbacks) {
            if (!abs.startsWith(sd + '/')) continue;
            const rest = abs.slice(sd.length + 1);
            for (const src of srcs) for (const r of [rest, rest.replace(/^v\d+\//, '')]) {
              const alt = path.join(src, r);
              if (alt.startsWith(src + '/') && fs.existsSync(alt) && fs.statSync(alt).isFile()) return serveFile(req, res, alt);
            }
          }
        }
        let inject = null;
        if (url.searchParams.get('__ad') && /\.html?$/i.test(abs)) {
          try {
            const dir = url.searchParams.get('deck');
            const { deck, slide, layout } = slideContext(dir, url.searchParams.get('slide'));
            inject = { ...baseData(dir, deck, slide, layout, url.searchParams), kind: 'html' };
          } catch {}
        }
        return serveFile(req, res, abs, inject);
      }
      {
        const abs = path.resolve(decodeURIComponent(p));
        if (isAllowed(abs) && fs.existsSync(abs) && fs.statSync(abs).isFile()) return serveFile(req, res, abs);
      }
      send(res, 404, 'not found');
    } catch (e) {
      send(res, 500, String(e && e.stack || e));
    }
  });

  function listen(preferred) {
    return new Promise((resolve) => {
      server.once('error', () => { server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(port); }); });
      server.listen(preferred, '127.0.0.1', () => { port = server.address().port; resolve(port); });
    });
  }

  return {
    listen, allow, allowDeck, encPath,
    get port() { return port; },
    frameUrl: (dir, slideId, extra = {}) => `http://127.0.0.1:${port}/frame?` + new URLSearchParams({ deck: dir, slide: slideId, ...extra }),
  };
}

module.exports = { createServer, encPath };
