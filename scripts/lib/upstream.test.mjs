import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENDPOINTS,
  fetchWithRetry,
  fetchTextGbk,
  fetchOilTable,
  fetchNearTime,
  fetchCrudeSpot,
  fetchBrentDaily,
} from './upstream.mjs';

const GBK_BULEN = Buffer.from([0xb2, 0xbc, 0xc2, 0xd7]); // "布伦" 的 GBK 字节
const GBK_NAME = {
  纽约原油: Buffer.from('c5a6d4bcd4add3cd', 'hex'),
  布伦特原油: Buffer.from('b2bcc2d7ccd8d4add3cd', 'hex'),
};

/** 拼一段腾讯/新浪外盘 GBK 响应行：head 为前 13 个字段（截至日期），name 用 GBK 字节。 */
function gbkQuoteLine(prefix, head, name) {
  return Buffer.concat([
    Buffer.from(`${prefix}${head},`),
    GBK_NAME[name] ?? Buffer.from(name),
    Buffer.from('";\n'),
  ]);
}

const TENCENT_CL_HEAD = '84.13,0.54,84.17,84.19,85.23,83.64,16:20:00,83.68,84.09,0,10,5,2026-11-26';
const TENCENT_OIL_HEAD = '90.87,0.25,90.92,90.93,92.08,90.36,16:20:00,90.64,90.69,0,2,4,2026-11-26';
const SINA_CL_HEAD = '84.13,,84.17,84.19,85.23,83.64,16:20:00,83.68,84.09,0,10,5,2026-11-26';
const SINA_OIL_HEAD = '90.87,,90.92,90.93,92.08,90.36,16:20:00,90.64,90.69,0,2,4,2026-11-26';

function jsonResponse(body, init = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

test('ENDPOINTS 指向实测可用的四个上游端点', () => {
  assert.equal(ENDPOINTS.oilTable, 'https://datacenter.cngold.org/city_oil/all_price_by_year/');
  assert.equal(ENDPOINTS.nearTime, 'https://datacenter.cngold.org/city_oil/near_time/');
  assert.equal(ENDPOINTS.brentDaily, 'https://api.jijinhao.com/sQuoteCenter/kDataList.htm?code=JO_92272');
  assert.equal(ENDPOINTS.crudeSpot, 'https://qt.gtimg.cn/q=hf_CL,hf_OIL');
});

test('fetchWithRetry: 首次 405 后重试成功', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return calls === 1 ? new Response('nope', { status: 405 }) : jsonResponse({ ok: true });
  };
  const res = await fetchWithRetry('https://example.test/x', { fetchImpl, backoffMs: [1, 1] });
  assert.equal(res.status, 200);
  assert.equal(calls, 2);
});

test('fetchWithRetry: 连续失败时抛错且错误信息含状态码', async () => {
  const fetchImpl = async () => new Response('nope', { status: 405 });
  await assert.rejects(
    () => fetchWithRetry('https://example.test/x', { fetchImpl, backoffMs: [1, 1] }),
    /405/,
  );
});

test('fetchWithRetry: 超时也计入重试次数', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new DOMException('timeout', 'TimeoutError');
  };
  await assert.rejects(() => fetchWithRetry('https://example.test/x', { fetchImpl, retries: 2, backoffMs: [1, 1] }));
  assert.equal(calls, 3);
});

test('fetchWithRetry: 实际长度与 Content-Length 不符视为截断并重试', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response('{"data":[1]}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-length': '999999' },
    });
  };
  await assert.rejects(() => fetchWithRetry('https://example.test/x', { fetchImpl, backoffMs: [1, 1] }));
  assert.equal(calls, 3);
});

test('fetchTextGbk: 用 GBK 解码而不是 UTF-8', async () => {
  const fetchImpl = async () => new Response(GBK_BULEN, { status: 200 });
  const text = await fetchTextGbk('https://example.test/gbk', { fetchImpl });
  assert.equal(text, '布伦');
});

test('fetchOilTable: 返回上游 data 数组', async () => {
  const rows = [];
  for (let p = 0; p < 31; p += 1) {
    for (let i = 0; i < 12; i += 1) {
      rows.push({
        regionId: p + 1,
        regionName: `省${p + 1}`,
        date: `2026-01-${String(i + 1).padStart(2, '0')}`,
        n92: 8.37,
      });
    }
  }
  const fetchImpl = async () => jsonResponse({ returnCode: 0, data: rows });
  const result = await fetchOilTable({ fetchImpl });
  assert.deepEqual(result, rows);
});

test('fetchOilTable: returnCode 非 0 时抛错', async () => {
  const fetchImpl = async () => jsonResponse({ returnCode: 1, message: 'error' });
  await assert.rejects(() => fetchOilTable({ fetchImpl }), /returnCode/);
});

test('fetchOilTable: 行数不足 12 视为历史断裂并抛错', async () => {
  const fetchImpl = async () => jsonResponse({ returnCode: 0, data: [{ regionId: 2 }] });
  await assert.rejects(() => fetchOilTable({ fetchImpl }), /12/);
});

test('fetchOilTable: 省份数不足 31 或行缺日期时抛错（防静默丢省）', async () => {
  const rows = Array.from({ length: 24 }, (_, i) => ({
    regionId: 2,
    regionName: '北京市',
    date: `2026-01-${String((i % 12) + 1).padStart(2, '0')}`,
  }));
  const fewerProvinces = async () => jsonResponse({ returnCode: 0, data: rows });
  await assert.rejects(() => fetchOilTable({ fetchImpl: fewerProvinces }), /31/);

  const fullRows = [];
  for (let p = 0; p < 31; p += 1) {
    for (let i = 0; i < 12; i += 1) {
      fullRows.push({
        regionId: p + 1,
        regionName: `省${p + 1}`,
        date: `2026-01-${String(i + 1).padStart(2, '0')}`,
      });
    }
  }
  const badRows = fullRows.map((row, i) => (i === 0 ? { ...row, date: '2026/01/01' } : row));
  const badDate = async () => jsonResponse({ returnCode: 0, data: badRows });
  await assert.rejects(() => fetchOilTable({ fetchImpl: badDate }), /日期格式/);
});

test('fetchNearTime: 解析上次与下次调价窗口', async () => {
  const fetchImpl = async () =>
    jsonResponse({
      returnCode: 0,
      data: [
        { date: '2026-11-13', gasolineChange: null, dieselChange: null },
        { date: '2026-11-27', gasolineChange: -440, dieselChange: -425 },
      ],
    });
  const result = await fetchNearTime({ fetchImpl });
  assert.deepEqual(result, {
    lastWindow: { date: '2026-11-13' },
    nextWindow: { date: '2026-11-27', gasolineChange: -440, dieselChange: -425 },
  });
});

test('fetchNearTime: 只有一行时 nextWindow 为 null', async () => {
  const fetchImpl = async () => jsonResponse({ returnCode: 0, data: [{ date: '2026-11-13' }] });
  const result = await fetchNearTime({ fetchImpl });
  assert.equal(result.nextWindow, null);
  assert.equal(result.lastWindow.date, '2026-11-13');
});

test('fetchCrudeSpot: 解析 WTI 与 Brent 现价', async () => {
  const body = Buffer.concat([
    gbkQuoteLine('v_hf_CL="', TENCENT_CL_HEAD, '纽约原油'),
    gbkQuoteLine('v_hf_OIL="', TENCENT_OIL_HEAD, '布伦特原油'),
  ]);
  const fetchImpl = async () => new Response(body, { status: 200 });
  const result = await fetchCrudeSpot({ fetchImpl });
  assert.equal(result.wti, 84.13);
  assert.equal(result.brent, 90.87);
  assert.equal(result.wtiChange, 0.54);
  assert.equal(result.brentChange, 0.25);
  assert.match(result.time, /2026-11-26/);
  assert.match(result.time, /16:20:00/);
  assert.equal(result.source, 'tencent');
});

test('fetchCrudeSpot: 品种名不符时抛错（防上游换品种）', async () => {
  const body = Buffer.concat([
    gbkQuoteLine('v_hf_CL="', TENCENT_CL_HEAD, '伦敦金'),
    gbkQuoteLine('v_hf_OIL="', TENCENT_OIL_HEAD, '布伦特原油'),
  ]);
  const fetchImpl = async () => new Response(body, { status: 200 });
  await assert.rejects(() => fetchCrudeSpot({ fetchImpl }), /品种名不符/);
});

test('fetchCrudeSpot: 缺少某个品种时抛错', async () => {
  const body = Buffer.concat([
    gbkQuoteLine('v_hf_CL="', TENCENT_CL_HEAD, '纽约原油'),
  ]);
  const fetchImpl = async () => new Response(body, { status: 200 });
  await assert.rejects(() => fetchCrudeSpot({ fetchImpl }), /hf_OIL/);
});

test('fetchCrudeSpot: 腾讯不可用时回退到新浪外盘', async () => {
  const sinaBody = Buffer.concat([
    gbkQuoteLine('var hq_str_hf_CL="', SINA_CL_HEAD, '纽约原油'),
    gbkQuoteLine('var hq_str_hf_OIL="', SINA_OIL_HEAD, '布伦特原油'),
  ]);
  const fetchImpl = async (url) => {
    if (String(url).includes('sinajs')) return new Response(sinaBody, { status: 200 });
    return new Response('upstream down', { status: 500 });
  };
  const result = await fetchCrudeSpot({ fetchImpl, retries: 0, backoffMs: [1] });
  assert.equal(result.source, 'sina');
  assert.equal(result.wti, 84.13);
  assert.equal(result.brent, 90.87);
  assert.ok(Math.abs(result.wtiChange - ((84.13 - 83.68) / 83.68) * 100) < 0.01);
});

test('fetchBrentDaily: 解析日 K 并把日期规范成 YYYY-MM-DD', async () => {
  const body = 'var  KLC_KL = {"data":[[{"day":"2014/05/19","close":109.0},{"day":"2014/05/20","close":110.5}]]}';
  const fetchImpl = async () => new Response(body, { status: 200 });
  const result = await fetchBrentDaily({ fetchImpl });
  assert.deepEqual(result, [['2014-05-19', 109.0], ['2014-05-20', 110.5]]);
});

test('fetchBrentDaily: 响应格式异常时抛错', async () => {
  const fetchImpl = async () => new Response('not json', { status: 200 });
  await assert.rejects(() => fetchBrentDaily({ fetchImpl }));
});

test('fetchBrentDaily: 日期乱序/重复/脏值会被整理清洗', async () => {
  const body = 'var  KLC_KL = {"data":[[{"day":"2014/05/20","close":110.5},{"day":"2014/05/19","close":109.0},{"day":"2014/05/20","close":111.0},{"day":"2014/05/21","close":0},{"day":"2014/05/22","close":"NaN"}]]}';
  const fetchImpl = async () => new Response(body, { status: 200 });
  const result = await fetchBrentDaily({ fetchImpl });
  assert.deepEqual(result, [['2014-05-19', 109.0], ['2014-05-20', 111.0]]);
});
