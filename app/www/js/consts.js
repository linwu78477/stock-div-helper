// 缓存有效期与交易时段等全局常量
export const DIV_TTL = 12 * 60 * 60 * 1000;
export const FUND_POS_TTL = 12 * 60 * 60 * 1000;
export const FUND_TREND_TTL = 45 * 1000;
export const FUND_HIST_TTL = 6 * 60 * 60 * 1000;
// 交易时段：09:15 集合竞价开始，15:05 收盘后固定价格交易到 15:30，各留 5 分钟余量
export const MARKET_OPEN_MIN = 9 * 60 + 15;
export const MARKET_CLOSE_MIN = 15 * 60 + 35;
export const MARKET_WINDOW = '09:15–15:35';
// rev 4：股票与基金的分组按实际成员拆开（rev 3 只是整份复制）
export const SETTINGS_REV = 4;
// 老版本自动注入并锁定的「默认分组」，现在不再特殊对待
export const RETIRED_GROUP_ID = 'g-default';
export const LEGACY_FUND_GROUP_ID = 'fg-default';
export const DEFAULT_COLS = { price: true, pct: true, yield: true, dps: true, ex: true, div: true };
export const DEFAULT_SETTINGS = {
  rev: SETTINGS_REV,
  refreshSec: 10,
  sortKey: 'pct',
  sortDesc: true,
  activeGroup: 'all',
  fundActiveGroup: 'all',
  view: 'stock',
  fundSortKey: 'fundPct',
  fundSortDesc: true,
  visibleCols: { ...DEFAULT_COLS },
  detailIndicators: { macd: true, kdj: true, rsi: true }
};
export const STOCK_SORT_KEYS = new Set(['name', 'price', 'pct', 'yield', 'dps', 'ex', 'div']);
export const FUND_SORT_KEYS = new Set(['name', 'est', 'fundPct', 'yest', 'mkt', 'nav', 'day', 'hold']);
export const RANGE_LABELS = { 1: '近1月', 3: '近3月', 6: '近6月', 12: '近1年', 36: '近3年', 0: '全部' };
export const DEFAULT_RANGES = { day: 6, week: 12, month: 36 };
export const BOLL_PERIODS = ['day', 'week', 'month', 'm5', 'm15', 'm30'];
export const BOLL_MINUTE = new Set(['m5', 'm15', 'm30']);
export const BOLL_LABELS = { day: '日线', week: '周线', month: '月线', m5: '5分钟', m15: '15分钟', m30: '30分钟' };
// 分钟周期固定展示窗口：5分近2周(10个交易日×48根)、15分近4周(20×16)、30分近6周(30×8)；
// 多取 60 根做指标预热，窗口从 BOLL 主图左侧开始截
export const BOLL_MINUTE_WEEKS = { m5: 2, m15: 4, m30: 6 };
export const BOLL_MINUTE_BARS = { m5: 540, m15: 380, m30: 300 };
