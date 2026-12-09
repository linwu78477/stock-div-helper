// 自选、分组与设置的规范化（纯数据层，不依赖 DOM / 全局 state）
import { DEFAULT_COLS, DEFAULT_SETTINGS, SETTINGS_REV, RETIRED_GROUP_ID, LEGACY_FUND_GROUP_ID } from './consts.js';
import { normalizeDca } from './dca.js';

export function normalizeGroups(list) {
  const out = [];
  const seen = new Set();
  for (const g of Array.isArray(list) ? list : []) {
    if (!g || typeof g.id !== 'string' || !g.id || !g.name) continue;
    if (seen.has(g.id)) continue;
    seen.add(g.id);
    out.push({ id: g.id, name: String(g.name).slice(0, 12) });
  }
  return out;
}

// 一个标的可属于多个分组；旧数据只有单个 groupId，读取时兼容。
// 分组可以一个都不属于，此时只在「全部」里显示
export function groupsOf(item, groups) {
  const raw = item
    ? Array.isArray(item.groups)
      ? item.groups
      : item.groupId
        ? [item.groupId]
        : []
    : [];
  const out = [];
  for (const g of raw) {
    if (groups.some(x => x.id === g) && !out.includes(g)) out.push(g);
  }
  return out;
}

export function inGroup(item, gid, groups) {
  return groupsOf(item, groups).includes(gid);
}

export function groupName(id, groups) {
  const g = groups.find(x => x.id === id);
  return g ? g.name : '未分组';
}

export function groupRefs(item) {
  if (!item) return [];
  if (Array.isArray(item.groups)) return item.groups.filter(g => typeof g === 'string' && g);
  return typeof item.groupId === 'string' && item.groupId ? [item.groupId] : [];
}

// 旧版股票/基金共用一套分组：按实际成员归位——
// 只被基金用到的分组从股票视图去掉，只被股票用到的从基金视图去掉，两边都用到的保留在两边；
// 谁都没用到的旧分组留在股票那套（v2.0 基金视图新建的 fg- 分组即使为空也留在基金那套）。
// 1.3 及以前独立的 fundGroups 并进基金那套（同名并成一组，记录成员重映射）
export function splitGroupsByUsage(stockBase, fundBase, legacyFunds, rawStocks, rawFunds) {
  const base = normalizeGroups(stockBase).filter(g => g.id !== RETIRED_GROUP_ID);
  const funds = fundBase ? normalizeGroups(fundBase) : base.map(g => ({ ...g }));
  const usedByStocks = new Set();
  const usedByFunds = new Set();
  for (const s of Array.isArray(rawStocks) ? rawStocks : []) groupRefs(s).forEach(id => usedByStocks.add(id));
  for (const f of Array.isArray(rawFunds) ? rawFunds : []) groupRefs(f).forEach(id => usedByFunds.add(id));
  const remap = new Map();
  const keepFundIds = new Set();
  const byName = new Map(funds.map(g => [g.name, g.id]));
  for (const g of Array.isArray(legacyFunds) ? legacyFunds : []) {
    if (!g || typeof g.id !== 'string' || !g.id || !g.name) continue;
    if (g.id === LEGACY_FUND_GROUP_ID) continue;
    const name = String(g.name).slice(0, 12);
    const same = byName.get(name);
    if (same) {
      remap.set(g.id, same);
      keepFundIds.add(same);
    } else {
      keepFundIds.add(g.id);
      funds.push({ id: g.id, name });
      byName.set(name, g.id);
    }
  }
  for (const [from, to] of remap) if (usedByFunds.has(from)) usedByFunds.add(to);
  const fundOnly = id => usedByFunds.has(id) && !usedByStocks.has(id);
  const stockGroups = base.filter(g => !fundOnly(g.id));
  const fundGroups = funds.filter(
    g => usedByFunds.has(g.id) || keepFundIds.has(g.id) || g.id.startsWith('fg-')
  );
  return { stockGroups, fundGroups, remap };
}

export function remapFundGroups(funds, remap) {
  if (!remap.size) return funds;
  return (Array.isArray(funds) ? funds : []).map(f => {
    if (!f) return f;
    const gs = Array.isArray(f.groups) ? f.groups : f.groupId ? [f.groupId] : [];
    if (!gs.some(g => remap.has(g))) return f;
    return { ...f, groups: gs.map(g => remap.get(g) || g) };
  });
}

export function normalizeStocks(list, groups) {
  return (Array.isArray(list) ? list : [])
    .filter(s => s && /^\d{6}$/.test(String(s.code || '')))
    .map(s => {
      const shares = Number(s.shares);
      const cost = Number(s.cost);
      return {
        code: s.code,
        name: s.name || '',
        shares: Number.isFinite(shares) && shares > 0 ? Math.round(shares * 100) / 100 : 0,
        cost: Number.isFinite(cost) && cost > 0 ? Math.round(cost * 10000) / 10000 : null,
        groups: groupsOf(s, groups)
      };
    });
}

export function normalizeFunds(list, groups) {
  return (Array.isArray(list) ? list : [])
    .filter(f => f && /^\d{6}$/.test(String(f.code || '')))
    .map(f => {
      const shares = Number(f.shares);
      const cost = Number(f.cost);
      return {
        code: f.code,
        name: f.name || '',
        shares: Number.isFinite(shares) && shares > 0 ? Math.round(shares * 100) / 100 : 0,
        cost: Number.isFinite(cost) && cost > 0 ? Math.round(cost * 10000) / 10000 : null,
        dca: f.dca ? normalizeDca(f.dca) : null,
        groups: groupsOf(f, groups)
      };
    });
}

export function normalizeSettings(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  merged.visibleCols = { ...DEFAULT_COLS, ...(raw && raw.visibleCols ? raw.visibleCols : {}) };
  for (const key of Object.keys(DEFAULT_COLS)) merged.visibleCols[key] = merged.visibleCols[key] !== false;
  merged.detailIndicators = {
    ...DEFAULT_SETTINGS.detailIndicators,
    ...(raw && raw.detailIndicators ? raw.detailIndicators : {})
  };
  for (const key of Object.keys(DEFAULT_SETTINGS.detailIndicators)) {
    merged.detailIndicators[key] = merged.detailIndicators[key] !== false;
  }
  // 旧版本可能存过已删除的「红利跟踪」视图，一律回落到股票
  if (merged.view !== 'fund' && merged.view !== 'stock') merged.view = 'stock';
  if (!raw || raw.rev !== SETTINGS_REV) {
    // 旧版本默认值迁移：30 秒 → 10 秒；用户主动选的其它间隔（60/暂停）保留
    if (Number(merged.refreshSec) === 30) merged.refreshSec = 10;
    merged.rev = SETTINGS_REV;
  }
  return merged;
}
