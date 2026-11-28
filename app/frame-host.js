// 幻灯片 iframe 宿主：创建 / 缩放 / 收发消息。应用主窗口和演示窗口共用。
window.FrameHost = (() => {
  const registry = new Set();
  const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-presentation';

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }
  function sigOf(bundle, slide) {
    const d = bundle.deck;
    const layout = bundle.layouts.find((l) => l.id === slide.layout);
    return hash(JSON.stringify([slide, bundle.mtimes[slide.id], d.size, d.theme, d.fontScale, layout]));
  }
  function sizeOf(bundle, slide) { return (slide && slide.viewport && slide.viewport.width) ? slide.viewport : bundle.deck.size; }
  function frameUrl(port, dir, slideId, params) {
    return `http://127.0.0.1:${port}/frame?` + new URLSearchParams({ deck: dir, slide: slideId, ...params });
  }

  class SlideFrame {
    constructor({ port, dir, slide, size, mode, page, sig, onMessage, lazy }) {
      this.slideId = slide.id;
      this.sig = sig;
      this.size = size;
      this.mode = mode;
      this.onMessage = onMessage;
      this.ready = false;
      this.count = null;
      this.page = page || 0;
      this.queue = new Map();
      const el = document.createElement('iframe');
      el.className = 'slide-frame';
      el.setAttribute('sandbox', SANDBOX);
      el.setAttribute('allow', 'autoplay; fullscreen; clipboard-write; encrypted-media; picture-in-picture');
      el.style.width = size.width + 'px';
      el.style.height = size.height + 'px';
      if (lazy) el.loading = 'lazy';
      el.src = frameUrl(port, dir, slide.id, { mode, page: String(page ?? 0), v: sig });
      this.el = el;
      registry.add(this);
    }
    setScale(s) {
      this.scale = s;
      this.el.style.transform = `scale(${s})`;
      this.post('scale', { scale: s });
    }
    post(type, data = {}) {
      if (!this.ready) { this.queue.set(type + (data.runId || ''), [type, data]); return; }
      try { this.el.contentWindow.postMessage({ __ad: true, type, ...data }, '*'); } catch {}
    }
    destroy() { registry.delete(this); this.el.remove(); }
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || !m.__ad) return;
    for (const f of registry) {
      if (f.el.contentWindow !== e.source) continue;
      if (m.type === 'ready') {
        f.ready = true;
        f.count = m.count;
        f.page = m.page;
        const q = [...f.queue.values()];
        f.queue.clear();
        for (const [t, d] of q) f.post(t, d);
        if (f.scale) f.post('scale', { scale: f.scale });
      }
      if (m.type === 'page') { f.count = m.count; f.page = m.page; }
      if (f.onMessage) f.onMessage(m, f);
      return;
    }
  });

  return { SlideFrame, frameUrl, sigOf, sizeOf, hash };
})();
