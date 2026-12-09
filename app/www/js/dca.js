export const DCA_DEFAULT_AMOUNT = 1000;
export const DCA_DEFAULT_TARGET = 1;
export const DCA_DEFAULT_HOLD_DAYS = 0;

const pad2 = n => String(n).padStart(2, '0');

export function dateStr(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function dateStrFromMs(ms) {
  return dateStr(new Date(Number(ms)));
}

export function daysBetween(from, to) {
  const a = String(from || '').split('-').map(Number);
  const b = String(to || '').split('-').map(Number);
  if (a.length !== 3 || b.length !== 3 || a.some(n => !Number.isFinite(n)) || b.some(n => !Number.isFinite(n))) {
    return 0;
  }
  return Math.floor((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
}

export function normalizeDca(raw, fallbackStart = dateStr()) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const amount = Number(r.amount);
  const target = Number(r.target);
  const avgTarget = Number(r.avgTarget);
  const hold = Number(r.holdDays);
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(r.start || '')) ? String(r.start) : fallbackStart;
  const targetPct =
    Number.isFinite(target) && target > 0 && target <= 100 ? Math.round(target * 100) / 100 : DCA_DEFAULT_TARGET;
  return {
    on: r.on === true,
    amount: Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : DCA_DEFAULT_AMOUNT,
    target: targetPct,
    avgOn: r.avgOn !== false,
    avgTarget:
      Number.isFinite(avgTarget) && avgTarget > 0 && avgTarget <= 100
        ? Math.round(avgTarget * 100) / 100
        : targetPct,
    start,
    notify: r.notify !== false,
    holdDays: Number.isFinite(hold) && hold >= 0 ? Math.round(hold) : DCA_DEFAULT_HOLD_DAYS
  };
}

// 按历史净值补齐缺失的交易日批次；已有批次（含手工标记已卖）原样保留。
export function buildLotsFromHistory(rows, existing, plan) {
  const p = normalizeDca(plan);
  const today = dateStr();
  const lots = Array.isArray(existing) ? existing.slice() : [];
  const seen = new Set(lots.filter(l => l && l.d).map(l => l.d));
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !Number.isFinite(Number(row.t))) continue;
    const d = dateStrFromMs(row.t);
    if (d < p.start || d > today || seen.has(d)) continue;
    const nav = Number(row.v);
    if (!Number.isFinite(nav) || nav <= 0) continue;
    lots.push({
      d,
      nav: Math.round(nav * 10000) / 10000,
      shares: Math.round((p.amount / nav) * 100) / 100,
      amt: p.amount,
      sold: false
    });
    seen.add(d);
  }
  lots.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  return lots;
}

export function lotStatus(lot, price, plan, today = dateStr()) {
  const p = normalizeDca(plan);
  const nav = Number(lot && lot.nav);
  const cur = Number(price);
  const gain = nav > 0 && cur > 0 ? (cur / nav - 1) * 100 : null;
  const held = daysBetween(lot && lot.d, today);
  const hit = gain !== null && gain + 1e-9 >= p.target;
  const unlocked = held >= p.holdDays;
  return {
    gain,
    held,
    hit,
    unlocked,
    sellable: !!(lot && !lot.sold && hit && unlocked)
  };
}

// 未卖批次的持仓均价收益：均价 = 未卖批次总投入 / 总份额。
export function avgStatus(lots, price, plan) {
  const p = normalizeDca(plan);
  const open = (Array.isArray(lots) ? lots : []).filter(
    lot => lot && !lot.sold && Number(lot.shares) > 0
  );
  const shares = open.reduce((sum, lot) => sum + (Number(lot.shares) || 0), 0);
  const amt = open.reduce((sum, lot) => sum + (Number(lot.amt) || 0), 0);
  const avgNav = shares > 0 ? amt / shares : null;
  const cur = Number(price);
  const gain = avgNav && cur > 0 ? (cur / avgNav - 1) * 100 : null;
  return {
    on: p.avgOn,
    target: p.avgTarget,
    count: open.length,
    shares: Math.round(shares * 100) / 100,
    amt: Math.round(amt * 100) / 100,
    avgNav,
    gain,
    hit: !!(p.avgOn && gain !== null && gain + 1e-9 >= p.avgTarget)
  };
}

export function sellableLots(lots, price, plan, today = dateStr()) {
  const p = normalizeDca(plan);
  const avg = avgStatus(lots, price, p);
  return (Array.isArray(lots) ? lots : [])
    .filter(lot => lot && !lot.sold && Number(lot.nav) > 0)
    .map(lot => {
      const st = lotStatus(lot, price, p, today);
      const byAvg = !!(avg.hit && st.unlocked);
      // 均价优先：开启均价止盈后只按均价触发，单笔目标不再单独卖出。
      const sellable = p.avgOn ? byAvg : st.sellable;
      return { ...lot, status: { ...st, byAvg, sellable } };
    })
    .filter(lot => lot.status.sellable)
    .map(lot => ({
      ...lot,
      gain: lot.status.gain,
      held: lot.status.held,
      hit: lot.status.hit,
      byAvg: lot.status.byAvg,
      value: Number(lot.shares) * Number(price)
    }));
}

// 逐日定投回测：mode = 'lot'（单笔止盈）/ 'avg'（均价清仓）/ 'hold'（只买不卖）。
export function backtestDca(points, opts = {}) {
  const amount = Number(opts.amount) > 0 ? Number(opts.amount) : DCA_DEFAULT_AMOUNT;
  const target = Number(opts.target) > 0 ? Number(opts.target) : DCA_DEFAULT_TARGET;
  const start = String(opts.start || '');
  const mode = opts.mode === 'avg' ? 'avg' : opts.mode === 'hold' ? 'hold' : 'lot';
  const t = target / 100 - 1e-12;
  const lots = [];
  const holds = [];
  let buys = 0;
  let invested = 0;
  let sells = 0;
  let sellAmount = 0;
  let realized = 0;
  let clears = 0;
  let lastNav = null;
  let lastDate = null;
  for (const p of Array.isArray(points) ? points : []) {
    const d = p && p.d;
    const nav = Number(p && p.nav);
    if (!d || !Number.isFinite(nav) || nav <= 0) continue;
    if (start && d < start) {
      lastNav = nav;
      lastDate = d;
      continue;
    }
    if (mode === 'avg') {
      const open = lots.filter(l => l.open);
      const shares = open.reduce((sum, l) => sum + l.shares, 0);
      const cost = open.reduce((sum, l) => sum + l.amt, 0);
      if (shares > 0 && nav / (cost / shares) - 1 >= t) {
        for (const lot of open) {
          lot.open = false;
          sells += 1;
          sellAmount += lot.shares * nav;
          realized += lot.shares * nav - lot.amt;
          holds.push(daysBetween(lot.d, d));
        }
        clears += 1;
      }
    } else if (mode === 'lot') {
      for (const lot of lots) {
        if (lot.open && nav / lot.nav - 1 >= t) {
          lot.open = false;
          sells += 1;
          sellAmount += lot.shares * nav;
          realized += lot.shares * nav - lot.amt;
          holds.push(daysBetween(lot.d, d));
        }
      }
    }
    lots.push({ d, nav, shares: amount / nav, amt: amount, open: true });
    buys += 1;
    invested += amount;
    lastNav = nav;
    lastDate = d;
  }
  const open = lots.filter(l => l.open);
  const openCost = open.reduce((sum, l) => sum + l.amt, 0);
  const openValue = lastNav === null ? 0 : open.reduce((sum, l) => sum + l.shares * lastNav, 0);
  const total = realized + openValue - openCost;
  const holdTotal = lastNav === null ? 0 : lots.reduce((sum, l) => sum + l.shares, 0) * lastNav - invested;
  return {
    mode,
    target,
    amount,
    start,
    buys,
    invested,
    sells,
    sellAmount,
    realized,
    openCount: open.length,
    openCost,
    openValue,
    total,
    per10k: invested > 0 ? (total / invested) * 10000 : 0,
    holdTotal,
    holdPer10k: invested > 0 ? (holdTotal / invested) * 10000 : 0,
    clears,
    avgHold: holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length : 0,
    maxHold: holds.length ? Math.max(...holds) : 0,
    lastDate
  };
}

export function summarizeSellable(list, price) {
  const rows = Array.isArray(list) ? list : [];
  const shares = rows.reduce((sum, lot) => sum + (Number(lot.shares) || 0), 0);
  const value = rows.reduce(
    (sum, lot) => sum + (Number.isFinite(Number(lot.value)) ? Number(lot.value) : (Number(lot.shares) || 0) * Number(price || 0)),
    0
  );
  const maxGain = rows.reduce((max, lot) => Math.max(max, Number(lot.gain) || 0), 0);
  return {
    count: rows.length,
    shares: Math.round(shares * 100) / 100,
    value: Math.round(value * 100) / 100,
    maxGain
  };
}

const nf2 = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function fmtNum(value) {
  return nf2.format(Number(value) || 0);
}

export function fmtMoney(value) {
  return `¥${nf2.format(Number(value) || 0)}`;
}
