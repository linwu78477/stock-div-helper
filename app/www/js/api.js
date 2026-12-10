const QUOTE_HOST = 'https://qt.gtimg.cn/q=';
const DIV_HOST = 'https://datacenter.eastmoney.com/securities/api/data/v1/get';
const SEARCH_HOST = 'https://smartbox.gtimg.cn/s3/';
// 腾讯分时/K线走同一套数据的多个网关：web.ifzq 会被 WAF 间歇性拦成 501，按顺序降级
const KLINE_GATEWAYS = [
  'https://proxy.finance.qq.com/ifzqgtimg',
  'https://ifzq.gtimg.cn',
  'https://web.ifzq.gtimg.cn'
];
const MINUTE_PATH = '/appstock/app/minute/query?code=';
// 多日分时（5日/10日叠加）只有 m5 粒度可用：m1 服务端上限 320 条不足 5 天，m5 上限 480 条正好 10 天
const MULTI_MINUTE_PATH = '/appstock/app/kline/mkline?param=';
// 返回不复权价格，这里按已实施现金分红（除权日 + 每股派息）本地折算成前复权
const KLINE_PATH = '/appstock/app/kline/kline?param=';
const FUND_INFO_HOST = 'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNFInfo';
const FUND_POS_HOST = 'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNInverstPosition';
const FUND_ALLOC_HOST = 'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNAssetAllocationNew';
const FUND_SEARCH_HOST = 'https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx';
// 基金历史净值（单位净值 / 累计净值），fund.eastmoney.com 的静态数据脚本
const FUND_HIST_HOST = 'https://fund.eastmoney.com/pingzhongdata/';
// 东财基金接口的 deviceid 只作请求标识，固定值即可
const FUND_DEVICE = 'stockdiv-web';

const pad = n => String(n).padStart(2, '0');

function localDateStr(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dateOnly(value) {
  if (!value) return '';
  if (value instanceof Date) return localDateStr(value);
  return String(value).slice(0, 10);
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

async function fetchBuffer(url, timeout = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGbk(url) {
  return new TextDecoder('gbk').decode(await fetchBuffer(url));
}

async function getJson(url) {
  return JSON.parse(new TextDecoder('utf-8').decode(await fetchBuffer(url)));
}

async function getJsonAny(path) {
  let lastErr = null;
  for (const base of KLINE_GATEWAYS) {
    try {
      return await getJson(base + path);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

// 扩展里走 fetch（host_permissions 免 CORS）。H5 里只有行情/净值/分红接口返回 ACAO:*，
// 搜索与 pingzhongdata 没有跨域头，改用 <script> 注入（全局变量 / JSONP）取数
const NATIVE = typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);

function loadScript(url, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    let timer = 0;
    const done = ok => {
      clearTimeout(timer);
      el.onload = el.onerror = null;
      el.remove();
      if (ok) resolve();
      else reject(new Error('数据脚本加载失败'));
    };
    el.src = url;
    el.async = true;
    el.onload = () => done(true);
    el.onerror = () => done(false);
    timer = setTimeout(() => done(false), timeout);
    document.head.appendChild(el);
  });
}

let jsonpSeq = 0;
function getJsonp(url, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const name = `__sd_jsonp_${Date.now()}_${jsonpSeq++}`;
    const el = document.createElement('script');
    let timer = 0;
    const cleanup = () => {
      clearTimeout(timer);
      el.remove();
      try {
        delete window[name];
      } catch {
        window[name] = undefined;
      }
    };
    window[name] = data => {
      cleanup();
      resolve(data);
    };
    timer = setTimeout(() => {
      cleanup();
      reject(new Error('数据请求超时'));
    }, timeout);
    el.onerror = () => {
      cleanup();
      reject(new Error('数据脚本加载失败'));
    };
    el.src = `${url}&callback=${name}`;
    el.async = true;
    document.head.appendChild(el);
  });
}

// smartbox 返回 v_hint="..."，H5 里用脚本注入后直接读这个全局变量
let hintPending = Promise.resolve();
function getHint(url) {
  const run = async () => {
    const prev = window.v_hint;
    window.v_hint = undefined;
    try {
      await loadScript(`${url}&_=${Date.now()}`);
      return window.v_hint == null ? '' : String(window.v_hint);
    } finally {
      window.v_hint = prev;
    }
  };
  const next = hintPending.then(run, run);
  hintPending = next.catch(() => {});
  return next;
}

export function tencentSymbol(code) {
  // 6/9(沪B)/5(沪ETF) 归上海，0/1(深ETF)/2(深B)/3 归深圳
  return (/^[569]/.test(code) ? 'sh' : 'sz') + code;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export async function fetchQuotes(codes) {
  const map = {};
  const texts = await Promise.all(
    chunk(codes, 60).map(part => fetchGbk(QUOTE_HOST + part.map(tencentSymbol).join(',')))
  );
  for (const text of texts) {
    const re = /v_([a-z]{2}\d{6})="([^"]*)"/g;
    let match;
    while ((match = re.exec(text))) {
      const parts = match[2].split('~');
      if (parts.length < 33) continue;
      const code = parts[2];
      if (!/^\d{6}$/.test(code)) continue;
      const price = parseFloat(parts[3]);
      const prevClose = parseFloat(parts[4]);
      const pct = parseFloat(parts[32]);
      const validPrice = Number.isFinite(price) && price > 0;
      map[code] = {
        code,
        name: (parts[1] || '').trim(),
        price: validPrice ? price : null,
        prevClose: Number.isFinite(prevClose) && prevClose > 0 ? prevClose : null,
        pct: validPrice && Number.isFinite(pct) ? pct : null,
        time: (parts[30] || '').trim()
      };
    }
  }
  return map;
}

// 港股（腾讯 r_hk + 5 位代码）实时涨跌，只参与权重估算，不做港币兑人民币换算
export async function fetchHkQuotes(codes) {
  const map = {};
  const texts = await Promise.all(
    chunk(codes, 60).map(part => fetchGbk(QUOTE_HOST + part.map(c => `r_hk${c}`).join(',')))
  );
  for (const text of texts) {
    const re = /v_r_hk(\d{5})="([^"]*)"/g;
    let match;
    while ((match = re.exec(text))) {
      const parts = match[2].split('~');
      if (parts.length < 33) continue;
      const price = parseFloat(parts[3]);
      const prevClose = parseFloat(parts[4]);
      const pct = parseFloat(parts[32]);
      const validPrice = Number.isFinite(price) && price > 0;
      map[match[1]] = {
        code: match[1],
        name: (parts[1] || '').trim(),
        price: validPrice ? price : null,
        prevClose: Number.isFinite(prevClose) && prevClose > 0 ? prevClose : null,
        pct: validPrice && Number.isFinite(pct) ? pct : null,
        time: (parts[30] || '').trim()
      };
    }
  }
  return map;
}

// 美股（QDII 重仓）行情，代码用腾讯的 usAAPL 形式；A 股不开盘时返回最近收盘数据
export async function fetchUsQuotes(tickers) {
  const map = {};
  const texts = await Promise.all(
    chunk(tickers, 40).map(part => fetchGbk(QUOTE_HOST + part.map(t => `us${t}`).join(',')))
  );
  for (const text of texts) {
    const re = /v_us([A-Za-z.]+)="([^"]*)"/g;
    let match;
    while ((match = re.exec(text))) {
      const parts = match[2].split('~');
      if (parts.length < 33) continue;
      const code = match[1].toUpperCase();
      const price = parseFloat(parts[3]);
      const pct = parseFloat(parts[32]);
      const validPrice = Number.isFinite(price) && price > 0;
      map[code] = {
        code,
        name: (parts[1] || '').trim(),
        price: validPrice ? price : null,
        pct: validPrice && Number.isFinite(pct) ? pct : null,
        time: (parts[30] || '').trim()
      };
    }
  }
  return map;
}

// 美元兑人民币当日变动（%），人民币份额的 QDII 净值还要叠加这一项
export async function fetchUsdCnyPct() {
  const text = await fetchGbk(`${QUOTE_HOST}fxUSDCNY`);
  const match = /v_fxUSDCNY="([^"]*)"/.exec(text);
  if (!match) return null;
  const parts = match[1].split('~');
  const price = parseFloat(parts[3]);
  const prev = parseFloat(parts[6]);
  if (!(price > 0) || !(prev > 0)) return null;
  return Math.round((price / prev - 1) * 10000) / 100;
}

// 指数 / ETF 等腾讯显式代码的实时涨跌，按原始代码返回，避免与 6 位个股代码混用
export async function fetchSymbolQuotes(symbols) {
  const map = {};
  const texts = await Promise.all(
    chunk(symbols, 60).map(part => fetchGbk(QUOTE_HOST + part.join(',')))
  );
  for (const text of texts) {
    const re = /v_([A-Za-z0-9_]+)="([^"]*)"/g;
    let match;
    while ((match = re.exec(text))) {
      const parts = match[2].split('~');
      if (parts.length < 33) continue;
      const price = parseFloat(parts[3]);
      const pct = parseFloat(parts[32]);
      map[match[1]] = {
        pct: Number.isFinite(price) && price > 0 && Number.isFinite(pct) ? pct : null,
        time: (parts[30] || '').trim()
      };
    }
  }
  return map;
}

// 个股 / 指数 / ETF 近 N 个交易日的日涨跌幅（%），供估值尾部仓位回归
export async function fetchKlinePct(sym, days = 120) {
  const json = await getJsonAny(`${KLINE_PATH}${sym},day,,,${days}`);
  const node = json && json.data && json.data[sym];
  const rows = (node && node.day) || [];
  const closes = rows
    .map(r => ({ d: String(r[0]), c: parseFloat(r[2]) }))
    .filter(x => Number.isFinite(x.c) && x.c > 0);
  const out = {};
  for (let i = 1; i < closes.length; i++) {
    out[closes[i].d] = (closes[i].c / closes[i - 1].c - 1) * 100;
  }
  return out;
}

function minuteIndex(t) {
  if (!/^\d{4}$/.test(t)) return null;
  const mins = Number(t.slice(0, 2)) * 60 + Number(t.slice(2));
  if (mins >= 570 && mins <= 690) return mins - 570;
  if (mins >= 780 && mins <= 900) return 120 + (mins - 780);
  return null;
}

// 港股：09:30–12:00、13:00–16:00，午休压缩到同一 idx 语义（与 A 股 11:30/13:00 对齐的近似）
function hkMinuteIndex(t) {
  if (!/^\d{4}$/.test(t)) return null;
  const mins = Number(t.slice(0, 2)) * 60 + Number(t.slice(2));
  if (mins >= 570 && mins <= 720) return mins - 570;
  if (mins >= 780 && mins <= 960) return 120 + (mins - 780);
  return null;
}

export async function fetchMinute(code, symOverride = null) {
  // 港股用 hk + 5 位代码（如 hk01801），沪深走 tencentSymbol；指数等可直接传腾讯代码
  const hk = symOverride ? /^hk/.test(symOverride) : /^\d{5}$/.test(code);
  const sym = symOverride || (hk ? `hk${code}` : tencentSymbol(code));
  const json = await getJsonAny(MINUTE_PATH + sym);
  const node = json && json.data && json.data[sym];
  const raw = node && node.data && node.data.data;
  if (!Array.isArray(raw) || !raw.length) throw new Error('暂无分时数据');
  const qt = (node.qt && node.qt[sym]) || [];
  const qf = i => {
    const v = parseFloat(qt[i]);
    return Number.isFinite(v) ? v : null;
  };

  let prevVol = 0;
  const points = [];
  for (const line of raw) {
    const parts = String(line).trim().split(/\s+/);
    if (parts.length < 3) continue;
    const price = parseFloat(parts[1]);
    const cumVol = parseFloat(parts[2]) || 0;
    const idx = hk ? hkMinuteIndex(parts[0]) : minuteIndex(parts[0]);
    if (idx === null || !Number.isFinite(price) || price <= 0) continue;
    points.push({ t: parts[0], idx, price, vol: Math.max(0, cumVol - prevVol) });
    if (cumVol > prevVol) prevVol = cumVol;
  }
  if (!points.length) throw new Error('暂无分时数据');

  const prices = points.map(p => p.price);
  const rawDate = String((node.data && node.data.date) || '');
  const date = /^\d{8}$/.test(rawDate)
    ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
    : dateOnly(rawDate);
  return {
    date,
    points,
    prevClose: qf(4) ?? points[0].price,
    open: qf(5) ?? points[0].price,
    high: qf(33) ?? Math.max(...prices),
    low: qf(34) ?? Math.min(...prices),
    volume: qf(6) ?? prevVol,
    amountWan: qf(37),
    turnover: qf(38)
  };
}

// 多日分时：m5 粒度，5 日取 240 根、10 日取 480 根；每天 48 根占 48 个槽位（idx 连续，跨天不断档）
export async function fetchMultiMinute(code, days) {
  const sym = tencentSymbol(code);
  const count = days >= 10 ? 480 : 240;
  const json = await getJsonAny(`${MULTI_MINUTE_PATH}${sym},m5,,${count}`);
  const raw = json && json.data && json.data[sym] && json.data[sym].m5;
  if (!Array.isArray(raw) || !raw.length) throw new Error('暂无多日分时数据');

  const points = [];
  let dayCount = 0;
  let perDay = 0;
  let prevDay = '';
  for (const r of raw) {
    const ds = String((r && r[0]) || '');
    if (ds.length < 12) continue;
    const date = `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`;
    const price = parseFloat(r[2]);
    const open = parseFloat(r[1]);
    if (!Number.isFinite(price) || price <= 0) continue;
    if (date !== prevDay) {
      dayCount++;
      perDay = 0;
      prevDay = date;
    }
    if (perDay >= 48) continue;
    points.push({
      idx: (dayCount - 1) * 48 + perDay,
      date,
      t: `${ds.slice(8, 10)}:${ds.slice(10, 12)}`,
      price,
      open: Number.isFinite(open) ? open : price,
      vol: parseFloat(r[5]) || 0
    });
    perDay++;
  }
  if (!points.length) throw new Error('暂无多日分时数据');
  // 腾讯按根数返回，首尾可能带出相邻交易日，裁剪到最近的 days 个交易日并重排行号
  const want = days >= 10 ? 10 : 5;
  const allDates = [...new Set(points.map(p => p.date))];
  const keepSet = new Set(allDates.slice(-want));
  const keptPts = points.filter(p => keepSet.has(p.date));
  dayCount = keepSet.size;
  let keptPerDay = 0;
  let keptPrevDay = '';
  for (const p of keptPts) {
    if (p.date !== keptPrevDay) {
      keptPerDay = 0;
      keptPrevDay = p.date;
    }
    p.idx = dayOfIndex(p.date) * 48 + keptPerDay;
    keptPerDay++;
  }
  function dayOfIndex(date) {
    return allDates.slice(-want).indexOf(date);
  }
  // 每日昨收 = 前一交易日末根收盘价（与 m5 价格同为不复权口径）；首日无前收，用当日首根开盘价兜底
  const lastOfDay = new Map();
  for (const p of keptPts) lastOfDay.set(p.date, p.price);
  const dates = [...lastOfDay.keys()];
  const prevCloseOf = new Map();
  dates.forEach((date, i) => {
    prevCloseOf.set(date, i > 0 ? lastOfDay.get(dates[i - 1]) : null);
  });
  for (const p of keptPts) {
    p.prevClose = prevCloseOf.get(p.date) ?? p.price;
  }
  return { dayCount, points: keptPts, dates };
}

// 用分红明细把不复权日 K 折算成前复权：除权日之前的价格按 (昨收 - 每股派息) / 昨收 缩放
function applyCashAdj(bars, divRows) {
  const events = (Array.isArray(divRows) ? divRows : [])
    .filter(r => r && r.exDate && r.dps10 > 0)
    .map(r => ({ date: r.exDate, cash: r.dps10 / 10 }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const e of events) {
    const idx = bars.findIndex(b => b.date >= e.date);
    if (idx <= 0) continue;
    const base = bars[idx - 1].close;
    if (!(base > e.cash)) continue;
    const ratio = (base - e.cash) / base;
    for (let i = 0; i < idx; i++) {
      const b = bars[i];
      b.open *= ratio;
      b.close *= ratio;
      b.high *= ratio;
      b.low *= ratio;
    }
  }
  return bars;
}

export async function fetchKline(code, period, limit, divRows) {
  if (['m5', 'm15', 'm30'].includes(period)) {
    // 分钟 K 走 mkline 接口，返回 [YYYYMMDDHHMM, 开, 收, 高, 低, 量]，不复权
    const sym = tencentSymbol(code);
    const count = limit > 0 ? limit : 480;
    const json = await getJsonAny(`${MULTI_MINUTE_PATH}${sym},${period},,${count}`);
    const raw = json && json.data && json.data[sym] && json.data[sym][period];
    if (!Array.isArray(raw) || !raw.length) throw new Error('暂无分钟K线数据');
    return raw
      .map(r => {
        const ds = String((r && r[0]) || '');
        if (ds.length < 12) return null;
        return {
          date: `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)} ${ds.slice(8, 10)}:${ds.slice(10, 12)}`,
          open: parseFloat(r[1]),
          close: parseFloat(r[2]),
          high: parseFloat(r[3]),
          low: parseFloat(r[4]),
          volume: parseFloat(r[5]) || 0
        };
      })
      .filter(b => b && [b.open, b.close, b.high, b.low].every(Number.isFinite));
  }
  if (!['day', 'week', 'month'].includes(period)) throw new Error('K线周期不合法');
  const sym = tencentSymbol(code);
  const count = limit > 0 ? limit : period === 'day' ? 800 : 320;
  const json = await getJsonAny(`${KLINE_PATH}${sym},${period},,,${count}`);
  const node = json && json.data && json.data[sym];
  const rows = node && (node[period] || node[`qfq${period}`]);
  if (!Array.isArray(rows) || !rows.length) throw new Error('暂无K线数据');
  const bars = rows
    .map(r => ({
      date: String(r[0]),
      open: parseFloat(r[1]),
      close: parseFloat(r[2]),
      high: parseFloat(r[3]),
      low: parseFloat(r[4]),
      volume: parseFloat(r[5]) || 0
    }))
    .filter(b => [b.open, b.close, b.high, b.low].every(Number.isFinite));
  return applyCashAdj(bars, divRows);
}

export async function fetchDividends(code) {
  if (!/^\d{6}$/.test(code)) throw new Error('股票代码不合法');
  const filter = `(SECURITY_CODE%3D%22${code}%22)`;
  const url =
    `${DIV_HOST}?reportName=RPT_SHAREBONUS_DET` +
    `&columns=REPORT_DATE,ASSIGN_PROGRESS,IMPL_PLAN_PROFILE,PRETAX_BONUS_RMB,EQUITY_RECORD_DATE,EX_DIVIDEND_DATE` +
    `&filter=${filter}&pageNumber=1&pageSize=40` +
    `&sortColumns=REPORT_DATE&sortTypes=-1&source=WEB&client=WEB`;
  const json = await getJson(url);
  const rows = json && json.result && Array.isArray(json.result.data) ? json.result.data : [];
  return rows
    .map(r => ({
      reportDate: dateOnly(r.REPORT_DATE),
      progress: r.ASSIGN_PROGRESS || '',
      plan: r.IMPL_PLAN_PROFILE || '',
      dps10: num(r.PRETAX_BONUS_RMB),
      exDate: dateOnly(r.EX_DIVIDEND_DATE),
      recordDate: dateOnly(r.EQUITY_RECORD_DATE)
    }))
    .filter(r => r.dps10 !== null || r.exDate);
}

export async function searchStocks(keyword) {
  const url = `${SEARCH_HOST}?q=${encodeURIComponent(keyword)}&t=all`;
  let hint;
  if (NATIVE) {
    const text = await fetchGbk(url);
    const match = /v_hint="([^"]*)"/.exec(text);
    if (!match || match[1] === 'N') return [];
    hint = match[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    );
  } else {
    hint = await getHint(url);
    if (!hint || hint === 'N') return [];
  }
  return hint
    .split('^')
    .map(entry => {
      const parts = entry.split('~');
      if (parts.length < 5) return null;
      const [market, code, name, , type] = parts;
      if (type !== 'GP-A' || (market !== 'sh' && market !== 'sz')) return null;
      if (!/^\d{6}$/.test(code)) return null;
      return { code, name, market: market === 'sh' ? '沪A' : '深A' };
    })
    .filter(Boolean)
    .slice(0, 8);
}

function positive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export async function fetchFundInfo(codes) {
  const out = {};
  const jsons = await Promise.all(
    chunk(codes, 40).map(part => {
      const url =
        `${FUND_INFO_HOST}?pageIndex=1&pageSize=200&plat=Android&appType=ttjj&product=EFund` +
        `&Version=1&deviceid=${FUND_DEVICE}&Fcodes=${part.join(',')}&_=${Date.now()}`;
      return getJson(url);
    })
  );
  for (const json of jsons) {
    const rows = json && Array.isArray(json.Datas) ? json.Datas : [];
    for (const row of rows) {
      if (!row || !row.FCODE) continue;
      out[row.FCODE] = {
        code: row.FCODE,
        name: (row.SHORTNAME || '').trim(),
        nav: positive(parseFloat(row.NAV)),
        navDate: dateOnly(row.PDATE),
        navPct: num(parseFloat(row.NAVCHGRT)),
        gsz: positive(parseFloat(row.GSZ)),
        gszPct: num(parseFloat(row.GSZZL)),
        gzTime: row.GZTIME || ''
      };
    }
  }
  return out;
}

// 最新季报前十大重仓股：沪深 A 股（TEXCH 1/2）、港股（TEXCH 5）和美股（TEXCH 7）都能拿行情
// 日股等暂不参与估算；ETF 联接基金的 fundStocks 常为空，此时用 ETFCODE 作为跟踪标的
export async function fetchFundHoldings(code) {
  const url =
    `${FUND_POS_HOST}?FCODE=${code}&deviceid=${FUND_DEVICE}` +
    `&plat=Android&product=EFund&version=6.3.8`;
  const json = await getJson(url);
  const node = json && json.Datas;
  const rows = node && Array.isArray(node.fundStocks) ? node.fundStocks : [];
  const holdings = rows
    .map(s => ({
      code: String(s.GPDM || ''),
      name: s.GPJC || '',
      weight: parseFloat(s.JZBL),
      market: String(s.TEXCH)
    }))
    .filter(s => {
      if (!Number.isFinite(s.weight) || s.weight <= 0) return false;
      if (/^\d{6}$/.test(s.code) && (s.market === '1' || s.market === '2')) return true;
      if (/^\d{5}$/.test(s.code) && s.market === '5') return true;
      return s.market === '7' && /^[A-Za-z][A-Za-z.]{0,9}$/.test(s.code);
    })
    .map(s => {
      if (s.market === '7') return { ...s, market: 'us' };
      if (s.market === '5') return { ...s, market: 'hk' };
      return s;
    });
  // 联接基金除了 ETFCODE 外，有时还会报出几只只占千分之几的直接持股（如 008163），
  // 这时仍应按跟踪 ETF 处理，不能拿这几只小仓位估算
  const stockWeight = holdings.reduce((sum, h) => sum + h.weight, 0);
  if (!holdings.length || stockWeight < 5) {
    const etfCode = String((node && node.ETFCODE) || '');
    if (/^\d{6}$/.test(etfCode)) {
      return [
        { code: etfCode, name: (node && node.ETFSHORTNAME) || '', weight: 100, market: '', etf: true }
      ];
    }
  }
  return holdings;
}

// 季报资产配置：股票占比 GP、基金（含 ETF）占比 JJ，缺省为 "--"
export async function fetchFundRatios(code) {
  const url =
    `${FUND_ALLOC_HOST}?FCODE=${code}&deviceid=${FUND_DEVICE}` +
    `&plat=Android&product=EFund&version=6.3.8`;
  const json = await getJson(url);
  const rows = json && Array.isArray(json.Datas) ? json.Datas : [];
  const row = rows[rows.length - 1];
  const gp = row ? parseFloat(row.GP) : NaN;
  const jj = row ? parseFloat(row.JJ) : NaN;
  return {
    stockRatio: Number.isFinite(gp) ? gp : null,
    fundRatio: Number.isFinite(jj) ? jj : null
  };
}

export async function searchFunds(keyword) {
  const url = `${FUND_SEARCH_HOST}?&m=9&key=${encodeURIComponent(keyword)}&_=${Date.now()}`;
  const json = NATIVE ? await getJson(url) : await getJsonp(url);
  const rows = json && Array.isArray(json.Datas) ? json.Datas : [];
  return rows
    .filter(r => r && /^\d{6}$/.test(String(r.CODE || '')))
    .map(r => ({ code: r.CODE, name: r.NAME || '', type: r.CATEGORYDESC || '' }))
    .slice(0, 8);
}

// 从 pingzhongdata 脚本里取出某个 var 后的数组字面量（按括号配对截取，跳过字符串）
function extractJsArray(text, name) {
  const head = `var ${name}`;
  const start = text.indexOf(head);
  if (start < 0) return null;
  const eq = text.indexOf('=', start + head.length);
  if (eq < 0) return null;
  const open = text.indexOf('[', eq);
  if (open < 0) return null;
  let depth = 0;
  let inStr = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '[') depth++;
    else if (c === ']') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(open, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function mapFundHistory(rows, acRows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('暂无历史净值数据');
  const nav = rows
    .map(r => ({ t: r.x, v: parseFloat(r.y), pct: num(r.equityReturn) }))
    .filter(p => Number.isFinite(p.t) && Number.isFinite(p.v) && p.v > 0)
    .slice(-4000);
  if (!nav.length) throw new Error('暂无历史净值数据');
  const ac = Array.isArray(acRows)
    ? acRows
        .map(r => ({ t: r[0], v: parseFloat(r[1]) }))
        .filter(p => Number.isFinite(p.t) && Number.isFinite(p.v) && p.v > 0)
        .slice(-4000)
    : [];
  return { nav, ac };
}

// H5 里 pingzhongdata 没有跨域头，用脚本注入后读全局变量；多个基金串行加载避免互相覆盖
let histQueue = Promise.resolve();
function loadFundHistoryVars(code) {
  const run = async () => {
    const hadNet = 'Data_netWorthTrend' in window;
    const prevNet = window.Data_netWorthTrend;
    const hadAc = 'Data_ACWorthTrend' in window;
    const prevAc = window.Data_ACWorthTrend;
    window.Data_netWorthTrend = undefined;
    window.Data_ACWorthTrend = undefined;
    try {
      await loadScript(`${FUND_HIST_HOST}${code}.js?v=${Date.now()}`, 20000);
      return [window.Data_netWorthTrend, window.Data_ACWorthTrend];
    } finally {
      try {
        if (hadNet) window.Data_netWorthTrend = prevNet;
        else delete window.Data_netWorthTrend;
        if (hadAc) window.Data_ACWorthTrend = prevAc;
        else delete window.Data_ACWorthTrend;
      } catch {
        window.Data_netWorthTrend = prevNet;
        window.Data_ACWorthTrend = prevAc;
      }
    }
  };
  const next = histQueue.then(run, run);
  histQueue = next.catch(() => {});
  return next;
}

// 单位净值（含当日涨跌）与累计净值全历史，供详情页「历史净值 / 累计收益」使用
export async function fetchFundHistory(code) {
  if (!/^\d{6}$/.test(code)) throw new Error('基金代码不合法');
  if (NATIVE) {
    const text = new TextDecoder('utf-8').decode(
      await fetchBuffer(`${FUND_HIST_HOST}${code}.js?v=${Date.now()}`, 15000)
    );
    return mapFundHistory(
      extractJsArray(text, 'Data_netWorthTrend'),
      extractJsArray(text, 'Data_ACWorthTrend')
    );
  }
  const [rows, acRows] = await loadFundHistoryVars(code);
  return mapFundHistory(rows, acRows);
}

export function summarizeDividends(rows, price, now = new Date()) {
  const today = localDateStr(now);
  const cutoff = localDateStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 365));
  const implemented = (rows || []).filter(r => r.exDate && r.dps10 > 0);
  const ttmEvents = implemented
    .filter(r => r.exDate >= cutoff && r.exDate <= today)
    .sort((a, b) => (a.exDate < b.exDate ? 1 : -1));
  const last = implemented
    .filter(r => r.exDate <= today)
    .sort((a, b) => (a.exDate < b.exDate ? 1 : -1))[0] || null;
  const ttmDps = ttmEvents.reduce((sum, r) => sum + r.dps10, 0) / 10;
  return {
    ttmEvents,
    ttmDps,
    ttmYield: price && price > 0 && ttmDps > 0 ? (ttmDps / price) * 100 : null,
    last
  };
}
