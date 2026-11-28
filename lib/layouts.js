// 内置布局：CSS Grid 区域定义。title 区域显示页标题，其余区域放内容块。
const BUILTIN_LAYOUTS = [
  { id: 'full', name: '全幅', areas: ['main'], columns: '1fr', rows: '1fr' },
  { id: 'title-main', name: '标题 + 正文', areas: ['title', 'main'], columns: '1fr', rows: 'auto 1fr' },
  { id: 'cover', name: '封面居中', areas: ['main'], columns: '1fr', rows: '1fr', align: 'center' },
  { id: 'two-col', name: '左右两栏', areas: ['left right'], columns: '1fr 1fr', rows: '1fr' },
  { id: 'title-two-col', name: '标题 + 两栏', areas: ['title title', 'left right'], columns: '1fr 1fr', rows: 'auto 1fr' },
  { id: 'main-aside', name: '主次两栏', areas: ['main aside'], columns: '3fr 2fr', rows: '1fr' },
  { id: 'three-col', name: '三栏', areas: ['a b c'], columns: '1fr 1fr 1fr', rows: '1fr' },
  { id: 'grid-2x2', name: '四宫格', areas: ['a b', 'c d'], columns: '1fr 1fr', rows: '1fr 1fr' },
  { id: 'bleed', name: '满版（无边距）', areas: ['main'], columns: '1fr', rows: '1fr', padding: 0, gap: 0 },
];

function regionsOf(layout) {
  const out = [];
  for (const row of layout.areas || []) {
    for (const name of row.trim().split(/\s+/)) {
      if (name && name !== '.' && name !== 'title' && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

function hasTitle(layout) {
  return (layout.areas || []).some((r) => r.split(/\s+/).includes('title'));
}

function validateLayout(def) {
  const errs = [];
  if (!def.id || !/^[a-zA-Z0-9_-]+$/.test(def.id)) errs.push('id 只能包含字母数字 _ -');
  if (!Array.isArray(def.areas) || !def.areas.length) errs.push('areas 必须是非空字符串数组');
  else {
    const widths = def.areas.map((r) => r.trim().split(/\s+/).length);
    if (new Set(widths).size !== 1) errs.push('areas 每行的区域数量必须一致');
    if (!regionsOf(def).length) errs.push('至少需要一个内容区域（title 之外）');
  }
  return errs;
}

module.exports = { BUILTIN_LAYOUTS, regionsOf, hasTitle, validateLayout };
