// AgentSlide 幻灯片运行时：注入到每个幻灯片 iframe。
// 负责：分页 / 翻页、划线与框选评论的采集和绘制、代码运行按钮、把按键转给应用。
(() => {
  if (window.__AD_RUNTIME__) return;
  window.__AD_RUNTIME__ = true;
  const AD = window.__AD__ || {};
  const Q = new URLSearchParams(location.search);
  const isTop = window.parent === window;
  const MODE = Q.get('mode') || AD.mode || 'edit'; // edit | thumb | present | shot
  const S = {
    page: 0, count: 1, comments: [], focus: null, ui: 1,
    annotate: MODE === 'edit' ? 'text' : 'off', showAnn: MODE === 'edit',
    pages: [], htmlMode: null, secs: [], starts: [], ready: false,
  };
  const W = (AD.size && AD.size.width) || innerWidth;
  const H = (AD.size && AD.size.height) || innerHeight;
  const BASE = Math.round((Math.min(W, H) / 36) * (AD.fontScale || 1));
  const post = (type, data = {}) => { if (!isTop) parent.postMessage({ __ad: true, type, slideId: AD.slideId, ...data }, '*'); };
  const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isHeading = (el) => el && /^H[1-6]$/.test(el.tagName);

  // ---------------- 代码高亮（逐行包裹，便于分页和行号） ----------------
  function highlightLines(code, lang) {
    code = String(code || '').replace(/\n$/, '');
    let html;
    try {
      html = lang && window.hljs && hljs.getLanguage(lang) ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value : escapeHtml(code);
    } catch { html = escapeHtml(code); }
    const out = [];
    const stack = [];
    for (const line of html.split('\n')) {
      let s = stack.join('') + line;
      const re = /<span[^>]*>|<\/span>/g;
      let m;
      while ((m = re.exec(line))) { if (m[0][1] === '/') stack.pop(); else stack.push(m[0]); }
      s += '</span>'.repeat(stack.length);
      out.push(`<span class="ad-line">${s}\n</span>`);
    }
    return out;
  }

  // ---------------- 合成页 ----------------
  let md = null;
  function mdInit() {
    if (md || !window.markdownit) return;
    md = window.markdownit({ html: true, linkify: true, typographer: false });
    md.renderer.rules.fence = (tokens, idx) => {
      const t = tokens[idx];
      const lang = (t.info || '').trim().split(/\s+/)[0];
      if (lang === 'mermaid') return `<div class="mermaid">${escapeHtml(t.content)}</div>`;
      return `<pre class="ad-pre" data-lang="${escapeHtml(lang)}"><code class="hljs">${highlightLines(t.content, lang).join('')}</code></pre>`;
    };
  }

  // 把 Markdown 切成若干段，同时记下每段在原文里的行范围（删除某一屏时用）
  function splitMdRanges(src, mode) {
    src = String(src || '').replace(/\r\n/g, '\n');
    const lines = src.split('\n');
    let from = 0;
    if (lines[0] === '---') {
      const end = lines.indexOf('---', 1);
      if (end > 0 && end < 40 && lines.slice(1, end).every((l) => !l.trim() || /^[\w-]+\s*:/.test(l) || /^\s/.test(l))) from = end + 1;
    }
    const body = lines.slice(from);
    if (mode === 'none' || mode === 'overflow') return { lines, useSep: false, chunks: [{ start: from, end: lines.length, sep: -1, text: body.join('\n') }] };
    let inFence = false;
    const isSep = (k) => !inFence && /^\s*(---|\*\*\*|___)\s*$/.test(lines[k]) && (k === from || !lines[k - 1].trim());
    let hasSep = false;
    for (let k = from; k < lines.length; k++) { if (/^\s*(```|~~~)/.test(lines[k])) inFence = !inFence; if (isSep(k)) hasSep = true; }
    inFence = false;
    const useSep = mode === 'separator' || (mode === 'auto' && hasSep) || mode === 'headings';
    const useHead = mode === 'headings' || (mode === 'auto' && !hasSep);
    const chunks = [{ start: from, end: from, sep: -1 }];
    for (let k = from; k < lines.length; k++) {
      const l = lines[k];
      if (/^\s*(```|~~~)/.test(l)) inFence = !inFence;
      const cur = chunks[chunks.length - 1];
      if (useSep && isSep(k)) { cur.end = k; chunks.push({ start: k + 1, end: k + 1, sep: k }); continue; }
      if (useHead && !inFence && /^#{1,2}\s/.test(l) && lines.slice(cur.start, k).some((x) => x.trim())) { cur.end = k; chunks.push({ start: k, end: k, sep: -1 }); }
      chunks[chunks.length - 1].end = k + 1;
    }
    for (const c of chunks) c.text = lines.slice(c.start, c.end).join('\n');
    const out = chunks.filter((c) => c.text.trim());
    return { lines, useSep, chunks: out.length ? out : [{ start: from, end: lines.length, sep: -1, text: '' }] };
  }
  function splitMd(src, mode) { return splitMdRanges(src, mode).chunks.map((c) => c.text); }

  async function waitImages(root) {
    const imgs = [...root.querySelectorAll('img')];
    await Promise.all(imgs.map((img) => (img.complete ? 0 : new Promise((r) => { img.onload = img.onerror = r; setTimeout(r, 4000); }))));
  }
  async function runMermaid(root) {
    const nodes = [...root.querySelectorAll('.mermaid')];
    if (!nodes.length || !window.mermaid) return;
    try {
      const cs = getComputedStyle(document.documentElement);
      const v = (k) => cs.getPropertyValue(k).trim();
      mermaid.initialize({ startOnLoad: false, theme: 'base', securityLevel: 'loose', fontFamily: v('--font') || 'PingFang SC, -apple-system, sans-serif',
        themeVariables: { darkMode: AD.theme === 'dark', background: v('--bg'), primaryColor: v('--soft') || '#eef2ff', primaryBorderColor: v('--accent'), primaryTextColor: v('--fg'), lineColor: v('--accent'), secondaryColor: v('--soft'), tertiaryColor: v('--bg'), textColor: v('--fg'), fontFamily: v('--font') } });
      await mermaid.run({ nodes });
    } catch (e) { console.warn('mermaid', e); }
  }

  function areasOf(L) { return (L.areas || ['main']).map((r) => r.trim().split(/\s+/)); }
  function regionNames(L) {
    const out = [];
    for (const row of areasOf(L)) for (const n of row) if (n !== '.' && n !== 'title' && !out.includes(n)) out.push(n);
    return out;
  }

  let titleText = AD.title || '';
  let pagesRoot;
  let staticBlocks = [];

  function makePage(Lopt, noStatic) {
    const L = Lopt || AD.layout || { areas: ['main'], columns: '1fr', rows: '1fr' };
    const p = document.createElement('div');
    p.className = 'ad-page';
    p.style.gridTemplateAreas = L.areas.map((r) => `"${r}"`).join(' ');
    p.style.gridTemplateColumns = L.columns || '1fr';
    p.style.gridTemplateRows = L.rows || '1fr';
    const pad = L.padding ?? `${Math.round(H * 0.08)}px ${Math.round(W * 0.065)}px`;
    p.style.padding = typeof pad === 'number' ? pad + 'px' : pad;
    const gap = L.gap ?? Math.round(Math.min(W, H) * 0.04);
    p.style.gap = typeof gap === 'number' ? gap + 'px' : gap;
    if (L.align === 'center') p.classList.add('ad-center');
    if (AD.paginate === 'none') p.classList.add('ad-free');
    const regions = {};
    const seen = new Set();
    for (const row of areasOf(L)) for (const n of row) {
      if (n === '.' || seen.has(n)) continue;
      seen.add(n);
      const r = document.createElement('div');
      r.className = 'ad-region';
      r.dataset.region = n;
      r.style.gridArea = n;
      if (n === 'title') {
        const h = document.createElement('h1');
        h.className = 'ad-title';
        h.textContent = Lopt ? '' : titleText;
        r.appendChild(h);
      }
      regions[n] = r;
      p.appendChild(r);
    }
    if (!noStatic) for (const sb of staticBlocks) {
      const el = renderBlock(sb.block, sb.index);
      regions[sb.region].appendChild(el);
    }
    pagesRoot.appendChild(p);
    S.pages.push(p);
    return { page: p, regions };
  }

  function codeView(block, index, lines, startLine) {
    const wrap = document.createElement('div');
    wrap.className = 'ad-code ad-fill';
    wrap.dataset.block = index;
    const lang = (block.lang || '').toLowerCase();
    const runnable = MODE !== 'thumb' && MODE !== 'shot' && /^(python|py|javascript|js|node|typescript|ts|bash|sh|shell|zsh|swift|ruby|go|html)$/.test(lang);
    wrap.innerHTML = `<div class="ad-code-bar"><span class="ad-name">${escapeHtml(block.name || '')}</span><span class="ad-lang">${escapeHtml(lang)}</span><span class="ad-sp"></span>${runnable ? '<button class="ad-run">▶ 运行</button>' : ''}</div>
      <pre style="--ln0:${startLine || 0}"><code class="hljs"></code></pre>
      <div class="ad-out"><div class="ad-out-head"><span class="ad-status">输出</span><span class="ad-sp"></span><button class="ad-close">收起 ✕</button></div><div class="ad-out-body"></div></div>`;
    wrap.querySelector('code').innerHTML = (lines || highlightLines(block.content, lang)).join('');
    const btn = wrap.querySelector('.ad-run');
    if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); runCode(block, index); });
    wrap.querySelector('.ad-close').addEventListener('click', (e) => { e.stopPropagation(); document.querySelectorAll(`.ad-code[data-block="${index}"] .ad-out`).forEach((o) => o.classList.remove('show')); });
    return wrap;
  }

  function renderBlock(b, index) {
    if (b.type === 'markdown') {
      mdInit();
      const d = document.createElement('div');
      d.className = 'ad-md ad-static';
      d.innerHTML = md ? md.render(String(b.content || '')) : escapeHtml(b.content || '');
      return d;
    }
    if (b.type === 'code') return codeView(b, index);
    if (b.type === 'video') {
      const v = document.createElement('video');
      v.className = 'ad-media ad-fill';
      v.src = b.url + (MODE === 'thumb' || MODE === 'shot' ? '#t=0.5' : '');
      v.controls = MODE !== 'thumb' && MODE !== 'shot';
      v.playsInline = true;
      v.preload = 'metadata';
      if (MODE === 'thumb') v.muted = true;
      return v;
    }
    if (b.type === 'image') {
      const img = document.createElement('img');
      img.className = 'ad-media ad-fill';
      img.src = b.url;
      return img;
    }
    if (b.type === 'html') {
      const f = document.createElement('iframe');
      f.className = 'ad-embed ad-fill';
      f.src = b.url;
      return f;
    }
    const d = document.createElement('div');
    d.textContent = `不支持的内容类型：${b.type}`;
    return d;
  }

  function fitZoom(el, fits) {
    el.style.zoom = '';
    if (fits()) return;
    for (let z = 0.95; z >= 0.3; z -= 0.05) { el.style.zoom = z.toFixed(2); if (fits()) return; }
  }

  // 把超高的列表 / 表格 / 代码块拆成两段：当前页放得下的留下，其余返回
  function splitTall(el, fits) {
    let items, makeRest;
    if (el.tagName === 'UL' || el.tagName === 'OL') {
      items = () => [...el.children].filter((c) => c.tagName === 'LI');
      makeRest = () => { const r = el.cloneNode(false); if (el.tagName === 'OL') r.start = (el.start || 1) + items().length; return { rest: r, box: r }; };
    } else if (el.tagName === 'TABLE' && el.tBodies[0]) {
      items = () => [...el.tBodies[0].rows];
      makeRest = () => { const r = el.cloneNode(false); if (el.tHead) r.appendChild(el.tHead.cloneNode(true)); const tb = document.createElement('tbody'); r.appendChild(tb); return { rest: r, box: tb }; };
    } else if (el.tagName === 'PRE' && el.querySelector('code')) {
      const code = el.querySelector('code');
      items = () => [...code.children].filter((c) => c.classList.contains('ad-line'));
      makeRest = () => { const r = el.cloneNode(false); const c = code.cloneNode(false); r.appendChild(c); return { rest: r, box: c }; };
    } else return null;
    const all = items();
    if (all.length < 2) return null;
    const moved = [];
    while (!fits() && items().length > 1) { const last = items().pop(); moved.unshift(last); last.remove(); }
    if (!fits() || !moved.length) {
      // 拆了也放不下：还原
      const parent = all[0].parentNode;
      for (const m of moved) parent.appendChild(m);
      return null;
    }
    const { rest, box } = makeRest();
    for (const m of moved) box.appendChild(m);
    return rest;
  }

  // Markdown 逐页布局：<!-- layout: two-col --> 放在一页开头；<!-- region: right --> 或 <!-- col --> 切到下一个区域
  function directiveLayout(chunk) {
    const m = /^\s*<!--\s*layout\s*:\s*([\w-]+)\s*-->/.exec(chunk || '');
    if (!m) return null;
    return (AD.layouts || []).find((l) => l.id === m[1]) || null;
  }
  async function buildDirectivePage(L, chunk) {
    const cur = makePage(L, true);
    const names = regionNames(L);
    let body = chunk.replace(/^\s*<!--\s*layout\s*:[^>]*-->\s*/, '');
    const hasTitle = L.areas.some((r) => r.split(/\s+/).includes('title'));
    if (hasTitle) {
      const hm = /^\s*#{1,2}\s+(.+)\n?/.exec(body);
      if (hm) { cur.regions.title.querySelector('.ad-title').textContent = hm[1].trim(); body = body.slice(hm[0].length); }
    }
    const pieces = {};
    let regionIdx = 0, name = names[0];
    for (const seg of body.split(/(<!--\s*(?:region\s*:\s*[\w-]+|col)\s*-->)/)) {
      const rm = /<!--\s*region\s*:\s*([\w-]+)\s*-->/.exec(seg);
      if (rm) { name = names.includes(rm[1]) ? rm[1] : names[Math.min(++regionIdx, names.length - 1)]; regionIdx = names.indexOf(name); continue; }
      if (/<!--\s*col\s*-->/.test(seg)) { regionIdx = Math.min(regionIdx + 1, names.length - 1); name = names[regionIdx]; continue; }
      pieces[name] = (pieces[name] || '') + seg;
    }
    for (const n of names) {
      if (!pieces[n] || !pieces[n].trim()) continue;
      const d = document.createElement('div');
      d.className = 'ad-md ad-static';
      d.innerHTML = md ? md.render(pieces[n]) : escapeHtml(pieces[n]);
      cur.regions[n].appendChild(d);
    }
    await runMermaid(cur.page);
    await waitImages(cur.page);
    // 内容少时放大填充（最多 1.8 倍），多时缩小到放得下
    for (const n of names) {
      const r = cur.regions[n];
      const el = r.querySelector('.ad-static');
      if (!el) continue;
      el.dataset.sized = '1';
      // 注意：zoom 后 offsetHeight 仍是未缩放的值，用 getBoundingClientRect 量实际占用
      const box = () => el.getBoundingClientRect();
      const fits = () => box().height <= r.clientHeight + 1 && box().width <= r.clientWidth + 1;
      if (!fits()) { fitZoom(el, fits); continue; }
      const kids = [...el.children];
      const wide = () => Math.max(0, ...kids.map((k) => k.getBoundingClientRect().width));
      let z = 1;
      while (z < 1.8) {
        const nz = Math.round((z + 0.05) * 100) / 100;
        el.style.zoom = nz;
        if (box().height > r.clientHeight * 0.8 || wide() > r.clientWidth + 1) { el.style.zoom = z === 1 ? '' : z; break; }
        z = nz;
      }
    }
  }

  async function buildComposed() {
    const L = AD.layout || { areas: ['main'] };
    const root = document.documentElement;
    root.style.setProperty('--base', BASE + 'px');
    mdInit();
    pagesRoot = document.createElement('div');
    pagesRoot.id = 'ad-pages';
    document.body.appendChild(pagesRoot);
    const regions = regionNames(L);
    const blocks = (AD.blocks || []).map((b, i) => ({ block: b, index: i, region: regions.includes(b.region) ? b.region : regions[Math.min(i, regions.length - 1)] }));
    let flow = blocks.find((x) => x.block.type === 'markdown') || blocks.find((x) => x.block.type === 'code');
    if (AD.paginate === 'none') flow = null;
    staticBlocks = blocks.filter((x) => x !== flow);

    const hasTitleArea = L.areas.some((r) => r.split(/\s+/).includes('title'));
    if (!flow) {
      makePage();
    } else if (flow.block.type === 'markdown') {
      const chunks = splitMd(flow.block.content, AD.paginate || 'auto');
      const staging = document.createElement('div');
      staging.className = 'ad-md ad-staging';
      const parts = chunks.map((c) => { const d = document.createElement('div'); d.innerHTML = md ? md.render(c) : escapeHtml(c); staging.appendChild(d); return d; });
      document.body.appendChild(staging);
      if (hasTitleArea && !titleText) {
        const h = parts[0] && parts[0].firstElementChild;
        if (isHeading(h) && /^H[12]$/.test(h.tagName)) { titleText = h.textContent; h.remove(); }
      }
      await runMermaid(staging);
      await waitImages(staging);
      S.flow = { index: flow.index, paginate: AD.paginate || 'auto' };
      S.pageChunk = [];
      const mark = (pi) => { while (S.pageChunk.length < S.pages.length) S.pageChunk.push(pi); };
      for (let pi = 0; pi < parts.length; pi++) {
        const part = parts[pi];
        const dl = directiveLayout(chunks[pi]);
        if (dl) { await buildDirectivePage(dl, chunks[pi]); mark(pi); continue; }
        const queue = [...part.children];
        let cur = makePage();
        let region = cur.regions[flow.region];
        let box = document.createElement('div');
        box.className = 'ad-md ad-flow';
        region.appendChild(box);
        let fits = () => box.offsetHeight <= region.clientHeight + 1;
        let sectionHead = null;
        const newPage = () => {
          cur = makePage();
          region = cur.regions[flow.region];
          box = document.createElement('div');
          box.className = 'ad-md ad-flow';
          region.appendChild(box);
          fits = () => box.offsetHeight <= region.clientHeight + 1;
          if (sectionHead && !isHeading(queue[0])) {
            const c = sectionHead.cloneNode(true);
            c.classList.add('ad-cont');
            box.appendChild(c);
          }
        };
        while (queue.length) {
          const el = queue.shift();
          if (isHeading(el) && /^H[12]$/.test(el.tagName) && !el.classList.contains('ad-cont')) sectionHead = el;
          box.appendChild(el);
          if (fits()) continue;
          const realCount = [...box.children].filter((c) => !c.classList.contains('ad-cont')).length;
          // 能拆的元素先拆
          const rest = splitTall(el, fits);
          if (rest) { queue.unshift(rest); newPage(); continue; }
          if (realCount <= 1) { fitZoom(el, fits); continue; }
          el.remove();
          queue.unshift(el);
          while (box.children.length > 1 && isHeading(box.lastElementChild) && !box.lastElementChild.classList.contains('ad-cont')) queue.unshift(box.lastElementChild), box.lastElementChild.remove();
          newPage();
        }
        mark(pi);
      }
      staging.remove();
    } else {
      // 代码页：先缩字号，缩到底还放不下再按行分页
      const b = flow.block;
      const lines = highlightLines(b.content, (b.lang || '').toLowerCase());
      let cur = makePage();
      let view = codeView(b, flow.index, lines, 0);
      cur.regions[flow.region].appendChild(view);
      let pre = view.querySelector('pre');
      const fitsPre = () => pre.scrollHeight <= pre.clientHeight + 1 && pre.scrollWidth <= pre.clientWidth + 1;
      let size = BASE * 1.05;
      const min = Math.max(12, BASE * 0.42);
      pre.style.fontSize = size + 'px';
      while (!fitsPre() && size > min) { size = Math.max(min, size * 0.92); pre.style.fontSize = size + 'px'; }
      if (pre.scrollHeight > pre.clientHeight + 1) {
        // 按行分页
        const code = pre.querySelector('code');
        code.innerHTML = '';
        let start = 0;
        let i = 0;
        while (i < lines.length) {
          code.insertAdjacentHTML('beforeend', lines[i]);
          if (pre.scrollHeight > pre.clientHeight + 1 && i > start) {
            code.lastElementChild.remove();
            start = i;
            cur = makePage();
            view = codeView(b, flow.index, [], start);
            cur.regions[flow.region].appendChild(view);
            pre = view.querySelector('pre');
            pre.style.fontSize = size + 'px';
            continue;
          }
          i++;
        }
      }
      // 每页都用同一字号
      document.querySelectorAll('.ad-code pre').forEach((p) => { if (!p.style.fontSize) p.style.fontSize = size + 'px'; });
    }
    // 静态 Markdown 块超出时缩放
    for (const page of S.pages) {
      for (const el of page.querySelectorAll('.ad-static:not([data-sized])')) {
        const region = el.parentElement;
        fitZoom(el, () => el.offsetHeight <= region.clientHeight + 1);
      }
      for (const pre of page.querySelectorAll('.ad-code:not([data-sized]) pre')) {
        if (pre.style.fontSize) continue;
        let size = BASE * 0.7;
        pre.style.fontSize = size + 'px';
        while (pre.scrollHeight > pre.clientHeight + 1 && size > 12) { size *= 0.92; pre.style.fontSize = size + 'px'; }
      }
    }
    await runMermaid(pagesRoot);
    S.count = S.pages.length;
  }

  // ---------------- 直接 HTML 页 ----------------
  function detectSections() {
    const topmost = (els) => els.filter((e) => !els.some((o) => o !== e && o.contains(e)));
    let list = topmost([...document.querySelectorAll('[data-slide]')]);
    if (list.length >= 2) { S.secRule = 'data-slide'; return list; }
    list = topmost([...document.querySelectorAll('.slide')]);
    if (list.length >= 2) { S.secRule = 'slide'; return list; }
    list = [...document.body.children].filter((e) => e.tagName === 'SECTION');
    if (list.length >= 2) { S.secRule = 'section'; return list; }
    const main = document.querySelector('body > main, body > .slides, body > .deck, body > #slides');
    if (main) { list = [...main.children].filter((e) => e.tagName === 'SECTION'); if (list.length >= 2) { S.secRule = 'main-section'; return list; } }
    return [];
  }

  // 在 HTML 源码里找到与页面上一致的那组 section（按源码顺序），返回每个的字符范围
  function sourceSections(src, rule) {
    const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
    const re = /<!--[\s\S]*?-->|<(script|style|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>|<(\/?)([a-zA-Z][\w-]*)\b([^>]*?)(\/?)>/g;
    const stack = [], out = [];
    let m;
    while ((m = re.exec(src))) {
      if (!m[3]) continue;
      const name = m[3].toLowerCase(), attrs = m[4] || '';
      if (m[2] === '/') {
        let k = stack.length - 1;
        while (k >= 0 && stack[k].name !== name) k--;
        if (k < 0) continue;
        const items = stack.splice(k);
        if (items[0].cand) out.push({ start: items[0].start, end: m.index + m[0].length });
        continue;
      }
      if (VOID.test(name) || m[5] === '/') continue;
      const parent = stack[stack.length - 1];
      const inCand = stack.some((x) => x.cand);
      let cand = false;
      if (!inCand) {
        if (rule === 'data-slide') cand = /\sdata-slide\b/i.test(attrs);
        else if (rule === 'slide') cand = /\sclass\s*=\s*("[^"]*\bslide\b[^"]*"|'[^']*\bslide\b[^']*'|slide\b)/i.test(attrs);
        else if (rule === 'section') cand = name === 'section' && (!parent || parent.name === 'body' || parent.name === 'html');
        else if (rule === 'main-section') cand = name === 'section' && parent && (parent.name === 'main' || /\b(slides|deck)\b/.test(parent.attrs) || /id\s*=\s*["']?slides/.test(parent.attrs));
      }
      stack.push({ name, attrs, start: m.index, cand });
    }
    return out;
  }

  async function removePages(pages) {
    pages = [...new Set(pages.map((p) => +p))].filter((p) => p >= 0 && p < S.count).sort((a, b) => a - b);
    if (!pages.length) throw new Error('没有要删除的屏');
    if (pages.length >= S.count) throw new Error('不能删掉全部屏，请直接删除这一页');
    if (AD.kind === 'composed') {
      if (!S.flow || !S.pageChunk) throw new Error('这一页没有可以按屏删除的内容');
      const b = AD.blocks[S.flow.index];
      const R = splitMdRanges(b.content, S.flow.paginate);
      if (R.chunks.length < 2) throw new Error('这些屏是内容放不下时自动续排出来的，不是独立的一页。请编辑源文件删减内容，或把分页方式改成按 --- 分隔');
      const ci = [...new Set(pages.map((p) => S.pageChunk[p]))];
      const removedPages = S.pageChunk.map((c, p) => (ci.includes(c) ? p : -1)).filter((p) => p >= 0);
      if (removedPages.length >= S.count) throw new Error('不能删掉全部屏，请直接删除这一页');
      const drop = new Set();
      for (const k of ci) {
        const c = R.chunks[k];
        for (let x = c.start; x < c.end; x++) drop.add(x);
        if (c.sep >= 0) drop.add(c.sep);
        else if (R.chunks[k + 1] && R.chunks[k + 1].sep >= 0) drop.add(R.chunks[k + 1].sep);
      }
      let content = R.lines.filter((_, x) => !drop.has(x)).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\s*\n/, '');
      return { blockIndex: S.flow.index, content, removedPages };
    }
    if (S.htmlMode !== 'sections') throw new Error('这一页的分屏是按屏幕高度切出来的，不是独立的页面，没法单独删除。请编辑源文件删减内容');
    const raw = await (await fetch(location.pathname, { cache: 'no-store' })).text();
    const secs = sourceSections(raw, S.secRule);
    if (secs.length !== S.secs.length) throw new Error(`在源码里只找到 ${secs.length} 个页面，与显示的 ${S.secs.length} 屏对不上，为避免删错已取消`);
    let content = raw;
    for (const p of [...pages].reverse()) {
      const r = secs[p];
      let end = r.end;
      while (end < content.length && /[ \t]/.test(content[end])) end++;
      if (content[end] === '\n') end++;
      content = content.slice(0, r.start) + content.slice(end);
    }
    return { blockIndex: 0, content, removedPages: pages };
  }

  function docHeight() { return Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0); }

  function computeStarts() {
    const vh = innerHeight;
    const total = docHeight();
    const cands = new Set();
    const all = document.body.getElementsByTagName('*');
    const y0 = scrollY;
    for (let i = 0; i < all.length && i < 8000; i++) {
      const el = all[i];
      if (el.closest('#ad-ui')) continue;
      const r = el.getBoundingClientRect();
      if (r.height <= 0) continue;
      // 不在「标题之后」断开，避免标题孤零零留在页底
      const prev = el.previousElementSibling;
      if (prev && /^H[1-6]$/.test(prev.tagName)) continue;
      cands.add(Math.round(r.top + y0));
    }
    const sorted = [...cands].sort((a, b) => a - b);
    const starts = [0];
    let s = 0;
    while (s + vh < total - 4 && starts.length < 200) {
      let next = 0;
      for (const c of sorted) if (c > s + vh * 0.45 && c <= s + vh) next = c;
      if (!next) next = s + vh;
      starts.push(next);
      s = next;
    }
    S.starts = starts;
    return starts;
  }

  let mask;
  function pageBg() {
    for (const el of [document.body, document.documentElement]) {
      const c = getComputedStyle(el).backgroundColor;
      if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) return c;
    }
    return '#fff';
  }

  async function setupHtml() {
    if (document.readyState !== 'complete') await new Promise((r) => addEventListener('load', r, { once: true }));
    try { await document.fonts.ready; } catch {}
    await sleep(120);
    const mode = AD.paginate || 'auto';
    const secs = mode === 'none' || mode === 'scroll' ? [] : detectSections();
    const st = document.createElement('style');
    st.id = 'ad-html-style';
    if ((mode === 'auto' || mode === 'sections') && secs.length >= 2) {
      S.htmlMode = 'sections';
      S.secs = secs;
      // 自带翻页的 HTML 幻灯片通常用一个 class 标记当前页（active / on / current …），其它页透明。翻页时同步这个 class。
      const ACTIVE = ['active', 'present', 'on', 'current', 'show', 'shown', 'visible', 'is-active', 'is-current', 'selected', 'in', 'past'];
      S.secActive = ACTIVE.filter((c) => c !== 'past' && secs.filter((x) => x.classList.contains(c)).length === 1);
      secs.forEach((s, i) => (s.dataset.adSec = i));
      st.textContent = '.ad-sec-hide{display:none!important} html,body{overflow:hidden!important}';
      S.count = secs.length;
    } else if ((mode === 'auto' || mode === 'scroll') && docHeight() > innerHeight + 8) {
      S.htmlMode = 'scroll';
      st.textContent = 'html,body{overflow:hidden!important;scroll-behavior:auto!important}';
      document.head.appendChild(st);
      computeStarts();
      S.count = S.starts.length;
      mask = document.createElement('div');
      mask.style.cssText = 'position:fixed;left:0;right:0;bottom:0;pointer-events:none;';
      ui().appendChild(mask);
    } else {
      S.htmlMode = mode === 'none' ? 'free' : 'single';
      if (S.htmlMode === 'single') st.textContent = 'html,body{overflow:hidden!important}';
      S.count = 1;
    }
    if (!st.parentNode) document.head.appendChild(st);
  }

  // ---------------- 翻页 ----------------
  function resolvePage(p) {
    if (p === 'last') return S.count - 1;
    const n = parseInt(p, 10);
    return Math.max(0, Math.min(S.count - 1, isNaN(n) ? 0 : n));
  }
  function showPage(p) {
    S.page = resolvePage(p);
    if (AD.kind === 'composed') {
      S.pages.forEach((el, i) => {
        el.classList.toggle('ad-hide', i !== S.page);
        if (i !== S.page) el.querySelectorAll('video').forEach((v) => v.pause());
      });
    } else if (S.htmlMode === 'sections') {
      S.secs.forEach((el, i) => {
        el.classList.toggle('ad-sec-hide', i !== S.page);
        for (const c of S.secActive || []) el.classList.toggle(c, i === S.page);
        if (i !== S.page) el.querySelectorAll('video').forEach((v) => v.pause());
      });
      scrollTo(0, 0);
      // 兜底：当前页仍是透明 / 隐藏的（页面自己的显示逻辑没被触发），强制显示
      const cur = S.secs[S.page];
      if (cur) {
        cur.style.removeProperty('opacity');
        cur.style.removeProperty('visibility');
        const cs = getComputedStyle(cur);
        if (cs.opacity === '0') cur.style.setProperty('opacity', '1', 'important');
        if (cs.visibility === 'hidden') cur.style.setProperty('visibility', 'visible', 'important');
        if (cs.pointerEvents === 'none') cur.style.setProperty('pointer-events', 'auto', 'important');
      }
    } else if (S.htmlMode === 'scroll') {
      const s = S.starts[S.page];
      const next = S.starts[S.page + 1];
      scrollTo(0, s);
      if (mask) {
        const visible = next ? next - s : innerHeight;
        mask.style.top = Math.min(innerHeight, visible) + 'px';
        mask.style.background = pageBg();
      }
    }
    clearPending();
    renderAnn();
    post('page', { page: S.page, count: S.count });
  }

  // ---------------- 批注 ----------------
  let uiRoot;
  function ui() {
    if (uiRoot) return uiRoot;
    uiRoot = document.createElement('div');
    uiRoot.id = 'ad-ui';
    const st = document.createElement('style');
    st.textContent = `
#ad-ui{position:fixed;inset:0;pointer-events:none;z-index:2147483646;--ui:1}
#ad-ui .ad-hl{position:fixed;border-radius:2px;mix-blend-mode:multiply}
html[data-theme=dark] #ad-ui .ad-hl{mix-blend-mode:screen}
#ad-ui .ad-hl.focus{outline:calc(2px*var(--ui)) solid rgba(255,140,0,.9);outline-offset:1px}
#ad-ui .ad-box{position:fixed;border:calc(3px*var(--ui)) solid;border-radius:calc(4px*var(--ui))}
#ad-ui .ad-box.focus{box-shadow:0 0 0 calc(4px*var(--ui)) rgba(255,140,0,.35)}
#ad-ui .ad-badge{position:fixed;min-width:calc(22px*var(--ui));height:calc(22px*var(--ui));padding:0 calc(5px*var(--ui));box-sizing:border-box;border-radius:calc(11px*var(--ui));color:#fff;font:600 calc(12px*var(--ui))/calc(22px*var(--ui)) -apple-system,sans-serif;text-align:center;transform:translate(-30%,-70%);box-shadow:0 1px 3px rgba(0,0,0,.3)}
#ad-ui .ad-pending{position:fixed;background:rgba(43,89,232,.18);border:calc(2px*var(--ui)) dashed #2b59e8;border-radius:3px}
#ad-rect-layer{position:fixed;inset:0;pointer-events:auto;cursor:crosshair;z-index:2147483647;background:rgba(43,89,232,.03)}
`;
    uiRoot.appendChild(st);
    document.documentElement.appendChild(uiRoot);
    return uiRoot;
  }
  const COLORS = {
    yellow: ['rgba(255,214,10,.42)', '#e0a800'], green: ['rgba(52,199,89,.32)', '#28a745'], blue: ['rgba(10,132,255,.25)', '#0a84ff'],
    pink: ['rgba(255,55,155,.25)', '#e8368f'], red: ['rgba(255,69,58,.28)', '#e5372c'],
  };

  function buildIndex() {
    const nodes = [];
    const offs = [];
    let text = '';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('#ad-ui,script,style,noscript,template,.ad-out,.ad-code-bar') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n;
    while ((n = walker.nextNode())) {
      const d = n.data;
      for (let i = 0; i < d.length; i++) {
        const ch = d[i];
        if (/\s/.test(ch)) continue;
        text += ch;
        nodes.push(n);
        offs.push(i);
      }
    }
    return { text, nodes, offs };
  }
  const strip = (s) => String(s || '').replace(/\s+/g, '');

  function makeAnchor(range) {
    const idx = buildIndex();
    let s = -1, e = -1;
    for (let i = 0; i < idx.nodes.length; i++) {
      let c;
      try { c = range.comparePoint(idx.nodes[i], idx.offs[i]); if (c === 0) c = range.comparePoint(idx.nodes[i], idx.offs[i] + 1); } catch { continue; }
      if (c === 0) { if (s < 0) s = i; e = i; } else if (c > 0 && s >= 0) break;
    }
    // comparePoint 对起点为 0、终点为 0；终点字符本身在 range 内时 offset < endOffset
    if (s < 0) return null;
    const q = idx.text.slice(s, e + 1);
    const block = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement).closest('p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,pre,div,section') || document.body;
    return {
      kind: 'text', page: S.page, text: range.toString().trim().slice(0, 1000), q, pre: idx.text.slice(Math.max(0, s - 32), s), suf: idx.text.slice(e + 1, e + 33),
      context: (block.innerText || '').trim().slice(0, 400),
    };
  }

  function findRange(anchor, idx) {
    const q = anchor.q || strip(anchor.text);
    if (!q) return null;
    let best = -1, bestScore = -1, from = 0;
    for (;;) {
      const at = idx.text.indexOf(q, from);
      if (at < 0) break;
      let score = 0;
      const pre = anchor.pre || '', suf = anchor.suf || '';
      for (let k = 1; k <= pre.length && idx.text[at - k] === pre[pre.length - k]; k++) score++;
      for (let k = 0; k < suf.length && idx.text[at + q.length + k] === suf[k]; k++) score++;
      if (score > bestScore) { bestScore = score; best = at; }
      from = at + 1;
    }
    if (best < 0) return null;
    const r = document.createRange();
    r.setStart(idx.nodes[best], idx.offs[best]);
    const end = best + q.length - 1;
    r.setEnd(idx.nodes[end], idx.offs[end] + 1);
    return r;
  }

  let drawn = [];
  function visibleLimit() {
    if (S.htmlMode === 'scroll' && mask) return parseFloat(mask.style.top) || innerHeight;
    return innerHeight;
  }
  function renderAnn() {
    if (MODE === 'thumb') return;
    const root = ui();
    root.querySelectorAll('.ad-hl,.ad-box,.ad-badge').forEach((e) => e.remove());
    drawn = [];
    const missing = [];
    if (!S.showAnn || !S.comments.length) { reportMissing(missing); return; }
    let idx = null;
    const limit = visibleLimit();
    for (const c of S.comments) {
      const a = c.anchor;
      if (!a || (a.kind !== 'text' && a.kind !== 'rect')) continue;
      let [fill, stroke] = COLORS[c.color] || COLORS.yellow;
      if (c.status === 'resolved') { fill = fill.replace(/[\d.]+\)$/, '0.12)'); stroke = stroke + '66'; }
      const focus = S.focus === c.id;
      let badgeAt = null;
      const rects = [];
      if (a.kind === 'rect') {
        if ((a.page || 0) !== S.page) continue;
        const r = { left: a.x * innerWidth, top: a.y * innerHeight, width: a.w * innerWidth, height: a.h * innerHeight };
        const d = document.createElement('div');
        d.className = 'ad-box' + (focus ? ' focus' : '');
        Object.assign(d.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderColor: stroke, background: fill.replace(/[\d.]+\)$/, '0.08)') });
        root.appendChild(d);
        rects.push(r);
        badgeAt = { x: r.left + r.width, y: r.top };
      } else {
        idx = idx || buildIndex();
        const range = findRange(a, idx);
        if (!range) { missing.push(c.id); continue; }
        for (const r of range.getClientRects()) {
          if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > limit || r.right < 0 || r.left > innerWidth) continue;
          const d = document.createElement('div');
          d.className = 'ad-hl' + (focus ? ' focus' : '');
          Object.assign(d.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', background: fill, boxShadow: `inset 0 calc(-2px * var(--ui)) 0 ${stroke}` });
          root.appendChild(d);
          rects.push(r);
          badgeAt = { x: r.right, y: r.top };
        }
      }
      if (!rects.length) continue;
      if (c.n && (c.body || (c.replies && c.replies.length))) {
        const b = document.createElement('div');
        b.className = 'ad-badge';
        b.textContent = c.n;
        b.style.left = badgeAt.x + 'px';
        b.style.top = badgeAt.y + 'px';
        b.style.background = stroke;
        if (c.status === 'resolved') b.style.opacity = '.45';
        root.appendChild(b);
      }
      drawn.push({ id: c.id, rects });
    }
    reportMissing(missing);
  }
  let lastMissing = '';
  function reportMissing(ids) {
    const key = ids.join(',');
    if (key === lastMissing) return;
    lastMissing = key;
    post('annStatus', { missing: ids });
  }

  let pendingEl = null;
  function clearPending() { if (pendingEl) { pendingEl.remove(); pendingEl = null; } }

  function setAnnotate(mode) {
    S.annotate = mode;
    const old = document.getElementById('ad-rect-layer');
    if (old) old.remove();
    if (mode !== 'rect') return;
    const layer = document.createElement('div');
    layer.id = 'ad-rect-layer';
    document.documentElement.appendChild(layer);
    let start = null;
    layer.addEventListener('mousedown', (e) => {
      clearPending();
      start = { x: e.clientX, y: e.clientY };
      pendingEl = document.createElement('div');
      pendingEl.className = 'ad-pending';
      ui().appendChild(pendingEl);
      post('deselect');
    });
    layer.addEventListener('mousemove', (e) => {
      if (!start || !pendingEl) return;
      Object.assign(pendingEl.style, { left: Math.min(start.x, e.clientX) + 'px', top: Math.min(start.y, e.clientY) + 'px', width: Math.abs(e.clientX - start.x) + 'px', height: Math.abs(e.clientY - start.y) + 'px' });
    });
    layer.addEventListener('mouseup', (e) => {
      if (!start) return;
      const l = Math.min(start.x, e.clientX), t = Math.min(start.y, e.clientY), w = Math.abs(e.clientX - start.x), h = Math.abs(e.clientY - start.y);
      start = null;
      if (w < 6 || h < 6) { clearPending(); hitTest(e.clientX, e.clientY); return; }
      const anchor = { kind: 'rect', page: S.page, x: l / innerWidth, y: t / innerHeight, w: w / innerWidth, h: h / innerHeight };
      const vid = [...document.querySelectorAll('video')].find((v) => v.offsetParent !== null);
      if (vid && !isNaN(vid.currentTime)) anchor.time = Math.round(vid.currentTime * 10) / 10;
      post('rect', { anchor, rect: { x: l, y: t, w, h } });
    });
  }

  function hitTest(x, y) {
    for (const d of drawn) for (const r of d.rects) {
      if (x >= r.left - 2 && x <= r.left + r.width + 2 && y >= r.top - 2 && y <= r.top + r.height + 2) { post('focusComment', { id: d.id }); return true; }
    }
    return false;
  }

  // ---------------- 运行代码 ----------------
  const runs = {};
  function outEls(index) { return [...document.querySelectorAll(`.ad-code[data-block="${index}"]`)]; }
  function runCode(block, index) {
    const lang = (block.lang || '').toLowerCase();
    const views = outEls(index);
    const running = Object.values(runs).find((r) => r.index === index);
    if (running) { post('runStop', { runId: running.id }); return; }
    for (const v of views) {
      v.querySelector('.ad-out').classList.add('show');
      v.querySelector('.ad-out-body').textContent = '';
      v.querySelector('.ad-status').textContent = '运行中…';
    }
    if (lang === 'html') {
      for (const v of views) {
        const f = document.createElement('iframe');
        f.srcdoc = block.content;
        v.querySelector('.ad-out-body').appendChild(f);
        v.querySelector('.ad-status').textContent = 'HTML 预览';
      }
      return;
    }
    const id = 'r' + Math.random().toString(36).slice(2);
    runs[id] = { id, index, t0: performance.now() };
    views.forEach((v) => { const b = v.querySelector('.ad-run'); if (b) { b.textContent = '■ 停止'; b.classList.add('running'); } });
    post('run', { runId: id, lang, code: block.content });
  }
  function onRunOutput(m) {
    const r = runs[m.runId];
    if (!r) return;
    for (const v of outEls(r.index)) {
      const body = v.querySelector('.ad-out-body');
      const span = document.createElement('span');
      if (m.stream === 'stderr') span.className = 'err';
      span.textContent = m.chunk;
      body.appendChild(span);
      body.scrollTop = body.scrollHeight;
    }
  }
  function onRunDone(m) {
    const r = runs[m.runId];
    if (!r) return;
    delete runs[m.runId];
    const secs = ((performance.now() - r.t0) / 1000).toFixed(1);
    for (const v of outEls(r.index)) {
      v.querySelector('.ad-status').textContent = m.error ? `出错：${m.error}` : `退出码 ${m.code}  ·  ${secs}s`;
      const b = v.querySelector('.ad-run');
      if (b) { b.textContent = '▶ 运行'; b.classList.remove('running'); }
      const body = v.querySelector('.ad-out-body');
      if (!body.textContent) body.textContent = '（无输出）';
    }
  }

  // ---------------- 事件 ----------------
  const isEditable = (t) => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  addEventListener('keydown', (e) => {
    if (isEditable(e.target)) return;
    if (e.key === ' ' && e.target && e.target.tagName === 'VIDEO') return;
    const nav = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', ' ', 'Home', 'End', 'Escape', 'Enter'];
    if ((e.key === 'Backspace' || e.key === 'Delete') && MODE === 'edit') { post('key', { key: e.key }); return; }
    if (nav.includes(e.key) || (!e.metaKey && !e.ctrlKey && !e.altKey && /^[a-zA-Z.]$/.test(e.key)) || e.metaKey) {
      if (nav.includes(e.key)) { e.preventDefault(); if (S.htmlMode === 'sections' || S.htmlMode === 'scroll') e.stopImmediatePropagation(); }
      post('key', { key: e.key, meta: e.metaKey, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey });
    }
  }, true);

  addEventListener('mousedown', (e) => {
    if (MODE !== 'edit') return;
    if (e.target && e.target.closest && e.target.closest('#ad-rect-layer')) return;
    clearPending();
    post('deselect');
  }, true);

  addEventListener('mouseup', (e) => {
    if (MODE !== 'edit' || S.annotate !== 'text') return;
    setTimeout(() => {
      const sel = getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) { hitTest(e.clientX, e.clientY); return; }
      const range = sel.getRangeAt(0);
      const anchor = makeAnchor(range);
      if (!anchor || !anchor.q) return;
      const r = range.getBoundingClientRect();
      post('select', { anchor, rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
    }, 0);
  }, true);

  addEventListener('click', (e) => {
    if (MODE === 'edit' || MODE === 'present') {
      // 点击高亮跳到对应评论
      const sel = getSelection();
      if (sel && !sel.isCollapsed) return;
    }
  }, true);

  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (!m || !m.__ad) return;
    switch (m.type) {
      case 'page': if (S.ready) showPage(m.page); else S.want = m.page; break;
      case 'comments': S.comments = m.comments || []; S.focus = m.focus || null; renderAnn(); break;
      case 'focus': S.focus = m.id; renderAnn(); break;
      case 'annotate': setAnnotate(m.mode); break;
      case 'showAnn': S.showAnn = !!m.show; renderAnn(); break;
      case 'scale': S.ui = 1 / (m.scale || 1); ui().style.setProperty('--ui', S.ui.toFixed(3)); break;
      case 'clearSelection': { const s = getSelection(); if (s) s.removeAllRanges(); clearPending(); break; }
      case 'runOutput': onRunOutput(m); break;
      case 'runDone': onRunDone(m); break;
      case 'removePages':
        removePages(m.pages).then((r) => post('removePagesResult', { reqId: m.reqId, ok: true, ...r }), (e) => post('removePagesResult', { reqId: m.reqId, ok: false, error: e.message }));
        break;
      case 'pauseMedia': document.querySelectorAll('video,audio').forEach((v) => v.pause()); break;
    }
  });

  let reRender = 0;
  addEventListener('resize', () => { clearTimeout(reRender); reRender = setTimeout(renderAnn, 60); });
  addEventListener('scroll', () => { clearTimeout(reRender); reRender = setTimeout(renderAnn, 30); }, true);

  // ---------------- 启动 ----------------
  async function boot() {
    try {
      if (AD.kind === 'composed') await buildComposed();
      else await setupHtml();
    } catch (err) {
      console.error(err);
      const d = document.createElement('pre');
      d.style.cssText = 'position:fixed;left:20px;top:20px;color:#c00;font:14px monospace;z-index:99999;white-space:pre-wrap';
      d.textContent = 'AgentSlide 渲染出错：' + (err && err.stack || err);
      document.documentElement.appendChild(d);
    }
    if (MODE === 'shot') {
      // 截图 / 导出：等视频首帧、图片加载完
      const vids = [...document.querySelectorAll('video')];
      await Promise.all(vids.map((v) => (v.readyState >= 2 ? 0 : new Promise((r) => { v.addEventListener('loadeddata', r, { once: true }); v.addEventListener('error', r, { once: true }); setTimeout(r, 4000); }))));
      await waitImages(document.body);
      await sleep(150);
    }
    S.ready = true;
    ui();
    if (MODE === 'edit') setAnnotate(S.annotate);
    showPage(S.want ?? Q.get('page') ?? AD.page ?? 0);
    window.__adCount = S.count;
    window.__adReady = true;
    post('ready', { count: S.count, page: S.page });
    // HTML 页的图片、动画可能迟到：稍后重算分页
    if (S.htmlMode === 'scroll') setTimeout(() => {
      const before = S.count;
      computeStarts();
      S.count = S.starts.length;
      if (S.count !== before) { showPage(Math.min(S.page, S.count - 1)); post('ready', { count: S.count, page: S.page }); }
    }, 1500);
    if (S.htmlMode !== null) setInterval(() => { if (S.comments.length && S.showAnn) renderAnn(); }, 1200);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
