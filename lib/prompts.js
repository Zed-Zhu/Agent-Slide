// 给 Agent 的任务说明：适配（整份重排成新版本）、按评论改写（产出新版本）。应用里可直接改写后再执行 / 复制。
const path = require('path');
const store = require('./store');
const { regionsOf } = require('./layouts');
const { PALETTES, FONTS, describeStyle } = require('./styles');

const MARK = '<!-- AGENTSLIDE:NEXT -->';

function sourceKind(deck) {
  const types = deck.slides.flatMap((s) => s.blocks.map((b) => b.type));
  return types.length && types.every((t) => t === 'markdown') ? 'markdown' : 'html';
}

function buildAdaptPrompt(deckRef, opts = {}) {
  const dir = store.resolveDeck(deckRef);
  const d = store.loadDeck(dir);
  const W = +opts.width || d.size.width, H = +opts.height || d.size.height;
  const format = opts.format && opts.format !== 'auto' ? opts.format : sourceKind(d);
  const keepSource = opts.style === 'source';
  const st = keepSource ? null : { mode: (opts.style && opts.style.mode) || 'light', palette: (opts.style && opts.style.palette) || 'classic', font: (opts.style && opts.style.font) || 'sans' };
  const styleInfo = st ? describeStyle({ style: st }) : null;
  const base = Math.round(Math.min(W, H) / 36);
  const padX = Math.round(W * 0.065), padY = Math.round(H * 0.08);
  const sources = [];
  for (const [i, s] of d.slides.entries()) for (const b of s.blocks) sources.push(`  - 第 ${i + 1} 页 · ${b.type}${b.lang ? '/' + b.lang : ''}：${store.blockPath(dir, b) || b.src}`);
  const assetDirs = [...new Set(d.slides.flatMap((s) => s.blocks.map((b) => store.blockPath(dir, b)).filter(Boolean).map((p) => path.dirname(p))))];
  const title = `${d.title.replace(/（适配）$/, '')}（适配）`;
  const layouts = store.allLayouts(d);
  const styleArg = st ? `, style={"mode":"${st.mode}","palette":"${st.palette}","font":"${st.font}"}` : '';
  const common = `## 源文稿
- 目录：${dir}
- 共 ${d.slides.length} 页，内容文件：
${sources.join('\n')}

## 目标
- 画布：${W}×${H} 像素（${W >= H ? '横版' : '竖版'}）。每一页都按这个尺寸排版，不能溢出、不能滚动。
- 风格：${keepSource ? '沿用源文件自己的视觉风格（先读源文件的 CSS，提取配色、字体、卡片和装饰元素，保持同一套视觉语言）。' : styleInfo.text + '。全篇统一用这套配色和字体，强调色只用于标题装饰、关键数字和重点词。'}
- 分页：按内容的章节 / 主题分页，一个章节一页；章节内容太多就拆成「章节名（1/2）」「（2/2）」。第一页是封面（标题 + 一句话副标题），最后视内容加一页总结。
- 内容：保留原文的事实、数据、结论和章节顺序，不编造。长段落提炼成要点，每页一个核心信息，单页文字不超过约 120 字（表格、代码除外）。
- 产出必须是**一个完整文件**，包含全部页面。不要一页一个文件，也不要新建多个页面。`;

  if (format === 'markdown') {
    return `请把 AgentSlide 里的文稿「${d.title}」适配成演示文稿。产出仍然是 **Markdown**，只是排版要适配幻灯片。全部通过 agentslide MCP 工具完成（不要直接写文件、不要运行命令）。

${common}

## Markdown 写法
- 页与页之间用单独一行 \`---\` 分隔（前后空行）。
- 每页开头可以写一行布局指令 \`<!-- layout: 布局id -->\`；多栏布局里用 \`<!-- region: 区域名 -->\` 切到下一个区域。带 title 区的布局，页面第一行的 \`# 标题\` / \`## 标题\` 会放进标题区。可用布局：
${layouts.map((l) => `  - ${l.id}（${l.name}）：区域 ${regionsOf(l).join(' / ')}${l.areas.some((r) => r.includes('title')) ? ' + 标题区' : ''}`).join('\n')}
- 封面用 \`<!-- layout: cover -->\`。要点列表、对比、表格、引用、代码块、mermaid 都可以用；不要写 HTML 样式，配色和字体由应用按风格统一渲染。
- 基准字号约 ${base}px，一页放不下会被自动缩小，所以宁可多分一页。

## 步骤
1. 调 get_canvas(deck="${dir}") 看画布规范；用 read_slide 读源内容，先列出章节结构。
2. create_deck(title="${title}", width=${W}, height=${H}${styleArg}, asset_roots=${JSON.stringify(assetDirs)}, adapted_from="${dir}", open=false)，记下返回的目录。
3. 用 add_slide(type="markdown", paginate="separator", layout="full", content=…) 写入**封面和前 2～3 页**，内容末尾单独一行保留 \`${MARK}\`。
4. 之后每次用 patch_slide(slide=1, edits=[{old:"${MARK}", new:"<新的 2～3 页>\\n\\n${MARK}"}]) 往后追加，直到写完全部页面；最后再用 patch_slide 删掉这个标记。
5. 每追加一批，用 screenshot_slide(slide=1, page=第几页) 抽查；有溢出或排版问题就用 patch_slide 修正。
6. 全部完成后 open_in_app 打开新文稿。最后用两三句话说明：分成了多少页、按什么分的、有哪些取舍。

源文稿不要修改。`;
  }

  return `请把 AgentSlide 里的文稿「${d.title}」适配成一份演示文稿。全部通过 agentslide MCP 工具完成（不要直接写文件、不要运行命令）。

${common}
- 字号与边距：正文不小于 ${base}px，页标题约 ${Math.round(base * 1.7)}px，封面标题约 ${Math.round(base * 3)}px；安全边距左右 ${padX}px、上下 ${padY}px。
- 版式：按内容选结构，比如要点列表、左右对比、数据表、流程 / 时间线、关键数字、大字金句、图文并排；同类页面版式一致。
- 图片：源文件里的图片用绝对路径引用（如 <img src="/Users/.../a.png">），应用会自动加载；源文件里的 SVG / 图表可以内联保留或重画。

## HTML 写法（一个文件，多页）
- 一个完整的 HTML 文档，所有页面写成并列的 \`<section class="slide">\`，每个 section 就是一页。
- CSS：\`html,body{margin:0;background:…} .slide{position:relative;width:${W}px;height:${H}px;overflow:hidden;box-sizing:border-box}\`。应用会逐个 section 翻页，不要自己写翻页脚本，也不要用 opacity / display 隐藏页面。
- 样式写在 <head> 的一个 <style> 里，各页共用 class，保持统一。

## 步骤
1. 调 get_canvas(deck="${dir}") 看画布规范；用 read_slide 逐页读取源内容，先列出章节结构。
2. create_deck(title="${title}", width=${W}, height=${H}${styleArg}, asset_roots=${JSON.stringify(assetDirs)}, adapted_from="${dir}", open=false)，记下返回的目录。
3. 用 add_slide(type="html", layout="bleed", paginate="sections", content=…) 写入**完整的 <head> 样式 + 封面 + 前 2～3 页**，在 </body> 前单独一行保留 \`${MARK}\`。
4. 之后每次用 patch_slide(slide=1, edits=[{old:"${MARK}", new:"<新的 2～3 个 section>\\n${MARK}"}]) 往后追加，直到写完全部页面；最后再用 patch_slide 删掉这个标记。需要新的样式时，同样用 patch_slide 改 <style>。
5. 每追加一批，用 screenshot_slide(slide=1, page=第几页) 抽查；有溢出、重叠、字太小或对比度不足就用 patch_slide 修正。
6. 全部完成后 open_in_app 打开新文稿。最后用两三句话说明：分成了多少页、按什么分的、有哪些取舍。

源文稿不要修改。`;
}

function buildRevisePrompt(deckRef, { scope = 'all', slideId, nextVersion } = {}) {
  const dir = store.resolveDeck(deckRef);
  const d = store.loadDeck(dir);
  const all = store.loadComments(dir).map((c, i) => ({ ...c, n: i + 1 }));
  let list = all.filter((c) => c.status !== 'resolved');
  if (scope === 'slide' && slideId) list = list.filter((c) => c.slideId === slideId);
  const v = nextVersion || Math.max(store.currentVersion(d), ...d.versions.map((x) => x.v), 1) + 1;
  const lines = list.map((c) => {
    const i = d.slides.findIndex((s) => s.id === c.slideId);
    const a = c.anchor || {};
    const where = i < 0 ? '（页面已删除）' : `第 ${i + 1} 页${a.page ? ` · 第 ${a.page + 1} 屏` : ''}`;
    const target = a.kind === 'text' ? `划线原文：「${a.text}」${a.context && a.context !== a.text ? `（所在段落：${a.context.slice(0, 120)}）` : ''}`
      : a.kind === 'rect' ? `框选区域：左 ${(a.x * 100).toFixed(0)}% 上 ${(a.y * 100).toFixed(0)}% 宽 ${(a.w * 100).toFixed(0)}% 高 ${(a.h * 100).toFixed(0)}%${a.time !== undefined ? `，视频 ${a.time}s` : ''}` : '整页评论';
    const replies = (c.replies || []).map((r) => `\n    - ${r.author === 'agent' ? 'Agent' : '用户'}回复：${r.body}`).join('');
    return `- [${c.id}] ${where}｜${target}\n    评论：${c.body || '（只划线，没有文字：理解为这里需要改进，按上下文判断）'}${replies}`;
  });
  return `请根据用户在 AgentSlide 里的评论，修改文稿「${d.title}」，产出新版本 v${v}。全部通过 agentslide MCP 工具完成（不要直接写文件、不要运行命令）。

## 文稿
- 目录：${dir}
- 应用已经把内容复制成新版本 v${v}，get_deck / read_slide 返回的就是 v${v} 的文件，直接在上面改。旧版本保留，用户可以随时切回去。

## 待处理的评论（${list.length} 条）
${lines.join('\n') || '（没有未解决的评论）'}

## 规则
1. 逐条处理：用 read_slide 读到原文，定位到划线原文 / 对应页（第 N 屏就是第 N 个 section 或第 N 段 \`---\`）。
2. 小改动用 patch_slide(edits=[{old, new}]) 精确替换，old 要足够长、能唯一定位；大改用 update_slide 覆盖全文。只改评论涉及的地方，保持原有风格和排版。
3. 每条处理完调用 reply_comment(comment_id, body=一句话说明改了什么, resolve=true)。如果评论是提问、意见不明确或做不到，就用 reply_comment 说明原因，不要 resolve。
4. 改完用 screenshot_slide 看改动所在的屏，确认没有溢出、错位。
5. 最后用两三句话总结这一版改了什么。`;
}

module.exports = { buildAdaptPrompt, buildRevisePrompt, sourceKind, MARK, PALETTES, FONTS };
