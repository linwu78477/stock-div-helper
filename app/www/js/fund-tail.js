// 盘中估值的尾部仓位校准：前十大重仓覆盖不到的仓位（含债券/现金/其他股票），
// 用一只基准指数按历史净值回归出 β 来代理。只有留出验证确实更准的基金才启用。
import { fetchFundHistory, fetchKlinePct, tencentSymbol } from './api.js';
import { estimateScale } from './fund-est.js';

const CANDIDATES = [
  ['沪深300', 'sh000300'],
  ['中证500', 'sh000905'],
  ['中证1000', 'sh000852'],
  ['创业板指', 'sz399006'],
  ['科创50', 'sh000688'],
  ['中证红利', 'sh000922'],
  ['恒生指数', 'hkHSI'],
  ['恒生科技', 'hkHSTECH'],
  ['半导体ETF', 'sh512480'],
  ['医药ETF', 'sh512010'],
  ['医疗ETF', 'sh512170'],
  ['恒生科技ETF', 'sz159740'],
  ['红利低波ETF', 'sh515450'],
  ['黄金ETF', 'sh518880'],
  ['创业板ETF', 'sz159915'],
  ['科创50ETF', 'sh588000']
];

const FIT_DAYS = 50;
const VAL_DAYS = 10;

let indexCache = null;
let indexLoading = null;

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isoDate(ms) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function symbolOf(h) {
  return h.market === 'hk' ? `hk${h.code}` : tencentSymbol(h.code);
}

async function pool(items, limit, run) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const item = items[cursor++];
        await run(item);
      }
    })
  );
}

// 基准指数的日涨跌按天缓存，一次弹窗会话只取一轮；并发校准共享同一轮请求
async function getIndexSeries() {
  const day = todayStr();
  if (indexCache && indexCache.day === day) return indexCache.series;
  if (indexLoading) return indexLoading;
  const task = (async () => {
    const series = [];
    await pool(CANDIDATES, 4, async ([name, sym]) => {
      try {
        series.push({ name, sym, pct: await fetchKlinePct(sym, 120) });
      } catch {
        // 单个基准取不到时跳过
      }
    });
    indexCache = { day, series };
    return series;
  })();
  indexLoading = task;
  try {
    return await task;
  } finally {
    if (indexLoading === task) indexLoading = null;
  }
}

function olsFit(xs, ys) {
  const n = xs.length;
  if (n < 12) return null;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
    sxx += xs[i] * xs[i];
    sxy += xs[i] * ys[i];
    syy += ys[i] * ys[i];
  }
  const den = n * sxx - sx * sx;
  if (Math.abs(den) < 1e-9) return null;
  const b = (n * sxy - sx * sy) / den;
  const a = (sy - b * sx) / n;
  const sst = syy - (sy * sy) / n;
  const sse = sst - b * (sxy - (sx * sy) / n);
  return { a, b, r2: sst > 1e-9 ? 1 - sse / sst : 0 };
}

// 返回 { sym, name, beta, r2, at } 表示采用；返回 null 表示沿用旧口径
export async function calibrateTail(code, pos) {
  if (!pos || !Array.isArray(pos.holdings) || !pos.holdings.length) return null;
  if (pos.holdings.some(h => h.etf) || pos.holdings.some(h => h.market === 'us')) return null;
  const [history, indexes] = await Promise.all([fetchFundHistory(code), getIndexSeries()]);
  if (!indexes.length || !history || !Array.isArray(history.nav)) return null;

  const holdings = pos.holdings;
  const series = new Map();
  await pool(holdings, 4, async h => {
    try {
      series.set(h.code, await fetchKlinePct(symbolOf(h), 120));
    } catch {
      // 个别成分取不到时按剩余成分计算
    }
  });

  const act = new Map();
  for (const row of history.nav) {
    if (Number.isFinite(row.pct)) act.set(isoDate(row.t), row.pct);
  }
  const days = [...act.keys()].sort().slice(-FIT_DAYS);
  if (days.length < 20) return null;
  const totalWeight = holdings.reduce((s, h) => s + h.weight, 0);
  if (!totalWeight) return null;
  const scale = estimateScale(pos, false, totalWeight);
  const link = pos.linkRatio && pos.linkRatio > 0 ? Math.min(pos.linkRatio, 110) / 100 : 1;

  const rows = [];
  for (const d of days) {
    let weighted = 0;
    let used = 0;
    for (const h of holdings) {
      const pct = series.get(h.code) && series.get(h.code)[d];
      if (!Number.isFinite(pct)) continue;
      weighted += h.weight * pct;
      used += 1;
    }
    const a = act.get(d);
    if (!used || !Number.isFinite(a)) continue;
    rows.push({ d, top: (weighted / 100) * link, cur: (weighted * scale * link) / 100, act: a });
  }
  if (rows.length < 20) return null;

  let best = null;
  for (const idx of indexes) {
    const fitRows = rows.filter(r => Number.isFinite(idx.pct[r.d]));
    if (fitRows.length < 20) continue;
    const fit = olsFit(
      fitRows.map(r => idx.pct[r.d]),
      fitRows.map(r => r.act - r.top)
    );
    if (!fit || !(fit.b > 0.02) || fit.b > 2) continue;
    if (!best || fit.r2 > best.r2) best = { idx, ...fit };
  }
  if (!best) return null;

  // 留出验证：最近 10 个交易日的误差没比现口径好 10% 就不启用，避免把噪声拟合成规律
  let errTail = 0;
  let errCur = 0;
  let n = 0;
  for (const r of rows.slice(-VAL_DAYS)) {
    const p = best.idx.pct[r.d];
    if (!Number.isFinite(p)) continue;
    errTail += Math.abs(r.top + best.b * p - r.act);
    errCur += Math.abs(r.cur - r.act);
    n += 1;
  }
  if (n < 8 || !(errTail < errCur * 0.9)) return null;
  return {
    sym: best.idx.sym,
    name: best.idx.name,
    beta: Math.round(best.b * 1000) / 1000,
    r2: Math.round(best.r2 * 100) / 100,
    at: Date.now()
  };
}
