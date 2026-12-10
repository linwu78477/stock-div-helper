import {
  fetchQuotes,
  fetchHkQuotes,
  fetchUsQuotes,
  fetchUsdCnyPct,
  fetchSymbolQuotes,
  fetchDividends,
  fetchMinute,
  fetchMultiMinute,
  fetchKline,
  searchStocks,
  summarizeDividends,
  fetchFundInfo,
  fetchFundHoldings,
  fetchFundRatios,
  fetchFundHistory,
  searchFunds
} from './js/api.js';
import {
  drawMinuteChart,
  drawMultiDayMinuteChart,
  drawKlineChart,
  drawBollChart,
  drawFundTrendChart,
  drawFundHistoryChart,
  hitTest,
  hitTestMulti,
  hitTestKline,
  hitTestFundTrend,
  hitTestFundHistory,
  klineVisibleCount,
  maColor
} from './js/chart.js';
import { store, syncStatus } from './js/store.js';
import { estimateFund, estimateScale } from './js/fund-est.js';
import { calibrateTail } from './js/fund-tail.js';
import {
  normalizeDca,
  sellableLots,
  summarizeSellable,
  avgStatus,
  lotStatus,
  backtestDca,
  buildLotsFromHistory,
  daysBetween,
  dateStrFromMs,
  fmtNum
} from './js/dca.js';
import {
  DIV_TTL,
  FUND_POS_TTL,
  FUND_TREND_TTL,
  FUND_HIST_TTL,
  MARKET_OPEN_MIN,
  MARKET_CLOSE_MIN,
  MARKET_WINDOW,
  SETTINGS_REV,
  RETIRED_GROUP_ID,
  DEFAULT_SETTINGS,
  STOCK_SORT_KEYS,
  FUND_SORT_KEYS,
  RANGE_LABELS,
  DEFAULT_RANGES,
  BOLL_PERIODS,
  BOLL_MINUTE,
  BOLL_LABELS,
  BOLL_MINUTE_WEEKS,
  BOLL_MINUTE_BARS
} from './js/consts.js';
import {
  pad2,
  todayStr,
  dateKeyOf,
  fmtPct,
  fmtMoney,
  signedMoney,
  fmtLots,
  fmtAmount
} from './js/format.js';
import {
  normalizeGroups,
  groupsOf,
  inGroup,
  groupName,
  splitGroupsByUsage,
  remapFundGroups,
  normalizeStocks,
  normalizeFunds,
  normalizeSettings
} from './js/model.js';
import { els, toast, showNotice } from './js/ui.js';

// 非扩展环境（H5 / 微信内置浏览器）复用同一套页面：铺满宽度并按手机重排
const NATIVE_EXT = typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);
if (!NATIVE_EXT) document.body.classList.add('full', 'h5');


const state = {
  view: 'stock',
  stocks: [],
  funds: [],
  groups: [],
  fundGroups: [],
  activeGroup: 'all',
  quotes: {},
  divRows: new Map(),
  fundInfo: {},
  fundEst: {},
  fundMkt: {},
  fundQuotes: null,
  fundQuotesAt: 0,
  fundPreds: {},
  dcaLots: {},
  dcaCode: null,
  fundPos: new Map(),
  quoteDate: null,
  quoteUsDate: null,
  usdCnyPct: null,
  settings: { ...DEFAULT_SETTINGS },
  sortKey: 'pct',
  sortDesc: true,
  fundSortKey: 'fundPct',
  fundSortDesc: true,
  lastQuoteAt: null,
  fundLastAt: null,
  timer: 0,
  busy: false,
  queued: false,
  fundBusy: false,
  suggestions: [],
  activeIndex: -1,
  searchSeq: 0,
  fundSuggestions: [],
  fundActiveIndex: -1,
  fundSearchSeq: 0,
  editingFund: null,
  editingStock: null,
  fundDetail: null,
  trendCache: new Map(),
  fundHistCache: new Map(),
  selectMode: false,
  selected: new Set(),
  detail: null
};

let searchTimer = 0;
let fundSearchTimer = 0;
let confirmResolve = null;

// 股票与基金各有一套独立的分组：state.groups / state.fundGroups
function groupSet(kind) {
  return kind === 'fund' ? state.fundGroups : state.groups;
}

function activeGroupSet() {
  return state.view === 'fund' ? state.fundGroups : state.groups;
}

// 添加时的归属：当前分组优先，否则未分组
function pickGroupForNew() {
  if (activeGroupSet().some(g => g.id === state.activeGroup)) return state.activeGroup;
  return null;
}

function renderGroupChecks(listEl, selected, groups = state.groups) {
  listEl.textContent = '';
  for (const g of groups) {
    const label = document.createElement('label');
    label.className = 'chk';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.gid = g.id;
    input.checked = selected.includes(g.id);
    label.append(input, document.createTextNode(g.name));
    listEl.appendChild(label);
  }
}

function readGroupChecks(listEl, groups = state.groups) {
  return [...listEl.querySelectorAll('input[type="checkbox"]')]
    .filter(input => input.checked)
    .map(input => input.dataset.gid)
    .filter(gid => groups.some(g => g.id === gid));
}

// 详情页头部的「分组」按钮：多选面板
let groupPanelTarget = null;

function openGroupPanel(kind, code) {
  const item = (kind === 'fund' ? state.funds : state.stocks).find(x => x.code === code);
  if (!item) return;
  const groups = groupSet(kind);
  if (!groups.length) {
    toast(kind === 'fund' ? '还没有基金分组，先点顶部「＋ 分组」创建一个' : '还没有股票分组，先点顶部「＋ 分组」创建一个');
    return;
  }
  groupPanelTarget = { kind, code };
  els.groupPanelTitle.textContent = `${item.name || code} · 分组`;
  renderGroupChecks(els.groupPanelList, groupsOf(item, groups), groups);
  els.groupPanel.classList.remove('hidden');
  pushPanelLayer(closeGroupPanel);
}

function closeGroupPanel() {
  const layered = popPanelLayer(closeGroupPanel);
  els.groupPanel.classList.add('hidden');
  groupPanelTarget = null;
  if (layered && !inPanelPop) releasePanelHistory();
}

async function saveGroupPanel() {
  const target = groupPanelTarget;
  if (!target) return;
  const groups = groupSet(target.kind);
  const gs = readGroupChecks(els.groupPanelList, groups);
  const item = (target.kind === 'fund' ? state.funds : state.stocks).find(
    x => x.code === target.code
  );
  closeGroupPanel();
  if (!item) return;
  item.groups = gs;
  if (target.kind === 'fund') await saveFunds();
  else await saveStocks();
  render();
  renderFunds();
  if (state.detail) renderDetailGroup();
  if (state.fundDetail) renderFundDetailGroup();
  toast(gs.length ? '分组已保存' : '已移出全部分组（只在「全部」显示）');
}

function dcaPlan(fund) {
  return normalizeDca(fund && fund.dca, todayStr());
}

function dcaLotsFor(code) {
  const all = state.dcaLots || {};
  return Array.isArray(all[code]) ? all[code] : [];
}

// H5 / APP 没有后台进程：打开页面时按历史净值补齐定投批次（扩展环境由 background.js 负责）
async function backfillDcaLots() {
  if (NATIVE_EXT) return;
  const active = state.funds.filter(fund => dcaPlan(fund).on);
  if (!active.length) return;
  const all = { ...(state.dcaLots || {}) };
  let changed = false;
  for (const fund of active) {
    try {
      const plan = dcaPlan(fund);
      const history = await fetchFundHistory(fund.code);
      const existing = Array.isArray(all[fund.code]) ? all[fund.code] : [];
      const next = buildLotsFromHistory(history && history.nav, existing, plan);
      if (JSON.stringify(next) !== JSON.stringify(existing)) {
        all[fund.code] = next;
        changed = true;
      }
    } catch {
      // 历史净值暂不可用时保留原批次，下次打开再补
    }
  }
  if (!changed) return;
  state.dcaLots = all;
  await store.set('dcaLots', all);
  renderFunds();
  if (state.fundDetail) renderFundDetailDca();
  if (state.dcaCode) renderDcaPanel();
}

async function init() {
  if (new URLSearchParams(location.search).get('full') === '1') {
    document.body.classList.add('full');
  }
  const [stocks, funds, groups, storedFundGroups, settings, fundPreds, dcaLots] = await Promise.all([
    store.get('stocks', []),
    store.get('funds', []),
    store.get('groups', []),
    store.get('fundGroups', []),
    store.get('settings', DEFAULT_SETTINGS),
    store.get('fundpred', {}),
    store.get('dcaLots', {})
  ]);
  state.fundPreds = fundPreds && typeof fundPreds === 'object' && !Array.isArray(fundPreds) ? fundPreds : {};
  state.dcaLots = dcaLots && typeof dcaLots === 'object' && !Array.isArray(dcaLots) ? dcaLots : {};
  const prevRev = settings && typeof settings === 'object' ? settings.rev : null;
  const needSplit = prevRev !== SETTINGS_REV;
  let fundRemap = new Map();
  if (needSplit) {
    // rev < 3 是两视图共用一套分组；rev 3 是整份复制出的两套，都按实际成员重新归位
    const shared =
      !(typeof prevRev === 'number' && prevRev >= 3) || !normalizeGroups(storedFundGroups).length;
    const split = splitGroupsByUsage(
      groups,
      shared ? null : storedFundGroups,
      shared ? storedFundGroups : [],
      stocks,
      funds
    );
    state.groups = split.stockGroups;
    state.fundGroups = split.fundGroups;
    fundRemap = split.remap;
  } else {
    state.groups = normalizeGroups(groups).filter(g => g.id !== RETIRED_GROUP_ID);
    state.fundGroups = normalizeGroups(storedFundGroups);
  }
  state.stocks = normalizeStocks(stocks, state.groups);
  state.funds = normalizeFunds(remapFundGroups(funds, fundRemap), state.fundGroups);
  state.settings = normalizeSettings(settings);
  state.view = state.settings.view;
  state.sortKey = STOCK_SORT_KEYS.has(state.settings.sortKey) ? state.settings.sortKey : 'pct';
  state.sortDesc = state.settings.sortDesc !== false;
  state.fundSortKey = FUND_SORT_KEYS.has(state.settings.fundSortKey) ? state.settings.fundSortKey : 'fundPct';
  state.fundSortDesc = state.settings.fundSortDesc !== false;
  const validActive = (id, list) => (id === 'all' || list.some(g => g.id === id) ? id : 'all');
  state.settings.activeGroup = validActive(state.settings.activeGroup, state.groups);
  state.settings.fundActiveGroup = validActive(state.settings.fundActiveGroup, state.fundGroups);
  state.activeGroup =
    state.view === 'fund' ? state.settings.fundActiveGroup : state.settings.activeGroup;
  const activeChanged = !!settings && (
    settings.activeGroup !== state.settings.activeGroup ||
    settings.fundActiveGroup !== state.settings.fundActiveGroup
  );
  els.refreshSel.value = String(state.settings.refreshSec);
  const inRetired = x =>
    !!x && (Array.isArray(x.groups) ? x.groups.includes(RETIRED_GROUP_ID) : x.groupId === RETIRED_GROUP_ID);
  const groupsChanged =
    needSplit ||
    activeChanged ||
    JSON.stringify(state.groups) !== JSON.stringify(normalizeGroups(groups));
  if (groupsChanged) {
    await store.set('groups', state.groups);
    await store.set('settings', state.settings);
  }
  if (
    needSplit ||
    JSON.stringify(state.fundGroups) !== JSON.stringify(normalizeGroups(storedFundGroups))
  ) {
    await store.set('fundGroups', state.fundGroups);
  }
  if ((Array.isArray(stocks) ? stocks : []).some(inRetired)) {
    await store.set('stocks', state.stocks);
  }
  if (JSON.stringify(state.funds) !== JSON.stringify(remapFundGroups(funds, fundRemap))) {
    await store.set('funds', state.funds);
  }
  if (settings && settings.rev !== SETTINGS_REV) {
    await store.set('settings', state.settings);
  }

  bind();
  // 紧凑模式下底部说明只露两行，完整口径放在悬停提示里
  document.querySelectorAll('.foot .note').forEach(note => {
    note.title = note.textContent.trim();
  });
  renderGroups();
  renderSettings();
  applyView();
  await refreshActive(true);
  schedule();
  watchSync();
  watchDcaLots();
  backfillDcaLots().catch(() => {});
  window.addEventListener('pagehide', flushFundPreds);
}

function watchDcaLots() {
  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.onChanged) return;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.dcaLots) return;
    const value = changes.dcaLots.newValue;
    state.dcaLots = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    renderFunds();
    if (state.fundDetail) renderFundDetailDca();
    if (state.dcaCode) renderDcaPanel();
  });
}

function bind() {
  els.refreshBtn.addEventListener('click', () => refreshActive(true));
  els.openTabBtn.addEventListener('click', openInTab);
  els.addBtn.addEventListener('click', submitInput);
  els.fundAddBtn.addEventListener('click', submitFundInput);
  els.fundEditOk.addEventListener('click', saveFundEdit);
  els.fundEditCancel.addEventListener('click', closeFundEdit);
  // 两种目标二选一：勾一个自动取消另一个，不能同时勾上，也不能都不勾
  els.fundEditModeLot.addEventListener('change', () => {
    setDcaGoalMode(els.fundEditModeLot.checked ? 'lot' : 'avg');
  });
  els.fundEditModeAvg.addEventListener('change', () => {
    setDcaGoalMode(els.fundEditModeAvg.checked ? 'avg' : 'lot');
  });
  els.fundEdit.addEventListener('click', e => {
    if (e.target === els.fundEdit) closeFundEdit();
  });
  [els.fundEditShares, els.fundEditCost].forEach(input => {
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') saveFundEdit();
      else if (e.key === 'Escape') closeFundEdit();
    });
  });
  els.stockEditOk.addEventListener('click', saveStockEdit);
  els.stockEditCancel.addEventListener('click', closeStockEdit);
  els.stockEdit.addEventListener('click', e => {
    if (e.target === els.stockEdit) closeStockEdit();
  });
  [els.stockEditShares, els.stockEditCost].forEach(input => {
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') saveStockEdit();
      else if (e.key === 'Escape') closeStockEdit();
    });
  });

  els.viewTabs.addEventListener('click', e => {
    const btn = e.target.closest('.vtab');
    if (btn && btn.dataset.view !== state.view) setView(btn.dataset.view);
  });

  els.settingsBtn.addEventListener('click', openSettings);
  els.settingsBack.addEventListener('click', closeSettings);
  els.syncNowBtn.addEventListener('click', syncNow);
  els.exportBtn.addEventListener('click', exportJson);
  els.importBtn.addEventListener('click', () => els.importFile.click());
  els.importFile.addEventListener('change', importJson);

  document.querySelectorAll('.chk input[data-col]').forEach(cb => {
    cb.addEventListener('change', async () => {
      state.settings.visibleCols[cb.dataset.col] = cb.checked;
      await store.set('settings', state.settings);
      render();
    });
  });

  document.querySelectorAll('.chk input[data-ind]').forEach(cb => {
    cb.addEventListener('change', async () => {
      state.settings.detailIndicators[cb.dataset.ind] = cb.checked;
      await store.set('settings', state.settings);
      if (state.detail && state.detail.mode === 'boll') {
        drawChart();
        renderDetailFoot();
      }
    });
  });

  els.addGroupBtn.addEventListener('click', beginAddGroup);
  els.groupTabs.addEventListener('click', onGroupTabClick);

  els.selectBtn.addEventListener('click', () => {
    if (state.selectMode) exitSelectMode();
    else enterSelectMode();
  });
  els.batchCancelBtn.addEventListener('click', exitSelectMode);
  els.batchAllBtn.addEventListener('click', toggleSelectAll);
  els.batchMoveBtn.addEventListener('click', moveSelected);

  els.dGroupBtn.addEventListener('click', () => {
    if (state.detail) openGroupPanel('stock', state.detail.code);
  });
  els.dEditBtn.addEventListener('click', () => {
    if (state.detail) openStockEdit(state.detail.code);
  });
  els.dPrevBtn.addEventListener('click', () => navigateDetail(-1));
  els.dNextBtn.addEventListener('click', () => navigateDetail(1));

  els.fundDetailBack.addEventListener('click', closeFundDetail);
  els.fdEditBtn.addEventListener('click', () => {
    if (state.fundDetail) openFundEdit(state.fundDetail.code);
  });
  els.fdDcaBtn.addEventListener('click', () => {
    if (state.fundDetail) openDcaPanel(state.fundDetail.code);
  });
  els.fdGroupBtn.addEventListener('click', () => {
    if (state.fundDetail) openGroupPanel('fund', state.fundDetail.code);
  });
  els.groupPanelOk.addEventListener('click', saveGroupPanel);
  els.groupPanelCancel.addEventListener('click', closeGroupPanel);
  els.groupPanel.addEventListener('click', e => {
    if (e.target === els.groupPanel) closeGroupPanel();
  });
  els.dcaPanelClose.addEventListener('click', closeDcaPanel);
  els.dcaPanel.addEventListener('click', e => {
    if (e.target === els.dcaPanel) closeDcaPanel();
  });
  els.dcaBacktestClose.addEventListener('click', closeDcaBacktest);
  els.dcaBacktest.addEventListener('click', e => {
    if (e.target === els.dcaBacktest) closeDcaBacktest();
  });
  els.dcaBacktestBtn.addEventListener('click', () => openDcaBacktest(state.dcaCode));
  els.dcaMarkAllBtn.addEventListener('click', () => {
    const code = state.dcaCode;
    if (!code) return;
    const fund = state.funds.find(f => f.code === code);
    if (!fund) return;
    const eff = fundEffective(fund);
    const plan = dcaPlan(fund);
    if (eff.nav === null) return;
    const sellable = sellableLots(dcaLotsFor(code), eff.nav, plan, todayStr());
    markDcaSold(code, sellable.map(lot => lot.d));
  });
  els.dcaPanelList.addEventListener('click', e => {
    const btn = e.target.closest('.dca-sold-btn');
    if (btn) markDcaSold(btn.dataset.code, btn.dataset.date);
  });
  els.fdTabs.addEventListener('click', e => {
    const btn = e.target.closest('.tab');
    if (btn) switchFundMode(btn.dataset.mode);
  });
  els.fdRange.addEventListener('click', e => {
    const btn = e.target.closest('.rng');
    const d = state.fundDetail;
    if (!btn || !d || d.mode === 'intraday' || d.mode === 'pred') return;
    d.ranges[d.mode] = Number(btn.dataset.range);
    d.hover = -1;
    renderFundRange();
    drawFundChart();
    updateFundFoot();
  });
  els.fdChart.addEventListener('mousemove', e => {
    const d = state.fundDetail;
    if (!d) return;
    if (d.mode === 'intraday') {
      if (!d.series) return;
      const idx = hitTestFundTrend(els.fdChart, d.series, e.clientX);
      if (idx !== d.hover) {
        d.hover = idx;
        drawFundChart();
      }
      return;
    }
    const view = fundHistoryView(d);
    if (!view) return;
    const idx = hitTestFundHistory(els.fdChart, view.points, e.clientX);
    if (idx !== d.hover) {
      d.hover = idx;
      drawFundChart();
    }
  });
  els.fdChart.addEventListener('mouseleave', () => {
    const d = state.fundDetail;
    if (!d || d.hover === -1) return;
    d.hover = -1;
    drawFundChart();
  });

  els.confirmOk.addEventListener('click', () => settleConfirm(true));
  els.confirmCancel.addEventListener('click', () => settleConfirm(false));
  els.confirm.addEventListener('click', e => {
    if (e.target === els.confirm) settleConfirm(false);
  });

  els.refreshSel.addEventListener('change', async () => {
    state.settings.refreshSec = Number(els.refreshSel.value) || 0;
    await store.set('settings', state.settings);
    schedule();
    updateSub();
    toast(
      !state.settings.refreshSec
        ? '已暂停自动刷新'
        : marketOpenNow()
          ? `每 ${state.settings.refreshSec} 秒刷新行情`
          : marketPhase() === 'pre'
            ? '盘前不自动刷新，09:15 起集合竞价并恢复刷新'
            : `休市期间不自动刷新（${MARKET_WINDOW}）`
    );
  });

  document.querySelectorAll('th.sortable').forEach(th => {
    th.addEventListener('click', async () => {
      const key = th.dataset.sort;
      const fund = !!th.closest('#fundTable');
      const keys = fund ? FUND_SORT_KEYS : STOCK_SORT_KEYS;
      if (!keys.has(key)) return;
      if (fund) {
        if (state.fundSortKey === key) {
          state.fundSortDesc = !state.fundSortDesc;
        } else {
          state.fundSortKey = key;
          state.fundSortDesc = key !== 'name';
        }
        state.settings.fundSortKey = state.fundSortKey;
        state.settings.fundSortDesc = state.fundSortDesc;
        await store.set('settings', state.settings);
        renderFunds();
        return;
      }
      if (state.sortKey === key) {
        state.sortDesc = !state.sortDesc;
      } else {
        state.sortKey = key;
        state.sortDesc = key !== 'name';
      }
      state.settings.sortKey = state.sortKey;
      state.settings.sortDesc = state.sortDesc;
      await store.set('settings', state.settings);
      render();
    });
  });

  els.tbody.addEventListener('click', async e => {
    if (state.selectMode) {
      const selTr = e.target.closest('tr[data-code]');
      if (selTr) toggleSelect(selTr.dataset.code);
      return;
    }
    const edit = e.target.closest('.stock-edit');
    if (edit) {
      openStockEdit(edit.dataset.code);
      return;
    }
    const btn = e.target.closest('.del-btn');
    if (btn) {
      const code = btn.dataset.code;
      const removed = state.stocks.find(s => s.code === code);
      state.stocks = state.stocks.filter(s => s.code !== code);
      state.divRows.delete(code);
      delete state.quotes[code];
      await saveStocks();
      render();
      if (removed) toast(`已删除 ${removed.name || code}`);
      return;
    }
    const tr = e.target.closest('tr[data-code]');
    if (tr) openDetail(tr.dataset.code);
  });

  els.detailBack.addEventListener('click', closeDetail);

  els.dTabs.addEventListener('click', e => {
    const btn = e.target.closest('.tab');
    if (btn) switchDetailMode(btn.dataset.mode);
  });

  els.dRange.addEventListener('click', e => {
    const btn = e.target.closest('.rng');
    const d = state.detail;
    if (!btn || btn.dataset.range === undefined || !d || d.mode === 'minute') return;
    d.ranges[d.mode === 'boll' ? d.bollPeriod : d.mode] = Number(btn.dataset.range);
    d.hover = -1;
    renderRange();
    drawChart();
    renderDetailFoot();
  });

  els.dBollPick.addEventListener('click', e => {
    const btn = e.target.closest('.rng');
    const d = state.detail;
    if (!btn || !d || d.mode !== 'boll') return;
    const period = btn.dataset.period;
    if (!BOLL_PERIODS.includes(period) || d.bollPeriod === period) return;
    d.bollPeriod = period;
    d.hover = -1;
    renderRange();
    drawChart();
    renderDetailFoot();
    loadBollSeries();
  });

  els.chart.addEventListener('mousemove', e => {
    const d = state.detail;
    if (!d) return;
    const series = activeSeries();
    if (!series) return;
    const idx =
      d.mode === 'minute'
        ? hitTest(els.chart, series, e.clientX)
        : d.mode === 'd5' || d.mode === 'd10'
          ? hitTestMulti(els.chart, series, e.clientX)
          : hitTestKline(
            els.chart,
            series,
            e.clientX,
            d.mode === 'boll' ? bollWindow(d) : d.ranges[d.mode]
          );
    if (idx !== d.hover) {
      d.hover = idx;
      drawChart();
    }
  });

  els.chart.addEventListener('mouseleave', () => {
    const d = state.detail;
    if (!d || d.hover === -1) return;
    d.hover = -1;
    drawChart();
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!els.fundEdit.classList.contains('hidden')) {
      closeFundEdit();
      return;
    }
    if (!els.stockEdit.classList.contains('hidden')) {
      closeStockEdit();
      return;
    }
    if (!els.groupPanel.classList.contains('hidden')) {
      closeGroupPanel();
      return;
    }
    if (!els.dcaPanel.classList.contains('hidden')) {
      closeDcaPanel();
      return;
    }
    if (!els.confirm.classList.contains('hidden')) {
      settleConfirm(false);
      return;
    }
    if (!els.settings.classList.contains('hidden')) {
      closeSettings();
      return;
    }
    if (state.fundDetail) {
      closeFundDetail();
      return;
    }
    if (state.detail) {
      closeDetail();
      return;
    }
    if (state.selectMode) exitSelectMode();
  });

  window.addEventListener('resize', () => {
    if (state.detail) {
      drawChart();
      renderDetailFoot();
    }
    fitListHeight();
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.detail) drawChart();
  });

  els.suggest.addEventListener('mousedown', async e => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    const item = state.suggestions[Number(li.dataset.index)];
    if (item) await addItems([{ code: item.code, name: item.name }]);
  });

  els.searchInput.addEventListener('input', () => {
    const q = els.searchInput.value.trim();
    clearTimeout(searchTimer);
    if (!q) {
      closeSuggest();
      return;
    }
    if (/[\s,，;；]/.test(q)) {
      closeSuggest();
      return;
    }
    searchTimer = setTimeout(() => runSearch(q), 250);
  });

  els.searchInput.addEventListener('keydown', e => {
    const open = !els.suggest.classList.contains('hidden') && state.suggestions.length > 0;
    if (e.key === 'ArrowDown' && open) {
      e.preventDefault();
      moveActive(1);
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      moveActive(-1);
    } else if (e.key === 'Escape') {
      closeSuggest();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      submitInput();
    }
  });

  document.addEventListener('click', e => {
    if (!els.searchWrap.contains(e.target)) closeSuggest();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshActive();
  });

  bindFundSearch();
  bindFundTable();
}

function bindFundSearch() {
  els.fundSearchInput.addEventListener('input', () => {
    const q = els.fundSearchInput.value.trim();
    clearTimeout(fundSearchTimer);
    if (!q) {
      closeFundSuggest();
      return;
    }
    if (/[\s,，;；]/.test(q)) {
      closeFundSuggest();
      return;
    }
    fundSearchTimer = setTimeout(() => runFundSearch(q), 250);
  });

  els.fundSearchInput.addEventListener('keydown', e => {
    const open = !els.fundSuggest.classList.contains('hidden') && state.fundSuggestions.length > 0;
    if (e.key === 'ArrowDown' && open) {
      e.preventDefault();
      moveFundActive(1);
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      moveFundActive(-1);
    } else if (e.key === 'Escape') {
      closeFundSuggest();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      submitFundInput();
    }
  });

  els.fundSuggest.addEventListener('mousedown', async e => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    const item = state.fundSuggestions[Number(li.dataset.index)];
    if (item) await addFundItems([{ code: item.code, name: item.name }]);
  });

  document.addEventListener('click', e => {
    if (!els.fundSearchWrap.contains(e.target)) closeFundSuggest();
  });
}

function bindFundTable() {
  els.fundTbody.addEventListener('click', async e => {
    if (state.selectMode) {
      const selTr = e.target.closest('tr[data-code]');
      if (selTr) toggleSelect(selTr.dataset.code);
      return;
    }
    const dcaBadge = e.target.closest('.dca-badge');
    if (dcaBadge) {
      openDcaPanel(dcaBadge.dataset.code);
      return;
    }
    const del = e.target.closest('.fund-del');
    if (del) {
      const fund = state.funds.find(f => f.code === del.dataset.code);
      if (!fund) return;
      const ok = await confirmDialog(`删除自选基金「${fund.name || fund.code}」？份额与成本价设置也一并删除。`, '删除');
      if (!ok) return;
      state.funds = state.funds.filter(f => f.code !== fund.code);
      delete state.fundInfo[fund.code];
      delete state.fundEst[fund.code];
      delete state.fundMkt[fund.code];
      if (state.dcaLots && state.dcaLots[fund.code]) {
        const nextLots = { ...state.dcaLots };
        delete nextLots[fund.code];
        state.dcaLots = nextLots;
        await store.set('dcaLots', state.dcaLots);
      }
      await saveFunds();
      renderFunds();
      sendDcaMessage('dca-sync');
      toast(`已删除 ${fund.name || fund.code}`);
      return;
    }
    const edit = e.target.closest('.fund-edit');
    if (edit) {
      openFundEdit(edit.dataset.code);
      return;
    }
    const tr = e.target.closest('tr[data-code]');
    if (tr) openFundDetail(tr.dataset.code);
  });

}

function schedule() {
  clearTimeout(state.timer);
  const sec = Number(state.settings.refreshSec) || 0;
  if (sec <= 0) return;
  if (!marketOpenNow()) {
    // 休市后不再拉数据，等到下一个交易时段开始再自动恢复
    state.timer = setTimeout(() => {
      if (!document.hidden) refreshActive(true);
      schedule();
    }, msUntilNextOpen());
    updateSub();
    return;
  }
  state.timer = setTimeout(async () => {
    if (!document.hidden) await refreshActive();
    schedule();
  }, sec * 1000);
}

function marketOpenNow(now = new Date()) {
  const day = now.getDay();
  if (day === 0 || day === 6) return false;
  const min = now.getHours() * 60 + now.getMinutes();
  return min >= MARKET_OPEN_MIN && min <= MARKET_CLOSE_MIN;
}

// 盘前（09:15 前）/ 集合竞价（09:15–09:30）/ 交易中 / 已收盘
function marketPhase(now = new Date()) {
  const day = now.getDay();
  if (day === 0 || day === 6) return 'closed';
  const min = now.getHours() * 60 + now.getMinutes();
  if (min > MARKET_CLOSE_MIN) return 'closed';
  if (min < MARKET_OPEN_MIN) return 'pre';
  if (min < 9 * 60 + 30) return 'auction';
  return 'open';
}

function marketPhaseText() {
  const phase = marketPhase();
  if (phase === 'pre') return ' · 盘前';
  if (phase === 'auction') return ' · 集合竞价';
  if (phase === 'closed') return ' · 已收盘';
  return '';
}

function msUntilNextOpen(now = new Date()) {
  const min = now.getHours() * 60 + now.getMinutes();
  const daysAhead = min < MARKET_OPEN_MIN ? 0 : 1;
  const next = new Date(now);
  next.setDate(next.getDate() + daysAhead);
  next.setHours(Math.floor(MARKET_OPEN_MIN / 60), MARKET_OPEN_MIN % 60, 0, 0);
  while (next.getDay() === 0 || next.getDay() === 6) next.setDate(next.getDate() + 1);
  return Math.max(1000, next - now);
}

async function refreshAll() {
  if (state.busy) {
    state.queued = true;
    return;
  }
  state.busy = true;
  els.refreshBtn.disabled = true;
  els.refreshBtn.textContent = '刷新中';
  try {
    if (state.stocks.length) {
      const quotes = await fetchQuotes(state.stocks.map(s => s.code));
      state.quotes = quotes;
      state.lastQuoteAt = new Date();
      await loadDividends();
      const renamed = state.stocks.map(s => {
        const q = quotes[s.code];
        return q && q.name && q.name !== s.name ? { ...s, name: q.name } : s;
      });
      if (renamed.some((s, i) => s.name !== state.stocks[i].name)) {
        state.stocks = renamed;
        await saveStocks();
      }
      showNotice('');
    } else {
      state.quotes = {};
      state.lastQuoteAt = null;
    }
  } catch (err) {
    showNotice(`行情获取失败：${err.message}，暂显示上次数据`);
  } finally {
    state.busy = false;
    els.refreshBtn.disabled = false;
    els.refreshBtn.textContent = '刷新';
    render();
    if (state.detail) {
      renderDetailHead();
      renderDetailDiv();
      renderDetailStats();
      if (state.detail.mode === 'minute') loadMinute();
      else if (state.detail.mode === 'd5' || state.detail.mode === 'd10') loadMultiDay(state.detail.mode);
      else if (state.detail.mode === 'boll') {
        if (state.detail.klines.day) drawChart();
        else loadBollSeries();
      } else loadKline(state.detail.mode);
    }
    if (state.queued) {
      state.queued = false;
      refreshAll();
    }
  }
}

function refreshActive(force = false) {
  return state.view === 'fund' ? refreshFunds(force) : refreshAll();
}

function setView(view) {
  const next = view === 'fund' ? 'fund' : 'stock';
  if (state.view === next) return;
  exitSelectMode();
  state.view = next;
  state.settings.view = next;
  state.activeGroup =
    next === 'fund' ? state.settings.fundActiveGroup : state.settings.activeGroup;
  store.set('settings', state.settings);
  applyView();
  if (next === 'fund') refreshFunds(true);
  else refreshAll();
}

function applyView() {
  const fund = state.view === 'fund';
  els.viewTabs.querySelectorAll('.vtab').forEach(btn => {
    const on = btn.dataset.view === state.view;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  els.searchWrap.classList.toggle('hidden', fund);
  els.stockTableWrap.classList.toggle('hidden', fund);
  els.stockFoot.classList.toggle('hidden', fund);
  els.fundSearchWrap.classList.toggle('hidden', !fund);
  els.fundTableWrap.classList.toggle('hidden', !fund);
  els.fundFoot.classList.toggle('hidden', !fund);
  closeSuggest();
  closeFundSuggest();
  renderGroups();
  render();
  renderFunds();
}

function navIsCurrent(info) {
  if (!info || !info.navDate) return false;
  if (info.navDate === todayStr()) return true;
  return !!state.quoteDate && info.navDate >= state.quoteDate;
}

function fundEffective(fund) {
  const info = state.fundInfo[fund.code] || null;
  if (!info) return { info: null, nav: null, pct: null, source: 'none' };
  if (navIsCurrent(info)) {
    return { info, nav: info.nav, pct: info.navPct, source: 'official' };
  }
  if (info.gsz) {
    return { info, nav: info.gsz, pct: info.gszPct, source: 'gsz' };
  }
  const est = state.fundEst[fund.code];
  if (est !== null && est !== undefined) {
    const nav =
      info.nav !== null ? Math.round(info.nav * (1 + est / 100) * 10000) / 10000 : null;
    return { info, nav, pct: est, source: 'est' };
  }
  return { info, nav: info.nav, pct: null, source: 'nav' };
}

// 纯债等无股票持仓的基金东财不给盘中估值，退回最近公布净值的日涨跌
function pctView(eff) {
  if (eff.pct !== null) return { pct: eff.pct, live: true };
  const info = eff.info;
  if (!info || !info.navDate || !Number.isFinite(info.navPct)) return null;
  return { pct: info.navPct, live: false, date: info.navDate };
}

// —— 预测核对：交易时段按日期存下盘中预测，等基金公司公布净值后回填实际涨跌 ——
const FUND_PRED_KEEP_DAYS = 365;
let predSaveTimer = 0;
let predDirty = false;

// 只核对最新公布净值的那一天，也就是列表里“昨日”的口径
function fundPredCheck(code) {
  const byDate = state.fundPreds[code];
  const info = state.fundInfo[code];
  if (!byDate || !info || !info.navDate) return null;
  const e = byDate[info.navDate];
  if (!e || !Number.isFinite(e.p)) return null;
  return { date: info.navDate, p: e.p, t: e.t, a: Number.isFinite(e.a) ? e.a : null };
}

function fundPredAccuracy() {
  let n = 0;
  let hits = 0;
  let errSum = 0;
  for (const code of Object.keys(state.fundPreds)) {
    const byDate = state.fundPreds[code] || {};
    for (const date of Object.keys(byDate)) {
      const e = byDate[date];
      if (!e || !Number.isFinite(e.p) || !Number.isFinite(e.a)) continue;
      n += 1;
      if (Math.sign(e.p) === Math.sign(e.a)) hits += 1;
      errSum += Math.abs(e.p - e.a);
    }
  }
  return n ? { n, hits, err: errSum / n } : null;
}

function recordFundPredictions() {
  const now = new Date();
  const dow = now.getDay();
  const hhmm = now.getHours() * 100 + now.getMinutes();
  if (dow === 0 || dow === 6 || hhmm < 930) return;
  const date = dateKeyOf(now.getTime());
  let changed = false;
  for (const fund of state.funds) {
    const eff = fundEffective(fund);
    // 净值已公布的那是实际值，不能当成预测样本
    if (eff.pct === null || eff.source === 'official' || eff.source === 'nav') continue;
    const info = eff.info || {};
    // 节假日 / 盘前东方财富估值还是上一交易日的，不记录
    if (eff.source === 'gsz' && String(info.gzTime || '').slice(0, 10) !== date) continue;
    if (eff.source === 'est' && state.quoteDate && state.quoteDate !== date) continue;
    // QDII 的估值按美股上一交易日算，和当天公布的净值日期对不上，不记入预测核对
    if (eff.source === 'est') {
      const pos = state.fundPos.get(fund.code);
      if (pos && pos.holdings.some(h => h.market === 'us')) continue;
    }
    const byDate = state.fundPreds[fund.code] || (state.fundPreds[fund.code] = {});
    const p = Math.round(eff.pct * 100) / 100;
    const prev = byDate[date];
    if (!prev || prev.p !== p) {
      byDate[date] = { p, t: now.getTime() };
      changed = true;
    }
  }
  if (changed) markPredsDirty();
}

function verifyFundPredictions() {
  let changed = false;
  for (const fund of state.funds) {
    const info = state.fundInfo[fund.code];
    const byDate = state.fundPreds[fund.code];
    if (!info || !info.navDate || info.navPct === null || !byDate) continue;
    const entry = byDate[info.navDate];
    if (!entry || Number.isFinite(entry.a)) continue;
    entry.a = Math.round(info.navPct * 100) / 100;
    changed = true;
  }
  if (changed) markPredsDirty();
}

// 打开详情页时顺手用历史净值回填更早几天的实际涨跌
function fillPredsFromHistory(code, nav) {
  const byDate = state.fundPreds[code];
  if (!byDate || !Array.isArray(nav) || !nav.length) return false;
  let changed = false;
  for (const row of nav) {
    if (!Number.isFinite(row.pct)) continue;
    const entry = byDate[dateKeyOf(row.t)];
    if (entry && !Number.isFinite(entry.a)) {
      entry.a = Math.round(row.pct * 100) / 100;
      changed = true;
    }
  }
  if (changed) markPredsDirty();
  return changed;
}

function markPredsDirty() {
  predDirty = true;
  if (predSaveTimer) return;
  predSaveTimer = window.setTimeout(() => {
    predSaveTimer = 0;
    flushFundPreds();
  }, 30000);
}

function flushFundPreds() {
  if (!predDirty) return;
  predDirty = false;
  const keepAfter = Date.now() - FUND_PRED_KEEP_DAYS * 86400000;
  for (const code of Object.keys(state.fundPreds)) {
    const byDate = state.fundPreds[code];
    if (!byDate || typeof byDate !== 'object') {
      delete state.fundPreds[code];
      continue;
    }
    for (const date of Object.keys(byDate)) {
      const e = byDate[date];
      if (!e || !Number.isFinite(e.p) || Date.parse(date) < keepAfter) delete byDate[date];
    }
    if (!Object.keys(byDate).length) delete state.fundPreds[code];
  }
  store.set('fundpred', state.fundPreds).catch(() => {});
}

async function loadFundPositions(codes, out) {
  const pending = [];
  await Promise.all(
    codes.map(async code => {
      const cached = await store.get(`fundpos7:${code}`, null);
      if (cached && cached.at && Date.now() - cached.at < FUND_POS_TTL && Array.isArray(cached.holdings)) {
        out.set(code, cached);
      } else {
        pending.push({ code, cached });
      }
    })
  );
  // 并发读缓存会打乱顺序，按传入代码顺序恢复，保证后续行情请求稳定
  const order = new Map(codes.map((code, i) => [code, i]));
  pending.sort((a, b) => order.get(a.code) - order.get(b.code));
  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const { code, cached } = pending[cursor++];
      try {
        const [holdings, ratios] = await Promise.all([
          fetchFundHoldings(code),
          fetchFundRatios(code).catch(() => null)
        ]);
        const pos = {
          at: Date.now(),
          holdings,
          stockRatio: ratios ? ratios.stockRatio : null,
          fundRatio: ratios ? ratios.fundRatio : null
        };
        // ETF 联接：若跟踪 ETF 自己的季报重仓也能取到（且不是美股），按 ETF 持仓估算比场内价更贴近净值，
        // 能避开折溢价和港股 15:00–16:00 的最后一段；集中度太低（缩放会超过 3 倍）或取不到时沿用场内价口径
        const link = holdings.length === 1 && holdings[0].etf ? holdings[0] : null;
        if (link && ratios && ratios.fundRatio > 0) {
          try {
            const [etfHoldings, etfRatios] = await Promise.all([
              fetchFundHoldings(link.code),
              fetchFundRatios(link.code).catch(() => null)
            ]);
            const tw = etfHoldings.reduce((s, h) => s + h.weight, 0);
            if (
              etfHoldings.length &&
              !etfHoldings[0].etf &&
              etfHoldings.every(h => h.market !== 'us') &&
              etfRatios &&
              etfRatios.stockRatio > 0 &&
              tw > 0 &&
              etfRatios.stockRatio / tw <= 3
            ) {
              pos.holdings = etfHoldings;
              pos.stockRatio = etfRatios.stockRatio;
              pos.linkRatio = ratios.fundRatio;
              pos.etfCode = link.code;
              pos.etfName = link.name;
            }
          } catch {
            // 跟踪 ETF 的持仓取不到时继续用场内价口径
          }
        }
        // 重仓没变时沿用上次的尾部校准结果，避免详情页刷新持仓时把 tail 丢掉
        if (
          cached &&
          cached.tail &&
          cached.tailAt &&
          JSON.stringify(cached.holdings) === JSON.stringify(pos.holdings)
        ) {
          pos.tail = cached.tail;
          pos.tailAt = cached.tailAt;
        }
        out.set(code, pos);
        await store.set(`fundpos7:${code}`, pos);
      } catch {
        if (cached && Array.isArray(cached.holdings)) out.set(code, cached);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, pending.length) }, worker));
}

const TAIL_TTL = 20 * 3600 * 1000;
const QUOTE_FRESH = 5 * 60 * 1000;
let tailBusy = false;

// 前十大之外的仓位用基准指数回归代理；校准放到首屏之后做，避免拖慢估值展示
async function calibrateTails(funds, positions) {
  if (tailBusy) return;
  const pending = funds.filter(fund => {
    const pos = positions.get(fund.code);
    if (!pos || !Array.isArray(pos.holdings) || !pos.holdings.length) return false;
    if (pos.holdings.some(h => h.etf)) return false;
    // 校准成功或失败都记一次时间，避免验证不过的基金每分钟重算
    return !(pos.tailAt && Date.now() - pos.tailAt < TAIL_TTL);
  });
  if (!pending.length) return;
  tailBusy = true;
  let changed = false;
  try {
    await Promise.all(
      pending.map(async fund => {
        const pos = positions.get(fund.code);
        let tail = null;
        try {
          tail = await calibrateTail(fund.code, pos);
        } catch {
          // 取数失败保持原口径
        }
        const had = !!pos.tail;
        pos.tailAt = Date.now();
        if (tail) {
          if (!had || pos.tail.sym !== tail.sym || pos.tail.beta !== tail.beta) changed = true;
          pos.tail = tail;
        } else if (had) {
          delete pos.tail;
          changed = true;
        }
        await store.set(`fundpos7:${fund.code}`, pos).catch(() => {});
      })
    );
  } finally {
    tailBusy = false;
  }
  if (changed) await applyTailEstimates(positions);
}

// 校准完成后取基准的实时行情，按新口径重算估值并刷新界面
async function applyTailEstimates(positions) {
  if (state.fundPos !== positions) return;
  if (Date.now() - (state.fundQuotesAt || 0) > QUOTE_FRESH) return;
  const syms = [...new Set([...positions.values()].filter(p => p && p.tail).map(p => p.tail.sym))];
  if (!syms.length) return;
  const idxQuotes = await fetchSymbolQuotes(syms).catch(() => ({}));
  const quotes = { ...(state.fundQuotes || {}) };
  for (const sym of syms) {
    if (idxQuotes[sym]) quotes[`@${sym}`] = idxQuotes[sym];
  }
  let changed = false;
  for (const fund of state.funds) {
    const pos = positions.get(fund.code);
    if (!pos) continue;
    state.fundEst[fund.code] = estimateFund(pos, quotes, fund, state.usdCnyPct);
    changed = true;
  }
  if (!changed) return;
  state.fundQuotes = quotes;
  state.fundQuotesAt = Date.now();
  recordFundPredictions();
  renderFunds();
  if (state.fundDetail) {
    renderFundDetailHead();
    renderFundDetailStats();
    renderFundDetailNote();
  }
  if (state.dcaCode) renderDcaPanel();
}

async function refreshFunds(force = false) {
  if (state.fundBusy) return;
  if (!force && Date.now() - (state.fundLastAt || 0) < 55000) return;
  if (!state.funds.length) {
    state.fundInfo = {};
    state.fundEst = {};
    state.fundMkt = {};
    state.fundPos = new Map();
    state.fundLastAt = null;
    showNotice('');
    renderFunds();
    return;
  }
  state.fundBusy = true;
  els.refreshBtn.disabled = true;
  els.refreshBtn.textContent = '刷新中';
  state.quoteDate = null;
  state.dcaLots = await store.get('dcaLots', state.dcaLots || {});
  try {
    const codes = state.funds.map(f => f.code);
    const [infos, fundQuotes] = await Promise.all([
      fetchFundInfo(codes),
      fetchQuotes(codes).catch(() => ({}))
    ]);
    // 上市基金（LOF/ETF）自身有场内报价，名称里带 基金/LOF/ETF；
    // 非上市基金按 6 位代码会落到同名股票上，靠名称过滤掉
    const fundMkt = {};
    for (const code of codes) {
      const q = fundQuotes[code];
      if (!q || q.price === null || q.pct === null) continue;
      if (!/基金|LOF|ETF/i.test(q.name || '')) continue;
      fundMkt[code] = q;
    }

    const needEstimate = state.funds.filter(f => {
      const info = infos[f.code];
      return info && !info.gsz && !navIsCurrent(info);
    });

    let quotes = {};
    const positions = new Map();
    state.quoteUsDate = null;
    state.usdCnyPct = null;
    if (needEstimate.length) {
      await loadFundPositions(needEstimate.map(f => f.code), positions);
      const stockCodes = new Set();
      const hkCodes = new Set();
      const usCodes = new Set();
      for (const [, pos] of positions) {
        for (const h of pos.holdings) {
          if (h.market === 'us') usCodes.add(h.code);
          else if (h.market === 'hk') hkCodes.add(h.code);
          else stockCodes.add(h.code);
        }
      }
      const [aQuotes, hkQuotes] = await Promise.all([
        stockCodes.size ? fetchQuotes([...stockCodes]).catch(() => ({})) : {},
        hkCodes.size ? fetchHkQuotes([...hkCodes]).catch(() => ({})) : {}
      ]);
      quotes = { ...aQuotes, ...hkQuotes };
      if (usCodes.size) {
        try {
          const [usQuotes, fx] = await Promise.all([
            fetchUsQuotes([...usCodes]),
            fetchUsdCnyPct().catch(() => null)
          ]);
          Object.assign(quotes, usQuotes);
          state.usdCnyPct = fx;
          const sample = Object.values(usQuotes).find(q => q.time);
          state.quoteUsDate = sample ? sample.time.slice(0, 10) : null;
        } catch {
          // 美股行情失败时只影响 QDII 估算，按无估值处理
        }
      }
      for (const q of Object.values(quotes)) {
        const m = String(q.time || '').match(/^(\d{4})[/-]?(\d{2})[/-]?(\d{2})/);
        if (!m) continue;
        state.quoteDate = `${m[1]}-${m[2]}-${m[3]}`;
        break;
      }
    }

    state.fundQuotes = quotes;
    state.fundQuotesAt = Date.now();
    const est = {};
    for (const fund of needEstimate) {
      est[fund.code] = estimateFund(positions.get(fund.code), quotes, fund, state.usdCnyPct);
    }

    state.fundInfo = infos;
    state.fundEst = est;
    state.fundMkt = fundMkt;
    state.fundPos = positions;
    state.fundLastAt = Date.now();
    verifyFundPredictions();
    recordFundPredictions();
    calibrateTails(needEstimate, positions).catch(() => {});

    const renamed = state.funds.map(f => {
      const info = infos[f.code];
      return info && info.name && info.name !== f.name ? { ...f, name: info.name } : f;
    });
    if (renamed.some((f, i) => f.name !== state.funds[i].name)) {
      state.funds = renamed;
      await saveFunds();
    }
    const missing = state.funds.filter(f => !infos[f.code]).map(f => f.code);
    showNotice(missing.length ? `未获取到基金：${missing.join('、')}（代码可能有误或已清盘）` : '');
  } catch (err) {
    showNotice(`基金数据获取失败：${err.message}，暂显示上次数据`);
  } finally {
    state.fundBusy = false;
    els.refreshBtn.disabled = false;
    els.refreshBtn.textContent = '刷新';
    renderFunds();
    if (state.fundDetail) {
      renderFundDetailHead();
      renderFundDetailStats();
      renderFundDetailNote();
      if (state.fundDetail.mode === 'pred') renderFundPred();
      loadFundTrend(state.fundDetail.code);
    }
  }
}

function visibleFunds() {
  if (state.activeGroup === 'all' || !state.fundGroups.some(g => g.id === state.activeGroup)) {
    return state.funds;
  }
  return state.funds.filter(f => inGroup(f, state.activeGroup, state.fundGroups));
}

function renderFunds() {
  renderFundSortMarks();

  els.fundTbody.textContent = '';
  const list = visibleFunds();
  const rows = list.map(fund => ({ fund, eff: fundEffective(fund) }));
  rows.sort(compareFundRows);

  const frag = document.createDocumentFragment();
  for (const row of rows) frag.appendChild(buildFundRow(row.fund, row.eff));
  els.fundTbody.appendChild(frag);

  const hasFunds = state.funds.length > 0;
  const hasVisible = list.length > 0;
  els.fundEmpty.classList.toggle('hidden', hasVisible);
  els.fundTable.classList.toggle('hidden', !hasVisible);
  renderFundEmpty(hasFunds);
  renderFundAccuracy();
  updateSub(hasVisible);
  fitListHeight();
  syncDcaBadge();
}

function renderFundAccuracy() {
  if (!els.fundAccNote) return;
  const acc = fundPredAccuracy();
  if (!acc) {
    els.fundAccNote.textContent = '';
    els.fundAccNote.classList.add('hidden');
    return;
  }
  els.fundAccNote.classList.remove('hidden');
  els.fundAccNote.textContent =
    `预测核对：已对比 ${acc.n} 次预测与公布净值，方向命中 ${Math.round((acc.hits / acc.n) * 100)}%，平均误差 ${acc.err.toFixed(2)} 个百分点。`;
}

// 预测核对视图：按日期列出每天的盘中预测与实际净值涨跌，附命中率与偏差统计
function renderFundPred() {
  const d = state.fundDetail;
  if (!d) return;
  const byDate = state.fundPreds[d.code] || {};
  const rows = Object.keys(byDate)
    .filter(date => byDate[date] && Number.isFinite(byDate[date].p))
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .map(date => {
      const e = byDate[date];
      return { date, p: e.p, a: Number.isFinite(e.a) ? e.a : null };
    });
  els.fdPred.textContent = '';
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'pd-empty';
    empty.textContent =
      '还没有预测记录：交易时段（09:30 后）打开扩展会自动记录当天预测，净值公布后自动回填实际涨跌。';
    els.fdPred.appendChild(empty);
    return;
  }
  const done = rows.filter(r => r.a !== null);
  const sum = document.createElement('div');
  sum.className = 'pd-sum';
  const addSum = (label, value) => {
    const s = document.createElement('span');
    s.textContent = label;
    const b = document.createElement('b');
    b.textContent = value;
    s.appendChild(b);
    sum.appendChild(s);
  };
  if (done.length) {
    const hits = done.filter(r => Math.sign(r.p) === Math.sign(r.a)).length;
    const err = done.reduce((s, r) => s + Math.abs(r.p - r.a), 0) / done.length;
    const maxErr = done.reduce((m, r) => Math.max(m, Math.abs(r.p - r.a)), 0);
    addSum('已核对 ', `${done.length} 天`);
    addSum('方向命中 ', `${Math.round((hits / done.length) * 100)}%`);
    addSum('平均误差 ', `${err.toFixed(2)} 点`);
    addSum('最大偏差 ', `${maxErr.toFixed(2)} 点`);
    if (rows.length > done.length) addSum('待公布 ', `${rows.length - done.length} 天`);
  } else {
    addSum('已记录 ', `${rows.length} 天`);
    const s = document.createElement('span');
    s.textContent = '实际净值待公布';
    sum.appendChild(s);
  }
  els.fdPred.appendChild(sum);

  const list = document.createElement('div');
  list.className = 'pd-list';
  const head = document.createElement('div');
  head.className = 'pd-head';
  for (const t of ['日期', '预测', '实际', '偏差', '方向']) {
    const c = document.createElement('span');
    c.textContent = t;
    head.appendChild(c);
  }
  list.appendChild(head);
  const year = String(new Date().getFullYear());
  const pctCls = v => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'pd-row';
    const c1 = document.createElement('span');
    c1.textContent = r.date.startsWith(year) ? r.date.slice(5) : r.date;
    c1.title = r.date;
    const c2 = document.createElement('span');
    c2.className = pctCls(r.p);
    c2.textContent = fmtPct(r.p);
    const c3 = document.createElement('span');
    if (r.a === null) {
      c3.className = 'flat';
      c3.textContent = '—';
    } else {
      c3.className = pctCls(r.a);
      c3.textContent = fmtPct(r.a);
    }
    const c4 = document.createElement('span');
    c4.textContent = r.a === null ? '—' : `${r.p - r.a > 0 ? '+' : ''}${(r.p - r.a).toFixed(2)}`;
    const c5 = document.createElement('span');
    if (r.a === null) {
      c5.className = 'flat';
      c5.textContent = '待公布';
    } else if (Math.sign(r.p) === Math.sign(r.a)) {
      c5.className = 'ok';
      c5.textContent = '✓';
    } else {
      c5.className = 'bad';
      c5.textContent = '✗';
    }
    row.append(c1, c2, c3, c4, c5);
    list.appendChild(row);
  }
  els.fdPred.appendChild(list);
}

function fundSortValue(row, key) {
  const { fund, eff } = row;
  switch (key) {
    case 'name':
      return ((eff.info && eff.info.name) || fund.name || fund.code || '').toLowerCase();
    case 'est':
      return eff.nav;
    case 'yest': {
      const check = fundPredCheck(fund.code);
      return check ? check.p : null;
    }
    case 'mkt': {
      const mkt = state.fundMkt[fund.code];
      return mkt ? mkt.pct : null;
    }
    case 'nav':
      return eff.info ? eff.info.nav : null;
    case 'day':
      return dayProfit(fund, eff);
    case 'hold':
      return holdProfit(fund, eff);
    default: {
      const pv = pctView(eff);
      return pv ? pv.pct : null;
    }
  }
}

function compareFundRows(a, b) {
  if (state.fundSortKey === 'name') {
    const c = String(fundSortValue(a, 'name')).localeCompare(
      String(fundSortValue(b, 'name')),
      'zh-Hans-CN'
    );
    return state.fundSortDesc ? -c : c;
  }
  const av = fundSortValue(a, state.fundSortKey);
  const bv = fundSortValue(b, state.fundSortKey);
  if (av === null && bv === null) return 0;
  if (av === null) return 1;
  if (bv === null) return -1;
  return state.fundSortDesc ? bv - av : av - bv;
}

function renderFundSortMarks() {
  els.fundTable.querySelectorAll('th.sortable').forEach(th => {
    th.querySelector('.ind').textContent =
      th.dataset.sort === state.fundSortKey ? (state.fundSortDesc ? '▼' : '▲') : '';
  });
}

function renderFundEmpty(hasFunds) {
  const title = els.fundEmpty.querySelector('.empty-title');
  const hint = els.fundEmpty.querySelector('.empty-hint');
  if (!hasFunds) {
    title.textContent = '还没有自选基金';
    hint.textContent = '搜索基金名称或输入 6 位代码；点击行查看估值走势，行尾 ✎ 设置份额与成本价';
    return;
  }
  title.textContent = `「${groupName(state.activeGroup, state.fundGroups)}」还没有自选基金`;
  hint.textContent = '添加基金会放入当前基金分组；也可在基金详情页把已有基金加入其它分组（可多个）';
}

function buildFundRow(fund, eff) {
  const info = eff.info;
  const tr = document.createElement('tr');
  tr.dataset.code = fund.code;
  tr.className = 'row-clickable';
  if (state.selectMode) {
    tr.classList.toggle('sel', state.selected.has(fund.code));
    tr.title = '点击选中 / 取消';
  } else {
    tr.title = '点击查看今日预测涨跌走势';
  }

  const tdName = document.createElement('td');
  tdName.className = 'c-name';
  const nm = document.createElement('div');
  nm.className = 'nm';
  nm.textContent = (info && info.name) || fund.name || fund.code;
  nm.title = nm.textContent;
  const cd = document.createElement('div');
  cd.className = 'cd';
  cd.textContent = fund.code;
  tdName.append(nm, cd);

  const plan = dcaPlan(fund);
  const lots = dcaLotsFor(fund.code);
  const avg = plan.on && lots.length ? avgStatus(lots, eff.nav, plan) : null;
  if (avg && avg.count) {
    const ready = lots.filter(
      lot => lot && !lot.sold && daysBetween(lot.d, todayStr()) >= plan.holdDays
    );
    const readyShares = ready.reduce((sum, lot) => sum + (Number(lot.shares) || 0), 0);
    const readyValue = eff.nav === null ? null : readyShares * Number(eff.nav);
    const gap = avg.gain === null ? null : plan.avgTarget - avg.gain;

    const avgLine = document.createElement('div');
    avgLine.className = 'dca-avg';
    const line1 = document.createElement('div');
    line1.append(`均价 ${avg.avgNav.toFixed(4)} `);
    const gainSpan = document.createElement('span');
    gainSpan.className =
      'pct ' + (avg.gain === null ? 'flat' : avg.gain > 0 ? 'up' : avg.gain < 0 ? 'down' : 'flat');
    gainSpan.textContent = avg.gain === null ? '—' : fmtPct(avg.gain);
    line1.appendChild(gainSpan);
    avgLine.appendChild(line1);

    if (readyValue !== null) {
      const line2 = document.createElement('div');
      line2.textContent =
        (gap === null ? '距 —' : gap <= 0 ? '已达标' : `距 ${gap.toFixed(2)}%`) +
        ` · 卖 ${fmtMoney(readyValue)}`;
      avgLine.appendChild(line2);
    }
    avgLine.title =
      `未卖 ${avg.count} 笔 / ${fmtNum(avg.shares)} 份，持仓均价 ${avg.avgNav.toFixed(4)}` +
      (avg.gain === null ? '' : `，均价收益 ${fmtPct(avg.gain)}`) +
      `；均价目标 +${plan.avgTarget}%` +
      (gap === null ? '' : gap <= 0 ? '（已达标）' : `，还需 ${gap.toFixed(2)} 个百分点`) +
      (readyValue === null ? '' : `；达标将卖出 ${ready.length} 笔 / ${fmtNum(readyShares)} 份 / 约 ${fmtMoney(readyValue)}`);
    tdName.appendChild(avgLine);

    if (eff.nav !== null) {
      const sellable = sellableLots(lots, eff.nav, plan, todayStr());
      if (sellable.length) {
        const sum = summarizeSellable(sellable, eff.nav);
        const badge = document.createElement('button');
        badge.type = 'button';
        badge.className = 'dca-badge';
        badge.dataset.code = fund.code;
        badge.textContent = `可卖 ${sum.count} 笔`;
        badge.title =
          `可卖 ${sum.count} 笔，共 ${fmtNum(sum.shares)} 份，约 ${fmtMoney(sum.value)}；` +
          `最高 +${sum.maxGain.toFixed(2)}%` +
          (plan.avgOn
            ? `\n持仓均价 ${avg.avgNav.toFixed(4)}${avg.gain === null ? '' : `（${fmtPct(avg.gain)}）`}`
            : '') +
          '\n点击查看批次';
        tdName.appendChild(badge);
      }
    }
  }

  const tdEst = numCell(eff.nav === null ? '—' : eff.nav.toFixed(4));
  tdEst.title = estimateTitle(fund, eff);

  const tdPct = numCell('—');
  tdPct.classList.add('pct', 'flat');
  const pv = pctView(eff);
  if (pv) {
    tdPct.textContent = `${pv.pct > 0 ? '+' : ''}${pv.pct.toFixed(2)}%`;
    if (pv.live) {
      tdPct.classList.remove('flat');
      tdPct.classList.add(pv.pct > 0 ? 'up' : pv.pct < 0 ? 'down' : 'flat');
    } else {
      tdPct.title = `无盘中估值（不持有股票或拿不到对应市场行情）；显示 ${pv.date} 公布净值时的日涨跌`;
    }
  }

  const check = fundPredCheck(fund.code);
  const tdYest = numCell('');
  tdYest.classList.add('yest');
  if (!check) {
    tdYest.textContent = '—';
    tdYest.title = info && info.navDate
      ? `${info.navDate} 没有预测记录；之后交易时段的预测会在公布净值后自动核对`
      : '暂无预测记录：交易时段打开过本扩展后会自动记录，等基金公司公布净值时回填实际涨跌';
  } else {
    const pred = document.createElement('div');
    pred.className = 'yp ' + (check.p > 0 ? 'up' : check.p < 0 ? 'down' : 'flat');
    pred.textContent = fmtPct(check.p);
    tdYest.appendChild(pred);
    const at = check.t ? new Date(check.t) : null;
    const atText = at ? ` ${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ${pad2(at.getHours())}:${pad2(at.getMinutes())}` : '';
    if (check.a !== null) {
      const hit = Math.sign(check.p) === Math.sign(check.a);
      const act = document.createElement('div');
      act.className = 'ya ' + (check.a > 0 ? 'up' : check.a < 0 ? 'down' : 'flat');
      act.textContent = `${fmtPct(check.a)}${hit ? '✓' : '✗'}`;
      tdYest.appendChild(act);
      const diff = check.p - check.a;
      tdYest.title = [
        `${check.date} 预测 ${fmtPct(check.p)}（${check.t ? atText.trim() : '—'} 记录）`,
        `${check.date} 实际净值涨跌 ${fmtPct(check.a)}`,
        `误差 ${diff >= 0 ? '+' : ''}${diff.toFixed(2)} 个百分点 · 方向${hit ? '一致' : '相反'}`
      ].join('\n');
    } else {
      tdYest.title = `${check.date} 预测 ${fmtPct(check.p)}（${atText.trim() || '—'} 记录），该日实际涨跌暂未取到，下次刷新会自动回填`;
    }
  }

  const tdNav = numCell(info && info.nav !== null ? info.nav.toFixed(4) : '—');
  if (info && info.navDate) tdNav.title = `净值日期 ${info.navDate}`;

  const mkt = state.fundMkt[fund.code] || null;
  const tdMkt = numCell('—');
  if (mkt) {
    tdMkt.textContent = `${mkt.pct > 0 ? '+' : ''}${mkt.pct.toFixed(2)}%`;
    tdMkt.classList.add('pct', mkt.pct > 0 ? 'up' : mkt.pct < 0 ? 'down' : 'flat');
    const lines = [
      `场内价 ${mkt.price.toFixed(3)}${mkt.prevClose ? ` · 昨收 ${mkt.prevClose.toFixed(3)}` : ''}`
    ];
    if (eff.nav) {
      const prem = (mkt.price / eff.nav - 1) * 100;
      lines.push(`相对估算净值 ${prem > 0 ? '+' : ''}${prem.toFixed(2)}%（折溢价）`);
    }
    tdMkt.title = lines.join('\n');
  }

  const day = dayProfit(fund, eff);
  const tdDay = numCell(day === null ? '—' : signedMoney(day));
  paintProfit(tdDay, day);
  if (day !== null && pv && !pv.live) {
    tdDay.title = `该基金无盘中估值；按 ${pv.date} 公布净值的日涨跌 × 持有份额计算`;
  }

  const hold = holdProfit(fund, eff);
  const tdHold = numCell(hold === null ? '—' : signedMoney(hold));
  paintProfit(tdHold, hold);
  if (fund.shares || fund.cost) {
    tdHold.title = `份额 ${fund.shares || 0}${fund.cost ? ` · 成本价 ${fund.cost}` : ''}`;
  }

  const tdActs = document.createElement('td');
  tdActs.className = 'del-cell';
  if (state.selectMode) {
    tdActs.appendChild(checkEl(fund.code));
  } else {
    const acts = document.createElement('div');
    acts.className = 'row-acts';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'act-btn fund-edit';
    edit.dataset.code = fund.code;
    edit.title = '设置持有份额与成本价';
    edit.textContent = '✎';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'act-btn fund-del';
    del.dataset.code = fund.code;
    del.title = '从自选基金删除';
    del.textContent = '✕';
    acts.append(edit, del);
    tdActs.appendChild(acts);
  }

  tr.append(tdName, tdEst, tdPct, tdYest, tdMkt, tdNav, tdDay, tdHold, tdActs);
  return tr;
}

function dayProfit(fund, eff) {
  if (!fund.shares || eff.nav === null) return null;
  const pv = pctView(eff);
  if (!pv) return null;
  const prev = eff.nav / (1 + pv.pct / 100);
  if (!Number.isFinite(prev)) return null;
  return (eff.nav - prev) * fund.shares;
}

function holdProfit(fund, eff) {
  if (!fund.shares || !fund.cost || eff.nav === null) return null;
  return (eff.nav - fund.cost) * fund.shares;
}

function paintProfit(td, value) {
  if (value === null) return;
  td.classList.add('pct');
  td.classList.add(value > 0 ? 'up' : value < 0 ? 'down' : 'flat');
}

function estimateTitle(fund, eff) {
  const info = eff.info;
  const lines = [];
  if (eff.source === 'official') {
    lines.push('今日净值已公布');
  } else if (eff.source === 'gsz') {
    lines.push(`东方财富盘中估值${info.gzTime ? ` ${info.gzTime}` : ''}`);
  } else if (eff.source === 'est') {
    const pos = state.fundPos.get(fund.code);
    const etf = pos ? pos.holdings.find(h => h.etf) : null;
    const us = pos ? pos.holdings.filter(h => h.market === 'us') : [];
    const link = pos && pos.linkRatio ? pos : null;
    if (link) {
      lines.push(
        `今日预测涨跌：按跟踪 ETF「${pos.etfName || ''} ${pos.etfCode}」季报重仓 ${pos.holdings.length} 只的实时涨跌推算，再乘联接仓位 ${pos.linkRatio}%`
      );
    } else if (etf) {
      const ratio = pos.fundRatio != null ? `，基金仓位 ${pos.fundRatio}%` : '';
      lines.push(`今日预测涨跌：按跟踪 ETF「${etf.name || etf.code} ${etf.code}」实时涨跌推算${ratio}`);
    } else if (us.length) {
      const d = state.quoteUsDate || '上一交易日';
      const fx = Number.isFinite(state.usdCnyPct)
        ? `，并计入美元兑人民币 ${state.usdCnyPct > 0 ? '+' : ''}${state.usdCnyPct.toFixed(2)}%`
        : '';
      lines.push(
        `今日预测涨跌：按美股 ${d} 收盘涨跌、${us.length} 只重仓加权估算${fx}；美股与 A 股不同步，这里用的是最近一个美股交易日的收盘数据`
      );
    } else {
      const hk = pos ? pos.holdings.filter(h => h.market === 'hk').length : 0;
      const detail = pos
        ? `（${pos.holdings.length} 只重仓${hk ? `，含港股 ${hk} 只` : ''}，股票仓位 ${pos.stockRatio != null ? `${pos.stockRatio}%` : '未知'}）`
        : '';
      lines.push(`今日预测涨跌：按最新季报前十大重仓估算${detail}`);
    }
  } else {
    lines.push(
      '该基金没有可用的股票行情（不持有股票，或重仓为暂不支持的市场），没有盘中估值；预测涨跌为灰色，显示最近公布净值的日涨跌'
    );
  }
  if (info && info.navDate) lines.push(`净值日期 ${info.navDate}`);
  return lines.join('\n');
}

function openDcaPanel(code) {
  const fund = state.funds.find(f => f.code === code);
  if (!fund) return;
  state.dcaCode = code;
  const wasHidden = els.dcaPanel.classList.contains('hidden');
  els.dcaPanel.classList.remove('hidden');
  renderDcaPanel();
  if (wasHidden) pushPanelLayer(closeDcaPanel);
}

function closeDcaPanel() {
  const layered = popPanelLayer(closeDcaPanel);
  els.dcaPanel.classList.add('hidden');
  state.dcaCode = null;
  if (layered && !inPanelPop) releasePanelHistory();
}

function closeDcaBacktest() {
  const layered = popPanelLayer(closeDcaBacktest);
  els.dcaBacktest.classList.add('hidden');
  if (layered && !inPanelPop) releasePanelHistory();
}

function btMoney(value) {
  const n = Number(value) || 0;
  return `${n >= 0 ? '+' : '-'}¥${fmtNum(Math.abs(n))}`;
}

function renderDcaBacktestRows(single, avg, hold) {
  const body = els.dcaBacktestBody;
  body.textContent = '';
  const head = document.createElement('div');
  head.className = 'bt-row bt-head';
  for (const text of ['方案', '卖出', '已实现', '浮亏', '合计', '每万']) {
    const cell = document.createElement('span');
    cell.textContent = text;
    head.appendChild(cell);
  }
  body.appendChild(head);
  const row = (name, sold, realized, unreal, total, per10k) => {
    const el = document.createElement('div');
    el.className = 'bt-row';
    const nm = document.createElement('span');
    nm.className = 'bt-name';
    nm.textContent = name;
    const s = document.createElement('span');
    s.textContent = sold;
    const cells = [
      [realized, 'money'],
      [unreal, 'money'],
      [total, 'money'],
      [per10k, 'per']
    ].map(([value, kind]) => {
      const cell = document.createElement('span');
      if (value === null) {
        cell.textContent = '—';
        return cell;
      }
      const n = Number(value) || 0;
      cell.className = 'pct ' + (n >= 0 ? 'up' : 'down');
      cell.textContent = kind === 'money' ? btMoney(n) : `${n >= 0 ? '+' : ''}${Math.round(n)}`;
      return cell;
    });
    el.append(nm, s, ...cells);
    body.appendChild(el);
  };
  row(
    `单笔 +${single.target}%`,
    `${single.sells} 笔`,
    single.realized,
    single.openValue - single.openCost,
    single.total,
    single.per10k
  );
  row(
    `均价 +${avg.target}%`,
    `${avg.sells} 笔·${avg.clears} 清`,
    avg.realized,
    avg.openValue - avg.openCost,
    avg.total,
    avg.per10k
  );
  row('纯持有', '—', null, null, hold.holdTotal, hold.holdPer10k);
}

async function openDcaBacktest(code) {
  if (!code) return;
  const fund = state.funds.find(f => f.code === code);
  if (!fund) return;
  const plan = dcaPlan(fund);
  const wasHidden = els.dcaBacktest.classList.contains('hidden');
  els.dcaBacktest.classList.remove('hidden');
  if (wasHidden) pushPanelLayer(closeDcaBacktest);
  els.dcaBacktestTitle.textContent = `${fund.name || code} · 定投回测`;
  els.dcaBacktestHint.textContent = '加载历史净值…';
  els.dcaBacktestBody.textContent = '';
  try {
    let hist = state.fundHistCache.get(code);
    if (!hist || !Array.isArray(hist.nav) || !hist.nav.length) {
      const raw = await fetchFundHistory(code);
      hist = { at: Date.now(), nav: raw.nav, ac: raw.ac };
      state.fundHistCache.set(code, hist);
    }
    if (els.dcaBacktest.classList.contains('hidden')) return;
    const pts = (hist.nav || [])
      .map(r => ({ d: dateStrFromMs(r.t), nav: Number(r.v) }))
      .filter(p => p.d && Number.isFinite(p.nav) && p.nav > 0);
    if (pts.length < 2) throw new Error('历史净值不足');
    const last = pts[pts.length - 1].d;
    const start = dateStrFromMs(Date.parse(`${last}T00:00:00`) - 365 * 86400000);
    const between = pts.filter(p => p.d >= start);
    const single = backtestDca(pts, { start, amount: plan.amount, target: plan.target, mode: 'lot' });
    const avg = backtestDca(pts, { start, amount: plan.amount, target: plan.avgTarget, mode: 'avg' });
    const hold = backtestDca(pts, { start, amount: plan.amount, target: 1, mode: 'hold' });
    els.dcaBacktestHint.textContent =
      `${start} ~ ${last}，${between.length} 个交易日，每日 ¥${fmtNum(plan.amount)}，忽略手续费；` +
      `单笔 +${plan.target}% 与 均价 +${plan.avgTarget}%（均价达标一次性清空未锁定批次）。`;
    renderDcaBacktestRows(single, avg, hold);
  } catch (err) {
    els.dcaBacktestHint.textContent = `回测失败：${(err && err.message) || '未知错误'}`;
  }
}

function sendDcaMessage(type, extra) {
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
  try {
    const pending = chrome.runtime.sendMessage({ type, ...(extra || {}) });
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch {
    // 后台未加载时忽略
  }
}

// 面板用的估值和后台定时检查的时间点不同，临界批次会差 ±1 笔；
// 弹窗打开期间把当前合计推给后台，保证图标数字和列表角标一致。
let badgeSentAt = 0;
let badgeSentCount = -1;
function syncDcaBadge() {
  if (!state.funds.length || !Object.keys(state.fundInfo).length) return;
  let count = 0;
  for (const fund of state.funds) {
    const eff = fundEffective(fund);
    if (eff.nav === null) continue;
    count += sellableLots(dcaLotsFor(fund.code), eff.nav, dcaPlan(fund), todayStr()).length;
  }
  const now = Date.now();
  if (count === badgeSentCount && now - badgeSentAt < 30000) return;
  badgeSentCount = count;
  badgeSentAt = now;
  sendDcaMessage('dca-badge', { count });
}

async function markDcaSold(code, dates) {
  const wanted = new Set(Array.isArray(dates) ? dates : [dates]);
  if (!wanted.size) return;
  const all = { ...(state.dcaLots || {}) };
  const list = Array.isArray(all[code]) ? all[code] : [];
  all[code] = list.map(lot => (wanted.has(lot.d) ? { ...lot, sold: true } : lot));
  state.dcaLots = all;
  await store.set('dcaLots', state.dcaLots);
  renderFunds();
  if (state.fundDetail) renderFundDetailDca();
  if (state.dcaCode) renderDcaPanel();
  sendDcaMessage('dca-check');
  toast('已标记为已卖');
}

function renderDcaPanel() {
  const code = state.dcaCode;
  if (!code) return;
  const fund = state.funds.find(f => f.code === code);
  if (!fund) {
    closeDcaPanel();
    return;
  }
  const eff = fundEffective(fund);
  const plan = dcaPlan(fund);
  const lots = dcaLotsFor(code);
  const price = eff.nav;
  const avg = avgStatus(lots, price, plan);
  const rows = lots.map(lot => {
    const st = lotStatus(lot, price, plan, todayStr());
    st.byAvg = !!(avg.hit && st.unlocked && !lot.sold);
    st.sellable = plan.avgOn ? st.byAvg : st.sellable;
    return { lot, st };
  });
  rows.sort((a, b) => {
    const sa = a.st.sellable ? 1 : a.lot.sold ? -1 : 0;
    const sb = b.st.sellable ? 1 : b.lot.sold ? -1 : 0;
    if (sa !== sb) return sb - sa;
    return a.lot.d < b.lot.d ? 1 : a.lot.d > b.lot.d ? -1 : 0;
  });
  const sellable = rows
    .filter(item => item.st.sellable)
    .map(item => ({ ...item.lot, ...item.st, value: item.lot.shares * price }));
  const sum = summarizeSellable(sellable, price);

  const avgText =
    plan.avgOn && avg.count
      ? `持仓均价 ${avg.avgNav.toFixed(4)}，均价收益 ${avg.gain === null ? '—' : fmtPct(avg.gain)}` +
        `${avg.hit ? '（已达标）' : ''}；`
      : '';
  const modeText = plan.avgOn
    ? `当前策略：均价收益率 +${plan.avgTarget}%；`
    : `当前策略：单笔收益率 +${plan.target}%；`;
  els.dcaPanelTitle.textContent = `${fund.name || code} · 定投批次`;
  els.dcaPanelHint.textContent =
    `每日 ${plan.amount} 元，${modeText}` +
    avgText +
    (price === null ? '当前净值不可用' : `当前${eff.source === 'official' ? '净值' : '估值'} ${price.toFixed(4)}`) +
    `。可卖 ${sum.count} 笔 / ${fmtNum(sum.shares)} 份，约 ${fmtMoney(sum.value)}。` +
    '默认有底仓，不按 7 天锁定；实际赎回按 FIFO 先卖最早份额。';
  els.dcaPanelList.textContent = '';
  els.dcaMarkAllBtn.disabled = sellable.length === 0;

  if (!lots.length) {
    const empty = document.createElement('div');
    empty.className = 'dca-empty';
    empty.textContent = plan.on
      ? '还没有批次：净值公布后会自动按交易日生成；今天开启的话今晚净值出来后才有第一笔。'
      : '这只基金还没开启每日定投。点基金行尾 ✎，勾选「每日定投」。';
    els.dcaPanelList.appendChild(empty);
    return;
  }

  const head = document.createElement('div');
  head.className = 'dca-row dca-head';
  for (const text of ['买入日', '买入净值', '份额', '收益', '距均价', '状态', '']) {
    const cell = document.createElement('span');
    cell.textContent = text;
    if (text === '距均价') {
      cell.title = `持仓均价收益距离均价目标（+${plan.avgTarget}%）还差多少；达标后全部未锁定批次可卖`;
    }
    head.appendChild(cell);
  }
  els.dcaPanelList.appendChild(head);

  for (const { lot, st } of rows) {
    const row = document.createElement('div');
    row.className = 'dca-row' + (st.sellable ? ' sellable' : '') + (lot.sold ? ' sold' : '');
    const date = document.createElement('span');
    date.textContent = lot.d.slice(5);
    date.title = lot.d;
    const nav = document.createElement('span');
    nav.textContent = Number(lot.nav).toFixed(4);
    const shares = document.createElement('span');
    shares.textContent = fmtNum(lot.shares);
    const gain = document.createElement('span');
    gain.className = 'pct ' + (st.gain === null ? 'flat' : st.gain > 0 ? 'up' : st.gain < 0 ? 'down' : 'flat');
    gain.textContent = st.gain === null ? '—' : fmtPct(st.gain);
    const dist = document.createElement('span');
    const gap = avg.gain === null || !plan.avgOn ? null : plan.avgTarget - avg.gain;
    dist.className = 'pct ' + (gap !== null && gap <= 0 ? 'up' : 'flat');
    dist.textContent = gap === null ? '—' : gap <= 0 ? '达标' : `${gap.toFixed(2)}%`;
    dist.title = plan.avgOn
      ? `均价收益 ${avg.gain === null ? '—' : fmtPct(avg.gain)}，目标 +${plan.avgTarget}%`
      : '当前策略为单笔目标';
    const status = document.createElement('span');
    status.className = 'dca-status';
    let label = '持有中';
    if (lot.sold) label = '已卖';
    else if (st.sellable) label = '可卖';
    else if (st.hit && st.unlocked) label = '单笔达标';
    else if ((st.hit || avg.hit) && !st.unlocked) label = `未满 ${plan.holdDays} 天`;
    status.textContent = label;
    const action = document.createElement('span');
    if (!lot.sold) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn mini dca-sold-btn';
      btn.dataset.code = code;
      btn.dataset.date = lot.d;
      btn.textContent = '标记已卖';
      action.appendChild(btn);
    }
    row.append(date, nav, shares, gain, dist, status, action);
    els.dcaPanelList.appendChild(row);
  }
}

function renderFundDetailDca() {
  const d = state.fundDetail;
  if (!d || !els.fdDca) return;
  const fund = state.funds.find(f => f.code === d.code);
  if (!fund) {
    els.fdDca.classList.add('hidden');
    return;
  }
  const eff = fundEffective(fund);
  const plan = dcaPlan(fund);
  if (!plan.on) {
    els.fdDca.classList.add('hidden');
    return;
  }
  const lots = dcaLotsFor(d.code).filter(lot => !lot.sold);
  const sellable = eff.nav === null ? [] : sellableLots(lots, eff.nav, plan, todayStr());
  const sum = summarizeSellable(sellable, eff.nav);
  const avg = avgStatus(lots, eff.nav, plan);
  els.fdDca.classList.remove('hidden');
  els.fdDca.textContent = '';
  const text = document.createElement('div');
  text.className = 'fd-dca-text';
  const first = document.createElement('div');
  first.append(`定投 ${lots.length} 笔`);
  if (sellable.length) {
    const sold = document.createElement('span');
    sold.className = 'pct up';
    sold.textContent = `可卖 ${sum.count} 笔`;
    first.append('，', sold, ` / ${fmtNum(sum.shares)} 份（约 ${fmtMoney(sum.value)}）`);
  } else {
    first.append('，暂无可卖批次');
  }
  text.appendChild(first);
  const second = document.createElement('div');
  if (plan.avgOn) {
    second.append(`当前策略：均价收益率 +${plan.avgTarget}%`);
    if (avg.count) {
      second.append(`（均价 ${avg.avgNav.toFixed(4)}，收益 `);
      const avgGain = document.createElement('span');
      avgGain.className =
        'pct ' + (avg.gain === null ? 'flat' : avg.gain > 0 ? 'up' : avg.gain < 0 ? 'down' : 'flat');
      avgGain.textContent = avg.gain === null ? '—' : fmtPct(avg.gain);
      second.append(avgGain);
      if (avg.gain !== null) {
        const gap = plan.avgTarget - avg.gain;
        second.append(gap <= 0 ? '，已达标' : `，距 ${gap.toFixed(2)}%`);
      }
      second.append('）');
    }
  } else {
    second.append(`当前策略：单笔收益率 +${plan.target}%`);
  }
  text.appendChild(second);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn mini';
  btn.textContent = '查看批次';
  btn.addEventListener('click', () => openDcaPanel(d.code));
  els.fdDca.append(text, btn);
}

function setDcaGoalMode(mode) {
  const avg = mode === 'avg';
  els.fundEditModeAvg.checked = avg;
  els.fundEditModeLot.checked = !avg;
  els.fundEditModeAvg.closest('.goal-row').classList.toggle('off', !avg);
  els.fundEditModeLot.closest('.goal-row').classList.toggle('off', avg);
}

function openFundEdit(code) {
  const fund = state.funds.find(f => f.code === code);
  if (!fund) return;
  const plan = dcaPlan(fund);
  state.editingFund = code;
  els.fundEditTitle.textContent = `${fund.name || code} · 持仓与定投设置`;
  els.fundEditShares.value = fund.shares ? String(fund.shares) : '';
  els.fundEditCost.value = fund.cost ? String(fund.cost) : '';
  els.fundEditDcaOn.checked = !!plan.on;
  els.fundEditDcaAmount.value = String(plan.amount);
  els.fundEditDcaTarget.value = String(plan.target);
  setDcaGoalMode(plan.avgOn ? 'avg' : 'lot');
  els.fundEditAvgTarget.value = String(plan.avgTarget);
  els.fundEditDcaStart.value = plan.start || todayStr();
  els.fundEditDcaNotify.checked = plan.notify;
  renderGroupChecks(els.fundEditGroups, groupsOf(fund, state.fundGroups), state.fundGroups);
  els.fundEdit.classList.remove('hidden');
  els.fundEditShares.focus();
  pushPanelLayer(closeFundEdit);
}

function closeFundEdit() {
  const layered = popPanelLayer(closeFundEdit);
  els.fundEdit.classList.add('hidden');
  state.editingFund = null;
  if (layered && !inPanelPop) releasePanelHistory();
}

async function saveFundEdit() {
  const fund = state.funds.find(f => f.code === state.editingFund);
  if (!fund) {
    closeFundEdit();
    return;
  }
  const shares = Number(els.fundEditShares.value);
  const cost = Number(els.fundEditCost.value);
  fund.shares = Number.isFinite(shares) && shares > 0 ? Math.round(shares * 100) / 100 : 0;
  fund.cost = Number.isFinite(cost) && cost > 0 ? Math.round(cost * 10000) / 10000 : null;
  const dcaOn = els.fundEditDcaOn.checked;
  if (dcaOn || fund.dca) {
    fund.dca = normalizeDca({
      on: dcaOn,
      amount: Number(els.fundEditDcaAmount.value),
      target: Number(els.fundEditDcaTarget.value),
      avgOn: els.fundEditModeAvg.checked,
      avgTarget: Number(els.fundEditAvgTarget.value),
      start: els.fundEditDcaStart.value || todayStr(),
      notify: els.fundEditDcaNotify.checked,
      holdDays: 0
    });
  }
  const gs = readGroupChecks(els.fundEditGroups, state.fundGroups);
  fund.groups = gs;
  await saveFunds();
  closeFundEdit();
  renderFunds();
  if (state.fundDetail && state.fundDetail.code === fund.code) {
    renderFundDetailGroup();
    renderFundDetailHead();
    renderFundDetailDca();
  }
  sendDcaMessage('dca-sync');
  toast('已保存');
}

async function saveFunds() {
  await store.set('funds', state.funds);
}

function openFundDetail(code) {
  const fund = state.funds.find(f => f.code === code);
  if (!fund) return;
  state.fundDetail = {
    code,
    series: null,
    holdings: [],
    loading: false,
    error: null,
    hover: -1,
    seq: 0,
    mode: 'intraday',
    ranges: { nav: 12, return: 12 },
    history: null,
    histLoading: false,
    histError: null,
    histSeq: 0,
    intradayFoot: ''
  };
  els.fundDetail.classList.remove('hidden');
  document.body.classList.add('panel-open');
  renderFundDetailHead();
  renderFundDetailGroup();
  renderFundModes();
  renderFundDetailStats();
  renderFundDetailNote();
  renderFundDetailHoldings();
  updateFundFoot();
  drawFundChart();
  loadFundTrend(code);
  pushPanelLayer(closeFundDetail);
}

function closeFundDetail() {
  const layered = popPanelLayer(closeFundDetail);
  state.fundDetail = null;
  els.fundDetail.classList.add('hidden');
  document.body.classList.remove('panel-open');
  if (layered && !inPanelPop) releasePanelHistory();
}

function renderFundDetailHead() {
  const d = state.fundDetail;
  if (!d) return;
  const fund = state.funds.find(f => f.code === d.code);
  const eff = fundEffective(fund);
  els.fdName.textContent = (eff.info && eff.info.name) || (fund && fund.name) || d.code;
  els.fdCode.textContent = d.code;
  els.fdNav.textContent = eff.nav === null ? '—' : eff.nav.toFixed(4);
  els.fdPct.className =
    'pct ' + (eff.pct === null ? 'flat' : eff.pct > 0 ? 'up' : eff.pct < 0 ? 'down' : 'flat');
  els.fdPct.textContent =
    eff.pct === null ? '' : `${eff.pct > 0 ? '+' : ''}${eff.pct.toFixed(2)}%`;
  els.fdPct.title =
    eff.source === 'official'
      ? '今日净值已公布'
      : eff.source === 'gsz'
        ? '东方财富盘中估值'
        : eff.source === 'est'
          ? estimateTitle(fund, eff)
          : '';
}

function renderFundDetailGroup() {
  const d = state.fundDetail;
  if (!d) return;
  const fund = state.funds.find(f => f.code === d.code);
  if (!fund) return;
  const gs = groupsOf(fund, state.fundGroups);
  els.fdGroupBtn.title = `所属基金分组：${gs.length ? gs.map(g => groupName(g, state.fundGroups)).join('、') : '未分组'}（点击修改，可多选）`;
}

function renderFundModes() {
  const d = state.fundDetail;
  if (!d) return;
  const pred = d.mode === 'pred';
  els.fdTabs.querySelectorAll('.tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === d.mode);
  });
  els.fdRange.classList.toggle('hidden', d.mode === 'intraday' || pred);
  els.fdChart.parentElement.classList.toggle('hidden', pred);
  els.fdPred.classList.toggle('hidden', !pred);
  els.fdStats.classList.toggle('hidden', pred);
  els.fundDetail.classList.toggle('hist', d.mode !== 'intraday');
  renderFundRange();
}

function renderFundRange() {
  const d = state.fundDetail;
  if (!d || d.mode === 'intraday' || d.mode === 'pred') return;
  const cur = d.ranges[d.mode];
  els.fdRange.querySelectorAll('.rng').forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.range) === cur);
  });
}

function switchFundMode(mode) {
  const d = state.fundDetail;
  if (!d || d.mode === mode) return;
  d.mode = mode;
  d.hover = -1;
  renderFundModes();
  renderFundDetailNote();
  renderFundDetailHoldings();
  updateFundFoot();
  drawFundChart();
  if (mode !== 'intraday' && !d.history && !d.histLoading) loadFundHistory(d.code);
}

function rangeCutoff(months) {
  if (!months) return 0;
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() - months, now.getDate()).getTime();
}

// 历史视图数据：nav 用单位净值，return 用累计净值并按区间起点归零
function fundHistoryView(d) {
  const hist = d.history;
  if (!hist || !hist.nav || hist.nav.length < 2) return null;
  const cutoff = rangeCutoff(d.ranges[d.mode]);
  if (d.mode === 'nav') {
    let points = hist.nav.filter(p => p.t >= cutoff);
    if (points.length < 2) points = hist.nav;
    return { kind: 'nav', points };
  }
  const src = hist.ac.length >= 2 ? hist.ac : hist.nav;
  let points = src.filter(p => p.t >= cutoff);
  if (points.length < 2) points = src;
  const base = points[0].v;
  return {
    kind: 'return',
    points: points.map(p => ({ t: p.t, v: (p.v / base - 1) * 100 }))
  };
}

function drawFundChart() {
  const d = state.fundDetail;
  if (!d) return;
  if (d.mode === 'pred') {
    renderFundPred();
    return;
  }
  if (d.mode === 'intraday') {
    drawFundTrend();
    return;
  }
  const theme = chartTheme();
  if (d.histLoading) {
    drawLoading(theme, d.mode === 'nav' ? '加载历史净值…' : '加载累计收益…', els.fdChart);
    return;
  }
  if (d.histError) {
    drawLoading(theme, `历史数据获取失败：${d.histError}`, els.fdChart);
    return;
  }
  const view = fundHistoryView(d);
  if (!view) {
    drawLoading(theme, '暂无可用的历史数据', els.fdChart);
    return;
  }
  drawFundHistoryChart(els.fdChart, view, d.hover, theme);
}

function updateFundFoot() {
  const d = state.fundDetail;
  if (!d) return;
  if (d.mode === 'pred') {
    els.fdFoot.textContent =
      '预测核对：记录交易时段（09:30 后）的盘中预测，每天保留最后一次；净值公布后自动回填实际涨跌。偏差 = 预测 − 实际（百分点），✓ 方向一致 / ✗ 方向相反。只保存在本机，最多保留 365 天。';
    return;
  }
  if (d.mode === 'intraday') {
    els.fdFoot.textContent = d.intradayFoot || '加载成分行情…';
    return;
  }
  const label = RANGE_LABELS[d.ranges[d.mode]] || '全部';
  if (d.histLoading) {
    els.fdFoot.textContent = d.mode === 'nav' ? '加载历史净值…' : '加载累计收益…';
    return;
  }
  if (d.histError) {
    els.fdFoot.textContent = `历史数据获取失败：${d.histError}`;
    return;
  }
  if (!d.history) {
    els.fdFoot.textContent = '暂无历史数据';
    return;
  }
  const src = d.mode === 'nav' ? d.history.nav : d.history.ac.length ? d.history.ac : d.history.nav;
  const last = src[src.length - 1];
  const t = last ? new Date(last.t) : null;
  const day = t ? ` · 数据截至 ${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}` : '';
  const basis = d.history.ac.length >= 2 ? '累计净值' : '单位净值';
  els.fdFoot.textContent =
    d.mode === 'nav'
      ? `单位净值历史 · ${label}${day} · 来源东方财富`
      : `累计收益按${basis}计算，区间起点为 0% · ${label}${day} · 来源东方财富`;
}

async function loadFundHistory(code, force = false) {
  const d = state.fundDetail;
  if (!d || d.code !== code) return;
  let entry = force ? null : state.fundHistCache.get(code) || null;
  if (!entry) {
    const stored = await store.get(`fundhist:${code}`, null);
    if (state.fundDetail !== d) return;
    if (stored && Array.isArray(stored.nav) && stored.nav.length >= 2) {
      entry = stored;
      state.fundHistCache.set(code, stored);
    }
  }
  if (!force && entry && Date.now() - entry.at < FUND_HIST_TTL) {
    d.history = entry;
    d.histLoading = false;
    d.histError = null;
    if (fillPredsFromHistory(code, entry.nav)) renderFunds();
    renderFundDetailStats();
    drawFundChart();
    updateFundFoot();
    return;
  }
  if (entry) d.history = entry;
  const seq = ++d.histSeq;
  d.histLoading = true;
  d.histError = null;
  drawFundChart();
  updateFundFoot();
  try {
    const raw = await fetchFundHistory(code);
    if (state.fundDetail !== d || d.histSeq !== seq) return;
    const next = { at: Date.now(), nav: raw.nav, ac: raw.ac };
    state.fundHistCache.set(code, next);
    d.history = next;
    d.histLoading = false;
    if (fillPredsFromHistory(code, next.nav)) renderFunds();
    renderFundDetailStats();
    drawFundChart();
    updateFundFoot();
    await store.set(`fundhist:${code}`, next);
  } catch (err) {
    if (state.fundDetail !== d || d.histSeq !== seq) return;
    d.histLoading = false;
    d.histError = (err && err.message) || '网络错误';
    drawFundChart();
    updateFundFoot();
  }
}

function renderFundDetailStats() {
  const d = state.fundDetail;
  if (!d) return;
  const fund = state.funds.find(f => f.code === d.code);
  const eff = fundEffective(fund);
  const info = eff.info;
  const pos = state.fundPos.get(d.code) || null;
  const etf = pos ? pos.holdings.find(h => h.etf) : null;
  const time = state.fundLastAt
    ? new Date(state.fundLastAt).toLocaleTimeString('zh-CN', { hour12: false })
    : '—';
  const check = fundPredCheck(d.code);
  const checkHit = check && check.a !== null ? Math.sign(check.p) === Math.sign(check.a) : null;
  const checkTip = check
    ? `${check.date} 预测 ${fmtPct(check.p)}，实际 ${check.a === null ? '待公布' : fmtPct(check.a)}` +
      (check.a === null ? '' : `，误差 ${(check.p - check.a).toFixed(2)} 个百分点 · 方向${checkHit ? '一致' : '相反'}`)
    : '交易时段打开过本扩展后会自动记录预测';
  const items = [
    ['最新净值', info && info.nav !== null ? info.nav.toFixed(4) : '—', ''],
    ['净值日期', info && info.navDate ? info.navDate.slice(5) : '—', ''],
    [
      '今日预测涨跌',
      eff.pct === null ? '—' : `${eff.pct > 0 ? '+' : ''}${eff.pct.toFixed(2)}%`,
      eff.pct === null ? 'flat' : eff.pct > 0 ? 'up' : eff.pct < 0 ? 'down' : 'flat'
    ],
    [
      '昨日预测',
      check ? fmtPct(check.p) : '—',
      check ? (check.p > 0 ? 'up' : check.p < 0 ? 'down' : 'flat') : '',
      checkTip
    ],
    [
      '昨日实际',
      check && check.a !== null ? `${fmtPct(check.a)}${checkHit ? ' ✓' : ' ✗'}` : '—',
      check && check.a !== null ? (check.a > 0 ? 'up' : check.a < 0 ? 'down' : 'flat') : '',
      checkTip
    ],
    [
      etf ? '基金仓位' : pos && pos.linkRatio ? '联接/ETF 仓位' : '股票仓位',
      etf
        ? pos.fundRatio != null
          ? `${pos.fundRatio}%`
          : '—'
        : pos && pos.linkRatio
          ? `${pos.linkRatio}% / ${pos.stockRatio != null ? `${pos.stockRatio}%` : '—'}`
          : pos && pos.stockRatio != null
            ? `${pos.stockRatio}%`
            : '—',
      ''
    ],
    [
      etf || (pos && pos.linkRatio) ? '跟踪标的' : '重仓股数',
      etf
        ? etf.code
        : pos && pos.linkRatio
          ? pos.etfCode
          : pos && pos.holdings.length
            ? `${pos.holdings.length} 只`
            : '—',
      ''
    ],
    ['估算时间', time, '']
  ];
  els.fdStats.textContent = '';
  for (const [k, v, cls, tip] of items) {
    const cell = document.createElement('div');
    cell.className = 'st';
    if (tip) cell.title = tip;
    const key = document.createElement('span');
    key.className = 'st-k';
    key.textContent = k;
    const val = document.createElement('span');
    val.className = 'st-v' + (cls ? ` ${cls}` : '');
    val.textContent = v;
    cell.append(key, val);
    els.fdStats.appendChild(cell);
  }
  renderFundDetailDca();
}

function renderFundDetailNote() {
  const d = state.fundDetail;
  if (!d) return;
  els.fdNote.classList.toggle('hidden', d.mode !== 'intraday');
  const eff = fundEffective(state.funds.find(f => f.code === d.code));
  if (eff.source === 'official') {
    const nav = eff.info.nav !== null ? eff.info.nav.toFixed(4) : '—';
    const pct =
      eff.info.navPct === null ? '—' : `${eff.info.navPct > 0 ? '+' : ''}${eff.info.navPct.toFixed(2)}%`;
    const pos = state.fundPos.get(d.code) || null;
    const tracked =
      pos && pos.linkRatio
        ? '跟踪 ETF 重仓'
        : pos && pos.holdings.some(h => h.etf)
          ? '跟踪 ETF'
          : '重仓股';
    els.fdNote.textContent = `今日净值已公布（${eff.info.navDate}）：${nav}，涨跌 ${pct}。下方走势为${tracked}盘中推算，仅供参考。`;
    return;
  }
  const pos = state.fundPos.get(d.code) || null;
  if (!pos || !pos.holdings.length) {
    els.fdNote.textContent =
      '该基金暂无可用季报重仓数据（货币基金、QDII 或新成立基金常见），无法推算估值走势。';
    return;
  }
  const etf = pos.holdings.find(h => h.etf);
  const tailNote = pos.tail
    ? `，其余仓位按「${pos.tail.name}」近 50 日回归代理（β ${pos.tail.beta.toFixed(2)}）`
    : '';
  if (pos.linkRatio) {
    const weight = pos.holdings.reduce((s, h) => s + h.weight, 0);
    els.fdNote.textContent = `该基金为 ETF 联接，按跟踪标的「${pos.etfName || ''} ${pos.etfCode}」季报重仓 ${pos.holdings.length} 只（合计权重 ${weight.toFixed(2)}%）× 个股实时涨跌推算，按 ETF 股票仓位 ${pos.stockRatio != null ? `${pos.stockRatio}%` : '未知'}、联接仓位 ${pos.linkRatio}% 缩放${tailNote}；实际净值以基金公司公布为准。`;
    return;
  }
  if (etf) {
    const ratio = pos.fundRatio != null ? `（基金仓位 ${pos.fundRatio}%）` : '';
    els.fdNote.textContent = `该基金为 ETF 联接基金，按跟踪标的「${etf.name || etf.code} ${etf.code}」实时涨跌推算${ratio}；实际净值以基金公司公布为准。`;
    return;
  }
  const weight = pos.holdings.reduce((s, h) => s + h.weight, 0);
  const ratio = pos.stockRatio != null ? `，按股票仓位 ${pos.stockRatio}% 缩放` : '';
  els.fdNote.textContent = pos.tail
    ? `按最新季报前十大重仓 ${pos.holdings.length} 只（合计权重 ${weight.toFixed(
        2
      )}%）× 个股实时涨跌推算${tailNote}；实际净值以基金公司公布为准。`
    : `按最新季报前十大重仓 ${pos.holdings.length} 只（合计权重 ${weight.toFixed(
        2
      )}%）× 个股实时涨跌推算${ratio}；实际净值以基金公司公布为准。`;
}

function renderFundDetailHoldings() {
  const d = state.fundDetail;
  if (!d) return;
  const rows = (d.holdings || []).slice().sort((a, b) => b.weight - a.weight);
  els.fdHoldings.textContent = '';
  els.fdHoldings.classList.toggle('hidden', !rows.length || d.mode !== 'intraday');
  if (!rows.length) return;
  const hd = document.createElement('div');
  hd.className = 'hd';
  const hName = document.createElement('span');
  hName.className = 'h-name';
  hName.textContent = rows.some(h => h.etf) ? '跟踪标的' : '重仓股';
  const hCode = document.createElement('span');
  hCode.className = 'h-code';
  const hW = document.createElement('span');
  hW.className = 'h-w';
  hW.textContent = '占比';
  const hP = document.createElement('span');
  hP.className = 'h-p';
  hP.textContent = '今日';
  hd.append(hName, hCode, hW, hP);
  els.fdHoldings.appendChild(hd);

  for (const h of rows) {
    const row = document.createElement('div');
    row.className = 'hrow';
    const nm = document.createElement('span');
    nm.className = 'h-name';
    nm.textContent = h.name || h.code;
    nm.title = nm.textContent;
    const cd = document.createElement('span');
    cd.className = 'h-code';
    cd.textContent = h.code;
    const w = document.createElement('span');
    w.className = 'h-w';
    w.textContent = h.etf ? '跟踪' : `${h.weight.toFixed(2)}%`;
    const p = document.createElement('span');
    p.className =
      'h-p ' + (h.pct === null ? 'flat' : h.pct > 0 ? 'up' : h.pct < 0 ? 'down' : 'flat');
    p.textContent = h.pct === null ? '—' : `${h.pct > 0 ? '+' : ''}${h.pct.toFixed(2)}%`;
    row.append(nm, cd, w, p);
    els.fdHoldings.appendChild(row);
  }
}

function drawFundTrend() {
  const d = state.fundDetail;
  if (!d || d.mode !== 'intraday') return;
  const theme = chartTheme();
  if (!d.series) {
    const text = d.error
      ? `走势获取失败：${d.error}`
      : d.loading
        ? '加载成分行情…'
        : '暂无可推算的估值走势';
    drawLoading(theme, text, els.fdChart);
    return;
  }
  const eff = fundEffective(state.funds.find(f => f.code === d.code));
  const navBase = eff.info && eff.info.nav !== null ? eff.info.nav : null;
  drawFundTrendChart(els.fdChart, d.series, d.hover, theme, navBase);
}

// 把各重仓股分时涨跌按权重合成基金估算涨跌，并按仓位缩放，与列表估算口径一致
// ETF 联接基金只有一条跟踪标的曲线，按基金仓位缩放
function buildFundSeries(pos, minutes) {
  const etf = pos.holdings.some(h => h.etf);
  const totalWeight = pos.holdings.reduce((s, h) => s + h.weight, 0);
  if (!totalWeight) return null;
  const scale = estimateScale(pos, etf, totalWeight);
  // 尾部回归口径：前十大用实时涨跌，其余仓位用基准指数走势补足
  const tail = !etf && pos.tail && pos.tail.beta > 0 && pos.tail.sym ? pos.tail : null;
  const tailMin = tail ? minutes.get(`@${tail.sym}`) : null;
  // 含港股时按真实时钟对轴（09:30=0，15:00=330）：港股午休 12:00–13:00 与 A 股 11:30–13:00
  // 不同，直接套用各自的压缩 idx 会在 13:00 之后错位
  const hasHk = pos.holdings.some(h => h.market === 'hk');
  const total = hasHk ? 330 : 240;
  const clockIdx = t => {
    const m = /^(\d{2})(\d{2})$/.exec(String(t || ''));
    if (!m) return null;
    const idx = Number(m[1]) * 60 + Number(m[2]) - 570;
    return idx >= 0 && idx <= 330 ? idx : null;
  };
  const ratio = etf
    ? pos.fundRatio != null
      ? pos.fundRatio
      : null
    : pos.stockRatio && pos.stockRatio > 0 && pos.stockRatio <= 100
      ? pos.stockRatio
      : null;
  // ETF 联接按跟踪 ETF 重仓推算时，还要乘联接基金持有 ETF 的仓位
  const link = !etf && pos.linkRatio && pos.linkRatio > 0 ? Math.min(pos.linkRatio, 110) / 100 : 1;
  const curves = [];
  for (const h of pos.holdings) {
    const m = minutes.get(h.code);
    if (!m || !m.prevClose) continue;
    const byIdx = new Map();
    for (const p of m.points) {
      const idx = hasHk ? clockIdx(p.t) : p.idx;
      if (idx === null) continue;
      byIdx.set(idx, (p.price / m.prevClose - 1) * 100);
    }
    if (byIdx.size) curves.push({ w: h.weight, byIdx });
  }
  if (!curves.length) return null;
  let tailByIdx = null;
  if (tail && tailMin && tailMin.prevClose) {
    tailByIdx = new Map();
    for (const p of tailMin.points) {
      const idx = hasHk ? clockIdx(p.t) : p.idx;
      if (idx === null) continue;
      tailByIdx.set(idx, (p.price / tailMin.prevClose - 1) * 100);
    }
    if (!tailByIdx.size) tailByIdx = null;
  }
  let maxIdx = 0;
  for (const c of curves) for (const idx of c.byIdx.keys()) if (idx > maxIdx) maxIdx = idx;
  if (tailByIdx) for (const idx of tailByIdx.keys()) if (idx > maxIdx) maxIdx = idx;
  const lastVals = new Map();
  let lastTail = null;
  const points = [];
  for (let idx = 0; idx <= maxIdx; idx++) {
    let sum = 0;
    let any = false;
    curves.forEach((c, i) => {
      if (c.byIdx.has(idx)) {
        lastVals.set(i, c.byIdx.get(idx));
        any = true;
      }
      if (lastVals.has(i)) sum += c.w * lastVals.get(i);
    });
    if (!any) continue;
    let pct;
    if (tailByIdx) {
      if (tailByIdx.has(idx)) lastTail = tailByIdx.get(idx);
      if (lastTail === null) continue;
      pct = (sum / 100) * link + tail.beta * lastTail;
    } else {
      pct = (sum * scale * link) / 100;
    }
    points.push({ idx, pct });
  }
  return points.length
    ? { points, scale, ratio, totalWeight, covered: curves.length, etf, total, tail: tailByIdx ? { name: tail.name, beta: tail.beta } : null }
    : null;
}

async function loadFundTrend(code, force = false) {
  const d = state.fundDetail;
  if (!d || d.code !== code) return;
  const cached = state.trendCache.get(code);
  if (!force && cached && Date.now() - cached.at < FUND_TREND_TTL) {
    applyFundTrend(d, cached);
    return;
  }
  const seq = ++d.seq;
  d.loading = true;
  d.error = null;
  d.intradayFoot = '加载成分行情…';
  updateFundFoot();
  drawFundTrend();
  try {
    const positions = new Map();
    await loadFundPositions([code], positions);
    if (state.fundDetail !== d || d.seq !== seq) return;
    const pos = positions.get(code);
    if (pos) state.fundPos.set(code, pos);
    renderFundDetailStats();
    renderFundDetailNote();
    if (!pos || !pos.holdings.length) {
      d.series = null;
      d.holdings = [];
      d.loading = false;
      renderFundDetailNote();
      renderFundDetailHoldings();
      d.intradayFoot = '该基金暂无可推算的重仓数据';
      updateFundFoot();
      drawFundTrend();
      return;
    }
    const minutes = new Map();
    const list = pos.holdings;
    let cursor = 0;
    const worker = async () => {
      while (cursor < list.length) {
        const h = list[cursor++];
        if (minutes.has(h.code)) continue;
        try {
          minutes.set(h.code, await fetchMinute(h.code));
        } catch {
          // 停牌或数据缺失的个股不参与推算
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
    if (state.fundDetail !== d || d.seq !== seq) return;
    if (pos.tail && pos.tail.sym) {
      try {
        minutes.set(`@${pos.tail.sym}`, await fetchMinute(pos.tail.sym, pos.tail.sym));
      } catch {
        // 基准分时取不到时退回按仓位缩放
      }
    }
    const series = buildFundSeries(pos, minutes);
    let dataDate = '';
    for (const [, m] of minutes) {
      if (m && m.date) {
        dataDate = m.date;
        break;
      }
    }
    d.series = series;
    d.holdings = list.map(h => {
      const m = minutes.get(h.code);
      const last = m ? m.points[m.points.length - 1] : null;
      const pct = m && last && m.prevClose ? (last.price / m.prevClose - 1) * 100 : null;
      return { code: h.code, name: h.name, weight: h.weight, etf: !!h.etf, pct };
    });
    d.loading = false;
    if (series) state.trendCache.set(code, { at: Date.now(), series, holdings: d.holdings, dataDate });
    renderFundDetailHoldings();
    const day = dataDate ? `${dataDate.slice(5)} ` : '';
    d.intradayFoot = series
      ? series.etf
        ? `${day}分时 · 按跟踪 ETF 实时涨跌推算 · 随列表自动刷新`
        : `${day}分时 · ${series.covered} 只重仓股参与推算${
            series.tail
              ? ` · 其余仓位按${series.tail.name}代理`
              : series.scale !== 1
                ? ` · 缩放 ${series.scale.toFixed(2)}`
                : ''
          } · 随列表自动刷新`
      : `重仓股均无当日分时数据，无法推算走势`;
    updateFundFoot();
    drawFundTrend();
  } catch (err) {
    if (state.fundDetail !== d || d.seq !== seq) return;
    d.loading = false;
    d.error = err.message;
    d.intradayFoot = `估值走势获取失败：${err.message}`;
    updateFundFoot();
    drawFundTrend();
  }
}

function applyFundTrend(d, cached) {
  d.series = cached.series;
  d.holdings = cached.holdings;
  d.loading = false;
  d.error = null;
  renderFundDetailHoldings();
  const day = cached.dataDate ? `${cached.dataDate.slice(5)} ` : '';
  d.intradayFoot = cached.series
    ? cached.series.etf
      ? `${day}分时 · 按跟踪 ETF 实时涨跌推算 · 随列表自动刷新`
      : `${day}分时 · ${cached.series.covered} 只重仓股参与推算${
          cached.series.tail
            ? ` · 其余仓位按${cached.series.tail.name}代理`
            : cached.series.scale !== 1
              ? ` · 缩放 ${cached.series.scale.toFixed(2)}`
              : ''
        } · 随列表自动刷新`
    : '该基金暂无可推算的重仓数据';
  updateFundFoot();
  drawFundTrend();
}

async function runFundSearch(keyword) {
  const seq = ++state.fundSearchSeq;
  try {
    const list = await searchFunds(keyword);
    if (seq !== state.fundSearchSeq) return;
    state.fundSuggestions = list;
    state.fundActiveIndex = list.length ? 0 : -1;
    renderFundSuggest();
  } catch {
    if (seq !== state.fundSearchSeq) return;
    state.fundSuggestions = [];
    closeFundSuggest();
  }
}

function renderFundSuggest() {
  const ul = els.fundSuggest;
  ul.textContent = '';
  if (!state.fundSuggestions.length) {
    closeFundSuggest();
    return;
  }
  state.fundSuggestions.forEach((item, i) => {
    const li = document.createElement('li');
    li.className = i === state.fundActiveIndex ? 'active' : '';
    li.dataset.index = String(i);
    const nm = document.createElement('span');
    nm.className = 's-name';
    nm.textContent = item.name;
    const cd = document.createElement('span');
    cd.className = 's-code';
    cd.textContent = item.code;
    const tp = document.createElement('span');
    tp.className = 's-market';
    tp.textContent = item.type || '';
    li.append(nm, cd, tp);
    ul.appendChild(li);
  });
  ul.classList.remove('hidden');
}

function moveFundActive(delta) {
  const n = state.fundSuggestions.length;
  if (!n) return;
  state.fundActiveIndex = (state.fundActiveIndex + delta + n) % n;
  [...els.fundSuggest.children].forEach((li, i) =>
    li.classList.toggle('active', i === state.fundActiveIndex)
  );
}

function closeFundSuggest() {
  clearTimeout(fundSearchTimer);
  state.fundSearchSeq += 1;
  els.fundSuggest.classList.add('hidden');
  els.fundSuggest.textContent = '';
  state.fundSuggestions = [];
  state.fundActiveIndex = -1;
}

async function submitFundInput() {
  clearTimeout(fundSearchTimer);
  const raw = els.fundSearchInput.value.trim();
  if (!raw) return;

  if (state.fundActiveIndex >= 0 && state.fundSuggestions[state.fundActiveIndex]) {
    const item = state.fundSuggestions[state.fundActiveIndex];
    await addFundItems([{ code: item.code, name: item.name }]);
    return;
  }

  const tokens = raw.split(/[\s,，;；]+/).filter(Boolean);
  if (tokens.length > 1 || /^\d+$/.test(tokens[0])) {
    const invalid = tokens.filter(t => !/^\d{6}$/.test(t));
    if (invalid.length) {
      toast(`基金代码为 6 位数字：${invalid.join('、')}`);
      return;
    }
    await addFundItems(tokens.map(code => ({ code, name: '' })), true);
    return;
  }

  await runFundSearch(raw);
  if (state.fundSuggestions.length) els.fundSuggest.classList.remove('hidden');
  else toast('没有匹配的基金，试试 6 位代码或全称');
}

async function addFundItems(items, batch = false) {
  const gid = pickGroupForNew();
  const joined = await joinExistingToGroup('fund', items.map(i => i.code), gid);
  const existing = new Set(state.funds.map(f => f.code));
  const fresh = items
    .filter(item => !existing.has(item.code))
    .map(item => ({ code: item.code, name: item.name || '', shares: 0, cost: null, groups: gid ? [gid] : [] }));
  closeFundSuggest();
  els.fundSearchInput.value = '';

  if (!fresh.length) {
    toast(
      joined.length
        ? joinedNote(joined, gid)
        : alreadyNote(state.funds, items.map(i => i.code), gid, true)
    );
    return;
  }

  let infos;
  try {
    infos = await fetchFundInfo(fresh.map(f => f.code));
  } catch (err) {
    const jn = joined.length ? `${joinedNote(joined, gid)}；` : '';
    toast(`${jn}基金代码校验失败：${err.message}`);
    return;
  }

  const valid = fresh
    .filter(f => infos[f.code])
    .map(f => ({ ...f, name: infos[f.code].name || f.name }));
  const missing = fresh.filter(f => !infos[f.code]).map(f => f.code);
  const msgs = [];
  if (valid.length) {
    state.funds = state.funds.concat(valid);
    await saveFunds();
    await refreshFunds(true);
    const where = gid ? `（已放入「${groupName(gid, state.fundGroups)}」）` : '';
    msgs.push(`已添加 ${valid.map(f => f.name || f.code).join('、')}${where}`);
  }
  if (joined.length) msgs.push(joinedNote(joined, gid));
  if (missing.length) msgs.push(`${batch ? '未找到' : '未获取到'}：${missing.join('、')}`);
  if (msgs.length) toast(msgs.join('；'));
}

// 分红明细 12 小时内不变：内存记一份加载时间，刷新时不再逐只读存储
const divLoadedAt = new Map();

async function loadDividends() {
  const pending = [];
  const kept = new Set();
  const now = Date.now();
  await Promise.all(
    state.stocks.map(async stock => {
      const code = stock.code;
      kept.add(code);
      if (now - (divLoadedAt.get(code) || 0) < DIV_TTL && state.divRows.get(code) != null) return;
      const cached = await store.get(`div:${code}`, null);
      if (cached && Array.isArray(cached.rows) && now - cached.at < DIV_TTL) {
        state.divRows.set(code, cached.rows);
        divLoadedAt.set(code, cached.at);
      } else {
        pending.push({ stock, cached });
      }
    })
  );
  for (const code of [...state.divRows.keys()]) {
    if (!kept.has(code)) {
      state.divRows.delete(code);
      divLoadedAt.delete(code);
    }
  }
  if (!pending.length) return;

  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const { stock, cached } = pending[cursor++];
      try {
        const rows = await fetchDividends(stock.code);
        state.divRows.set(stock.code, rows);
        divLoadedAt.set(stock.code, Date.now());
        await store.set(`div:${stock.code}`, { at: Date.now(), rows });
      } catch {
        state.divRows.set(stock.code, cached ? cached.rows : null);
        if (cached) divLoadedAt.set(stock.code, cached.at);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker));
}

function summaryFor(stock) {
  const quote = state.quotes[stock.code] || null;
  return summarizeDividends(state.divRows.get(stock.code) || [], quote ? quote.price : null);
}

// 日 K 收盘价按自然周 / 自然月取最后一个交易日，重采样成周线 / 月线收盘价
function mondayKey(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 日线按周/月取最后交易日重采样成周线 / 月线，供详情页 BOLL 图使用；
// 高开低收按区间聚合，KDJ 等用 high/low 的指标在周/月线上才准确
function resampleBars(bars, mode) {
  const out = [];
  let key = '';
  for (const b of bars) {
    const k = mode === 'month' ? b.date.slice(0, 7) : mondayKey(b.date);
    if (k !== key) {
      out.push({ ...b });
      key = k;
    } else {
      const cur = out[out.length - 1];
      cur.date = b.date;
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  return out;
}

function bollBands(bars, period = 20, k = 2) {
  const len = bars.length;
  const mid = new Array(len).fill(null);
  const up = new Array(len).fill(null);
  const low = new Array(len).fill(null);
  let sum = 0;
  let sum2 = 0;
  for (let i = 0; i < len; i++) {
    const c = bars[i].close;
    sum += c;
    sum2 += c * c;
    if (i >= period) {
      const o = bars[i - period].close;
      sum -= o;
      sum2 -= o * o;
    }
    if (i >= period - 1) {
      const m = sum / period;
      const sd = Math.sqrt(Math.max(0, sum2 / period - m * m));
      mid[i] = m;
      up[i] = m + k * sd;
      low[i] = m - k * sd;
    }
  }
  return { mid, up, low };
}

function visibleStocks() {
  if (state.activeGroup === 'all' || !state.groups.some(g => g.id === state.activeGroup)) {
    return state.stocks;
  }
  return state.stocks.filter(s => inGroup(s, state.activeGroup, state.groups));
}

function render() {
  renderSortMarks();
  applyColumns();
  els.tbody.textContent = '';

  const stocks = visibleStocks();
  const rows = stocks.map(stock => ({
    stock,
    quote: state.quotes[stock.code] || null,
    summary: summaryFor(stock)
  }));
  rows.sort(compareRows);

  const frag = document.createDocumentFragment();
  for (const row of rows) frag.appendChild(buildRow(row));
  els.tbody.appendChild(frag);

  const hasStocks = state.stocks.length > 0;
  const hasVisible = stocks.length > 0;
  els.empty.classList.toggle('hidden', hasVisible);
  els.table.classList.toggle('hidden', !hasVisible);
  renderEmpty(hasStocks);
  renderDivSum(rows);
  updateSub(hasVisible);
  fitListHeight();
}

// 弹窗最高 600px：其余部分实际占多高，列表就留多大空间；数量多时切换紧凑行
const POPUP_MAX_HEIGHT = 600;
const DENSE_ROW_LIMIT = 6;

function fitListHeight() {
  const wrap = state.view === 'fund' ? els.fundTableWrap : els.stockTableWrap;
  const rows = wrap.querySelector('tbody').rows.length;
  document.body.classList.toggle('dense', rows > DENSE_ROW_LIMIT);
  if (document.body.classList.contains('full')) {
    wrap.style.maxHeight = '';
    return;
  }
  if (state.detail || state.fundDetail || !els.settings.classList.contains('hidden')) return;
  let used = 0;
  for (const el of wrap.parentElement.children) {
    if (el !== wrap && el.offsetParent !== null) used += el.offsetHeight;
  }
  wrap.style.maxHeight = `${Math.max(160, POPUP_MAX_HEIGHT - used)}px`;
}

function renderEmpty(hasStocks) {
  const title = els.empty.querySelector('.empty-title');
  const hint = els.empty.querySelector('.empty-hint');
  if (!hasStocks) {
    title.textContent = '还没有自选股';
    hint.textContent = '搜索「贵州茅台」或输入 600519 回车添加';
    return;
  }
  title.textContent = `「${groupName(state.activeGroup, state.groups)}」还没有自选股`;
  hint.textContent = '添加股票会放入当前股票分组；行尾 ✎ 可填持仓股数与成本价，估算年股息';
}

function applyColumns() {
  const cols = state.settings.visibleCols;
  els.table.querySelectorAll('th[data-col]').forEach(th => {
    th.classList.toggle('hidden', cols[th.dataset.col] === false);
  });
}

function updateSub() {
  if (state.view === 'fund') {
    if (!state.funds.length) {
      els.subInfo.textContent = '添加自选基金开始跟踪';
      return;
    }
    const time = state.fundLastAt
      ? new Date(state.fundLastAt).toLocaleTimeString('zh-CN', { hour12: false })
      : '—';
    const paused = Number(state.settings.refreshSec) === 0 ? ' · 已暂停' : '';
    const status = paused || marketPhaseText();
    const scope =
      state.activeGroup === 'all' || !state.fundGroups.some(g => g.id === state.activeGroup)
        ? `${state.funds.length} 只基金`
        : `${groupName(state.activeGroup, state.fundGroups)} ${visibleFunds().length}/${state.funds.length} 只`;
    els.subInfo.textContent = `估值 ${time}（${MARKET_WINDOW}）· ${scope}${status}`;
    return;
  }
  if (!state.stocks.length) {
    els.subInfo.textContent = '添加自选股开始跟踪';
    return;
  }
  const time = state.lastQuoteAt
    ? state.lastQuoteAt.toLocaleTimeString('zh-CN', { hour12: false })
    : '—';
  const paused = Number(state.settings.refreshSec) === 0 ? ' · 已暂停' : '';
  const status = paused || marketPhaseText();
  const scope =
    state.activeGroup === 'all' || !state.groups.some(g => g.id === state.activeGroup)
      ? `${state.stocks.length} 只自选`
      : `${groupName(state.activeGroup, state.groups)} ${visibleStocks().length}/${state.stocks.length} 只`;
  els.subInfo.textContent = `行情 ${time}（${MARKET_WINDOW}）· ${scope}${status}`;
}

function renderGroups() {
  const wrap = els.groupTabs;
  const fund = state.view === 'fund';
  wrap.textContent = '';
  const all = document.createElement('button');
  all.type = 'button';
  all.className = 'grp all' + (state.activeGroup === 'all' ? ' active' : '');
  all.dataset.group = 'all';
  all.textContent = '全部';
  all.title = fund ? '查看全部自选基金' : '查看全部自选股';
  wrap.appendChild(all);
  for (const g of activeGroupSet()) wrap.appendChild(groupTabEl(g));
  const active = wrap.querySelector('.grp.active');
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function groupTabEl(g) {
  const el = document.createElement('div');
  el.className = 'grp' + (state.activeGroup === g.id ? ' active' : '');
  el.dataset.group = g.id;

  const name = document.createElement('button');
  name.type = 'button';
  name.className = 'g-name';
  name.dataset.act = 'switch';
  name.textContent = g.name;
  name.title = `查看分组「${g.name}」`;
  el.appendChild(name);

  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'g-act edit';
  edit.dataset.act = 'rename';
  edit.title = '重命名分组';
  edit.textContent = '✎';

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'g-act del';
  del.dataset.act = 'delete';
  del.title = '删除分组';
  del.textContent = '✕';
  el.append(edit, del);
  return el;
}

function onGroupTabClick(e) {
  const tab = e.target.closest('.grp');
  if (!tab || tab.classList.contains('editing')) return;
  const id = tab.dataset.group;
  const act = e.target.closest('[data-act]');
  if (act) {
    if (act.dataset.act === 'rename') beginRename(tab, id);
    else if (act.dataset.act === 'delete') deleteGroup(id);
    else switchGroup(id);
    return;
  }
  switchGroup(id);
}

async function switchGroup(id) {
  if (state.activeGroup === id) return;
  exitSelectMode();
  state.activeGroup = id;
  if (state.view === 'fund') state.settings.fundActiveGroup = id;
  else state.settings.activeGroup = id;
  await store.set('settings', state.settings);
  renderGroups();
  afterGroupChange();
}

function afterGroupChange() {
  render();
  renderFunds();
  if (state.detail) renderDetailGroup();
  if (state.fundDetail) renderFundDetailGroup();
}

// —— 批量选择并移动分组 ——
function currentList() {
  return state.view === 'fund' ? visibleFunds() : visibleStocks();
}

function checkEl(code) {
  const span = document.createElement('span');
  span.className = 'row-check' + (state.selected.has(code) ? ' on' : '');
  span.textContent = '✓';
  return span;
}

function enterSelectMode() {
  if (!currentList().length) {
    toast('当前分组没有可加入的自选');
    return;
  }
  state.selectMode = true;
  state.selected.clear();
  els.selectBtn.classList.add('active');
  els.selectBtn.textContent = '退出批量';
  els.batchBar.classList.remove('hidden');
  renderBatchGroups();
  render();
  renderFunds();
  updateBatchBar();
}

function exitSelectMode() {
  if (!state.selectMode) return;
  state.selectMode = false;
  state.selected.clear();
  els.selectBtn.classList.remove('active');
  els.selectBtn.textContent = '批量';
  els.batchBar.classList.add('hidden');
  updateBatchBar();
  render();
  renderFunds();
}

function toggleSelect(code) {
  if (state.selected.has(code)) state.selected.delete(code);
  else state.selected.add(code);
  render();
  renderFunds();
  updateBatchBar();
}

function toggleSelectAll() {
  const list = currentList();
  const allSel = list.length > 0 && list.every(item => state.selected.has(item.code));
  state.selected.clear();
  if (!allSel) for (const item of list) state.selected.add(item.code);
  render();
  renderFunds();
  updateBatchBar();
}

function updateBatchBar() {
  const unit = state.view === 'fund' ? '只基金' : '只股票';
  const list = currentList();
  els.batchCount.textContent = `已选 ${state.selected.size} ${unit}`;
  els.batchMoveBtn.disabled = !state.selected.size || !activeGroupSet().length;
  const allSel = list.length > 0 && list.every(item => state.selected.has(item.code));
  els.batchAllBtn.textContent = allSel ? '取消全选' : '全选';
}

function renderBatchGroups() {
  const groups = activeGroupSet();
  els.batchGroup.textContent = '';
  if (!groups.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '暂无分组';
    els.batchGroup.appendChild(opt);
    return;
  }
  for (const g of groups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    els.batchGroup.appendChild(opt);
  }
  const target = groups.find(g => g.id === state.activeGroup) || groups[0];
  if (target) els.batchGroup.value = target.id;
}

async function moveSelected() {
  const groups = activeGroupSet();
  const gid = els.batchGroup.value;
  if (!state.selected.size || !groups.some(g => g.id === gid)) return;
  const name = groupName(gid, groups);
  const unit = state.view === 'fund' ? '基金' : '股票';
  let changed = 0;
  const add = item => {
    if (!state.selected.has(item.code)) return item;
    const gs = groupsOf(item, groups);
    if (gs.includes(gid)) return item;
    changed += 1;
    return { ...item, groups: [...gs, gid] };
  };
  if (state.view === 'fund') {
    state.funds = state.funds.map(add);
    if (changed) await saveFunds();
  } else {
    state.stocks = state.stocks.map(add);
    if (changed) await saveStocks();
  }
  exitSelectMode();
  renderGroups();
  render();
  renderFunds();
  if (state.detail) renderDetailGroup();
  if (state.fundDetail) renderFundDetailGroup();
  toast(changed ? `已把 ${changed} 只${unit}加入「${name}」` : `所选${unit}已在「${name}」`);
}

async function beginAddGroup() {
  const wrap = els.groupTabs;
  if (wrap.querySelector('.grp.editing')) return;
  const el = document.createElement('div');
  el.className = 'grp editing active';
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = '分组名称';
  input.maxLength = 12;
  el.appendChild(input);
  wrap.appendChild(el);
  input.focus();

  let done = false;
  const fund = state.view === 'fund';
  const commit = async () => {
    if (done) return;
    done = true;
    const name = input.value.trim().slice(0, 12);
    if (!name) {
      renderGroups();
      return;
    }
    const g = { id: `${fund ? 'fg' : 'g'}-${Date.now().toString(36)}`, name };
    const groups = activeGroupSet();
    groups.push(g);
    state.activeGroup = g.id;
    if (fund) state.settings.fundActiveGroup = g.id;
    else state.settings.activeGroup = g.id;
    await store.set(fund ? 'fundGroups' : 'groups', groups);
    await store.set('settings', state.settings);
    renderGroups();
    afterGroupChange();
    toast(`已添加${fund ? '基金' : '股票'}分组「${g.name}」`);
  };
  const cancel = () => {
    if (done) return;
    done = true;
    renderGroups();
  };
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') cancel();
  });
  input.addEventListener('blur', commit);
}

function beginRename(tabEl, id) {
  const groups = activeGroupSet();
  const g = groups.find(x => x.id === id);
  if (!g) return;
  tabEl.textContent = '';
  tabEl.classList.add('editing');
  const input = document.createElement('input');
  input.type = 'text';
  input.value = g.name;
  input.maxLength = 12;
  tabEl.appendChild(input);
  input.focus();
  input.select();

  let done = false;
  const commit = async () => {
    if (done) return;
    done = true;
    const name = input.value.trim().slice(0, 12);
    if (name && name !== g.name) {
      g.name = name;
      await store.set(state.view === 'fund' ? 'fundGroups' : 'groups', groups);
      toast(`分组已重命名为「${g.name}」`);
    }
    renderGroups();
    afterGroupChange();
  };
  const cancel = () => {
    if (done) return;
    done = true;
    renderGroups();
  };
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') cancel();
  });
  input.addEventListener('blur', commit);
}

async function deleteGroup(id) {
  const fund = state.view === 'fund';
  const groups = activeGroupSet();
  const g = groups.find(x => x.id === id);
  if (!g) return;
  const list = fund ? state.funds : state.stocks;
  const unit = fund ? '只基金' : '只自选股';
  const count = list.filter(x => inGroup(x, id, groups)).length;
  const ok = await confirmDialog(
    `删除${fund ? '基金' : '股票'}分组「${g.name}」？${count ? `组内 ${count} ${unit}会从该分组移除，只属于它的将变为未分组（只在「全部」显示）。` : ''}`,
    '删除'
  );
  if (!ok) return;
  const strip = item => {
    if (!inGroup(item, id, groups)) return item;
    const rest = groupsOf(item, groups).filter(g => g !== id);
    return { ...item, groups: rest };
  };
  if (fund) {
    state.funds = state.funds.map(strip);
    state.fundGroups = groups.filter(x => x.id !== id);
  } else {
    state.stocks = state.stocks.map(strip);
    state.groups = groups.filter(x => x.id !== id);
  }
  if (state.activeGroup === id) {
    state.activeGroup = 'all';
    if (fund) state.settings.fundActiveGroup = 'all';
    else state.settings.activeGroup = 'all';
    await store.set('settings', state.settings);
  }
  await store.set(fund ? 'fundGroups' : 'groups', fund ? state.fundGroups : state.groups);
  if (fund) await saveFunds();
  else await saveStocks();
  renderGroups();
  afterGroupChange();
  toast('分组已删除');
}

// 返回键/浏览器后退：每打开一层面板（详情、设置、编辑、分组、确认框）压入一条历史，
// 返回时逐层关闭；列表层不再拦截，交给系统退出应用
const panelLayers = [];
let ignorePanelPops = 0;
let inPanelPop = false;

function pushPanelLayer(close) {
  if (panelLayers.includes(close)) return;
  panelLayers.push(close);
  history.pushState({ sd: 'panel' }, '');
}

function popPanelLayer(close) {
  const i = panelLayers.lastIndexOf(close);
  if (i < 0) return false;
  panelLayers.splice(i, 1);
  return true;
}

function releasePanelHistory() {
  if (history.state && history.state.sd === 'panel') {
    ignorePanelPops++;
    history.back();
  }
}

window.addEventListener('popstate', () => {
  if (ignorePanelPops > 0) {
    ignorePanelPops--;
    return;
  }
  const top = panelLayers[panelLayers.length - 1];
  if (!top) return;
  inPanelPop = true;
  try {
    top();
  } finally {
    inPanelPop = false;
  }
});

function confirmDialog(text, okLabel = '确定') {
  els.confirmText.textContent = text;
  els.confirmOk.textContent = okLabel;
  els.confirm.classList.remove('hidden');
  pushPanelLayer(closeConfirmLayer);
  if (confirmResolve) confirmResolve(false);
  return new Promise(resolve => {
    confirmResolve = resolve;
  });
}

function closeConfirmLayer() {
  settleConfirm(false);
}

function settleConfirm(ok) {
  const layered = popPanelLayer(closeConfirmLayer);
  els.confirm.classList.add('hidden');
  const resolve = confirmResolve;
  confirmResolve = null;
  if (resolve) resolve(ok);
  if (layered && !inPanelPop) releasePanelHistory();
}

function openSettings() {
  els.settings.classList.remove('hidden');
  document.body.classList.add('panel-open');
  renderSettings();
  refreshSyncStatus();
  pushPanelLayer(closeSettings);
}

function closeSettings() {
  const layered = popPanelLayer(closeSettings);
  els.settings.classList.add('hidden');
  document.body.classList.remove('panel-open');
  if (layered && !inPanelPop) releasePanelHistory();
}

function renderSettings() {
  document.querySelectorAll('.chk input[data-col]').forEach(cb => {
    cb.checked = state.settings.visibleCols[cb.dataset.col] !== false;
  });
  document.querySelectorAll('.chk input[data-ind]').forEach(cb => {
    cb.checked = state.settings.detailIndicators[cb.dataset.ind] !== false;
  });
}

async function refreshSyncStatus() {
  const st = await syncStatus();
  if (!st.ok) {
    els.syncStatus.textContent = `未启用同步：${st.reason || '浏览器账号不可用'}。可用导出 / 导入 JSON 跨设备迁移。`;
    return;
  }
  const used = st.used >= 1024 ? `${(st.used / 1024).toFixed(1)} KB` : `${st.used} B`;
  const who = st.email ? st.email : '当前浏览器账号';
  els.syncStatus.textContent = `已连接：${who} · 已用 ${used} / ${Math.round(
    st.quota / 1024
  )} KB。在其它设备登录同一账号，自选 / 分组 / 展示设置会自动同步。`;
}

async function syncNow() {
  const st = await syncStatus();
  if (!st.ok) {
    toast(`无法同步：${st.reason || '浏览器账号不可用'}`);
    await refreshSyncStatus();
    return;
  }
  await store.set('stocks', state.stocks);
  await store.set('groups', state.groups);
  await store.set('fundGroups', state.fundGroups);
  await store.set('funds', state.funds);
  await store.set('settings', state.settings);
  await refreshSyncStatus();
  toast('已同步到浏览器账号');
}

function exportJson() {
  const data = {
    app: 'stockdiv',
    version: 2,
    exportedAt: new Date().toISOString(),
    stocks: state.stocks,
    funds: state.funds,
    groups: state.groups,
    fundGroups: state.fundGroups,
    settings: state.settings
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `自选股股息-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('已导出 JSON');
}

async function importJson() {
  const file = els.importFile.files && els.importFile.files[0];
  els.importFile.value = '';
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast('导入失败：不是有效的 JSON 文件');
    return;
  }
  if (!data || (!Array.isArray(data.stocks) && !Array.isArray(data.funds))) {
    toast('导入失败：文件里没有自选股或自选基金列表');
    return;
  }
  const hasStocks = Array.isArray(data.stocks);
  const hasFunds = Array.isArray(data.funds);
  const groupsRaw = Array.isArray(data.groups) ? data.groups : state.groups;
  let groups;
  let fundGroups;
  let fundRemap = new Map();
  if (Array.isArray(data.fundGroups)) {
    groups = normalizeGroups(groupsRaw).filter(g => g.id !== RETIRED_GROUP_ID);
    fundGroups = normalizeGroups(data.fundGroups);
  } else {
    // 旧版导出只有一套共用分组：按成员拆成两套
    const split = splitGroupsByUsage(groupsRaw, null, [], data.stocks, data.funds);
    groups = split.stockGroups;
    fundGroups = split.fundGroups;
    fundRemap = split.remap;
  }
  const stocks = hasStocks ? normalizeStocks(data.stocks, groups) : state.stocks;
  const funds = normalizeFunds(
    remapFundGroups(hasFunds ? data.funds : state.funds, fundRemap),
    fundGroups
  );
  if (!stocks.length && !funds.length) {
    toast('导入失败：没有可识别的 6 位代码');
    return;
  }
  const ok = await confirmDialog(
    `导入 ${stocks.length} 只自选股、${funds.length} 只基金、${groups.length} 个股票分组 / ${fundGroups.length} 个基金分组，并覆盖当前的 ${
      state.stocks.length
    } 只自选、${state.funds.length} 只基金、两套分组和展示设置，继续？`,
    '导入'
  );
  if (!ok) return;

  state.groups = groups;
  state.fundGroups = fundGroups;
  state.stocks = stocks;
  state.funds = funds;
  const settings = normalizeSettings({ ...state.settings, ...(data.settings || {}) });
  settings.activeGroup =
    settings.activeGroup === 'all' || groups.some(g => g.id === settings.activeGroup)
      ? settings.activeGroup
      : 'all';
  settings.fundActiveGroup =
    settings.fundActiveGroup === 'all' || fundGroups.some(g => g.id === settings.fundActiveGroup)
      ? settings.fundActiveGroup
      : 'all';
  state.settings = settings;
  state.activeGroup =
    settings.view === 'fund' ? settings.fundActiveGroup : settings.activeGroup;
  state.sortKey = STOCK_SORT_KEYS.has(settings.sortKey) ? settings.sortKey : 'pct';
  state.sortDesc = settings.sortDesc !== false;
  state.fundSortKey = FUND_SORT_KEYS.has(settings.fundSortKey) ? settings.fundSortKey : 'fundPct';
  state.fundSortDesc = settings.fundSortDesc !== false;
  els.refreshSel.value = String(settings.refreshSec);

  await store.set('groups', state.groups);
  await store.set('fundGroups', state.fundGroups);
  await saveStocks();
  await saveFunds();
  await store.set('settings', state.settings);
  state.divRows.clear();
  state.quotes = {};
  state.fundInfo = {};
  state.fundEst = {};
  state.fundMkt = {};
  state.fundPos = new Map();
  state.fundLastAt = null;
  state.fundDetail = null;
  state.trendCache.clear();
  state.view = settings.view;
  exitSelectMode();
  renderGroups();
  renderSettings();
  applyView();
  schedule();
  await refreshActive(true);
  toast('导入完成');
}

function watchSync() {
  // 同一键可能连续收到多次变更（含本机写入的回声），只让最后一次落地
  const epochs = new Map();
  store.onSyncChanged(async keys => {
    const targets = keys.map(key => {
      const epoch = (epochs.get(key) || 0) + 1;
      epochs.set(key, epoch);
      return { key, epoch };
    });
    for (const { key, epoch } of targets) {
      const value = await store.pull(key);
      if (value === undefined) continue;
      if (epochs.get(key) !== epoch) continue;
      if (key === 'funds') {
        const next = normalizeFunds(value, state.fundGroups);
        if (JSON.stringify(next) === JSON.stringify(state.funds)) continue;
        state.funds = next;
        state.fundInfo = {};
        state.fundEst = {};
        state.fundMkt = {};
        state.fundPos = new Map();
        state.fundLastAt = null;
        state.trendCache.clear();
        if (state.view === 'fund') await refreshFunds(true);
        else renderFunds();
        updateSub();
        if (state.fundDetail) {
          renderFundDetailHead();
          renderFundDetailStats();
          loadFundTrend(state.fundDetail.code, true);
        }
      } else if (key === 'stocks') {
        const next = normalizeStocks(value, state.groups);
        if (JSON.stringify(next) === JSON.stringify(state.stocks)) continue;
        state.stocks = next;
        await refreshAll();
        if (state.detail) renderDetailGroup();
      } else if (key === 'groups') {
        state.groups = normalizeGroups(value).filter(g => g.id !== RETIRED_GROUP_ID);
        if (state.view === 'stock' && state.activeGroup !== 'all' && !state.groups.some(g => g.id === state.activeGroup)) {
          state.activeGroup = 'all';
          state.settings.activeGroup = 'all';
        }
        state.stocks = normalizeStocks(state.stocks, state.groups);
        renderGroups();
        render();
        if (state.detail) renderDetailGroup();
      } else if (key === 'fundGroups') {
        state.fundGroups = normalizeGroups(value);
        if (state.view === 'fund' && state.activeGroup !== 'all' && !state.fundGroups.some(g => g.id === state.activeGroup)) {
          state.activeGroup = 'all';
          state.settings.fundActiveGroup = 'all';
        }
        state.funds = normalizeFunds(state.funds, state.fundGroups);
        renderGroups();
        renderFunds();
        if (state.fundDetail) {
          renderFundDetailGroup();
          renderFundDetailNote();
        }
      } else if (key === 'settings') {
        const next = normalizeSettings(value);
        if (JSON.stringify(next) === JSON.stringify(state.settings)) continue;
        const prevView = state.view;
        state.settings = next;
        state.view = next.view;
        state.sortKey = STOCK_SORT_KEYS.has(next.sortKey) ? next.sortKey : 'pct';
        state.sortDesc = next.sortDesc !== false;
        state.fundSortKey = FUND_SORT_KEYS.has(next.fundSortKey) ? next.fundSortKey : 'fundPct';
        state.fundSortDesc = next.fundSortDesc !== false;
        state.settings.activeGroup =
          next.activeGroup === 'all' || state.groups.some(g => g.id === next.activeGroup)
            ? next.activeGroup
            : 'all';
        state.settings.fundActiveGroup =
          next.fundActiveGroup === 'all' || state.fundGroups.some(g => g.id === next.fundActiveGroup)
            ? next.fundActiveGroup
            : 'all';
        state.activeGroup =
          state.view === 'fund' ? state.settings.fundActiveGroup : state.settings.activeGroup;
        els.refreshSel.value = String(next.refreshSec);
        renderSettings();
        renderGroups();
        applyView();
        render();
        renderFunds();
        if (state.view !== prevView) refreshActive();
        schedule();
      }
    }
  });
}

function stockSortValue(row, key) {
  const quote = row.quote;
  switch (key) {
    case 'name':
      return ((quote && quote.name) || row.stock.name || row.stock.code || '').toLowerCase();
    case 'price':
      return quote ? quote.price : null;
    case 'yield':
      return row.summary.ttmYield;
    case 'dps':
      return row.summary.ttmDps > 0 ? row.summary.ttmDps : null;
    case 'ex':
      return row.summary.last ? Date.parse(row.summary.last.exDate) : null;
    case 'div': {
      const hold = stockHoldings(row.stock, quote, row.summary);
      return hold && hold.dividend !== null ? hold.dividend : null;
    }
    default:
      return quote ? quote.pct : null;
  }
}

function compareRows(a, b) {
  if (state.sortKey === 'name') {
    const c = String(stockSortValue(a, 'name')).localeCompare(
      String(stockSortValue(b, 'name')),
      'zh-Hans-CN'
    );
    return state.sortDesc ? -c : c;
  }
  const av = stockSortValue(a, state.sortKey);
  const bv = stockSortValue(b, state.sortKey);
  if (av === null && bv === null) return 0;
  if (av === null) return 1;
  if (bv === null) return -1;
  return state.sortDesc ? bv - av : av - bv;
}

function renderSortMarks() {
  els.table.querySelectorAll('th.sortable').forEach(th => {
    th.querySelector('.ind').textContent =
      th.dataset.sort === state.sortKey ? (state.sortDesc ? '▼' : '▲') : '';
  });
}

function buildRow({ stock, quote, summary }) {
  const tr = document.createElement('tr');
  tr.dataset.code = stock.code;
  tr.className = 'row-clickable';
  if (state.selectMode) {
    tr.classList.toggle('sel', state.selected.has(stock.code));
    tr.title = '点击选中 / 取消';
  } else {
    tr.title = '查看分时走势';
  }

  const tdName = document.createElement('td');
  tdName.className = 'c-name';
  const nm = document.createElement('div');
  nm.className = 'nm';
  nm.textContent = (quote && quote.name) || stock.name || stock.code;
  nm.title = nm.textContent;
  const cd = document.createElement('div');
  cd.className = 'cd';
  cd.textContent = stock.code;
  tdName.append(nm, cd);

  const tdPrice = numCell(quote && quote.price !== null ? quote.price.toFixed(2) : '—', 'price');

  const tdPct = numCell('—', 'pct');
  tdPct.classList.add('pct', 'flat');
  if (quote && quote.pct !== null) {
    const pct = quote.pct;
    tdPct.textContent = `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
    tdPct.classList.remove('flat');
    tdPct.classList.add(pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat');
  }

  const tdYield = numCell(summary.ttmYield === null ? '—' : `${summary.ttmYield.toFixed(2)}%`, 'yield');
  tdYield.classList.add('yld');
  if (summary.ttmYield === null) tdYield.classList.add('none');
  tdYield.title = summary.ttmEvents.length
    ? '近 12 个月：\n' +
      summary.ttmEvents
        .map(r => `${r.exDate}  ${r.plan || `10 派 ${r.dps10} 元`}`)
        .join('\n') +
      `\n合计 ${summary.ttmDps.toFixed(2)} 元/股（税前）`
    : '近 12 个月无已实施现金分红';

  const tdDps = numCell(summary.ttmDps > 0 ? summary.ttmDps.toFixed(2) : '—', 'dps');
  if (summary.last) {
    tdDps.title = `最近一次：${summary.last.exDate}  ${summary.last.plan || `10 派 ${summary.last.dps10} 元`}`;
  }

  const tdEx = numCell(summary.last ? summary.last.exDate : '—', 'ex');
  if (summary.last) tdEx.title = summary.last.plan || '';

  const hold = stockHoldings(stock, quote, summary);
  const tdDiv = document.createElement('td');
  tdDiv.className = 'num hold-cell';
  if (hold) {
    const val = document.createElement('div');
    val.className = 'hv';
    val.textContent = hold.value !== null ? fmtMoney(hold.value) : '—';
    const div = document.createElement('div');
    div.className = 'hd';
    div.textContent = hold.dividend !== null ? fmtMoney(hold.dividend) : '—';
    tdDiv.append(val, div);
    tdDiv.title = [
      `持仓 ${hold.shares} 股${stock.cost ? ` · 成本价 ${stock.cost}` : ''}`,
      `市值 ${hold.value !== null ? fmtMoney(hold.value) : '—'}`,
      hold.dividend !== null
        ? `年股息 ${fmtMoney(hold.dividend)} = 近12月每股派息 ${summary.ttmDps.toFixed(2)} × ${hold.shares} 股（税前）`
        : '年股息 —（近 12 个月没有已实施现金分红）',
      hold.profit !== null
        ? `浮动盈亏 ${signedMoney(hold.profit)}${hold.costValue ? `（${hold.profit >= 0 ? '+' : ''}${((hold.profit / hold.costValue) * 100).toFixed(2)}%）` : ''}`
        : ''
    ]
      .filter(Boolean)
      .join('\n');
  } else {
    tdDiv.textContent = '—';
    tdDiv.title = '点行尾 ✎ 填写持仓股数与成本价，按近12月每股派息估算年股息';
  }

  const tdDel = document.createElement('td');
  tdDel.className = 'del-cell';
  if (state.selectMode) {
    tdDel.appendChild(checkEl(stock.code));
  } else {
    const acts = document.createElement('div');
    acts.className = 'row-acts';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'act-btn stock-edit';
    edit.dataset.code = stock.code;
    edit.title = '设置持仓股数与成本价';
    edit.textContent = '✎';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'act-btn del-btn';
    del.dataset.code = stock.code;
    del.title = '从自选删除';
    del.textContent = '✕';
    acts.append(edit, del);
    tdDel.appendChild(acts);
  }

  const cols = state.settings.visibleCols;
  tr.appendChild(tdName);
  if (cols.price !== false) tr.appendChild(tdPrice);
  if (cols.pct !== false) tr.appendChild(tdPct);
  if (cols.yield !== false) tr.appendChild(tdYield);
  if (cols.dps !== false) tr.appendChild(tdDps);
  if (cols.ex !== false) tr.appendChild(tdEx);
  if (cols.div !== false) tr.appendChild(tdDiv);
  tr.appendChild(tdDel);
  return tr;
}

function numCell(text, col) {
  const td = document.createElement('td');
  td.className = 'num';
  if (col) td.dataset.col = col;
  td.textContent = text;
  return td;
}

// 持仓：市值按现价、年股息按近 12 月每股派息估算，成本价可留空
function stockHoldings(stock, quote, summary) {
  const shares = stock && stock.shares > 0 ? stock.shares : 0;
  if (!shares) return null;
  const price = quote && quote.price !== null && quote.price > 0 ? quote.price : null;
  const value = price !== null ? price * shares : null;
  const costValue = stock.cost ? stock.cost * shares : null;
  const profit = value !== null && costValue !== null ? value - costValue : null;
  const dividend = summary && summary.ttmDps > 0 ? summary.ttmDps * shares : null;
  return { shares, value, costValue, profit, dividend };
}

function divSumItem(label, text, cls) {
  const span = document.createElement('span');
  span.className = 'ds-item' + (cls ? ` ${cls}` : '');
  const k = document.createElement('span');
  k.className = 'ds-k';
  k.textContent = label;
  const v = document.createElement('b');
  v.textContent = text;
  span.append(k, v);
  return span;
}

// 列表上方的持仓汇总：只统计当前分组里填写了股数的股票
function renderDivSum(rows = null) {
  if (state.view !== 'stock') {
    els.divSum.classList.add('hidden');
    els.divSum.textContent = '';
    return;
  }
  const source =
    rows ||
    visibleStocks().map(stock => ({
      stock,
      quote: state.quotes[stock.code] || null,
      summary: summaryFor(stock)
    }));
  const held = [];
  for (const { stock, quote, summary } of source) {
    const hold = stockHoldings(stock, quote, summary);
    if (hold) held.push(hold);
  }
  if (!held.length) {
    els.divSum.classList.add('hidden');
    els.divSum.textContent = '';
    return;
  }
  let value = 0;
  let cost = 0;
  let dividend = 0;
  let priced = 0;
  let dividendKnown = 0;
  for (const h of held) {
    if (h.value !== null) {
      value += h.value;
      priced += 1;
    }
    if (h.costValue !== null) cost += h.costValue;
    if (h.dividend !== null) {
      dividend += h.dividend;
      dividendKnown += 1;
    }
  }
  const valueOk = priced === held.length;
  const profit = valueOk && cost > 0 ? value - cost : null;

  els.divSum.textContent = '';
  els.divSum.appendChild(divSumItem('持仓市值', valueOk ? fmtMoney(value) : '—'));
  els.divSum.appendChild(divSumItem('年预期股息', dividendKnown ? fmtMoney(dividend) : '—'));
  els.divSum.appendChild(
    divSumItem(
      '平均股息率',
      valueOk && value > 0 && dividendKnown ? `${((dividend / value) * 100).toFixed(2)}%` : '—'
    )
  );
  els.divSum.appendChild(
    divSumItem(
      '浮动盈亏',
      profit === null
        ? '—'
        : `${signedMoney(profit)}（${profit >= 0 ? '+' : ''}${((profit / cost) * 100).toFixed(2)}%）`,
      profit === null ? '' : profit > 0 ? 'up' : profit < 0 ? 'down' : ''
    )
  );
  els.divSum.title = [
    `按当前分组内已填写股数的 ${held.length} 只股票汇总`,
    '年预期股息 = Σ 近 12 月每股派息 × 股数（税前）',
    '平均股息率 = 年预期股息 ÷ 持仓市值',
    '浮动盈亏 = 持仓市值 − 持仓成本（需填写成本价）'
  ].join('\n');
  els.divSum.classList.remove('hidden');
}

function openStockEdit(code) {
  const stock = state.stocks.find(s => s.code === code);
  if (!stock) return;
  state.editingStock = code;
  els.stockEditTitle.textContent = `${stock.name || code} · 持仓设置`;
  els.stockEditShares.value = stock.shares ? String(stock.shares) : '';
  els.stockEditCost.value = stock.cost ? String(stock.cost) : '';
  els.stockEdit.classList.remove('hidden');
  els.stockEditShares.focus();
  pushPanelLayer(closeStockEdit);
}

function closeStockEdit() {
  const layered = popPanelLayer(closeStockEdit);
  els.stockEdit.classList.add('hidden');
  state.editingStock = null;
  if (layered && !inPanelPop) releasePanelHistory();
}

async function saveStockEdit() {
  const stock = state.stocks.find(s => s.code === state.editingStock);
  if (!stock) {
    closeStockEdit();
    return;
  }
  const shares = Number(els.stockEditShares.value);
  const cost = Number(els.stockEditCost.value);
  stock.shares = Number.isFinite(shares) && shares > 0 ? Math.round(shares * 100) / 100 : 0;
  stock.cost = Number.isFinite(cost) && cost > 0 ? Math.round(cost * 10000) / 10000 : null;
  await saveStocks();
  closeStockEdit();
  render();
  toast('已保存');
}

async function openDetail(code, replaceLayer = false, carry = null) {
  const d = {
    code,
    mode: carry ? carry.mode : 'minute',
    bollPeriod: carry ? carry.bollPeriod : 'week',
    minute: null,
    klines: {},
    ranges: carry ? { ...carry.ranges } : { ...DEFAULT_RANGES },
    hover: -1,
    seqMin: 0,
    multi: {},
    seqMulti: 0,
    seqK: {},
    bollBusy: false
  };
  state.detail = d;
  els.detail.classList.remove('hidden');
  document.body.classList.add('panel-open');
  renderTabs();
  renderRange();
  renderDetailHead();
  renderDetailGroup();
  renderDetailStats();
  renderDetailDiv();
  renderDetailFoot();
  drawChart();
  if (!replaceLayer) pushPanelLayer(closeDetail);
  loadMinute();
  await loadKline('day');
  if (state.detail !== d) return;
  if (d.mode === 'd5' || d.mode === 'd10') loadMultiDay(d.mode);
  else if (d.mode !== 'minute' && d.mode !== 'boll') loadKline(d.mode);
  else if (d.mode === 'boll') loadBollSeries();
}

// 详情页「上一个 / 下一个」：按当前列表的排序循环切换，保留在详情页并沿用当前图表页签
function navigateDetail(dir) {
  const d = state.detail;
  if (!d) return;
  const rows = visibleStocks().map(stock => ({
    stock,
    quote: state.quotes[stock.code] || null,
    summary: summaryFor(stock)
  }));
  rows.sort(compareRows);
  const list = rows.map(r => r.stock.code);
  const i = list.indexOf(d.code);
  if (i < 0) return;
  const next = list[(i + dir + list.length) % list.length];
  if (next !== d.code) openDetail(next, true, { mode: d.mode, bollPeriod: d.bollPeriod, ranges: d.ranges });
}

function closeDetail() {
  const layered = popPanelLayer(closeDetail);
  state.detail = null;
  els.detail.classList.add('hidden');
  document.body.classList.remove('panel-open');
  if (layered && !inPanelPop) releasePanelHistory();
}

function switchDetailMode(mode) {
  const d = state.detail;
  if (!d || d.mode === mode) return;
  d.mode = mode;
  d.hover = -1;
  renderTabs();
  renderRange();
  drawChart();
  renderDetailFoot();
  if (mode === 'minute' && !d.minute) loadMinute();
  else if ((mode === 'd5' || mode === 'd10') && !d.multi[mode]) loadMultiDay(mode);
  else if (mode === 'boll') {
    loadBollSeries();
  } else if (mode !== 'minute') {
    if (!d.klines[mode]) loadKline(mode);
  }
}

function renderTabs() {
  els.dTabs.querySelectorAll('.tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === state.detail.mode);
  });
}

function renderRange() {
  const d = state.detail;
  if (!d) return;
  const show = !['minute', 'd5', 'd10'].includes(d.mode);
  els.dRange.classList.toggle('hidden', !show);
  if (!show) return;
  els.dBollPick.classList.toggle('hidden', d.mode !== 'boll');
  els.dBollPick.querySelectorAll('.rng').forEach(btn => {
    btn.classList.toggle('active', d.mode === 'boll' && btn.dataset.period === d.bollPeriod);
  });
  // 分钟 K 只有固定根数，区间筛选没有意义
  const rangeShow = d.mode !== 'boll' || !BOLL_MINUTE.has(d.bollPeriod);
  const cur = d.mode === 'boll' ? d.ranges[d.bollPeriod] : d.ranges[d.mode];
  els.dRange.querySelectorAll('.rng[data-range]').forEach(btn => {
    btn.classList.toggle('hidden', !rangeShow);
    btn.classList.toggle('active', rangeShow && Number(btn.dataset.range) === cur);
  });
}

// BOLL 当前周期对应的 K 线：分钟周期直接用，日线用缓存，周/月由日线重采样
function bollBars(d) {
  if (!d) return null;
  if (BOLL_MINUTE.has(d.bollPeriod)) return d.klines[d.bollPeriod] || null;
  const daily = d.klines.day;
  if (!daily) return null;
  return d.bollPeriod === 'day' ? daily : resampleBars(daily, d.bollPeriod);
}

// 图表窗口参数：日/周/月用自然月，分钟周期用自然周
function bollWindow(d) {
  return BOLL_MINUTE.has(d.bollPeriod) ? { weeks: BOLL_MINUTE_WEEKS[d.bollPeriod] } : d.ranges[d.bollPeriod];
}

function activeSeries() {
  const d = state.detail;
  if (!d) return null;
  if (d.mode === 'boll') return bollBars(d);
  return d.mode === 'minute'
    ? d.minute
    : d.mode === 'd5' || d.mode === 'd10'
      ? d.multi[d.mode] || null
      : d.klines[d.mode] || null;
}

async function loadMinute() {
  const d = state.detail;
  if (!d) return;
  const seq = ++d.seqMin;
  try {
    const data = await fetchMinute(d.code);
    if (state.detail !== d || d.seqMin !== seq) return;
    d.minute = data;
    renderDetailStats();
    if (d.mode === 'minute') {
      drawChart();
      renderDetailFoot();
    }
  } catch (err) {
    if (state.detail !== d || d.seqMin !== seq) return;
    if (d.mode === 'minute') els.dFoot.textContent = `分时数据获取失败：${err.message}`;
  }
}

async function loadMultiDay(mode) {
  const d = state.detail;
  if (!d) return;
  const days = mode === 'd10' ? 10 : 5;
  const seq = ++d.seqMulti;
  try {
    const data = await fetchMultiMinute(d.code, days);
    if (state.detail !== d || d.seqMulti !== seq) return;
    d.multi[mode] = data;
    if (d.mode === mode) {
      drawChart();
      renderDetailFoot();
    }
  } catch (err) {
    if (state.detail !== d || d.seqMulti !== seq) return;
    if (d.mode === mode) els.dFoot.textContent = `多日分时获取失败：${err.message}`;
  }
}

// 分时图水平参考均线 MA5/MA10：日K收盘为基准，今日位置用分时最新价顶替
function minuteMaLines() {  const d = state.detail;
  const daily = d && d.klines && d.klines.day;
  const pts = d && d.minute && d.minute.points;
  if (!daily || !daily.length || !pts || !pts.length) return [];
  const live = pts[pts.length - 1].price;
  const closes = daily.map(b => b.close);
  const last = daily[daily.length - 1];
  if (last.date === d.minute.date) closes[closes.length - 1] = live;
  else closes.push(live);
  return [5, 10]
    .map(n => {
      if (closes.length < n) return null;
      const seg = closes.slice(-n);
      return { n, value: seg.reduce((a, b) => a + b, 0) / n, color: maColor(n) };
    })
    .filter(Boolean);
}

async function loadKline(mode) {
  const d = state.detail;
  if (!d) return;
  const seq = (d.seqK[mode] = (d.seqK[mode] || 0) + 1);
  try {
    const bars = await fetchKline(d.code, mode, undefined, state.divRows.get(d.code));
    if (state.detail !== d || d.seqK[mode] !== seq) return;
    d.klines[mode] = bars;
    if (d.mode === mode || (mode === 'day' && d.mode === 'minute')) {
      drawChart();
      renderDetailFoot();
    }
  } catch (err) {
    if (state.detail !== d || d.mode !== mode) return;
    els.dFoot.textContent = `K线数据获取失败：${err.message}`;
  }
}

// BOLL 图：日线取 800 根前复权，周/月在本地重采样；分钟线直接取腾讯 mkline（480 根，不复权）
async function loadBollSeries() {
  const d = state.detail;
  if (!d || d.bollBusy) return;
  const period = d.bollPeriod;
  const key = BOLL_MINUTE.has(period) ? period : 'day';
  if (d.klines[key]) {
    if (d.mode === 'boll') {
      drawChart();
      renderDetailFoot();
    }
    return;
  }
  d.bollBusy = true;
  try {
    const bars = BOLL_MINUTE.has(period)
      ? await fetchKline(d.code, period, BOLL_MINUTE_BARS[period])
      : await fetchKline(d.code, 'day', 800, state.divRows.get(d.code));
    if (state.detail !== d) return;
    d.klines[key] = bars;
    if (d.mode === 'boll') {
      drawChart();
      renderDetailFoot();
    }
  } catch (err) {
    if (state.detail !== d) return;
    if (d.mode === 'boll' && d.bollPeriod === period) els.dFoot.textContent = `BOLL 数据获取失败：${err.message}`;
  } finally {
    d.bollBusy = false;
  }
  // 加载期间用户切到了别的周期，补一次
  const needKey = state.detail === d && BOLL_MINUTE.has(d.bollPeriod) ? d.bollPeriod : 'day';
  if (state.detail === d && d.mode === 'boll' && needKey !== key && !d.klines[needKey]) loadBollSeries();
}

function renderDetailHead() {
  const d = state.detail;
  if (!d) return;
  const stock = state.stocks.find(s => s.code === d.code);
  const quote = state.quotes[d.code] || null;
  els.dName.textContent = (quote && quote.name) || (stock && stock.name) || d.code;
  els.dCode.textContent = d.code;

  let price = quote ? quote.price : null;
  if (price === null && d.minute) price = d.minute.points[d.minute.points.length - 1].price;
  els.dPrice.textContent = price !== null ? price.toFixed(2) : '—';

  const pct = quote ? quote.pct : null;
  els.dPct.textContent = pct === null ? '' : `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
  els.dPct.classList.remove('up', 'down', 'flat');
  els.dPct.classList.add(pct === null || pct === 0 ? 'flat' : pct > 0 ? 'up' : 'down');
}

function renderDetailGroup() {
  const d = state.detail;
  if (!d) return;
  const stock = state.stocks.find(s => s.code === d.code);
  if (!stock) {
    els.dGroupBtn.classList.add('hidden');
    return;
  }
  els.dGroupBtn.classList.remove('hidden');
  const gs = groupsOf(stock, state.groups);
  els.dGroupBtn.title = `所属股票分组：${gs.length ? gs.map(g => groupName(g, state.groups)).join('、') : '未分组'}（点击修改，可多选）`;
}

function renderDetailStats() {
  const d = state.detail;
  if (!d) return;
  const data = d.minute;
  els.dStats.textContent = '';
  if (!data) return;
  const items = [
    ['今开', data.open !== null ? data.open.toFixed(2) : '—'],
    ['最高', data.high !== null ? data.high.toFixed(2) : '—'],
    ['最低', data.low !== null ? data.low.toFixed(2) : '—'],
    ['昨收', data.prevClose !== null ? data.prevClose.toFixed(2) : '—'],
    ['成交量', data.volume !== null ? `${fmtLots(data.volume)}手` : '—'],
    ['成交额', data.amountWan !== null ? fmtAmount(data.amountWan) : '—'],
    ['换手率', data.turnover !== null ? `${data.turnover.toFixed(2)}%` : '—'],
    [
      '振幅',
      data.high !== null && data.low !== null && data.prevClose
        ? `${(((data.high - data.low) / data.prevClose) * 100).toFixed(2)}%`
        : '—'
    ]
  ];
  for (const [k, v] of items) {
    const cell = document.createElement('div');
    cell.className = 'st';
    const key = document.createElement('span');
    key.className = 'st-k';
    key.textContent = k;
    const val = document.createElement('span');
    val.className = 'st-v';
    val.textContent = v;
    cell.append(key, val);
    els.dStats.appendChild(cell);
  }
}

function renderDetailFoot() {
  const d = state.detail;
  if (!d) return;
  if (d.mode === 'minute') {
    els.dFoot.textContent = d.minute
      ? `${d.minute.date.slice(5)} 当日分时 · 行情来自腾讯 · 彩色虚线为 MA5/MA10 日均线（按日K收盘） · 随列表自动刷新`
      : '加载分时…';
    return;
  }
  if (d.mode === 'd5' || d.mode === 'd10') {
    const md = d.multi[d.mode];
    els.dFoot.textContent = md
      ? `近${md.dayCount}日分时叠加 · 5分钟粒度 · 每日48根 · 越早的交易日颜色越淡 · 行情来自腾讯 · 随列表自动刷新`
      : '加载多日分时…';
    return;
  }
  if (d.mode === 'boll') {
    const bars = bollBars(d);
    const label = BOLL_LABELS[d.bollPeriod] || '日线';
    if (!bars) {
      els.dFoot.textContent = '加载 BOLL 数据…';
      return;
    }
    const ind = bollIndPanes();
    const indText = ind.length ? ` · ${ind.map(k => k.toUpperCase()).join(' / ')}` : '';
    if (BOLL_MINUTE.has(d.bollPeriod)) {
      const win = bollWindow(d);
      els.dFoot.textContent = `BOLL(20, 2) · ${label} · 近${BOLL_MINUTE_WEEKS[d.bollPeriod]}周 · 不复权 · ${klineVisibleCount(
        els.chart,
        bars,
        win
      )} 根${indText} · 数据来自腾讯`;
      return;
    }
    const months = d.ranges[d.bollPeriod];
    els.dFoot.textContent = `BOLL(20, 2) · ${label} · ${RANGE_LABELS[months] || '全部'} · 前复权 · ${klineVisibleCount(
      els.chart,
      bars,
      months
    )} 根${indText} · 数据来自腾讯`;
    return;
  }
  const bars = d.klines[d.mode];
  const label = { day: '日K', week: '周K', month: '月K' }[d.mode];
  const months = d.ranges[d.mode];
  els.dFoot.textContent = bars
    ? `${label} · ${RANGE_LABELS[months] || '全部'} · 前复权 · ${klineVisibleCount(
        els.chart,
        bars,
        months
      )} 根 · 数据来自腾讯`
    : '加载K线…';
}

function renderDetailDiv() {
  const d = state.detail;
  if (!d) return;
  const stock = state.stocks.find(s => s.code === d.code);
  const s = summaryFor(stock || { code: d.code });
  const parts = [
    `TTM 股息率 ${s.ttmYield === null ? '—' : `${s.ttmYield.toFixed(2)}%`}`,
    `近12月派息 ${s.ttmDps > 0 ? `${s.ttmDps.toFixed(2)} 元/股` : '—'}`,
    `最近除权 ${s.last ? s.last.exDate : '—'}`
  ];
  els.dDiv.textContent = parts.join(' · ');
}

function chartTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = name => cs.getPropertyValue(name).trim();
  return {
    up: v('--up'),
    down: v('--down'),
    muted: v('--muted'),
    text: v('--text'),
    grid: v('--line'),
    dark: window.matchMedia('(prefers-color-scheme: dark)').matches
  };
}

function bollIndPanes() {
  const ind = (state.settings && state.settings.detailIndicators) || {};
  return ['macd', 'kdj', 'rsi'].filter(k => ind[k] !== false);
}

// BOLL 开了技术指标副图时拉高图表区，副图按 MACD、KDJ、RSI 顺序排在主图下面
function applyChartHeight(panes) {
  const box = els.chart.parentElement;
  if (!box) return;
  if (!panes.length) {
    if (box.style.height) box.style.height = '';
    return;
  }
  const base = Math.min(320, Math.max(200, Math.round(window.innerHeight * 0.34)));
  box.style.height = `${base + panes.length * 80}px`;
}

function drawChart() {
  const d = state.detail;
  if (!d) return;
  const panes = d.mode === 'boll' ? bollIndPanes() : [];
  applyChartHeight(panes);
  const theme = chartTheme();
  if (d.mode === 'minute') {
    if (!d.minute) {
      drawLoading(theme, '加载分时行情…');
      return;
    }
    drawMinuteChart(els.chart, d.minute, d.hover, theme, minuteMaLines());
    return;
  }
  if (d.mode === 'd5' || d.mode === 'd10') {
    const md = d.multi[d.mode];
    if (!md) {
      drawLoading(theme, '加载多日分时…');
      return;
    }
    drawMultiDayMinuteChart(els.chart, md, d.hover, theme);
    return;
  }
  if (d.mode === 'boll') {
    const bars = bollBars(d);
    if (!bars) {
      drawLoading(theme, '加载 BOLL 数据…');
      return;
    }
    drawBollChart(
      els.chart,
      bars,
      bollBands(bars),
      d.hover,
      theme,
      bollWindow(d),
      d.bollPeriod,
      panes
    );
    return;
  }
  const bars = d.klines[d.mode];
  if (!bars) {
    drawLoading(theme, '加载K线…');
    return;
  }
  drawKlineChart(els.chart, bars, d.hover, theme, d.mode, d.ranges[d.mode]);
}

function drawLoading(theme, text, canvas = els.chart) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 540;
  const h = canvas.clientHeight || 232;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = theme.muted;
  ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2);
}

async function runSearch(keyword) {
  const seq = ++state.searchSeq;
  try {
    const list = await searchStocks(keyword);
    if (seq !== state.searchSeq) return;
    state.suggestions = list;
    state.activeIndex = list.length ? 0 : -1;
    renderSuggest();
  } catch {
    if (seq !== state.searchSeq) return;
    state.suggestions = [];
    closeSuggest();
  }
}

function renderSuggest() {
  const ul = els.suggest;
  ul.textContent = '';
  if (!state.suggestions.length) {
    closeSuggest();
    return;
  }
  state.suggestions.forEach((item, i) => {
    const li = document.createElement('li');
    li.className = i === state.activeIndex ? 'active' : '';
    li.dataset.index = String(i);
    const nm = document.createElement('span');
    nm.className = 's-name';
    nm.textContent = item.name;
    const cd = document.createElement('span');
    cd.className = 's-code';
    cd.textContent = item.code;
    const mk = document.createElement('span');
    mk.className = 's-market';
    mk.textContent = item.market || '';
    li.append(nm, cd, mk);
    ul.appendChild(li);
  });
  ul.classList.remove('hidden');
}

function moveActive(delta) {
  const n = state.suggestions.length;
  if (!n) return;
  state.activeIndex = (state.activeIndex + delta + n) % n;
  [...els.suggest.children].forEach((li, i) => li.classList.toggle('active', i === state.activeIndex));
}

function closeSuggest() {
  els.suggest.classList.add('hidden');
  els.suggest.textContent = '';
  state.suggestions = [];
  state.activeIndex = -1;
}

async function submitInput() {
  const raw = els.searchInput.value.trim();
  if (!raw) return;

  if (state.activeIndex >= 0 && state.suggestions[state.activeIndex]) {
    const item = state.suggestions[state.activeIndex];
    await addItems([{ code: item.code, name: item.name }]);
    return;
  }

  const tokens = raw.split(/[\s,，;；]+/).filter(Boolean);
  if (tokens.length > 1 || /^\d+$/.test(tokens[0])) {
    if (tokens.every(t => /^\d+$/.test(t)) && tokens.some(t => t.length !== 6)) {
      toast('请输入 6 位股票代码');
      return;
    }
    await addCodes(tokens);
    return;
  }

  await runSearch(raw);
  if (state.suggestions.length) {
    els.suggest.classList.remove('hidden');
  } else {
    toast('没有匹配的股票，试试 6 位代码或全称');
  }
}

async function addCodes(tokens) {
  const invalid = [];
  const codes = [];
  for (const token of tokens) {
    if (!/^\d{6}$/.test(token)) {
      invalid.push(token);
    } else if (/^[2489]/.test(token)) {
      invalid.push(`${token}（暂仅支持沪深A股）`);
    } else {
      codes.push(token);
    }
  }
  if (!codes.length) {
    toast(`无法添加：${invalid.join('、')}`);
    return;
  }

  const gid = pickGroupForNew();
  const joined = await joinExistingToGroup('stock', codes, gid);
  const existing = new Set(state.stocks.map(s => s.code));
  const fresh = [...new Set(codes)].filter(c => !existing.has(c));
  const msgs = [];
  if (invalid.length) msgs.push(`跳过：${invalid.join('、')}`);

  if (!fresh.length) {
    msgs.push(joined.length ? joinedNote(joined, gid) : alreadyNote(state.stocks, codes, gid, false));
    toast(msgs.join('；'));
    return;
  }

  let quotes;
  try {
    quotes = await fetchQuotes(fresh);
  } catch (err) {
    const jn = joined.length ? `${joinedNote(joined, gid)}；` : '';
    toast(`${jn}代码校验失败：${err.message}`);
    return;
  }

  const items = [];
  const missing = [];
  for (const code of fresh) {
    const q = quotes[code];
    if (q) items.push({ code, name: q.name });
    else missing.push(code);
  }

  if (items.length) {
    await addItems(items, true);
    const where = state.activeGroup !== 'all' ? `（已放入「${groupName(state.activeGroup, state.groups)}」）` : '';
    msgs.unshift(`已添加 ${items.map(i => i.name || i.code).join('、')}${where}`);
    els.searchInput.value = '';
  }
  if (joined.length) msgs.push(joinedNote(joined, gid));
  if (missing.length) msgs.push(`未找到：${missing.join('、')}`);
  toast(msgs.join('；'));
}

// 在某个分组下再次添加已存在的标的：直接加入当前分组，而不是拒绝
async function joinExistingToGroup(kind, codes, gid) {
  if (!gid || !codes.length) return [];
  const wanted = new Set(codes);
  const list = kind === 'fund' ? state.funds : state.stocks;
  const groups = groupSet(kind);
  const joined = [];
  for (const item of list) {
    if (!wanted.has(item.code)) continue;
    const gs = groupsOf(item, groups);
    if (gs.includes(gid)) continue;
    item.groups = gs.concat(gid);
    joined.push(item);
  }
  if (!joined.length) return joined;
  if (kind === 'fund') {
    await saveFunds();
    renderFunds();
  } else {
    await saveStocks();
    render();
  }
  return joined;
}

function joinedNote(joined, gid) {
  return `已把 ${joined.map(x => x.name || x.code).join('、')} 加入「${groupName(gid, activeGroupSet())}」`;
}

function alreadyNote(list, codes, gid, fund) {
  if (gid) {
    const groups = groupSet(fund ? 'fund' : 'stock');
    const hit = list.filter(x => codes.includes(x.code));
    if (hit.length && hit.every(x => inGroup(x, gid, groups))) return `已在「${groupName(gid, groups)}」`;
  }
  return fund ? '已在自选基金列表' : '代码已在自选列表';
}

async function addItems(items, silent = false) {
  const groupId = pickGroupForNew();
  const joined = await joinExistingToGroup('stock', items.map(i => i.code), groupId);
  const existing = new Set(state.stocks.map(s => s.code));
  const fresh = items
    .filter(item => !existing.has(item.code))
    .map(item => ({ code: item.code, name: item.name || '', shares: 0, cost: null, groups: groupId ? [groupId] : [] }));
  closeSuggest();
  els.searchInput.value = '';

  if (!fresh.length) {
    if (!silent) {
      toast(
        joined.length
          ? joinedNote(joined, groupId)
          : alreadyNote(state.stocks, items.map(i => i.code), groupId, false)
      );
    }
    return;
  }
  state.stocks = state.stocks.concat(fresh);
  await saveStocks();
  await refreshAll();
  if (!silent) {
    const where = groupId ? `（已放入「${groupName(groupId, state.groups)}」）` : '';
    const parts = [`已添加 ${fresh.map(i => i.name || i.code).join('、')}${where}`];
    if (joined.length) parts.push(joinedNote(joined, groupId));
    toast(parts.join('；'));
  }
}

function openInTab() {
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL && chrome.tabs) {
    chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') + '?full=1' });
  } else {
    window.open(location.pathname + '?full=1', '_blank');
  }
}

async function saveStocks() {
  await store.set('stocks', state.stocks);
}

init();
