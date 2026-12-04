#!/usr/bin/env node
/**
 * 油价看板设计 token 对比度校验（v2 视觉系统）。
 *
 * 两件事：
 * 1. 浅色 / 深色两套主题的文本、大文本、非文本配对都达到 WCAG 要求；
 * 2. **token 与 assets/styles.css 的实际取值一致** —— 两边悄悄漂移是这类校验最常见的失效方式。
 *
 * 用法：node tools/check-contrast.mjs
 */

import { readFileSync } from 'node:fs';

/** 设计 token：必须与 assets/styles.css 里的取值保持一致。 */
export const TOKENS = {
  light: {
    bg: '#f5f7fa',
    surface: '#ffffff',
    glass: '#ffffff', // 卡片等效实色（v2 起卡片是纯白实底，不再是半透明玻璃）
    surfaceSunken: '#eef1f5',
    fg: '#17202b',
    fgMuted: '#5a6472',
    outline: '#7e8a99', // 可交互描边（hover / focus 可见的那一档）
    outlineSoft: '#e2e7ee',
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
    // 标号身份色（图表线 + 卡片色带 + 图例色样）
    gradeP92: '#2f7fae',
    gradeP95: '#a06a10',
    gradeP98: '#8153c8',
    gradeP0: '#0f7d88',
    gradeP89: '#b23f7d',
  },
  dark: {
    bg: '#121518',
    surface: '#1a1e23',
    glass: '#1a1e23',
    surfaceSunken: '#16191d',
    fg: '#eef1f5',
    fgMuted: '#a8b1bd',
    outline: '#8a94a3',
    outlineSoft: '#2a3038',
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
    // 标号色两套主题共用同一组：选值落在"浅底 ≥3:1 且深底 ≥3:1"的共同区间内
    gradeP92: '#2f7fae',
    gradeP95: '#a06a10',
    gradeP98: '#8153c8',
    gradeP0: '#0f7d88',
    gradeP89: '#b23f7d',
  },
};

/** CSS 变量名 → token 键（用于校验 token 与样式表没漂移）。 */
const CSS_TOKEN_MAP = {
  '--bg': 'bg',
  '--fg': 'fg',
  '--fg-muted': 'fgMuted',
  '--primary': 'primary',
  '--up': 'up',
  '--down': 'down',
  '--grade-p92': 'gradeP92',
  '--grade-p95': 'gradeP95',
  '--grade-p98': 'gradeP98',
  '--grade-p0': 'gradeP0',
  '--grade-p89': 'gradeP89',
};

/** 相对亮度 */
function luminance(hex) {
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i + 1, i + 3), 16) / 255);
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function ratio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** [说明, 前景键, 背景键, 最低要求] */
const TEXT_PAIRS = [
  ['正文 / glass', 'fg', 'glass', 4.5],
  ['正文 / bg', 'fg', 'bg', 4.5],
  ['次要文本 / glass', 'fgMuted', 'glass', 4.5],
  ['次要文本 / bg', 'fgMuted', 'bg', 4.5],
  ['主色文本 / glass', 'primary', 'glass', 4.5],
  ['选中分段文本 / onPrimary', 'onPrimary', 'primary', 4.5],
  ['选中 chip 文本', 'onPrimaryContainer', 'primaryContainer', 4.5],
  ['涨(up) / glass', 'up', 'glass', 4.5],
  ['涨(up) / upContainer', 'onUpContainer', 'upContainer', 4.5],
  ['跌(down) / glass', 'down', 'glass', 4.5],
  ['跌(down) / downContainer', 'onDownContainer', 'downContainer', 4.5],
  ['持平 / flatContainer', 'onFlatContainer', 'flatContainer', 4.5],
];

/** 价格大字是大文本：按大文本（≥3:1）校验 */
const LARGE_PAIRS = [
  ['价格强调色 92#', 'gradeP92', 'surface', 3],
  ['价格强调色 95#', 'gradeP95', 'surface', 3],
  ['价格强调色 98#', 'gradeP98', 'surface', 3],
  ['价格强调色 0#', 'gradeP0', 'surface', 3],
  ['价格强调色 89#', 'gradeP89', 'surface', 3],
];

const NON_TEXT_PAIRS = [
  ['描边 outline / glass', 'outline', 'glass', 3],
  ['图表线 92# / glass', 'gradeP92', 'glass', 3],
  ['图表线 95# / glass', 'gradeP95', 'glass', 3],
  ['图表线 98# / glass', 'gradeP98', 'glass', 3],
  ['图表线 0# / glass', 'gradeP0', 'glass', 3],
  ['图表线 89# / glass', 'gradeP89', 'glass', 3],
  ['涨色线条 / glass', 'up', 'glass', 3],
  ['跌色线条 / glass', 'down', 'glass', 3],
];

/** 全部配对（导出给测试用）。 */
export const PAIRS = {
  text: TEXT_PAIRS,
  large: LARGE_PAIRS,
  nonText: NON_TEXT_PAIRS,
};

function pairsFor() {
  return [...TEXT_PAIRS, ...LARGE_PAIRS, ...NON_TEXT_PAIRS];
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

/**
 * token 与样式表是否一致。
 * 返回不一致的说明数组（空数组 = 一致）。
 */
export function tokenDrift(css) {
  const drift = [];
  for (const [cssName, tokenKey] of Object.entries(CSS_TOKEN_MAP)) {
    const match = new RegExp(`${cssName}:\\s*([^;]+);`).exec(css);
    if (!match) {
      drift.push(`样式表里没有 ${cssName}`);
      continue;
    }
    const raw = match[1].trim();
    const pair = /light-dark\(\s*(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\s*\)/.exec(raw);
    if (pair) {
      const light = pair[1].toLowerCase();
      const dark = pair[2].toLowerCase();
      if (light !== TOKENS.light[tokenKey].toLowerCase()) {
        drift.push(`${cssName} 浅色值 ${light} ≠ token ${TOKENS.light[tokenKey]}`);
      }
      if (dark !== TOKENS.dark[tokenKey].toLowerCase()) {
        drift.push(`${cssName} 深色值 ${dark} ≠ token ${TOKENS.dark[tokenKey]}`);
      }
      continue;
    }
    const single = /^#[0-9a-fA-F]{6}$/.exec(raw);
    if (single) {
      const value = single[0].toLowerCase();
      if (value !== TOKENS.light[tokenKey].toLowerCase()) {
        drift.push(`${cssName} ${value} ≠ token ${TOKENS.light[tokenKey]}`);
      }
      if (value !== TOKENS.dark[tokenKey].toLowerCase()) {
        drift.push(`${cssName} 深浅不一致：${value} / ${TOKENS.dark[tokenKey]}`);
      }
      continue;
    }
    drift.push(`${cssName} 的写法无法解析：${raw}`);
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
        `${ok ? '✔' : '✖'} ${label.padEnd(26)} ${token[fgKey]} on ${token[bgKey]}  ${value.toFixed(2)}:1 (需 ≥${min})`,
      );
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
