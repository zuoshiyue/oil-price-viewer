import { test } from 'node:test';
import assert from 'node:assert/strict';
import { niceTicks, buildScales, buildChartModel, renderChart, axisLabelBudget } from './chart.js';

const POINTS = [
  ['2026-01-05', 8.2],
  ['2026-01-15', 8.5],
  ['2026-01-25', 8.4],
];

test('niceTicks 首尾包含最小值与最大值', () => {
  const ticks = niceTicks(8.0, 8.6, 4);
  assert.equal(ticks[0], 8);
  assert.equal(ticks[ticks.length - 1], 8.6);
});

test('niceTicks 步长是可读的刻度值', () => {
  const ticks = niceTicks(8.0, 8.6, 4);
  const step = ticks[1] - ticks[0];
  const readable = [0.1, 0.2, 0.25, 0.5, 1];
  assert.ok(
    readable.some((value) => Math.abs(step - value) < 1e-9),
    `步长 ${step} 不在可读刻度里`,
  );
});

test('niceTicks 刻度数量克制', () => {
  const ticks = niceTicks(8.0, 8.6, 4);
  assert.ok(ticks.length <= 6, `刻度过多：${ticks.length}`);
});

test('niceTicks 最大值等于最小值时不会除零', () => {
  assert.deepEqual(niceTicks(5, 5), [5]);
});

test('niceTicks 输入非法时返回空数组', () => {
  assert.deepEqual(niceTicks(NaN, 1), []);
});

test('buildScales 的 x 随时间单调递增', () => {
  const scales = buildScales({ points: POINTS, width: 400, height: 240 });
  const xs = POINTS.map(([date]) => scales.x(date));
  assert.ok(xs[0] < xs[1] && xs[1] < xs[2], `x 不单调：${xs.join(',')}`);
});

test('buildScales 的 y 随价格增大而变小', () => {
  const scales = buildScales({ points: POINTS, width: 400, height: 240 });
  assert.ok(scales.y(8.5) < scales.y(8.2), '高价应更靠上');
});

test('buildScales 的 y 落在画布高度内', () => {
  const scales = buildScales({ points: POINTS, width: 400, height: 240 });
  const y = scales.y(8.37);
  assert.ok(y >= 0 && y <= 240, `y=${y} 超出画布`);
});

test('buildScales 提供 y 轴刻度', () => {
  const scales = buildScales({ points: POINTS, width: 400, height: 240 });
  assert.ok(scales.ticks.length >= 2);
  assert.equal(scales.ticks[0], Math.min(...scales.ticks));
});

test('buildScales 有叠加序列时提供右轴刻度', () => {
  const scales = buildScales({
    points: POINTS,
    overlay: [['2026-01-05', 90.1], ['2026-01-25', 89.5]],
    width: 400,
    height: 240,
  });
  assert.ok(scales.ticks2.length >= 2);
  assert.equal(typeof scales.y2, 'function');
});

test('buildScales 多条序列时 y 值域覆盖所有序列', () => {
  const scales = buildScales({
    series: [
      { grade: 'p92', values: POINTS },
      { grade: 'p95', values: [['2026-01-05', 9.1], ['2026-01-25', 9.3]] },
    ],
    width: 400,
    height: 240,
  });
  assert.ok(scales.ticks[scales.ticks.length - 1] >= 9.3, '右边界应覆盖 95 号最高价');
});

test('buildScales 序列缺 values 时不抛错（防止形状不一致时整页崩掉）', () => {
  assert.doesNotThrow(() => buildScales({ series: [{ grade: 'p92' }], width: 400, height: 240 }));
});

test('buildScales 只有一个数据点时不除零', () => {
  const scales = buildScales({ points: [['2026-01-05', 8.2]], width: 400, height: 240 });
  assert.ok(Number.isFinite(scales.x('2026-01-05')));
  assert.ok(Number.isFinite(scales.y(8.2)));
});

test('renderChart 在没有 DOM 时不抛错', () => {
  assert.doesNotThrow(() => renderChart(null, { points: POINTS, width: 400, height: 240 }));
  assert.doesNotThrow(() => renderChart(undefined, {}));
});

test('renderChart 空数据时不抛错', () => {
  assert.doesNotThrow(() => renderChart(null, { points: [], width: 400, height: 240 }));
});

test('buildChartModel 为每条序列产出路径与调价点', () => {
  const model = buildChartModel({
    series: [{ grade: 'p92', values: POINTS }],
    width: 400,
    height: 240,
  });
  assert.equal(model.paths.length, 1);
  assert.ok(model.paths[0].d.startsWith('M'));
  assert.equal(model.paths[0].markers.length, 3);
  assert.ok(model.paths[0].markers.every((marker) => Number.isFinite(marker.x) && Number.isFinite(marker.y)));
});

test('buildChartModel 空值点不进 markers', () => {
  const model = buildChartModel({
    series: [{ grade: 'p92', values: [['2026-01-05', 8.2], ['2026-01-15', null]] }],
    width: 400,
    height: 240,
  });
  assert.equal(model.paths[0].markers.length, 1);
});

test('buildChartModel 产出 x 轴标签且数量克制', () => {
  const many = Array.from({ length: 40 }, (_, i) => [`2026-${String((i % 12) + 1).padStart(2, '0')}-01`, 8 + i * 0.01]);
  const model = buildChartModel({ series: [{ grade: 'p92', values: many }], width: 400, height: 240 });
  assert.ok(model.xLabels.length <= 7, `x 标签过多：${model.xLabels.length}`);
  assert.ok(model.xLabels.every((label) => typeof label.text === 'string'));
});

test('buildChartModel 有叠加序列时产出右轴标签与叠加路径', () => {
  const model = buildChartModel({
    series: [{ grade: 'p92', values: POINTS }],
    overlay: [['2026-01-05', 90.1], ['2026-01-25', 89.5]],
    width: 400,
    height: 240,
  });
  assert.ok(model.rightLabels.length >= 2);
  assert.ok(model.overlayPath.startsWith('M'));
});

test('buildChartModel 序列缺 values 时不抛错（形状不一致时不能整页崩掉）', () => {
  assert.doesNotThrow(() => buildChartModel({ series: [{ grade: 'p92' }], width: 400, height: 240 }));
});

/* ============================================================
   x 轴标签预算与阶梯线
   ============================================================ */

const MONTH_STEPS = Array.from({ length: 13 }, (_, i) => [
  new Date(Date.UTC(2026, 0, 1 + i * 10)).toISOString().slice(0, 10),
  8 + i * 0.01,
]);

test('axisLabelBudget 画布越窄标签越少', () => {
  assert.ok(axisLabelBudget(320) < axisLabelBudget(1000));
});

test('axisLabelBudget 非法宽度退回最小值', () => {
  assert.equal(axisLabelBudget(0), 3);
  assert.equal(axisLabelBudget(NaN), 3);
  assert.equal(axisLabelBudget(-10), 3);
});

test('axisLabelBudget 常见宽度落在合理区间', () => {
  assert.equal(axisLabelBudget(375), 4);
  assert.equal(axisLabelBudget(640), 5);
  assert.equal(axisLabelBudget(1200), 6);
});

test('buildChartModel 的油价曲线是阶梯线而不是平滑曲线', () => {
  const model = buildChartModel({ series: [{ grade: 'p92', values: POINTS }], width: 400, height: 240 });
  assert.ok(!/[CQAS]/.test(model.paths[0].d), `油价曲线不该用曲线命令：${model.paths[0].d}`);
  assert.ok(model.paths[0].d.includes('H') && model.paths[0].d.includes('V'));
});

test('buildChartModel 的 x 标签均分取点，首尾都保留', () => {
  const model = buildChartModel({
    series: [{ grade: 'p92', values: MONTH_STEPS }],
    width: 1200,
    height: 240,
    maxLabels: 6,
  });
  assert.equal(model.xLabels.length, 6);
  assert.equal(model.xLabels[0].text, '26/01/01');
  assert.equal(model.xLabels[5].text, '26/05/01');
});

test('buildChartModel 的 x 标签互不压字（均分取点而非固定步长）', () => {
  const model = buildChartModel({
    series: [{ grade: 'p92', values: MONTH_STEPS }],
    width: 1200,
    height: 240,
    maxLabels: 6,
  });
  const xs = model.xLabels.map((label) => label.x);
  const gaps = xs.slice(1).map((x, i) => x - xs[i]);
  const minGap = Math.min(...gaps);
  const maxGap = Math.max(...gaps);
  // '26/01/01' 这类 8 字符日期在 11px 字号下约 46px 宽，留足余量取 80px
  assert.ok(minGap >= 80, `相邻标签只差 ${minGap.toFixed(1)}px，会压字`);
  assert.ok(maxGap / minGap <= 1.6, `标签间距不均：${gaps.join(',')}`);
});

test('buildChartModel 的 x 标签数量随 maxLabels 变化', () => {
  const narrow = buildChartModel({ series: [{ grade: 'p92', values: MONTH_STEPS }], width: 320, height: 240, maxLabels: 3 });
  const wide = buildChartModel({ series: [{ grade: 'p92', values: MONTH_STEPS }], width: 1200, height: 240, maxLabels: 6 });
  assert.equal(narrow.xLabels.length, 3);
  assert.equal(wide.xLabels.length, 6);
});

test('buildChartModel 的叠加线不会画到绘图区外', () => {
  const overlay = [
    ['2026-01-05', 90.1],
    ['2026-01-15', 89.5],
    ['2026-01-25', 91.2],
    ['2026-02-04', 92.0],
  ];
  const model = buildChartModel({
    series: [{ grade: 'p92', values: POINTS }],
    overlay,
    width: 400,
    height: 240,
  });
  for (const marker of model.overlayMarkers) {
    assert.ok(
      marker.x >= model.plot.left - 0.01 && marker.x <= model.plot.right + 0.01,
      `叠加点越界：${marker.date} x=${marker.x}`,
    );
  }
});

test('buildChartModel 的叠加线覆盖到它自己的最后一天（轴按并集取域）', () => {
  const overlay = [['2026-01-05', 90.1], ['2026-02-04', 92.0]];
  const model = buildChartModel({
    series: [{ grade: 'p92', values: POINTS }],
    overlay,
    width: 400,
    height: 240,
  });
  const last = model.overlayMarkers.at(-1);
  assert.equal(last.date, '2026-02-04');
  assert.ok(Math.abs(last.x - model.plot.right) < 0.01, '叠加线最后一天应落在绘图区右边缘');
});

test('buildChartModel 产出 overlayMarkers 供 tooltip 读数', () => {
  const overlay = [['2026-01-05', 90.1], ['2026-01-15', 89.5]];
  const model = buildChartModel({
    series: [{ grade: 'p92', values: POINTS }],
    overlay,
    width: 400,
    height: 240,
  });
  assert.equal(model.overlayMarkers.length, 2);
  assert.ok(model.overlayMarkers.every((m) => Number.isFinite(m.x) && Number.isFinite(m.y)));
});

test('buildChartModel 没有叠加时 overlayMarkers 为空', () => {
  const model = buildChartModel({ series: [{ grade: 'p92', values: POINTS }], width: 400, height: 240 });
  assert.deepEqual(model.overlayMarkers, []);
});

test('buildChartModel 的日期轴包含叠加线的日期（十字线能逐日浏览）', () => {
  const overlay = [['2026-01-05', 90.1], ['2026-01-15', 89.5], ['2026-01-25', 91.2]];
  const model = buildChartModel({
    series: [{ grade: 'p92', values: POINTS }],
    overlay,
    width: 400,
    height: 240,
  });
  const dates = model.dateAxis.map((entry) => entry.date);
  assert.ok(dates.includes('2026-01-15'));
  assert.deepEqual(dates, [...dates].sort(), '日期轴必须升序');
});
