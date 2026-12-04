import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TABLE_GRADES,
  ALL_GRADES,
  SORT_KEYS,
  defaultState,
  parseHashState,
  serializeHashState,
  buildRegionRows,
  selectRegionRows,
} from './view-state.js';

const SNAPSHOT = {
  national: {
    p92: [8.0],
    p95: [9.0],
    p98: [10.0],
    p0: [7.0],
    lastAdjust: { date: '2026-11-27', p92: -0.35, p95: -0.38, p98: -0.39, p0: -0.36 },
  },
  regions: {
    北京市: {
      p92: [8.2],
      p95: [9.2],
      p98: [10.2],
      p0: [7.2],
      lastAdjust: { date: '2026-11-27', p92: -0.3 },
    },
    上海市: {
      p92: [8.4],
      p95: [9.4],
      p98: [10.4],
      p0: [7.4],
      lastAdjust: { date: '2026-11-27', p92: -0.25 },
    },
    西藏自治区: { p92: [null], p95: [null], p98: [null], p0: [null], lastAdjust: null },
  },
};

/* ============================================================
   表格标号与排序项
   ============================================================ */

test('TABLE_GRADES 只含 4 个可对比标号（89# 数据稀少不进表）', () => {
  assert.deepEqual(TABLE_GRADES, ['p92', 'p95', 'p98', 'p0']);
  assert.ok(!TABLE_GRADES.includes('p89'));
});

test('ALL_GRADES 含 89#，且覆盖 TABLE_GRADES', () => {
  assert.ok(ALL_GRADES.includes('p89'));
  for (const grade of TABLE_GRADES) assert.ok(ALL_GRADES.includes(grade));
});

test('SORT_KEYS 含 default、四个标号与 gap', () => {
  assert.ok(SORT_KEYS.includes('default'));
  assert.ok(SORT_KEYS.includes('gap'));
  for (const grade of TABLE_GRADES) assert.ok(SORT_KEYS.includes(grade));
});

/* ============================================================
   默认状态与 URL 同步
   ============================================================ */

test('defaultState 默认全国、92#、近一月、叠加 Brent', () => {
  const state = defaultState();
  assert.equal(state.regionKey, 'national');
  assert.deepEqual(state.grades, ['p92']);
  assert.equal(state.rangeKey, 'month');
  assert.equal(state.overlay, true);
  assert.equal(state.sort, 'p92');
  assert.equal(state.dir, 'asc');
});

test('parseHashState 读取省份、区间、标号与搜索词', () => {
  const state = parseHashState('#region=广东省&range=year&grades=p92,p95&q=广东');
  assert.equal(state.regionKey, '广东省');
  assert.equal(state.rangeKey, 'year');
  assert.deepEqual(state.grades, ['p92', 'p95']);
  assert.equal(state.search, '广东');
});

test('parseHashState 丢弃不存在的标号（手改 hash 不能注入）', () => {
  assert.deepEqual(parseHashState('#grades=p92,pXX').grades, ['p92']);
});

test('parseHashState 参数存在即采用，即使解析成空数组', () => {
  assert.deepEqual(parseHashState('#grades=pXX').grades, []);
});

test('parseHashState 忽略未知区间', () => {
  assert.equal(parseHashState('#range=decade').rangeKey, 'month');
});

test('parseHashState 忽略未知排序项', () => {
  assert.equal(parseHashState('#sort=nope').sort, 'p92');
});

test('parseHashState 忽略非法升降序', () => {
  assert.equal(parseHashState('#dir=sideways').dir, 'asc');
});

test('parseHashState overlay 支持 0/1', () => {
  assert.equal(parseHashState('#overlay=0').overlay, false);
  assert.equal(parseHashState('#overlay=1').overlay, true);
});

test('serializeHashState 默认状态返回空串（链接保持短）', () => {
  assert.equal(serializeHashState(defaultState()), '');
});

test('serializeHashState 只写与默认不同的字段', () => {
  const hash = serializeHashState({ ...defaultState(), regionKey: '广东省', rangeKey: 'year' });
  assert.match(hash, /region=/);
  assert.match(hash, /range=year/);
  assert.ok(!hash.includes('sort='), '默认排序不必写进链接');
});

test('serializeHashState 与 parseHashState 可往返', () => {
  const state = {
    ...defaultState(),
    regionKey: '北京市',
    grades: ['p92', 'p95'],
    rangeKey: 'week',
    overlay: false,
    search: '京',
    sort: 'p95',
    dir: 'desc',
  };
  const parsed = parseHashState(serializeHashState(state));
  assert.equal(parsed.regionKey, '北京市');
  assert.deepEqual(parsed.grades, ['p92', 'p95']);
  assert.equal(parsed.rangeKey, 'week');
  assert.equal(parsed.overlay, false);
  assert.equal(parsed.search, '京');
  assert.equal(parsed.sort, 'p95');
  assert.equal(parsed.dir, 'desc');
});

/* ============================================================
   各省对比表的行
   ============================================================ */

test('buildRegionRows 产出全国行加每个省一行', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  assert.equal(rows.length, 4);
  assert.equal(rows[0].key, 'national');
  assert.equal(rows[0].name, '全国参考均价');
});

test('buildRegionRows 差额以主标号（第一个勾选标号）为准', () => {
  const rows = buildRegionRows(SNAPSHOT, { ...defaultState(), grades: ['p95'] });
  const beijing = rows.find((row) => row.key === '北京市');
  assert.equal(beijing.primary, 'p95');
  assert.ok(Math.abs(beijing.gap - 0.2) < 1e-9, '95# 的差额应与 92# 一样是 0.2');
});

test('buildRegionRows 全国行差额为 0', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  assert.equal(rows[0].gap, 0);
});

test('buildRegionRows 没有价格的地区差额为 null', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  const xizang = rows.find((row) => row.key === '西藏自治区');
  assert.equal(xizang.gap, null);
  assert.equal(xizang.prices.p92, null);
});

test('buildRegionRows 快照缺 regions 时不抛错', () => {
  assert.doesNotThrow(() => buildRegionRows({}, defaultState()));
  assert.doesNotThrow(() => buildRegionRows(null, defaultState()));
});

/* ============================================================
   筛选与排序
   ============================================================ */

test('selectRegionRows 搜索命中子串', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  const found = selectRegionRows(rows, { search: '上海' });
  assert.equal(found.length, 1);
  assert.equal(found[0].key, '上海市');
});

test('selectRegionRows 搜索无命中时返回空数组', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  assert.deepEqual(selectRegionRows(rows, { search: '不存在' }), []);
});

test('selectRegionRows 按标号升序排列', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  const sorted = selectRegionRows(rows, { sort: 'p92', dir: 'asc' });
  assert.deepEqual(sorted.map((row) => row.key), ['national', '北京市', '上海市', '西藏自治区']);
});

test('selectRegionRows 按标号降序排列', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  const sorted = selectRegionRows(rows, { sort: 'p92', dir: 'desc' });
  assert.deepEqual(sorted.slice(0, 3).map((row) => row.key), ['上海市', '北京市', 'national']);
});

test('selectRegionRows 空值恒排最后，不随升降序翻转', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  for (const dir of ['asc', 'desc']) {
    const sorted = selectRegionRows(rows, { sort: 'p92', dir });
    assert.equal(sorted.at(-1).key, '西藏自治区', `${dir} 排序时无数据地区应垫底`);
  }
});

test('selectRegionRows 支持按差额排序', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  const sorted = selectRegionRows(rows, { sort: 'gap', dir: 'asc' });
  assert.equal(sorted[0].key, 'national');
  assert.equal(sorted[1].key, '北京市');
});

test('selectRegionRows sort 为 default 时保持原始顺序', () => {
  const rows = buildRegionRows(SNAPSHOT, defaultState());
  const sorted = selectRegionRows(rows, { sort: 'default' });
  assert.deepEqual(sorted.map((row) => row.key), rows.map((row) => row.key));
});
