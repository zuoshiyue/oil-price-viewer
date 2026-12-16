/**
 * 页面装配：加载快照 → 筛选 → 渲染卡片 / 图表 / 对比表 → 实时补齐与容错。
 *
 * 纯函数（可在 node 里测）：deriveView / applyLiveUpdate / matchRegionName /
 * buildTooltipRows。DOM 部分只在浏览器里跑。
 */

import {
  selectRange,
  sliceSeries,
  currentPrice,
  latestAdjustment,
  formatPrice,
  formatDelta,
  deltaClass,
  formatPercent,
  summarizeSeries,
  isStale,
  hasAdjustmentInRange,
  nearestByX,
  parseDateOnly,
  describeFreshness,
  recentAdjustments,
  describeSourceHealth,
} from './logic.js?v=20261216.1';
import { renderChart, GRADE_COLORS, GRADE_LABELS, GRADE_DASH } from './chart.js?v=20261216.1';
// 浏览器直接复用 CI 数据管道（Pages 上都是静态文件，node 测试同源可 import）
import { buildSnapshot } from '../scripts/lib/transform.mjs?v=20261216.1';
import { fetchOilTable, fetchNearTime, fetchCrudeSpot } from '../scripts/lib/upstream.mjs?v=20261216.1';
import {
  defaultState,
  parseHashState,
  serializeHashState,
  buildRegionRows,
  selectRegionRows,
  TABLE_GRADES,
  ALL_GRADES,
} from './view-state.js?v=20261216.1';

const SNAPSHOT_URL = './data/oil-prices.json';
const IP_GEO = 'https://ipinfo.io/json';
const STALE_HOURS = 6;
const STORAGE_KEY = 'oil-price-viewer:color-scheme';

const CARD_GRADES = ['p92', 'p95', 'p98', 'p0'];

/** 排序表头：点击同一列在「升序 → 降序 → 默认」之间循环。 */
const SORT_CYCLE = ['asc', 'desc', 'default'];

/** ipinfo 的英文省名 → 快照里的中文省名（键必须与 cngold 的 regionName 完全一致）。 */
const REGION_EN_TO_CN = {
  Beijing: '北京市',
  Tianjin: '天津市',
  Shanghai: '上海市',
  Chongqing: '重庆市',
  Hebei: '河北省',
  Shanxi: '山西省',
  'Inner Mongolia': '内蒙古',
  Liaoning: '辽宁省',
  Jilin: '吉林省',
  Heilongjiang: '黑龙江省',
  Jiangsu: '江苏省',
  Zhejiang: '浙江省',
  Anhui: '安徽省',
  Fujian: '福建省',
  Jiangxi: '江西省',
  Shandong: '山东省',
  Henan: '河南省',
  Hubei: '湖北省',
  Hunan: '湖南省',
  Guangdong: '广东省',
  Guangxi: '广西',
  Hainan: '海南省',
  Sichuan: '四川省',
  Guizhou: '贵州省',
  Yunnan: '云南省',
  Tibet: '西藏',
  Shaanxi: '陕西省',
  Gansu: '甘肃省',
  Qinghai: '青海省',
  Ningxia: '宁夏',
  Xinjiang: '新疆',
};

/** 用英文省名（ipinfo）匹配快照里的中文省名，匹配不到返回 null。 */
export function matchRegionName(region, names) {
  if (!region || !Array.isArray(names)) return null;
  const input = String(region).trim();
  if (!input) return null;
  // 中文输入直接匹配
  const direct = names.find((name) => name === input || name.includes(input) || input.includes(name));
  if (direct) return direct;
  // 英文输入查映射表（含易混对：Shanxi=山西 / Shaanxi=陕西）
  const mapped = REGION_EN_TO_CN[input];
  if (mapped && names.includes(mapped)) return mapped;
  return null;
}

/**
 * 由快照与界面状态推导出要渲染的内容。
 * state: { regionKey, grades, rangeKey, overlay }
 */
export function deriveView(snapshot, state, now = new Date()) {
  const regionKey = state.regionKey ?? 'national';
  const region = regionKey === 'national' ? snapshot.national : snapshot.regions?.[regionKey];
  const regionName = regionKey === 'national' ? '全国参考均价' : regionKey;
  const grades = Array.isArray(state.grades) && state.grades.length ? state.grades : ['p92'];
  const rangeKey = state.rangeKey ?? 'month';
  const dates = snapshot.dates ?? [];

  const { startIdx, endIdx, rangeStartIdx } = selectRange(dates, rangeKey, now);

  const cards = {};
  for (const grade of [...CARD_GRADES, 'p89']) {
    const series = region?.[grade] ?? [];
    let delta = null;
    let date = null;
    if (grade === 'p89' || !region?.lastAdjust) {
      // 89 号或 lastAdjust 缺失时逐档回退计算（实时补齐路径必须仍有涨跌徽标）
      const adjustment = latestAdjustment(series, dates);
      if (adjustment) {
        delta = adjustment.delta;
        date = adjustment.date;
      }
    } else {
      delta = region.lastAdjust[grade] ?? null;
      date = region.lastAdjust.date ?? null;
    }
    cards[grade] = { price: currentPrice(series), delta, date };
  }

  const points = grades.map((grade) => ({
    grade,
    values: sliceSeries(dates, region?.[grade] ?? [], startIdx, endIdx),
  }));

  const overlay = [];
  if (state.overlay && Array.isArray(snapshot.crudeDaily?.brent)) {
    const cutoff = now.getTime() - (({ week: 7, month: 30, year: 365 })[rangeKey] ?? 30) * 86400000;
    for (const [day, close] of snapshot.crudeDaily.brent) {
      if (parseDateOnly(day).getTime() >= cutoff) overlay.push([day, close]);
    }
  }

  const messages = [];
  const missingGrades = grades.filter((grade) => currentPrice(region?.[grade] ?? []) === null);
  if (missingGrades.length) {
    messages.push(`${missingGrades.map((grade) => GRADE_LABELS[grade] ?? grade).join('、')}在该地区无数据`);
  }
  const hasAnyPoint = points.some((entry) => entry.values.some(([, value]) => value !== null));
  if (!hasAnyPoint) {
    messages.push('所选区间暂无数据');
  } else if (!hasAdjustmentInRange(dates, region?.p92 ?? [], rangeStartIdx, endIdx)) {
    const since = cards.p92.date ?? dates[endIdx] ?? '';
    messages.push(`本区间无调价，当前价自 ${since} 起未变`);
  }

  const stale = isStale(snapshot.meta?.checkedAt ?? snapshot.meta?.generatedAt, now, STALE_HOURS);
  const metaText = `数据更新于 ${formatStamp(snapshot.meta?.generatedAt)}`;

  return {
    regionKey,
    regionName,
    grades,
    rangeKey,
    cards,
    points,
    overlay,
    emptyMessage: messages.join('；'),
    stale,
    metaText,
  };
}

/**
 * 浏览器实时补齐：上游新行与既有快照合并。
 * 与 CI 的 buildSnapshot 同一条管道 —— 累积历史、原油序列、全国均价、
 * lastAdjust 全部保留或重算，实时刷新不会让页面降级。
 */
export function applyLiveUpdate(existing, rows, generatedAt = new Date().toISOString()) {
  return buildSnapshot({
    rows,
    nearTime: existing?.meta
      ? { lastWindow: existing.meta.lastWindow, nextWindow: existing.meta.nextWindow }
      : null,
    crude: existing?.meta?.crude ?? null,
    crudeDaily: existing?.crudeDaily?.brent ?? [],
    existing,
    generatedAt,
    sourceStatus: existing?.meta?.sourceStatus ?? null,
  });
}

/**
 * 十字线 tooltip 的行数据（纯函数）。
 *
 * 油价是阶梯式的：某个调价窗口没有某标号的数据时，
 * 取「该日期当日**或之前最近**的一根」，并标出实际取值日期。
 */
export function buildTooltipRows(paths, date, overlay = null) {
  const rows = [];
  for (const path of paths ?? []) {
    const markers = path.markers ?? [];
    const index = lastIndexAtOrBefore(markers, date);
    if (index < 0) continue;
    const hit = markers[index];
    const previous = index > 0 ? markers[index - 1] : null;
    rows.push({
      id: path.grade,
      label: GRADE_LABELS[path.grade] ?? path.grade,
      value: hit.value,
      change: previous ? hit.value - previous.value : null,
      date: hit.date,
      carried: hit.date !== date,
    });
  }
  // Brent 叠加线也要能读数：图上有一条灰线，tooltip 里却没有对应数字会让人以为它没数据
  if (Array.isArray(overlay) && overlay.length) {
    const index = lastIndexAtOrBefore(overlay, date);
    if (index >= 0) {
      const hit = overlay[index];
      const prev = index > 0 ? overlay[index - 1] : null;
      rows.push({
        id: 'brent',
        label: 'Brent 原油（美元/桶）',
        value: hit.value,
        change: prev ? Math.round((hit.value - prev.value) * 100) / 100 : null,
        date: hit.date,
        carried: hit.date !== date,
      });
    }
  }
  return rows;
}

/** markers 按日期升序，二分找 date 当日或之前最近的下标；没有则 -1。 */
function lastIndexAtOrBefore(markers, date) {
  let low = 0;
  let high = markers.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (markers[mid].date <= date) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/* ============================================================
   浏览器部分
   ============================================================ */

/** 把 ISO 时间戳格式化成北京时间字符串。 */
function formatStamp(value) {
  if (!value) return '未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

/** 价格紧凑格式：整数不带小数（8 而不是 8.00），避免大数字换行。 */
function compactPrice(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function deltaMarkup(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `<span class="delta delta--${deltaClass(value)}">${formatDelta(value)}</span>`;
}

function bootstrap() {
  const dom = {
    metaBar: document.querySelector('#meta-bar'),
    copyLinkBtn: document.querySelector('#copy-link-btn'),
    refreshBtn: document.querySelector('#refresh-btn'),
    themeToggle: document.querySelector('#theme-toggle'),
    regionSelect: document.querySelector('#region-select'),
    locateBtn: document.querySelector('#locate-btn'),
    gradeChips: document.querySelector('#grade-chips'),
    rangeTabs: document.querySelector('#range-tabs'),
    overlayToggle: document.querySelector('#overlay-toggle'),
    priceCards: document.querySelector('#price-cards'),
    chart: document.querySelector('#chart'),
    chartEmpty: document.querySelector('#chart-empty'),
    chartTitle: document.querySelector('#chart-title'),
    chartStats: document.querySelector('#chart-stats'),
    legend: document.querySelector('#chart-legend'),
    nextWindow: document.querySelector('#next-window'),
    crudeCard: document.querySelector('#crude-card'),
    statusLive: document.querySelector('#status-live'),
    chartCursor: document.querySelector('#chart-cursor'),
    chartTooltip: document.querySelector('#chart-tooltip'),
    regionTable: document.querySelector('#region-table'),
    regionTbody: document.querySelector('#region-tbody'),
    regionSearch: document.querySelector('#region-search'),
    regionTableNote: document.querySelector('#region-table-note'),
    adjustTbody: document.querySelector('#adjust-tbody'),
    adjustNote: document.querySelector('#adjust-note'),
  };
  if (!dom.chart || !dom.priceCards) return;

  const state = parseHashState(window.location.hash, defaultState());
  let snapshot = null;
  let liveMode = false;
  let liveCrudeAt = null;
  let activeIndex = -1;

  const announce = (message) => {
    if (dom.statusLive) dom.statusLive.textContent = message;
  };

  const syncUrl = () => {
    const hash = serializeHashState(state);
    const target = hash || `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, '', target);
  };

  /* ---------- 当前油价卡片 ---------- */

  function renderCards(view) {
    const grades = view.grades.includes('p89') ? [...CARD_GRADES, 'p89'] : CARD_GRADES;
    dom.priceCards.replaceChildren();
    for (const grade of grades) {
      const card = view.cards[grade];
      const article = document.createElement('article');
      article.className = 'kpi';
      article.dataset.grade = grade;

      const head = document.createElement('header');
      head.className = 'kpi__head';
      const title = document.createElement('h3');
      title.className = 'kpi__title';
      title.textContent = GRADE_LABELS[grade] ?? grade;
      const unit = document.createElement('span');
      unit.className = 'kpi__unit';
      unit.textContent = '元/升';
      head.append(title, unit);

      const price = document.createElement('p');
      price.className = 'kpi__price';
      const value = document.createElement('span');
      value.className = 'kpi__value';
      value.textContent = formatPrice(card.price);
      price.append(value);

      const meta = document.createElement('p');
      meta.className = 'kpi__meta';
      const delta = document.createElement('span');
      delta.className = `delta delta--${deltaClass(card.delta)}`;
      delta.textContent = formatDelta(card.delta);
      const since = document.createElement('span');
      since.textContent = card.date ? `最近调价 ${card.date}` : '无调价记录';
      meta.append(delta, since);

      article.append(head, price, meta);
      dom.priceCards.append(article);
    }
  }

  /* ---------- 图例（可点击） ---------- */

  function renderLegend(view) {
    dom.legend.replaceChildren();
    for (const grade of ALL_GRADES) {
      const selected = view.grades.includes(grade);
      const entry = view.points.find((item) => item.grade === grade);
      const stats = entry ? summarizeSeries(entry.values) : null;

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'legend__item';
      item.dataset.grade = grade;
      item.setAttribute('aria-pressed', selected ? 'true' : 'false');
      item.title = selected ? '点击从图中移除' : '点击加入图表';

      const swatch = document.createElement('span');
      swatch.className = 'legend__swatch';
      const dash = GRADE_DASH[grade];
      if (dash) swatch.dataset.dash = 'dashed';
      swatch.style.color = GRADE_COLORS[grade] ?? 'currentcolor';

      const name = document.createElement('span');
      name.className = 'legend__name';
      name.textContent = GRADE_LABELS[grade] ?? grade;

      const change = document.createElement('span');
      change.className = 'legend__change';
      change.textContent = stats ? formatPercent(stats.changePercent) : '';

      item.append(swatch, name, change);
      dom.legend.append(item);
    }

    const brent = document.createElement('button');
    brent.type = 'button';
    brent.className = 'legend__item';
    brent.dataset.series = 'brent';
    brent.setAttribute('aria-pressed', view.overlay.length ? 'true' : 'false');
    brent.title = 'Brent 原油（美元/桶，右轴）';
    const swatch = document.createElement('span');
    swatch.className = 'legend__swatch';
    swatch.style.color = 'currentcolor';
    const name = document.createElement('span');
    name.className = 'legend__name';
    name.textContent = 'Brent 原油（美元/桶，右轴）';
    brent.append(swatch, name);
    dom.legend.append(brent);
  }

  /* ---------- 区间统计条 ---------- */

  function renderStats(view) {
    const box = dom.chartStats;
    if (!box) return;
    const primary = view.points[0];
    const stats = primary ? summarizeSeries(primary.values) : null;
    if (!stats) {
      box.innerHTML = '';
      box.hidden = true;
      return;
    }

    const chip = (title, value, extra = '') =>
      `<span class="stat"><span class="stat__label">${title}</span>`
      + `<span class="stat__value">${value}</span>${extra}</span>`;

    box.hidden = false;
    box.innerHTML =
      `<span class="stat stat--head">${escapeHtml(GRADE_LABELS[primary.grade] ?? primary.grade)} · ${stats.count} 个调价窗口</span>`
      + chip('区间涨跌', `${formatDelta(stats.change)} <span class="stat__pct">${formatPercent(stats.changePercent)}</span>`)
      + chip('最高', `${formatPrice(stats.high.value)} <span class="stat__date">${stats.high.date.slice(5)}</span>`)
      + chip('最低', `${formatPrice(stats.low.value)} <span class="stat__date">${stats.low.date.slice(5)}</span>`)
      + '<span class="stat stat--unit">元/升</span>';
  }

  /* ---------- 图表 ---------- */

  function renderChartFor(view) {
    const rect = dom.chart.getBoundingClientRect();
    const width = Math.max(240, Math.round(rect.width) || 320);
    const height = Math.max(200, Math.round(rect.height) || 300);
    renderChart(dom.chart, {
      series: view.points,
      overlay: view.overlay,
      width,
      height,
    });

    if (dom.chartEmpty) {
      // 有消息就显示（比如"本区间无调价"），没消息才隐藏；不遮住图表本身
      dom.chartEmpty.hidden = !view.emptyMessage;
      dom.chartEmpty.textContent = view.emptyMessage;
    }

    if (dom.chartTitle) {
      dom.chartTitle.textContent = `${view.regionName} · ${view.grades.map((g) => GRADE_LABELS[g] ?? g).join(' / ')}`;
    }

    const first = view.points[0];
    const lastValue = first?.values.at(-1)?.[1] ?? null;
    // 区间用图表真实的日期轴范围：叠加了 Brent 日线时，轴的右端会比最后一个调价窗口更靠右
    const axis = dom.chart.__chartModel?.dateAxis ?? [];
    const from = axis[0]?.date ?? first?.values[0]?.[0] ?? '';
    const to = axis.at(-1)?.date ?? first?.values.at(-1)?.[0] ?? '';
    const label = first
      ? `${view.regionName}，${view.grades.map((g) => GRADE_LABELS[g] ?? g).join('、')}，当前 ${formatPrice(lastValue)} 元/升，区间 ${from} 至 ${to}`
      : '油价走势图';
    dom.chart.setAttribute('aria-label', label);
  }

  /* ---------- 各省对比表 ---------- */

  function renderTable(view) {
    const rows = buildRegionRows(snapshot, state);
    const sorted = selectRegionRows(rows, {
      sort: state.sort,
      dir: state.dir,
      search: state.search,
    });

    const primary = state.grades[0] ?? 'p92';
    const gapHeader = dom.regionTable?.querySelector('th:last-child .sort-btn');
    if (gapHeader) {
      gapHeader.childNodes[0].nodeValue = `较全国 ${GRADE_LABELS[primary] ?? primary}`;
    }

    const parts = [];
    for (const row of sorted) {
      const isCurrent = row.key === state.regionKey;
      const cells = TABLE_GRADES.map((grade) => {
        const value = row.prices[grade];
        const text = Number.isFinite(value)
          ? `<span class="region-table__price">${formatPrice(value)}</span>`
          : '<span class="region-table__na">—</span>';
        return `<td>${text}</td>`;
      }).join('');

      const gapSign = !Number.isFinite(row.gap)
        ? 'flat'
        : row.gap > 0.005 ? 'up' : row.gap < -0.005 ? 'down' : 'flat';
      const gapText = Number.isFinite(row.gap)
        ? `${row.gap > 0 ? '+' : ''}${row.gap.toFixed(2)}`
        : '—';

      parts.push(
        `<tr data-region="${escapeHtml(row.key)}" data-current="${isCurrent ? 'true' : 'false'}">`
        + `<th scope="row"><span class="region-table__name">`
        + `<button type="button" class="region-table__link" data-region="${escapeHtml(row.key)}">${escapeHtml(row.name)}</button>`
        + (isCurrent ? '<span class="region-table__badge">当前</span>' : '')
        + `</span></th>`
        + cells
        + `<td><span class="region-table__gap" data-sign="${gapSign}">${gapText}</span></td>`
        + `</tr>`,
      );
    }
    dom.regionTbody.innerHTML = parts.join('');

    if (dom.regionTableNote) {
      dom.regionTableNote.textContent = sorted.length
        ? `共 ${sorted.length} 个地区 · 差额为 ${GRADE_LABELS[primary] ?? primary} 相对全国参考均价的差值（元/升）`
        : '没有匹配的地区。';
    }

    // 表头排序状态
    for (const button of dom.regionTable.querySelectorAll('thead button[data-sort]')) {
      const key = button.dataset.sort;
      const th = button.closest('th');
      if (state.sort === key) {
        th.setAttribute('aria-sort', state.dir === 'asc' ? 'ascending' : 'descending');
        button.dataset.dir = state.dir;
      } else {
        th.setAttribute('aria-sort', 'none');
        delete button.dataset.dir;
      }
    }
  }

  /* ---------- 辅助卡片 ---------- */

  function renderExtras(view, extra) {
    const next = extra.nextWindow ?? snapshot?.meta?.nextWindow ?? null;
    if (dom.nextWindow) {
      const value = dom.nextWindow.querySelector('#next-window-value');
      const meta = dom.nextWindow.querySelector('#next-window-meta');
      if (value && meta) {
        if (next) {
          value.textContent = next.date ?? '—';
          const parts = [];
          const gas = next.gasolineChange;
          const diesel = next.dieselChange;
          if (Number.isFinite(gas)) parts.push(`汽油${gas < 0 ? '下调' : gas > 0 ? '上调' : '持平'} ${Math.abs(gas)} 元/吨`);
          if (Number.isFinite(diesel)) parts.push(`柴油${diesel < 0 ? '下调' : diesel > 0 ? '上调' : '持平'} ${Math.abs(diesel)} 元/吨`);
          // 上游在调价临近前只给窗口日期、幅度为 null —— 不要编成「上调 0 元/吨」
          meta.textContent = parts.length ? parts.join(' · ') : '预计调整幅度待公布';
        } else {
          value.textContent = '—';
          meta.textContent = '暂无下次调价窗口信息';
        }
      }
    }

    const crude = extra.crude ?? snapshot?.meta?.crude ?? null;
    if (dom.crudeCard) {
      const value = dom.crudeCard.querySelector('#crude-value');
      const meta = dom.crudeCard.querySelector('#crude-meta');
      if (value && meta) {
        if (crude) {
          value.textContent = `WTI ${formatPrice(crude.wti)} · Brent ${formatPrice(crude.brent)}`;
          meta.textContent = `WTI ${formatPercent(crude.wtiChange / 100)} · Brent ${formatPercent(crude.brentChange / 100)}`;
        } else {
          value.textContent = '—';
          meta.textContent = '暂无原油行情';
        }
      }
    }
  }

  /* ---------- 最近调价记录 ---------- */

  function renderAdjustments(view) {
    if (!dom.adjustTbody || !snapshot) return;
    const region = state.regionKey === 'national' ? snapshot.national : snapshot.regions?.[state.regionKey];
    const rows = recentAdjustments(snapshot.dates ?? [], region, 8);
    if (!rows.length) {
      dom.adjustTbody.innerHTML = '<tr><td colspan="5" class="region-table__na">暂无调价记录</td></tr>';
      if (dom.adjustNote) dom.adjustNote.textContent = `${view.regionName} · 数据区间内未发生调价`;
      return;
    }
    dom.adjustTbody.innerHTML = rows
      .map((row) => {
        const cells = ['p92', 'p95', 'p98', 'p0']
          .map((grade) => {
            const change = row.changes[grade];
            if (!Number.isFinite(change)) return '<td><span class="region-table__na">—</span></td>';
            return `<td><span class="delta delta--${deltaClass(change)}">${formatDelta(change)}</span></td>`;
          })
          .join('');
        return `<tr><th scope="row"><span class="region-table__name">${escapeHtml(row.date)}</span></th>${cells}</tr>`;
      })
      .join('');
    if (dom.adjustNote) {
      dom.adjustNote.textContent = `${view.regionName} · 最近 ${rows.length} 次真实调价，最近一次 ${rows[0].date}`;
    }
  }

  /* ---------- 渲染总入口 ---------- */

  function render() {
    if (!snapshot) return;
    const view = deriveView(snapshot, state, new Date());
    hideTooltip();
    renderCards(view);
    renderLegend(view);
    renderStats(view);
    renderChartFor(view);
    renderTable(view);
    renderExtras(view, { nextWindow: null, crude: null });
    renderAdjustments(view);

    applyMeta(view);
    document.title = `${view.regionName}油价 · ${view.grades.map((g) => GRADE_LABELS[g] ?? g).join('/')} · 油价看板`;
  }

  /**
   * 顶部数据说明：实时部分与快照部分分开标，别让人误以为整站数据都旧了。
   */
  function applyMeta(view) {
    const freshness = describeFreshness({
      snapshotAt: snapshot?.meta?.generatedAt,
      checkedAt: snapshot?.meta?.checkedAt ?? null,
      liveAt: liveCrudeAt,
      now: Date.now(),
    });
    const health = describeSourceHealth(snapshot?.meta?.sourceStatus);
    let text = liveMode ? freshness.text + ' · 已实时更新' : freshness.text;
    if (health) text += ` · 数据源降级：${health}`;
    // 有实时数据时用新鲜度状态（live / stale），否则退回快照是否过期
    const stateName = liveCrudeAt ? freshness.state : (view?.stale ? 'stale' : null);
    setMeta(text, stateName);
  }

  function setMeta(text, stateName) {
    if (!dom.metaBar) return;
    // 写进内层节点，别把整条状态栏的结构冲掉
    const row = dom.metaBar.querySelector('#meta-fetched') ?? dom.metaBar;
    row.textContent = text;
    if (stateName) dom.metaBar.dataset.state = stateName;
    else delete dom.metaBar.dataset.state;
  }

  function populateRegions() {
    const names = Object.keys(snapshot.regions ?? {}).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const existing = new Set([...dom.regionSelect.options].map((option) => option.value));
    for (const name of names) {
      if (existing.has(name)) continue;
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      dom.regionSelect.append(option);
    }
  }

  /* ---------- 十字线 tooltip（指针与键盘共用） ---------- */

  function hideTooltip() {
    if (dom.chartCursor) dom.chartCursor.hidden = true;
    if (dom.chartTooltip) dom.chartTooltip.hidden = true;
    activeIndex = -1;
  }

  /** 视图坐标 → SVG 坐标的缩放比；算不出有限值时返回 null，调用方必须放弃本次命中。 */
  const scaleOf = (model) => {
    const rect = dom.chart.getBoundingClientRect();
    if (!Number.isFinite(model.width) || !(rect.width > 0)) return null;
    const scale = model.width / rect.width;
    return Number.isFinite(scale) && scale > 0 ? scale : null;
  };

  const showAt = (index) => {
    const model = dom.chart.__chartModel;
    if (!model?.dateAxis?.length) return null;
    const clamped = Math.max(0, Math.min(model.dateAxis.length - 1, index));
    const axis = model.dateAxis[clamped];
    const rows = buildTooltipRows(model.paths, axis.date, model.overlayMarkers);
    if (!rows.length) {
      hideTooltip();
      return null;
    }

    const scale = scaleOf(model);
    if (scale === null) return null;

    activeIndex = clamped;
    const rect = dom.chart.getBoundingClientRect();

    dom.chartCursor.hidden = false;
    dom.chartCursor.style.left = `${axis.x / scale}px`;

    const body = rows
      .map((row) => {
        const delta = row.change === null
          ? ''
          : `<span class="tooltip__delta delta delta--${deltaClass(row.change)}">${formatDelta(row.change)}</span>`;
        const note = row.carried ? `<span class="tooltip__note">取 ${row.date.slice(5)}</span>` : '';
        return `<div class="tooltip__row"><span class="tooltip__name">${escapeHtml(row.label)}</span>`
          + `<span class="tooltip__value">${formatPrice(row.value)}</span>${delta}${note}</div>`;
      })
      .join('');

    dom.chartTooltip.hidden = false;
    dom.chartTooltip.innerHTML = `<div class="tooltip__date">${axis.date}</div>${body}`;

    // 靠近右边缘时把 tooltip 翻到左侧，避免被裁掉
    dom.chartTooltip.classList.toggle('chart-tooltip--flip', axis.x / scale > rect.width * 0.55);

    return rows;
  };

  const indexFromClientX = (clientX) => {
    const model = dom.chart.__chartModel;
    if (!model?.dateAxis?.length) return -1;
    const scale = scaleOf(model);
    if (scale === null) return -1;
    const x = (clientX - dom.chart.getBoundingClientRect().left) * scale;
    if (!Number.isFinite(x)) return -1;
    const nearest = nearestByX(model.dateAxis, x);
    return nearest ? model.dateAxis.indexOf(nearest) : -1;
  };

  /* ---------- 实时补齐 ---------- */

  async function refreshLive({ force = false } = {}) {
    if (!snapshot) {
      await load();
      return;
    }
    if (!force && !deriveView(snapshot, state, new Date()).stale) return;
    setMeta('正在拉取最新数据…');
    dom.refreshBtn?.setAttribute('aria-busy', 'true');
    try {
      const rows = await fetchOilTable();
      // 与既有快照合并：累积历史、原油序列、涨跌口径全部保留
      snapshot = applyLiveUpdate(snapshot, rows);
      liveMode = true;
      render();
      announce('已更新到最新油价数据');
    } catch (error) {
      liveMode = false;
      render();
      // 上游金投网不允许浏览器跨域读取，这属于常态而不是故障：
      // 至少把可直连的实时原油刷出来，并告诉用户挂牌价该怎么更新。
      await refreshExtras();
      setMeta(
        '国内挂牌价上游禁跨域，浏览器取不到 · 已刷新实时原油 · 挂牌价请点击「立即更新」由 CI 重新抓取',
        'stale',
      );
      announce('国内挂牌价需由 CI 抓取，已刷新实时原油部分');
    } finally {
      dom.refreshBtn?.removeAttribute('aria-busy');
    }
  }

  async function refreshExtras() {
    const extra = { nextWindow: null, crude: null };
    // 辅助端点直接复用 CI 抓取层（含重试与 GBK 解码），失败时回退快照值
    try {
      const nearTime = await fetchNearTime();
      extra.nextWindow = nearTime?.nextWindow ?? null;
    } catch {
      /* 用快照里的值 */
    }
    try {
      extra.crude = await fetchCrudeSpot();
      liveCrudeAt = new Date().toISOString();
    } catch {
      /* 用快照里的值 */
    }
    if (snapshot) {
      const view = deriveView(snapshot, state, new Date());
      renderExtras(view, extra);
      applyMeta(view);
    }
  }

  async function locateRegion() {
    setMeta('正在定位省份…');
    try {
      const response = await fetch(IP_GEO);
      const info = await response.json();
      // ipinfo 返回英文省名（如 Beijing），需要映射到快照里的中文省名
      const match = matchRegionName(info.region, snapshot ? Object.keys(snapshot.regions) : []);
      if (match) {
        state.regionKey = match;
        dom.regionSelect.value = match;
        render();
        syncUrl();
        announce(`已切换到 ${match}`);
      } else {
        setMeta('未识别到省份，请手动选择');
        announce('未识别到省份，请手动选择');
      }
    } catch {
      setMeta('定位失败，请手动选择省份');
      announce('定位失败，请手动选择省份');
    }
  }

  function setupThemeToggle() {
    const root = document.documentElement;
    dom.themeToggle?.addEventListener('click', () => {
      // dark / light 二态切换：配色由 html[data-theme] 决定
      const current = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const next = current === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      // meta 只影响浏览器原生控件（滚动条、表单框），配色本身不再依赖它
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.content = next;
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* 存不下就算了，主题仍然生效 */
      }
      // 图表颜色是渲染时写进 SVG 的，换主题后要按新 token 重画一次
      if (snapshot) renderChartFor(deriveView(snapshot, state, new Date()));
      announce(`已切换到${next === 'dark' ? '深色' : '浅色'}主题`);
    });
  }

  async function load() {
    try {
      const response = await fetch(SNAPSHOT_URL, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      snapshot = await response.json();
      populateRegions();
      // hash 里的省份可能不存在（手改链接 / 快照更新），回退到全国
      if (state.regionKey !== 'national' && !snapshot.regions?.[state.regionKey]) {
        state.regionKey = 'national';
      }
      dom.regionSelect.value = state.regionKey;
      syncControls();
      render();
      // 实时补齐：原油（腾讯行情）浏览器可直连，直接刷；
      // 国内挂牌价上游禁跨域，只能靠 CI 快照，别在加载时白跑一次注定失败的请求
      refreshExtras();
    } catch (error) {
      setMeta(`数据加载失败：${error.message}`, 'error');
      dom.priceCards.replaceChildren();
      const message = document.createElement('p');
      message.className = 'placeholder';
      message.textContent = '暂时无法加载油价数据，请稍后重试。';
      dom.priceCards.append(message);
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'icon-btn icon-btn--text';
      retry.textContent = '重试';
      retry.addEventListener('click', () => window.location.reload());
      dom.priceCards.append(retry);
    }
  }

  /** 把状态回填到控件上（hash 恢复 / 快照到手后都要走一遍）。 */
  function syncControls() {
    const range = dom.rangeTabs.querySelector(`input[data-range="${state.rangeKey}"]`);
    if (range) range.checked = true;
    for (const input of dom.gradeChips.querySelectorAll('input[data-grade]')) {
      input.checked = state.grades.includes(input.value);
    }
    dom.overlayToggle.checked = state.overlay;
    if (dom.regionSearch) dom.regionSearch.value = state.search;
  }

  /** 至少保留一个标号：图表不能空着。 */
  function readGrades() {
    const checked = [...dom.gradeChips.querySelectorAll('input[data-grade]:checked')].map((input) => input.value);
    if (checked.length) {
      state.grades = checked;
      return;
    }
    // 全被取消 → 把最后一个点回来，并让控件显示为勾选
    const last = state.grades[state.grades.length - 1] ?? 'p92';
    const input = dom.gradeChips.querySelector(`input[data-grade="${last}"]`);
    if (input) input.checked = true;
    state.grades = [last];
    announce('至少要保留一个标号');
  }

  /* ---------- 事件绑定 ---------- */

  dom.regionSelect?.addEventListener('change', (event) => {
    state.regionKey = event.target.value;
    render();
    syncUrl();
  });

  dom.gradeChips?.addEventListener('change', () => {
    readGrades();
    render();
    syncUrl();
  });

  dom.rangeTabs?.addEventListener('change', () => {
    const range = dom.rangeTabs.querySelector('input[data-range]:checked');
    if (range) state.rangeKey = range.value;
    render();
    syncUrl();
  });

  dom.overlayToggle?.addEventListener('change', () => {
    state.overlay = dom.overlayToggle.checked;
    render();
    syncUrl();
  });

  // 图例：点击即切换标号 / Brent 叠加
  dom.legend?.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;

    if (button.dataset.series === 'brent') {
      state.overlay = !state.overlay;
      dom.overlayToggle.checked = state.overlay;
      render();
      syncUrl();
      announce(state.overlay ? '已叠加 Brent 原油' : '已关闭 Brent 叠加');
      return;
    }

    const grade = button.dataset.grade;
    if (!grade) return;
    const set = new Set(state.grades);
    if (set.has(grade)) {
      if (set.size === 1) {
        announce('至少要保留一个标号');
        return;
      }
      set.delete(grade);
    } else {
      set.add(grade);
    }
    state.grades = [...set];
    syncControls();
    render();
    syncUrl();
  });

  // 对比表：点击行切换省份；点击表头排序
  dom.regionTbody?.addEventListener('click', (event) => {
    // 整行可点（文案写的就是"点击行切换当前省份"），不只是省份名那个按钮
    const row = event.target.closest('tr[data-region]');
    if (!row) return;
    // 拖选表格里的数字时不误触切换
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    const regionKey = row.dataset.region;
    if (state.regionKey === regionKey) return;
    state.regionKey = regionKey;
    dom.regionSelect.value = regionKey;
    render();
    syncUrl();
    announce(`已切换到 ${regionKey === 'national' ? '全国参考均价' : regionKey}`);
  });

  dom.regionTable?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-sort]');
    if (!button) return;
    const key = button.dataset.sort;
    if (state.sort !== key) {
      state.sort = key;
      state.dir = 'asc';
    } else {
      const next = SORT_CYCLE[(SORT_CYCLE.indexOf(state.dir) + 1) % SORT_CYCLE.length];
      state.sort = next === 'default' ? 'default' : key;
      state.dir = 'asc';
    }
    renderTable(deriveView(snapshot, state, new Date()));
    syncUrl();
  });

  dom.regionSearch?.addEventListener('input', (event) => {
    state.search = event.target.value;
    renderTable(deriveView(snapshot, state, new Date()));
    syncUrl();
  });

  dom.locateBtn?.addEventListener('click', locateRegion);

  dom.copyLinkBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      announce('已复制当前视图链接');
    } catch {
      announce('复制失败，请手动复制地址栏链接');
    }
  });

  dom.refreshBtn?.addEventListener('click', () => {
    announce('正在刷新…');
    refreshLive({ force: true });
  });

  // 图表十字线：指针
  dom.chart.addEventListener('pointermove', (event) => {
    const index = indexFromClientX(event.clientX);
    if (index < 0) return;
    showAt(index);
  });
  dom.chart.addEventListener('pointerleave', hideTooltip);
  dom.chart.addEventListener('pointercancel', hideTooltip);

  // 图表十字线：键盘（左右键逐个调价窗口浏览）
  const wrap = dom.chart.parentElement;
  wrap?.addEventListener('keydown', (event) => {
    const model = dom.chart.__chartModel;
    if (!model?.dateAxis?.length) return;
    const last = model.dateAxis.length - 1;
    let next = activeIndex;
    if (event.key === 'ArrowLeft') next = activeIndex <= 0 ? 0 : activeIndex - 1;
    else if (event.key === 'ArrowRight') next = activeIndex < 0 ? 0 : Math.min(last, activeIndex + 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else if (event.key === 'Escape') {
      hideTooltip();
      return;
    } else return;

    event.preventDefault();
    const rows = showAt(next);
    if (rows) {
      announce(`${model.dateAxis[next].date}：${rows.map((row) => `${row.label} ${formatPrice(row.value)}`).join('，')}`);
    }
  });
  wrap?.addEventListener('blur', hideTooltip);

  // 区块导航：滚动时高亮当前区块
  const navLinks = [...document.querySelectorAll('.sectionnav a[data-nav]')];
  const navSections = navLinks
    .map((link) => document.getElementById(link.dataset.nav))
    .filter(Boolean);
  let navFrame = 0;
  const updateNav = () => {
    navFrame = 0;
    if (!navSections.length) return;
    const offset = 150;
    let current = navSections[0];
    for (const section of navSections) {
      if (section.getBoundingClientRect().top - offset <= 0) current = section;
    }
    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4) {
      current = navSections[navSections.length - 1];
    }
    for (const link of navLinks) {
      if (link.dataset.nav === current.id) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  };
  const scheduleNav = () => {
    if (navFrame) return;
    navFrame = window.requestAnimationFrame(updateNav);
  };
  window.addEventListener('scroll', scheduleNav, { passive: true });
  window.addEventListener('resize', scheduleNav);
  updateNav();

  setupThemeToggle();

  if (typeof ResizeObserver !== 'undefined') {
    let resizeFrame = 0;
    const observer = new ResizeObserver(() => {
      if (resizeFrame) return;
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = 0;
        if (snapshot) renderChartFor(deriveView(snapshot, state, new Date()));
      });
    });
    observer.observe(dom.chart);
  }

  load();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
}

export { formatStamp, GRADE_COLORS };
