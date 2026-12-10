import {
  fetchFundInfo,
  fetchFundHistory,
  fetchQuotes,
  fetchHkQuotes,
  fetchUsQuotes,
  fetchUsdCnyPct,
  fetchSymbolQuotes
} from './js/api.js';
import { estimateFund } from './js/fund-est.js';
import {
  normalizeDca,
  buildLotsFromHistory,
  sellableLots,
  summarizeSellable,
  avgStatus,
  dateStr,
  fmtNum,
  fmtMoney
} from './js/dca.js';

const ALARM = 'dca-check';
const LOTS_KEY = 'dcaLots';
const NOTIFY_KEY = 'dcaNotify';
const META_KEY = 'dcaMeta';

let running = false;
let fundsTimer = 0;
// 弹窗推送过来的可卖合计（含实时估值），2 分钟内优先于后台自己的定时计算
let badgeHint = null;

async function readLocal(key, fallback) {
  const result = await chrome.storage.local.get(key);
  return result[key] === undefined ? fallback : result[key];
}

async function writeLocal(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

async function readFunds() {
  const synced = await chrome.storage.sync.get('funds');
  if (Array.isArray(synced.funds)) return synced.funds;
  const local = await chrome.storage.local.get('funds');
  return Array.isArray(local.funds) ? local.funds : [];
}

async function readAllLots() {
  const value = await readLocal(LOTS_KEY, {});
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

async function writeAllLots(value) {
  await writeLocal(LOTS_KEY, value);
}

async function getLots(code) {
  const all = await readAllLots();
  return Array.isArray(all[code]) ? all[code] : [];
}

async function saveLots(code, lots) {
  const all = await readAllLots();
  all[code] = lots;
  await writeAllLots(all);
}

function isWeekday(now) {
  const day = now.getDay();
  return day !== 0 && day !== 6;
}

function minuteOfDay(now) {
  return now.getHours() * 60 + now.getMinutes();
}

function isTradingWindow(now) {
  if (!isWeekday(now)) return false;
  const min = minuteOfDay(now);
  return min >= 9 * 60 + 30 && min <= 14 * 60 + 55;
}

function isMorningWindow(now) {
  if (!isWeekday(now)) return false;
  const min = minuteOfDay(now);
  return min >= 8 * 60 && min < 9 * 60 + 30;
}

function isSettleWindow(now) {
  if (!isWeekday(now)) return false;
  const min = minuteOfDay(now);
  return min >= 19 * 60 && min <= 23 * 60 + 30;
}

function dateText(value) {
  const match = String(value || '').match(/(\d{4})[-/](\d{2})[-/](\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : '';
}

// 东财不给盘中估值的基金（如 ETF 联接），用持仓缓存的实时涨跌合成估值，
// 与 popup 的取价口径保持一致，否则图标角标/通知会和面板数量对不上。
async function buildFundEstimates(funds, infos) {
  const need = funds.filter(f => {
    const info = infos[f.code];
    return info && !info.gsz && Number(info.nav) > 0;
  });
  if (!need.length) return {};
  const keys = need.map(f => `fundpos7:${f.code}`);
  const stored = await chrome.storage.local.get(keys);
  const positions = new Map();
  for (const f of need) {
    const pos = stored[`fundpos7:${f.code}`];
    if (pos && Array.isArray(pos.holdings) && pos.holdings.length) positions.set(f.code, pos);
  }
  if (!positions.size) return {};
  const stockCodes = new Set();
  const hkCodes = new Set();
  const usCodes = new Set();
  const tailSyms = new Set();
  for (const pos of positions.values()) {
    for (const h of pos.holdings) {
      if (h.market === 'us') usCodes.add(h.code);
      else if (h.market === 'hk') hkCodes.add(h.code);
      else stockCodes.add(h.code);
    }
    if (pos.tail && pos.tail.sym) tailSyms.add(pos.tail.sym);
  }
  const [stockQuotes, hkQuotes, usQuotes, fx, idxQuotes] = await Promise.all([
    stockCodes.size ? fetchQuotes([...stockCodes]).catch(() => ({})) : {},
    hkCodes.size ? fetchHkQuotes([...hkCodes]).catch(() => ({})) : {},
    usCodes.size ? fetchUsQuotes([...usCodes]).catch(() => ({})) : {},
    usCodes.size ? fetchUsdCnyPct().catch(() => null) : null,
    tailSyms.size ? fetchSymbolQuotes([...tailSyms]).catch(() => ({})) : {}
  ]);
  const quotes = { ...stockQuotes, ...hkQuotes, ...usQuotes };
  for (const sym of tailSyms) {
    if (idxQuotes[sym]) quotes[`@${sym}`] = idxQuotes[sym];
  }
  const out = {};
  for (const f of need) {
    const est = estimateFund(positions.get(f.code), quotes, f, fx);
    if (Number.isFinite(est)) out[f.code] = est;
  }
  return out;
}

function pickPrice(info, today, trading, est) {
  if (!info) return null;
  const gzDate = dateText(info.gzTime);
  if (trading && info.gsz && gzDate === today) {
    return { price: info.gsz, basis: '盘中估值', action: '15:00 前可下单' };
  }
  const nav = Number(info.nav);
  if (trading && Number.isFinite(est) && nav > 0) {
    return {
      price: Math.round(nav * (1 + est / 100) * 10000) / 10000,
      basis: '估算估值',
      action: '15:00 前可下单（估算）'
    };
  }
  if (info.nav) {
    const officialToday = info.navDate === today;
    return {
      price: info.nav,
      basis: officialToday ? '今日净值' : `净值 ${info.navDate || '—'}`,
      action: officialToday ? '下个交易日 15:00 前可卖' : '今天 15:00 前可卖'
    };
  }
  return null;
}

async function syncAllLots() {
  const funds = (await readFunds()).filter(f => f && /^\d{6}$/.test(String(f.code || '')));
  const active = funds.filter(f => normalizeDca(f.dca, dateStr()).on);
  for (const fund of active) {
    try {
      const plan = normalizeDca(fund.dca, dateStr());
      const [history, existing] = await Promise.all([
        fetchFundHistory(fund.code),
        getLots(fund.code)
      ]);
      const next = buildLotsFromHistory(history.nav, existing, plan);
      if (JSON.stringify(next) !== JSON.stringify(existing)) await saveLots(fund.code, next);
    } catch (err) {
      console.warn('dca sync failed', fund.code, err);
    }
  }

  const keep = new Set(funds.map(f => f.code));
  const all = await readAllLots();
  let changed = false;
  for (const code of Object.keys(all)) {
    if (!keep.has(code)) {
      delete all[code];
      changed = true;
    }
  }
  if (changed) await writeAllLots(all);
}

async function updateBadge(count) {
  try {
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
    if (count > 0) await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
  } catch (err) {
    console.warn('dca badge failed', err);
  }
}

async function checkSignals() {
  const funds = (await readFunds()).filter(f => f && /^\d{6}$/.test(String(f.code || '')));
  const active = funds
    .map(fund => ({ fund, plan: normalizeDca(fund.dca, dateStr()) }))
    .filter(item => item.plan.on);
  if (!active.length) {
    await updateBadge(0);
    return;
  }

  let infos = {};
  try {
    infos = await fetchFundInfo(active.map(item => item.fund.code));
  } catch (err) {
    console.warn('dca fund info failed', err);
    return;
  }

  const today = dateStr();
  const now = new Date();
  const trading = isTradingWindow(now);
  let ests = {};
  if (trading) {
    try {
      ests = await buildFundEstimates(active.map(item => item.fund), infos);
    } catch (err) {
      console.warn('dca estimate failed', err);
    }
  }
  const notifyMap = await readLocal(NOTIFY_KEY, {});
  let notifyChanged = false;
  let badgeCount = 0;

  for (const { fund, plan } of active) {
    const priceInfo = pickPrice(infos[fund.code], today, trading, ests[fund.code]);
    if (!priceInfo) continue;
    const lots = await getLots(fund.code);
    const sellable = sellableLots(lots, priceInfo.price, plan, today);
    badgeCount += sellable.length;

    const notifId = `dca:${fund.code}:${today}`;
    const prev = notifyMap[fund.code];
    // 旧格式只存日期字符串，新格式存 { date, count }，笔数变化时覆盖同一条通知
    const prevDate = typeof prev === 'string' ? prev : prev && prev.date;
    const prevCount = prev && typeof prev === 'object' ? prev.count : null;

    if (!plan.notify) continue;
    if (!sellable.length) {
      if (prevDate === today) {
        try {
          await chrome.notifications.clear(notifId);
        } catch (err) {
          console.warn('dca notify clear failed', err);
        }
        delete notifyMap[fund.code];
        notifyChanged = true;
      }
      continue;
    }

    const summary = summarizeSellable(sellable, priceInfo.price);
    if (prevDate === today && prevCount === summary.count) continue;
    const avg = avgStatus(lots, priceInfo.price, plan);
    const avgOnly = sellable.filter(lot => lot.byAvg && !lot.hit).length;
    const title = avg.hit
      ? `${fund.name || fund.code} 持仓均价 +${avg.gain.toFixed(2)}% 达到 +${plan.avgTarget}%`
      : `${fund.name || fund.code} 有 ${summary.count} 笔定投达到 +${plan.target}%`;
    const message =
      `可卖 ${fmtNum(summary.shares)} 份，约 ${fmtMoney(summary.value)}` +
      (avg.hit && avgOnly > 0 ? `（其中 ${avgOnly} 笔按均价止盈）` : '') +
      `（${priceInfo.basis} ${priceInfo.price.toFixed(4)}）。` +
      `${priceInfo.action}。最高 +${summary.maxGain.toFixed(2)}%。`;
    try {
      await chrome.notifications.create(notifId, {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title,
        message,
        priority: 2
      });
      notifyMap[fund.code] = { date: today, count: summary.count };
      notifyChanged = true;
    } catch (err) {
      console.warn('dca notify failed', err);
    }
  }

  if (notifyChanged) await writeLocal(NOTIFY_KEY, notifyMap);
  if (badgeHint && Date.now() - badgeHint.at < 120000) badgeCount = badgeHint.count;
  await updateBadge(badgeCount);
}

async function runAlarm() {
  if (running) return;
  running = true;
  try {
    const now = new Date();
    if (!isWeekday(now)) return;
    const today = dateStr(now);
    const meta = await readLocal(META_KEY, {});
    const settle = isSettleWindow(now) && meta.settleDate !== today;
    if (meta.syncDate !== today || settle) {
      await syncAllLots();
      meta.syncDate = today;
      if (settle) meta.settleDate = today;
      await writeLocal(META_KEY, meta);
    }
    if (isTradingWindow(now) || isMorningWindow(now) || isSettleWindow(now)) {
      await checkSignals();
    }
  } finally {
    running = false;
  }
}

async function ensureAlarm() {
  const alarm = await chrome.alarms.get(ALARM);
  if (!alarm) await chrome.alarms.create(ALARM, { periodInMinutes: 5 });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  runAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  runAlarm();
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM) runAlarm();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (!changes || !changes.funds) return;
  if (area !== 'sync' && area !== 'local') return;
  clearTimeout(fundsTimer);
  fundsTimer = setTimeout(() => {
    syncAllLots().then(() => checkSignals());
  }, 1500);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;
  if (message.type === 'dca-badge') {
    const count = Number(message.count);
    if (Number.isFinite(count)) {
      badgeHint = { at: Date.now(), count: Math.max(0, Math.round(count)) };
      updateBadge(badgeHint.count);
    }
    return false;
  }
  if (message.type !== 'dca-sync' && message.type !== 'dca-check') return false;
  const task = message.type === 'dca-sync' ? syncAllLots() : Promise.resolve();
  task
    .then(() => checkSignals())
    .then(() => sendResponse({ ok: true }))
    .catch(err => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
  return true;
});

chrome.notifications.onClicked.addListener(id => {
  if (String(id).startsWith('dca:')) {
    chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?full=1') });
  }
});
