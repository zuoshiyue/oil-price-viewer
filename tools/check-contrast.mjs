#!/usr/bin/env node
/**
 * 油价看板设计 token 对比度校验（House Style v1）。
 *
 * 三件事：
 * 1. 深色 / 浅色两套主题的文本、大文本、非文本配对都达到 WCAG 要求；
 * 2. **token 与 assets/styles.css 的实际取值一致** —— 两边悄悄漂移是这类校验最常见的失效方式；
 * 3. 图表与脚本依赖的变量名（--grade-* / --fg-muted / --outline-soft / --surface）在样式表里都存在。
 *
 * 玻璃面板是半透明的，对比度要按「叠在 --bg 上的实际合成色」算，不能直接拿 rgba 去比。
 *
 * 用法：node tools/check-contrast.mjs
 */

import { readFileSync } from 'node:fs';

/** 设计 token：必须与 assets/styles.css 里的取值保持一致。 */
export const TOKENS = {
  dark: {
    bg: '#07090f',
    glass: '#12141a', // --panel(白色 .045) 叠在 --bg 上的合成色，卡片的最亮处
    glassDeep: '#0e1016', // --panel-2(白色 .028) 叠在 --bg 上的合成色
    text: '#e9edf7',
    dim: '#9aa5bb',
    mute: '#6a748a',
    accent: '#7c8cff',
    accentInk: '#a9b5ff',
    primary: '#6fb0ff',
    onPrimary: '#06264d',
    primaryContainer: '#1c3357',
    onPrimaryContainer: '#cfe2fb',
    up: '#ff9086',
    upContainer: '#46201c',
    onUpContainer: '#ffd7d2',
    down: '#5fd3a4',
    downContainer: '#0f3a2a',
    onDownContainer: '#a9ebd1',
    flatContainer: '#262b31',
    onFlatContainer: '#a8b1bd',
    // 标号身份色（图表线 + 卡片色带 + 图例色样）
    gradeP92: '#2f7fae',
    gradeP95: '#a06a10',
    gradeP98: '#8153c8',
    gradeP0: '#0f7d88',
    gradeP89: '#b23f7d',
  },
  light: {
    bg: '#f4f6fb',
    glass: '#fdfdfe', // --panel(白色 .78) 叠在 --bg 上的合成色
    glassDeep: '#eef0f5', // --panel-2(墨色 .028) 叠在 --bg 上的合成色
    text: '#101828',
    dim: '#5a6478',
    mute: '#8892a4',
    accent: '#7c8cff',
    accentInk: '#4b56c9',
    primary: '#1c5fbe',
    onPrimary: '#ffffff',
    primaryContainer: '#dce9fb',
    onPrimaryContainer: '#0d3a7a',
    up: '#b3261e',
    upContainer: '#fbe9e7',
    onUpContainer: '#8c1d18',
    down: '#0c7350',
    downContainer: '#e2f3ec',
    onDownContainer: '#0a5a3e',
    flatContainer: '#eceff3',
    onFlatContainer: '#5a6472',
    gradeP92: '#2f7fae',
    gradeP95: '#a06a10',
    gradeP98: '#8153c8',
    gradeP0: '#0f7d88',
    gradeP89: '#b23f7d',
  },
};

/** 文本类配对：正文、说明文字、徽标文字都要 ≥ 4.5:1。 */
const TEXT_PAIRS = [
  ['正文 / 卡片', 'text', 'glass', 4.5],
  ['正文 / 页面底', 'text', 'bg', 4.5],
  ['次要文本 / 卡片', 'dim', 'glass', 4.5],
  ['次要文本 / 页面底', 'dim', 'bg', 4.5],
  ['强调文字 / 卡片', 'accentInk', 'glass', 4.5],
  ['强调文字 / 页面底', 'accentInk', 'bg', 4.5],
  ['选中分段文本', 'onPrimary', 'primary', 4.5],
  ['当前行 / 徽标文字', 'onPrimaryContainer', 'primaryContainer', 4.5],
  ['涨(up) 徽标文字', 'onUpContainer', 'upContainer', 4.5],
  ['跌(down) 徽标文字', 'onDownContainer', 'downContainer', 4.5],
  ['持平徽标文字', 'onFlatContainer', 'flatContainer', 4.5],
  ['涨色差额数字 / 卡片', 'up', 'glass', 4.5],
  ['跌色差额数字 / 卡片', 'down', 'glass', 4.5],
];

/** 大文本（价格大字、图表线）：≥ 3:1。 */
const LARGE_PAIRS = [
  ['价格强调色 92#', 'gradeP92', 'glass', 3],
  ['价格强调色 95#', 'gradeP95', 'glass', 3],
  ['价格强调色 98#', 'gradeP98', 'glass', 3],
  ['价格强调色 0#', 'gradeP0', 'glass', 3],
  ['价格强调色 89#', 'gradeP89', 'glass', 3],
];

/** 非文本（图表线、描边）：≥ 3:1。 */
const NON_TEXT_PAIRS = [
  ['图表线 92# / 卡片', 'gradeP92', 'glass', 3],
  ['图表线 95# / 卡片', 'gradeP95', 'glass', 3],
  ['图表线 98# / 卡片', 'gradeP98', 'glass', 3],
  ['图表线 0# / 卡片', 'gradeP0', 'glass', 3],
  ['图表线 89# / 卡片', 'gradeP89', 'glass', 3],
  ['涨色线条 / 卡片', 'up', 'glass', 3],
  ['跌色线条 / 卡片', 'down', 'glass', 3],
];

export const PAIRS = {
  text: TEXT_PAIRS,
  large: LARGE_PAIRS,
  nonText: NON_TEXT_PAIRS,
};

function pairsFor() {
  return [...TEXT_PAIRS, ...LARGE_PAIRS, ...NON_TEXT_PAIRS];
}

/* ---------- 颜色计算 ---------- */

function hexToRgb(hex) {
  return [0, 2, 4].map((i) => parseInt(hex.slice(i + 1, i + 3), 16));
}

/** 把半透明前景叠在实底上，得到实际显示色。 */
function composite(fg, alpha, bgHex) {
  const bg = hexToRgb(bgHex);
  return bg.map((c, i) => Math.round(fg[i] * alpha + c * (1 - alpha)));
}

function rgbToHex(rgb) {
  return '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('');
}

export function luminance(hex) {
  const rgb = hexToRgb(hex).map((c) => c / 255);
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function ratio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

export function contrastFailures() {
  let count = 0;
  for (const [, token] of Object.entries(TOKENS)) {
    for (const [, fgKey, bgKey, min] of pairsFor()) {
      const fg = token[fgKey];
      const bg = token[bgKey];
      if (ratio(fg, bg) < min) count += 1;
    }
  }
  return count;
}

/* ---------- 与样式表的一致性 ---------- */

/** CSS 变量名 → token 键（深浅两套都要对得上）。 */
const CSS_TOKEN_MAP = {
  '--bg': 'bg',
  '--text': 'text',
  '--dim': 'dim',
  '--mute': 'mute',
  '--accent': 'accent',
  '--accent-ink': 'accentInk',
  '--primary': 'primary',
  '--on-primary': 'onPrimary',
  '--primary-container': 'primaryContainer',
  '--on-primary-container': 'onPrimaryContainer',
  '--up': 'up',
  '--up-container': 'upContainer',
  '--on-up-container': 'onUpContainer',
  '--down': 'down',
  '--down-container': 'downContainer',
  '--on-down-container': 'onDownContainer',
  '--flat-container': 'flatContainer',
  '--on-flat-container': 'onFlatContainer',
  '--grade-p92': 'gradeP92',
  '--grade-p95': 'gradeP95',
  '--grade-p98': 'gradeP98',
  '--grade-p0': 'gradeP0',
  '--grade-p89': 'gradeP89',
};

/** 脚本按旧名取色，这些变量必须在样式表里存在。 */
const REQUIRED_VARS = ['--grade-p92', '--grade-p95', '--grade-p98', '--grade-p0', '--grade-p89', '--fg-muted', '--outline-soft', '--surface'];

function blockOf(css, selector) {
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([\\s\\S]*?)\\n\\}', 'm');
  const match = re.exec(css);
  return match ? match[1] : '';
}

function varValue(block, name) {
  const match = new RegExp(name.replace(/[-]/g, '\\-') + '\\s*:\\s*([^;]+);').exec(block);
  return match ? match[1].trim() : null;
}

function normalizeHex(value) {
  return value ? value.toLowerCase() : value;
}

/**
 * token 与样式表是否一致。
 * 返回不一致的说明数组（空数组 = 一致）。
 */
export function tokenDrift(css) {
  const drift = [];
  const rootBlock = blockOf(css, ':root');
  const lightBlock = blockOf(css, "html[data-theme='light']");

  if (!rootBlock) drift.push('样式表里没有 :root 主题块');
  if (!lightBlock) drift.push("样式表里没有 html[data-theme='light'] 主题块");

  for (const [cssName, tokenKey] of Object.entries(CSS_TOKEN_MAP)) {
    const darkValue = normalizeHex(varValue(rootBlock, cssName));
    // 与主题无关的变量（--accent / --grade-*）只在 :root 里定义，浅色主题沿用即可
    const lightValue = normalizeHex(varValue(lightBlock, cssName) ?? varValue(rootBlock, cssName));

    if (darkValue === null) {
      drift.push(`样式表里没有 ${cssName}`);
      continue;
    }
    if (lightValue === null) {
      drift.push(`浅色主题里没有 ${cssName}`);
      continue;
    }
    if (!/^#[0-9a-f]{6}$/.test(darkValue)) {
      drift.push(`${cssName} 深色取值无法解析：${darkValue}`);
      continue;
    }
    if (darkValue !== TOKENS.dark[tokenKey].toLowerCase()) {
      drift.push(`${cssName} 深色值 ${darkValue} ≠ token ${TOKENS.dark[tokenKey]}`);
    }
    if (lightValue !== TOKENS.light[tokenKey].toLowerCase()) {
      drift.push(`${cssName} 浅色值 ${lightValue} ≠ token ${TOKENS.light[tokenKey]}`);
    }
  }

  for (const name of REQUIRED_VARS) {
    if (varValue(rootBlock, name) === null) {
      drift.push(`样式表里缺少脚本依赖的变量 ${name}`);
    }
  }

  return drift;
}

function main() {
  const css = readFileSync(new URL('../assets/styles.css', import.meta.url), 'utf8');
  let failures = 0;

  for (const [mode, token] of Object.entries(TOKENS)) {
    console.log(`\n===== ${mode} =====`);
    for (const [label, fgKey, bgKey, min] of pairsFor()) {
      const value = ratio(token[fgKey], token[bgKey]);
      const ok = value >= min;
      if (!ok) failures += 1;
      console.log(
        `${ok ? '✔' : '✖'} ${label.padEnd(24)} ${token[fgKey]} on ${token[bgKey]}  ${value.toFixed(2)}:1 (需 ≥${min})`,
      );
    }
  }

  // 玻璃面板的合成色要跟 token 里写的一致
  for (const [mode, token] of Object.entries(TOKENS)) {
    const block = mode === 'light' ? blockOf(css, "html[data-theme='light']") : blockOf(css, ':root');
    const panel = varValue(block, '--panel');
    const panel2 = varValue(block, '--panel-2');
    if (!panel || !panel2) continue;
    const rgba = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/.exec(panel);
    if (rgba) {
      const hex = rgbToHex(composite([Number(rgba[1]), Number(rgba[2]), Number(rgba[3])], Number(rgba[4]), token.bg));
      if (hex !== token.glass) {
        failures += 1;
        console.log(`✖ ${mode} --panel 合成色 ${hex} ≠ token ${token.glass}`);
      }
    }
    const rgba2 = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/.exec(panel2);
    if (rgba2) {
      const hex = rgbToHex(composite([Number(rgba2[1]), Number(rgba2[2]), Number(rgba2[3])], Number(rgba2[4]), token.bg));
      if (hex !== token.glassDeep) {
        failures += 1;
        console.log(`✖ ${mode} --panel-2 合成色 ${hex} ≠ token ${token.glassDeep}`);
      }
    }
  }

  const drift = tokenDrift(css);
  console.log('\n===== token 与样式表一致性 =====');
  if (drift.length === 0) {
    console.log('✔ token 与 assets/styles.css 一致');
  } else {
    failures += drift.length;
    for (const item of drift) console.log(`✖ ${item}`);
  }

  console.log(`\n${failures === 0 ? '✅ 全部通过' : `❌ ${failures} 项不达标`}`);
  process.exit(failures === 0 ? 0 : 1);
}

const isDirectRun = process.argv[1] && process.argv[1].includes('check-contrast');
if (isDirectRun) main();
