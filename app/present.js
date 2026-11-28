/* 演示窗口：全屏播放，预加载前后各一页，切页无白屏 */
const A = window.agentslide;
const { SlideFrame, sigOf, sizeOf } = window.FrameHost;
const Q = new URLSearchParams(location.search);
const P = { info: null, b: null, dir: Q.get('dir'), i: +Q.get('slide') || 0, page: +Q.get('page') || 0, counts: {}, frames: new Map(), black: false, showAnn: false, runs: new Map() };
const stage = document.getElementById('stage');
const slides = () => P.b.deck.slides;

function fit(f) {
  const W = innerWidth, H = innerHeight;
  const sc = Math.min(W / f.size.width, H / f.size.height);
  f.setScale(sc);
  f.el.style.left = (W - f.size.width * sc) / 2 + 'px';
  f.el.style.top = (H - f.size.height * sc) / 2 + 'px';
}

function frameFor(i, page) {
  const s = slides()[i];
  if (!s) return null;
  const sig = sigOf(P.b, s);
  let f = P.frames.get(s.id);
  if (f && f.sig !== sig) { f.destroy(); P.frames.delete(s.id); f = null; }
  if (!f) {
    f = new SlideFrame({
      port: P.info.port, dir: P.dir, slide: s, size: sizeOf(P.b, s), mode: 'present', page, sig,
      onMessage: (m, fr) => onFrameMessage(m, fr, s.id),
    });
    f.el.classList.add('off');
    stage.append(f.el);
    P.frames.set(s.id, f);
    fit(f);
    f.post('showAnn', { show: P.showAnn });
  }
  return f;
}

function onFrameMessage(m, fr, slideId) {
  if (m.type === 'ready' || m.type === 'page') {
    P.counts[slideId] = m.count;
    const cur = slides()[P.i];
    if (cur && cur.id === slideId && fr === P.frames.get(slideId)) {
      if (m.type === 'ready' && P.wantLast) { P.wantLast = false; P.page = m.count - 1; fr.post('page', { page: P.page }); }
      else if (m.type === 'page') P.page = m.page;
      report();
    }
  }
  if (m.type === 'key') key(m.key);
  if (m.type === 'run') { P.runs.set(m.runId, fr); A.runCode({ runId: m.runId, lang: m.lang, code: m.code, dir: P.dir }); }
  if (m.type === 'runStop') A.stopCode(m.runId);
}

function show(i, page) {
  const list = slides();
  if (!list.length) return;
  P.i = Math.max(0, Math.min(list.length - 1, i));
  const s = list[P.i];
  P.wantLast = page === 'last' && !P.counts[s.id];
  P.page = page === 'last' ? (P.counts[s.id] ? P.counts[s.id] - 1 : 0) : page;
  const f = frameFor(P.i, P.page);
  f.post('page', { page: P.wantLast ? 'last' : P.page });
  for (const [id, fr] of P.frames) {
    const on = fr === f;
    fr.el.classList.toggle('off', !on);
    if (!on) fr.post('pauseMedia');
  }
  // 预加载前后页，回收其它
  const keep = new Set([s.id]);
  if (list[P.i + 1]) { keep.add(list[P.i + 1].id); frameFor(P.i + 1, 0); }
  if (list[P.i - 1]) { keep.add(list[P.i - 1].id); frameFor(P.i - 1, 'last'); }
  for (const [id, fr] of P.frames) if (!keep.has(id)) { fr.destroy(); P.frames.delete(id); }
  report();
  hud();
}

function report() {
  const s = slides()[P.i];
  A.presentPos({ i: P.i, page: P.page, count: (s && P.counts[s.id]) || 1, black: P.black });
}

function next() {
  const s = slides()[P.i];
  const count = P.counts[s.id] || 1;
  if (P.page < count - 1) show(P.i, P.page + 1);
  else if (P.i < slides().length - 1) show(P.i + 1, 0);
}
function prev() {
  if (P.page > 0) show(P.i, P.page - 1);
  else if (P.i > 0) show(P.i - 1, 'last');
}
function toggleBlack() { P.black = !P.black; document.getElementById('black').hidden = !P.black; report(); }

function cmd(c) {
  switch (c) {
    case 'next': if (P.black) toggleBlack(); else next(); break;
    case 'prev': if (P.black) toggleBlack(); else prev(); break;
    case 'first': show(0, 0); break;
    case 'last': show(slides().length - 1, 'last'); break;
    case 'black': toggleBlack(); break;
    case 'ann': P.showAnn = !P.showAnn; for (const f of P.frames.values()) f.post('showAnn', { show: P.showAnn }); break;
    case 'end': A.endPresent(); break;
  }
}
function key(k) {
  const map = { ArrowRight: 'next', ArrowDown: 'next', PageDown: 'next', ' ': 'next', Enter: 'next', ArrowLeft: 'prev', ArrowUp: 'prev', PageUp: 'prev', Home: 'first', End: 'last', b: 'black', B: 'black', '.': 'black', a: 'ann', Escape: 'end', q: 'end' };
  if (map[k]) cmd(map[k]);
}

let hudT;
function hud() {
  const el = document.getElementById('hud');
  const s = slides()[P.i];
  const c = (s && P.counts[s.id]) || 1;
  el.textContent = `${P.i + 1} / ${slides().length}` + (c > 1 ? `  ·  ${P.page + 1}/${c}` : '');
  el.classList.add('show');
  clearTimeout(hudT);
  hudT = setTimeout(() => el.classList.remove('show'), 1200);
}

let idleT;
document.addEventListener('mousemove', () => { document.body.classList.remove('idle'); clearTimeout(idleT); idleT = setTimeout(() => document.body.classList.add('idle'), 2000); });
document.addEventListener('keydown', (e) => { key(e.key); if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) e.preventDefault(); });
addEventListener('resize', () => { for (const f of P.frames.values()) fit(f); });

(async () => {
  P.info = await A.info();
  P.b = await A.loadDeck(P.dir);
  A.onPresentCmd(cmd);
  A.onDeckChanged(async ({ dir }) => {
    if (dir !== P.dir) return;
    const curId = slides()[P.i] && slides()[P.i].id;
    P.b = await A.loadDeck(P.dir);
    const i = slides().findIndex((s) => s.id === curId);
    show(i >= 0 ? i : Math.min(P.i, slides().length - 1), P.page);
  });
  A.onCodeOutput((m) => { const f = P.runs.get(m.runId); if (f) f.post('runOutput', m); });
  A.onCodeDone((m) => { const f = P.runs.get(m.runId); if (f) f.post('runDone', m); P.runs.delete(m.runId); });
  show(P.i, P.page);
  document.body.classList.add('idle');
})();
