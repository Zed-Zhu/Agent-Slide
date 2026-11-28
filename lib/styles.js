// 风格：明暗 × 色卡 × 字体。合成页（Markdown / 代码）由应用直接套用；HTML 页把具体色值写进给 Agent 的要求里。
const PALETTES = {
  classic: { name: '经典蓝', light: { bg: '#ffffff', fg: '#17191e', muted: '#687080', accent: '#2b59e8', accent2: '#7a4ce0', soft: '#f1f4fd', line: '#e2e5eb' }, dark: { bg: '#0e1015', fg: '#eceef2', muted: '#9098a8', accent: '#7aa2ff', accent2: '#a58bff', soft: '#171b26', line: '#262a33' } },
  violet: { name: '紫罗兰', light: { bg: '#fcfaff', fg: '#1e1a2b', muted: '#6e6880', accent: '#7a4ce0', accent2: '#e8368f', soft: '#f3eefd', line: '#e6e0f2' }, dark: { bg: '#110e1a', fg: '#eeeaf7', muted: '#9a93ad', accent: '#a58bff', accent2: '#ff6bb0', soft: '#1a1528', line: '#2a2340' } },
  forest: { name: '森林', light: { bg: '#fbfaf6', fg: '#1c2520', muted: '#66706a', accent: '#1f7a5a', accent2: '#c9a227', soft: '#eef4ef', line: '#dfe6df' }, dark: { bg: '#0f1612', fg: '#e9efea', muted: '#8fa096', accent: '#4cc38a', accent2: '#e3c15a', soft: '#16211b', line: '#25332b' } },
  coral: { name: '珊瑚', light: { bg: '#fffaf7', fg: '#2a1e1a', muted: '#7a6a64', accent: '#f25c3c', accent2: '#f5a524', soft: '#fff0ea', line: '#f1e1d9' }, dark: { bg: '#16100e', fg: '#f6ece8', muted: '#a8968f', accent: '#ff7a5c', accent2: '#ffc867', soft: '#22181a', line: '#3a2a26' } },
  teal: { name: '青碧', light: { bg: '#f7fcfc', fg: '#13262a', muted: '#5f7478', accent: '#0e9f9e', accent2: '#65a30d', soft: '#e8f6f5', line: '#d6e9e8' }, dark: { bg: '#0b1416', fg: '#e5f2f2', muted: '#8aa3a6', accent: '#2dd4bf', accent2: '#a3e635', soft: '#12201f', line: '#203234' } },
  burgundy: { name: '酒红', light: { bg: '#fbf7f4', fg: '#2b1a1c', muted: '#7a6466', accent: '#9f1d35', accent2: '#c08a4b', soft: '#f5ece8', line: '#eadcd6' }, dark: { bg: '#150d0f', fg: '#f2e8e6', muted: '#a6908f', accent: '#e0546c', accent2: '#e0b072', soft: '#21161a', line: '#36242a' } },
  graphite: { name: '石墨', light: { bg: '#ffffff', fg: '#111111', muted: '#6b6b6b', accent: '#111111', accent2: '#8a8a8a', soft: '#f2f2f2', line: '#e3e3e3' }, dark: { bg: '#0a0a0a', fg: '#f5f5f5', muted: '#9a9a9a', accent: '#ffffff', accent2: '#8a8a8a', soft: '#181818', line: '#2a2a2a' } },
  morandi: { name: '莫兰迪', light: { bg: '#f6f3ef', fg: '#3a3633', muted: '#8a827b', accent: '#6f839c', accent2: '#b7967f', soft: '#ece6df', line: '#e0d8cf' }, dark: { bg: '#1a1817', fg: '#eae4dd', muted: '#9c948c', accent: '#9aabc2', accent2: '#cdae97', soft: '#24211f', line: '#36322e' } },
};
const FONTS = {
  sans: { name: '苹方（无衬线）', css: '"PingFang SC", -apple-system, "Helvetica Neue", "Microsoft YaHei", sans-serif' },
  geometric: { name: '几何现代', css: '"Avenir Next", "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif' },
  serif: { name: '宋体（衬线）', css: '"Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", Georgia, serif' },
  rounded: { name: '圆体', css: '"Yuanti SC", "SF Pro Rounded", "PingFang SC", sans-serif' },
  kai: { name: '楷体', css: '"Kaiti SC", "STKaiti", "KaiTi", serif' },
};

// deck.style = { mode: 'light'|'dark', palette, font }；旧文稿只有 theme 时按 theme 推断
function resolveStyle(deck) {
  const st = deck.style || {};
  const mode = st.mode || (deck.theme === 'dark' ? 'dark' : 'light');
  const paletteId = PALETTES[st.palette] ? st.palette : (deck.theme === 'paper' ? 'morandi' : 'classic');
  const fontId = FONTS[st.font] ? st.font : (deck.theme === 'paper' ? 'serif' : 'sans');
  return { mode, paletteId, fontId, colors: PALETTES[paletteId][mode], font: FONTS[fontId].css, paletteName: PALETTES[paletteId].name, fontName: FONTS[fontId].name };
}
function styleCss(deck) {
  if (!deck.style) return '';
  const r = resolveStyle(deck);
  const c = r.colors;
  return `:root,[data-theme]{--bg:${c.bg};--fg:${c.fg};--muted:${c.muted};--accent:${c.accent};--accent2:${c.accent2};--soft:${c.soft};--line:${c.line};--code-bg:${c.soft};--font:${r.font};}`;
}
function describeStyle(deck) {
  const r = resolveStyle(deck);
  const c = r.colors;
  return { ...r, text: `${r.mode === 'dark' ? '深色' : '浅色'} · ${r.paletteName}色卡：背景 ${c.bg}，正文 ${c.fg}，次要文字 ${c.muted}，主强调色 ${c.accent}，辅助色 ${c.accent2}，浅色块 ${c.soft}，分割线 ${c.line}；字体「${r.fontName}」：font-family: ${r.font}` };
}
module.exports = { PALETTES, FONTS, resolveStyle, styleCss, describeStyle };
