/**
 * 视图状态：URL 同步 + 各省对比表的行构造与排序。纯函数，不碰 DOM。
 *
 * 三条约束：
 * 1. **URL 里出现的未知值一律丢弃**（防止手改 hash 注入不存在的省份 / 标号）；
 * 2. **参数存在即采用**（哪怕解析成空数组），这样"用户主动取消勾选"能被分享出去；
 * 3. 对比表的排序**只在同一标号内横向比**（各省之间可比，标号之间不可混排）。
 */

import { RANGES } from './logic.js?v=20261205.1';

/** 对比表固定展示的标号列。89# 数据稀少，不进表。 */
export const TABLE_GRADES = ['p92', 'p95', 'p98', 'p0'];

/** 全部可选标号（含 89#）。 */
export const ALL_GRADES = [...TABLE_GRADES, 'p89'];

/** 排序项。 */
export const SORT_KEYS = ['default', ...TABLE_GRADES, 'gap'];

/** 页面初始状态（也是 URL 缺省时的回退值）。 */
export function defaultState() {
  return {
    regionKey: 'national',
    grades: ['p92'],
    rangeKey: 'month',
    overlay: true,
    search: '',
    sort: 'p92',
    dir: 'asc',
  };
}

/** 取数组里最后一个有效值。 */
function lastValue(values) {
  if (!Array.isArray(values)) return null;
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const value = values[i];
    if (value !== null && value !== undefined && Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * 从 URL hash 解析状态。
 * 省份与标号做白名单校验；省份要等快照到手后由调用方再校验一次（这里不认识快照）。
 */
export function parseHashState(hash, fallback = defaultState()) {
  const params = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  const state = { ...fallback };

  const region = params.get('region');
  if (region !== null) state.regionKey = region.slice(0, 24);

  const grades = params.get('grades');
  if (grades !== null) {
    state.grades = grades
      .split(',')
      .map((id) => id.trim())
      .filter((id) => ALL_GRADES.includes(id));
  }

  const range = params.get('range');
  if (range !== null && Object.hasOwn(RANGES, range)) state.rangeKey = range;

  const overlay = params.get('overlay');
  if (overlay === '0' || overlay === '1') state.overlay = overlay === '1';

  const search = params.get('q');
  if (search !== null) state.search = search.slice(0, 20);

  const sort = params.get('sort');
  if (sort !== null && SORT_KEYS.includes(sort)) state.sort = sort;

  const dir = params.get('dir');
  if (dir === 'asc' || dir === 'desc') state.dir = dir;

  return state;
}

/** 把状态写成 hash；与 fallback 相同的字段不写，保持链接短。 */
export function serializeHashState(state, fallback = defaultState()) {
  const params = new URLSearchParams();

  if (state.regionKey && state.regionKey !== fallback.regionKey) {
    params.set('region', state.regionKey);
  }

  const grades = state.grades ?? [];
  if (grades.join(',') !== fallback.grades.join(',')) {
    params.set('grades', grades.join(','));
  }

  if (state.rangeKey !== fallback.rangeKey) params.set('range', state.rangeKey);
  if (state.overlay !== fallback.overlay) params.set('overlay', state.overlay ? '1' : '0');
  if (state.search) params.set('q', state.search);
  if (state.sort !== fallback.sort) params.set('sort', state.sort);
  if (state.sort !== 'default' && state.dir !== fallback.dir) params.set('dir', state.dir);

  const text = params.toString();
  return text ? `#${text}` : '';
}

/**
 * 构造各省对比表的行（纯函数）。
 *
 * 差额列以**主标号**（当前勾选的第一个标号）为基准：省与省之间同标号可比，
 * 不会把 92# 和 95# 混在一起排名。
 */
export function buildRegionRows(snapshot, state) {
  const primary = state?.grades?.[0] ?? 'p92';
  const national = snapshot?.national ?? {};
  const base = lastValue(national[primary]);

  const entries = [
    { key: 'national', name: '全国参考均价', region: national, isNational: true },
    ...Object.keys(snapshot?.regions ?? {}).map((name) => ({
      key: name,
      name,
      region: snapshot.regions[name],
      isNational: false,
    })),
  ];

  return entries.map((entry) => {
    const prices = {};
    for (const grade of TABLE_GRADES) {
      prices[grade] = lastValue(entry.region?.[grade]);
    }
    const price = prices[primary];
    const gap = Number.isFinite(price) && Number.isFinite(base) ? price - base : null;
    return {
      key: entry.key,
      name: entry.name,
      isNational: entry.isNational,
      prices,
      gap,
      primary,
      delta: entry.region?.lastAdjust?.[primary] ?? null,
      date: entry.region?.lastAdjust?.date ?? null,
    };
  });
}

/**
 * 过滤 + 排序对比表的行。
 * 空值恒排最后，不随升降序翻转 —— "—"不该跑到最前面冒充极值。
 */
export function selectRegionRows(rows, { sort = 'p92', dir = 'asc', search = '' } = {}) {
  const query = String(search ?? '').trim().toLowerCase();
  const filtered = query
    ? rows.filter((row) => row.name.toLowerCase().includes(query))
    : [...rows];

  if (!sort || sort === 'default') return filtered;

  const value = (row) => (sort === 'gap' ? row.gap : row.prices[sort]);
  const factor = dir === 'asc' ? 1 : -1;
  return filtered.sort((a, b) => {
    const left = value(a);
    const right = value(b);
    const leftMissing = !Number.isFinite(left);
    const rightMissing = !Number.isFinite(right);
    if (leftMissing && rightMissing) return 0;
    if (leftMissing) return 1;
    if (rightMissing) return -1;
    return (left - right) * factor;
  });
}
