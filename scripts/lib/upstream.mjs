/**
 * 上游抓取层：金投网 cngold / jijinhao / 腾讯财经。
 *
 * 实测要点（2026-11-26）：
 * - 上游会间歇性返回 405，且公司代理偶发在 ~490KB 处截断响应 → 必须重试 + 校验长度。
 * - 腾讯行情是 GBK 编码，Response.text() 按 UTF-8 解码会乱码 → 必须走 arrayBuffer + TextDecoder('gbk')。
 * - jijinhao 日 K 需要 Referer: https://quote.cngold.org/，否则 666。
 */

export const ENDPOINTS = {
  oilTable: 'https://datacenter.cngold.org/city_oil/all_price_by_year/',
  nearTime: 'https://datacenter.cngold.org/city_oil/near_time/',
  brentDaily: 'https://api.jijinhao.com/sQuoteCenter/kDataList.htm?code=JO_92272',
  crudeSpot: 'https://qt.gtimg.cn/q=hf_CL,hf_OIL',
  // 腾讯行情不可用时的 CI 侧备用源（需要 Referer，浏览器跨域不放行，仅作抓取兜底）
  crudeSpotSina: 'https://hq.sinajs.cn/list=hf_CL,hf_OIL',
  ipGeo: 'https://ipinfo.io/json',
};

/** 腾讯外盘品种名（字段 13）：名字不符说明上游换了品种，必须拒收。 */
export const CRUDE_EXPECTED = {
  hf_CL: '纽约原油',
  hf_OIL: '布伦特原油',
};

const TENCENT_FIELDS = 14;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const DEFAULT_BACKOFF_MS = [1000, 3000];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 带重试与完整性校验的抓取。
 * 非 2xx、超时、内容长度与 Content-Length 不符都算失败并重试。
 */
export async function fetchWithRetry(
  url,
  { headers = {}, retries = 2, backoffMs = DEFAULT_BACKOFF_MS, timeoutMs = 30000, fetchImpl } = {},
) {
  const doFetch = fetchImpl ?? globalThis.fetch;
  const attempts = retries + 1;
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let attemptError = null;
    try {
      const response = await doFetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        attemptError = new Error(`HTTP ${response.status} ${url}`);
      } else {
        const declared = response.headers.get('content-length');
        if (declared) {
          const actual = (await response.clone().arrayBuffer()).byteLength;
          if (Number(declared) !== actual) {
            attemptError = new Error(`响应被截断：声明 ${declared} 字节，实际 ${actual} 字节 ${url}`);
          }
        }
        if (!attemptError) return response;
      }
    } catch (error) {
      attemptError = error instanceof Error ? error : new Error(String(error));
    }
    lastError = attemptError;
    if (attempt < attempts - 1) {
      await sleep(backoffMs[Math.min(attempt, backoffMs.length - 1)]);
    }
  }
  throw lastError ?? new Error(`抓取失败 ${url}`);
}

/** 抓 JSON；解析失败也算失败并重试。 */
export async function fetchJson(url, options = {}) {
  const { retries = 2, backoffMs = DEFAULT_BACKOFF_MS, ...rest } = options;
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchWithRetry(url, { ...rest, retries: 0, backoffMs: [0] });
      const text = await response.text();
      return JSON.parse(text);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt < retries) await sleep(backoffMs[Math.min(attempt, backoffMs.length - 1)]);
    }
  }
  throw lastError ?? new Error(`JSON 抓取失败 ${url}`);
}

/** 抓 GBK 文本（腾讯行情）。 */
export async function fetchTextGbk(url, options = {}) {
  const response = await fetchWithRetry(url, { ...options, headers: { Accept: 'text/plain, */*', ...(options.headers ?? {}) } });
  const buffer = await response.arrayBuffer();
  return new TextDecoder('gbk').decode(buffer);
}

/** 全国各省 × 调价窗口的完整价格表。 */
export async function fetchOilTable(options = {}) {
  const payload = await fetchJson(ENDPOINTS.oilTable, {
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01' },
    ...options,
  });
  if (!payload || payload.returnCode !== 0) {
    throw new Error(`上游 returnCode 非 0：${payload?.message ?? '未知'}`);
  }
  if (!Array.isArray(payload.data)) {
    throw new Error('上游返回缺少 data 数组');
  }
  if (payload.data.length < 12) {
    throw new Error(`上游窗口数异常，仅 ${payload.data.length} 行（应至少 12 行）`);
  }
  // 逐行结构校验：缺省份 / 缺日期 / 日期格式漂移都会让 normalizeRows 静默丢行，
  // 宁可整轮失败保留旧快照，也不能让某省整段历史变成 null。
  const dates = new Set();
  const regions = new Set();
  for (const row of payload.data) {
    if (!row || typeof row !== 'object') throw new Error('上游行结构异常：存在非对象行');
    if (typeof row.regionName !== 'string' || !row.regionName) {
      throw new Error('上游行缺少 regionName');
    }
    if (typeof row.date !== 'string' || !DATE_RE.test(row.date)) {
      throw new Error(`上游行日期格式异常：${row.regionName} ${String(row.date)}`);
    }
    dates.add(row.date);
    regions.add(row.regionName);
  }
  if (dates.size < 12) {
    throw new Error(`上游窗口数异常，去重后仅 ${dates.size} 个日期（应至少 12 个）`);
  }
  if (regions.size < 31) {
    throw new Error(`上游省份数异常：仅 ${regions.size} 个（应为 31 个）`);
  }
  return payload.data;
}

/** 上次与下次调价窗口。 */
export async function fetchNearTime(options = {}) {
  const payload = await fetchJson(ENDPOINTS.nearTime, {
    headers: { Accept: 'application/json' },
    ...options,
  });
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  if (!rows.length) throw new Error('near_time 未返回窗口数据');
  const [first, second] = rows;
  if (!first?.date || !DATE_RE.test(first.date)) {
    throw new Error(`near_time 窗口日期格式异常：${String(first?.date)}`);
  }
  const change = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);
  let nextWindow = null;
  if (second) {
    if (!second.date || !DATE_RE.test(second.date)) {
      throw new Error(`near_time 下次窗口日期格式异常：${String(second.date)}`);
    }
    if (second.date <= first.date) {
      throw new Error(`near_time 窗口顺序异常：${first.date} → ${second.date}`);
    }
    nextWindow = {
      date: second.date,
      gasolineChange: change(second.gasolineChange),
      dieselChange: change(second.dieselChange),
    };
  }
  return { lastWindow: { date: first.date }, nextWindow };
}

function parseTencentCrude(text) {
  const pick = (symbol) => {
    const match = text.match(new RegExp(`v_${symbol}="([^"]*)"`));
    if (!match) throw new Error(`腾讯行情缺少 ${symbol}`);
    const fields = match[1].split(',');
    if (fields.length !== TENCENT_FIELDS) {
      throw new Error(`腾讯行情 ${symbol} 字段数异常：${fields.length}（应为 ${TENCENT_FIELDS}）`);
    }
    const expected = CRUDE_EXPECTED[symbol];
    if (fields[13] !== expected) {
      throw new Error(`腾讯行情 ${symbol} 品种名不符：「${fields[13]}」，应为「${expected}」`);
    }
    if (!DATE_RE.test(fields[12])) {
      throw new Error(`腾讯行情 ${symbol} 日期格式异常：${fields[12]}`);
    }
    const price = Number(fields[0]);
    const high = Number(fields[4]);
    const low = Number(fields[5]);
    const prevClose = Number(fields[7]);
    if (!(price > 0)) throw new Error(`腾讯行情 ${symbol} 现价非法：${fields[0]}`);
    if (!(high >= low)) throw new Error(`腾讯行情 ${symbol} 最高/最低颠倒`);
    if (!(prevClose > 0)) throw new Error(`腾讯行情 ${symbol} 昨收非法：${fields[7]}`);
    const changePercent = Number(fields[1]);
    if (!Number.isFinite(changePercent)) throw new Error(`腾讯行情 ${symbol} 涨跌幅非法：${fields[1]}`);
    return {
      price,
      changePercent,
      time: `${fields[12]} ${fields[6]}`,
    };
  };
  const cl = pick('hf_CL');
  const oil = pick('hf_OIL');
  return {
    wti: cl.price,
    brent: oil.price,
    wtiChange: cl.changePercent,
    brentChange: oil.changePercent,
    time: cl.time,
    source: 'tencent',
  };
}

/**
 * 新浪外盘备用解析（GBK，CI 兜底）。
 * 字段布局与腾讯不同：新浪 [1] 不是涨跌幅，涨跌幅要由现价与昨收自算。
 */
function parseSinaCrude(text) {
  const pick = (symbol) => {
    const match = text.match(new RegExp(`var hq_str_${symbol}="([^"]*)"`));
    if (!match || !match[1]) throw new Error(`新浪行情缺少 ${symbol}`);
    const fields = match[1].split(',');
    if (fields.length < 14) {
      throw new Error(`新浪行情 ${symbol} 字段数异常：${fields.length}`);
    }
    const expected = CRUDE_EXPECTED[symbol];
    if (fields[13] !== expected) {
      throw new Error(`新浪行情 ${symbol} 品种名不符：「${fields[13]}」，应为「${expected}」`);
    }
    if (!DATE_RE.test(fields[12])) {
      throw new Error(`新浪行情 ${symbol} 日期格式异常：${fields[12]}`);
    }
    const price = Number(fields[0]);
    const high = Number(fields[4]);
    const low = Number(fields[5]);
    const prevClose = Number(fields[7]);
    if (!(price > 0)) throw new Error(`新浪行情 ${symbol} 现价非法：${fields[0]}`);
    if (!(high >= low)) throw new Error(`新浪行情 ${symbol} 最高/最低颠倒`);
    if (!(prevClose > 0)) throw new Error(`新浪行情 ${symbol} 昨收非法：${fields[7]}`);
    return {
      price,
      changePercent: Math.round(((price - prevClose) / prevClose) * 10000) / 100,
      time: `${fields[12]} ${fields[6]}`,
    };
  };
  const cl = pick('hf_CL');
  const oil = pick('hf_OIL');
  return {
    wti: cl.price,
    brent: oil.price,
    wtiChange: cl.changePercent,
    brentChange: oil.changePercent,
    time: cl.time,
    source: 'sina',
  };
}

/**
 * 国际原油现价（WTI / Brent）。
 * 主源腾讯行情（浏览器可直连、带 CORS）；失败时用新浪外盘兜底（CI 侧可带 Referer）。
 */
export async function fetchCrudeSpot(options = {}) {
  let primaryError;
  try {
    const text = await fetchTextGbk(ENDPOINTS.crudeSpot, options);
    return parseTencentCrude(text);
  } catch (error) {
    primaryError = error;
  }
  try {
    const text = await fetchTextGbk(ENDPOINTS.crudeSpotSina, {
      ...options,
      headers: { Referer: 'https://finance.sina.com.cn/', ...(options.headers ?? {}) },
    });
    return parseSinaCrude(text);
  } catch (fallbackError) {
    const primary = primaryError instanceof Error ? primaryError.message : String(primaryError);
    const fallback = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
    throw new Error(`原油现价抓取失败：腾讯（${primary}）；新浪（${fallback}）`);
  }
}

/** Brent 日 K 序列（[[YYYY-MM-DD, close], ...]），按日期升序、同日保留后出现的一条。 */
export async function fetchBrentDaily(options = {}) {
  const text = await fetchWithRetry(ENDPOINTS.brentDaily, {
    headers: { Referer: 'https://quote.cngold.org/', Accept: 'application/json, text/javascript, */*' },
    ...options,
  }).then((res) => res.text());

  const match = text.match(/=\s*(\{[\s\S]*\})\s*;?\s*$/);
  if (!match) throw new Error('jijinhao 日 K 响应格式异常');
  const payload = JSON.parse(match[1]);
  const series = payload?.data?.[0];
  if (!Array.isArray(series) || !series.length) throw new Error('jijinhao 日 K 数据为空');
  const byDay = new Map();
  for (const bar of series) {
    if (!bar || typeof bar.day !== 'string') continue;
    const day = bar.day.replaceAll('/', '-');
    const close = Number(bar.close);
    if (!DATE_RE.test(day) || !Number.isFinite(close) || close <= 0) continue;
    byDay.set(day, close);
  }
  const rows = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (!rows.length) throw new Error('jijinhao 日 K 无有效数据');
  return rows;
}
