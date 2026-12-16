/**
 * 前端纯逻辑：区间切片、平滑曲线路径、格式化、空态判定。
 * 纯 ESM、无 DOM 依赖 —— node 与浏览器共用同一份实现。
 */

/** 时间区间（天）。 */
export const RANGES = { week: 7, month: 30, year: 365 };

/** 快照过期阈值（小时）。 */
export const STALE_HOURS = 6;

/**
 * 按北京时间零点解析 YYYY-MM-DD。
 * 直接 new Date('2026-11-13') 会按 UTC 解析，日期会整体前移一天。
 */
export function parseDateOnly(value) {
  return new Date(`${value}T00:00:00+08:00`);
}

/**
 * 取区间的下标范围。
 * - rangeStartIdx：区间内第一个窗口的下标（区间内没有窗口时为 dates.length）
 * - startIdx：图表起点，比 rangeStartIdx 早一个窗口 —— 曲线需要区间前的那个点作为起始段，趋势才完整
 */
export function selectRange(dates, rangeKey, now) {
  const days = RANGES[rangeKey] ?? RANGES.month;
  const cutoff = now.getTime() - days * 86400000;
  let rangeStartIdx = dates.length;
  for (let i = 0; i < dates.length; i += 1) {
    if (parseDateOnly(dates[i]).getTime() >= cutoff) {
      rangeStartIdx = i;
      break;
    }
  }
  const startIdx = rangeStartIdx === 0 ? 0 : Math.max(0, rangeStartIdx - 1);
  return { startIdx, endIdx: dates.length - 1, rangeStartIdx };
}

/** 截取区间内的价格序列，保持与日期对齐。 */
export function sliceSeries(dates, prices, startIdx, endIdx) {
  const out = [];
  for (let i = Math.max(0, startIdx); i <= Math.min(endIdx, dates.length - 1); i += 1) {
    out.push([dates[i], prices?.[i] ?? null]);
  }
  return out;
}

/**
 * 平滑曲线路径（Fritsch–Carlson 单调三次插值 → 三次贝塞尔）：
 * - 调价点稀疏时比阶梯线好看，且单调约束保证陡变处不过冲、不产生数据里不存在的假峰
 * - 平价数据退化为直线；空值处断开成新的一段
 * 注意：曲线只是趋势的视觉连接，真实数据点由图表上的圆点标记。
 */
export function buildSmoothPath(points, x, y) {
  const segments = [];
  let current = null;
  for (const [date, value] of points) {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      current = null;
      continue;
    }
    const point = [x(date), y(value)];
    if (current === null) {
      current = [point];
      segments.push(current);
    } else {
      current.push(point);
    }
  }

  const round = (n) => Math.round(n * 100) / 100;
  const parts = [];
  for (const segment of segments) {
    if (segment.length === 0) continue;
    parts.push(`M${round(segment[0][0])} ${round(segment[0][1])}`);
    if (segment.length === 1) continue;

    const n = segment.length;
    const dx = [];
    const slope = [];
    for (let i = 0; i < n - 1; i += 1) {
      dx[i] = segment[i + 1][0] - segment[i][0];
      slope[i] = (segment[i + 1][1] - segment[i][1]) / dx[i];
    }
    const tangent = new Array(n);
    tangent[0] = slope[0];
    tangent[n - 1] = slope[n - 2];
    for (let i = 1; i < n - 1; i += 1) {
      if (slope[i - 1] * slope[i] <= 0) {
        tangent[i] = 0;
      } else {
        tangent[i] = (slope[i - 1] + slope[i]) / 2;
      }
    }
    // Fritsch–Carlson 防过冲：切向量限制在 3 倍局部斜率内
    for (let i = 0; i < n - 1; i += 1) {
      const limit = 3 * Math.abs(slope[i]);
      if (Math.abs(tangent[i]) > limit) tangent[i] = Math.sign(tangent[i]) * limit;
      if (Math.abs(tangent[i + 1]) > limit) tangent[i + 1] = Math.sign(tangent[i + 1]) * limit;
    }

    for (let i = 0; i < n - 1; i += 1) {
      const h = dx[i];
      const c1x = segment[i][0] + h / 3;
      const c1y = segment[i][1] + (tangent[i] * h) / 3;
      const c2x = segment[i + 1][0] - h / 3;
      const c2y = segment[i + 1][1] - (tangent[i + 1] * h) / 3;
      parts.push(
        `C${round(c1x)} ${round(c1y)}, ${round(c2x)} ${round(c2y)}, ${round(segment[i + 1][0])} ${round(segment[i + 1][1])}`,
      );
    }
  }
  return parts.join(' ');
}

/**
 * 阶梯线路径（step-after）：先水平延伸到本次的 x，再垂直跳到新价。
 *
 * **国内零售价在调价日跳变、期间保持不变**，用阶梯线才是诚实的画法 ——
 * 平滑插值会在两次调价之间画出不存在的中间价，看起来像"一直在跌"。
 * （spec §9.2 的明确要求；旧实现用的是平滑曲线。）
 *
 * endX：最后一段延伸到该 x，表示"当前价一直保持到此刻"。
 */
export function buildStepPath(points, x, y, endX = null) {
  const segments = [];
  let current = null;
  for (const [date, value] of points) {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      current = null;
      continue;
    }
    const point = [x(date), y(value)];
    if (current === null) {
      current = [point];
      segments.push(current);
    } else {
      current.push(point);
    }
  }

  const round = (n) => Math.round(n * 100) / 100;
  const parts = [];
  for (let s = 0; s < segments.length; s += 1) {
    const segment = segments[s];
    if (!segment.length) continue;
    const first = segment[0];
    parts.push(`M${round(first[0])} ${round(first[1])}`);
    for (let i = 1; i < segment.length; i += 1) {
      const cur = segment[i];
      parts.push(`H${round(cur[0])}`);
      parts.push(`V${round(cur[1])}`);
    }
    if (endX !== null && s === segments.length - 1) {
      const last = segment[segment.length - 1];
      if (endX > last[0]) parts.push(`H${round(endX)}`);
    }
  }
  return parts.join(' ');
}

/**
 * 区间统计：首尾、涨跌、最高、最低、点数。
 * points 形如 [[date, value], ...]，空值跳过；一个有效点都没有时返回 null。
 */
export function summarizeSeries(points) {
  const valid = (points ?? []).filter(([, value]) => Number.isFinite(value));
  if (valid.length === 0) return null;

  let high = valid[0];
  let low = valid[0];
  for (const point of valid) {
    if (point[1] > high[1]) high = point;
    if (point[1] < low[1]) low = point;
  }

  const first = valid[0];
  const last = valid[valid.length - 1];
  const hasRange = valid.length > 1;
  const change = hasRange ? last[1] - first[1] : null;
  const changePercent = hasRange && first[1] !== 0 ? change / first[1] : null;

  return {
    first,
    last,
    high: { date: high[0], value: high[1] },
    low: { date: low[0], value: low[1] },
    change,
    changePercent,
    count: valid.length,
  };
}

/** 当前价：最后一个有效值。 */
export function currentPrice(prices) {
  if (!Array.isArray(prices)) return null;
  for (let i = prices.length - 1; i >= 0; i -= 1) {
    const value = prices[i];
    if (value !== null && value !== undefined && Number.isFinite(value)) return value;
  }
  return null;
}

/** 最近一次价格变化的窗口（跳过"不调价"窗口）。 */
export function latestAdjustment(prices, dates) {
  if (!Array.isArray(prices)) return null;
  for (let i = prices.length - 1; i >= 1; i -= 1) {
    const cur = prices[i];
    const prev = prices[i - 1];
    if (cur === null || cur === undefined || prev === null || prev === undefined) continue;
    if (cur === prev) continue;
    return { date: dates[i], delta: Math.round((cur - prev) * 100) / 100 };
  }
  return null;
}

/** 价格格式化：两位小数，空值显示破折号。 */
export function formatPrice(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(2);
}

/** 涨跌格式化：带 ↑/↓，不单靠颜色表达。 */
export function formatDelta(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (value > 0) return `↑${value.toFixed(2)}`;
  if (value < 0) return `↓${Math.abs(value).toFixed(2)}`;
  return '持平';
}

/**
 * 涨跌幅格式化。ratio 是**比率**（0.0256 = 2.56%），展示时 ×100。
 * 正数带 + 号；空值显示破折号。
 */
export function formatPercent(ratio, digits = 2) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
  const percent = ratio * 100;
  const sign = percent > 0 ? '+' : '';
  return `${sign}${percent.toFixed(digits)}%`;
}

/** 涨跌对应的语义类名。 */
export function deltaClass(value) {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

/** 快照是否过期。 */
export function isStale(generatedAt, now, hours = STALE_HOURS) {
  if (!generatedAt) return true;
  const stamp = Date.parse(generatedAt);
  if (Number.isNaN(stamp)) return true;
  return now.getTime() - stamp > hours * 3600000;
}

/** 区间内是否发生过调价（用于"本区间无调价"提示）。 */
export function hasAdjustmentInRange(dates, prices, startIdx, endIdx) {
  if (!Array.isArray(prices)) return false;
  for (let i = Math.max(1, startIdx); i <= Math.min(endIdx, prices.length - 1); i += 1) {
    const cur = prices[i];
    const prev = prices[i - 1];
    if (cur === null || cur === undefined || prev === null || prev === undefined) continue;
    if (cur !== prev) return true;
  }
  return false;
}

/** 图表十字线用：找横坐标离 x 最近的数据点。 */
export function nearestByX(items, x) {
  if (!Array.isArray(items) || items.length === 0) return null;
  let best = null;
  let bestDistance = Infinity;
  for (const item of items) {
    if (item === null || item === undefined || !Number.isFinite(item.x)) continue;
    const distance = Math.abs(item.x - x);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = item;
    }
  }
  return best;
}

/**
 * 把 ISO 时间戳格式化成北京时间「MM-DD HH:MM」。
 */
export function formatBeijingStamp(value) {
  if (!value) return '未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return get('month') + '-' + get('day') + ' ' + get('hour') + ':' + get('minute');
}

/** 「3 小时前」这类相对时间；无法解析时返回空串。 */
export function ageText(value, now = Date.now()) {
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return '';
  const minutes = Math.floor(Math.max(0, now - t) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + ' 小时前';
  return Math.floor(hours / 24) + ' 天前';
}

/**
 * 最近 N 次真实调价（跳过价格未变化的「不调价」窗口）。
 * 幅度 = 该窗口价格 − 上一窗口价格（元/升），缺前值或非有限值的标号不出现在 changes 里。
 */
export function recentAdjustments(dates, region, limit = 8) {
  const grades = ['p92', 'p95', 'p98', 'p0'];
  const out = [];
  if (!Array.isArray(dates)) return out;
  for (let i = dates.length - 1; i >= 1; i -= 1) {
    const changes = {};
    let changed = false;
    for (const grade of grades) {
      const cur = region?.[grade]?.[i];
      const prev = region?.[grade]?.[i - 1];
      if (!Number.isFinite(cur) || !Number.isFinite(prev) || cur === prev) continue;
      changes[grade] = Math.round((cur - prev) * 100) / 100;
      changed = true;
    }
    if (!changed) continue;
    out.push({ date: dates[i], changes });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 数据源健康说明：只列非 ok 的辅助源（主价格表失败时整轮已中止，不会走到这里）。
 * 返回空串表示所有源都正常。
 */
export function describeSourceHealth(sourceStatus) {
  if (!sourceStatus || typeof sourceStatus !== 'object') return '';
  const labels = { nearTime: '下次调价', crude: '国际原油', brentDaily: 'Brent 日线' };
  const degraded = Object.entries(sourceStatus)
    .filter(([key, value]) => key !== 'oilTable' && value !== 'ok')
    .map(([key, value]) => `${labels[key] ?? key}${value === 'fallback' ? '沿用旧值' : '缺失'}`);
  return degraded.join('、');
}

/**
 * 数据新鲜度说明：把「浏览器能实时补齐的部分」和「只能靠 CI 快照的部分」分开讲。
 *
 * - 原油走腾讯行情，浏览器可直连 → 标「实时」
 * - 国内挂牌价来自金投网，跨域被浏览器拦下 → 只能靠 CI 快照 → 标「快照（N 小时前）」
 *
 * checkedAt 是最近一次成功校验上游的时刻；generatedAt 是数据内容真正更新的时刻。
 * 过期判定看 checkedAt —— 只要 CI 还在按时校验，快照就不算陈旧。
 *
 * @param {{snapshotAt?: string, checkedAt?: string, liveAt?: string|null, now?: number}} input
 * @returns {{text: string, state: 'ok'|'stale'|'live'}}
 */
export function describeFreshness({ snapshotAt, checkedAt = null, liveAt = null, now = new Date() } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const snapStamp = formatBeijingStamp(snapshotAt);
  const checkSource = checkedAt ?? snapshotAt;
  const checkStamp = formatBeijingStamp(checkSource);
  const age = ageText(checkSource, nowMs);
  const stale = isStale(checkSource, nowDate, STALE_HOURS);
  const checkNote = checkedAt && checkedAt !== snapshotAt ? ` · 校验于 ${checkStamp}` : '';
  if (liveAt) {
    return {
      text: '原油实时 ' + formatBeijingStamp(liveAt) + ' · 挂牌价快照 ' + snapStamp + checkNote + (age ? '（' + age + '）' : ''),
      state: stale ? 'stale' : 'live',
    };
  }
  return {
    text: '数据更新于 ' + snapStamp + checkNote + (age ? '（' + age + '）' : ''),
    state: stale ? 'stale' : 'ok',
  };
}
