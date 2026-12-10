// 重仓股按实时涨跌加权；ETF 联接基金则按跟踪 ETF 涨跌 × 基金仓位，返回百分比。
// popup（面板/列表）和 background（图标角标/通知）共用，避免两边取价口径不一致。

export function estimateScale(pos, etf, totalWeight) {
  if (etf) return pos.fundRatio && pos.fundRatio > 0 ? Math.min(pos.fundRatio, 110) / 100 : 1;
  const ratio =
    pos.stockRatio && pos.stockRatio > 0 && pos.stockRatio <= 100 ? pos.stockRatio : null;
  return ratio ? Math.min(ratio / totalWeight, 3) : 1;
}

function linkScale(pos) {
  return pos.linkRatio && pos.linkRatio > 0 ? Math.min(pos.linkRatio, 110) / 100 : 1;
}

// 尾部回归口径：前十大按实时涨跌，前十大之外（债券/现金/其他持仓）用基准指数的 β 补足。
// 基准与 β 由 fund-tail.js 用历史净值校准，验证不过的基金不会带 tail 字段，自动回退旧口径。
export function tailEstimate(pos, quotes, etf) {
  if (etf || !pos.tail || !(pos.tail.beta > 0) || !pos.tail.sym) return null;
  if (!Array.isArray(pos.holdings) || !pos.holdings.length) return null;
  if (pos.holdings.some(h => h.market === 'us')) return null;
  const idx = quotes['@' + pos.tail.sym];
  if (!idx || typeof idx.pct !== 'number' || !Number.isFinite(idx.pct)) return null;
  let weighted = 0;
  let totalWeight = 0;
  for (const h of pos.holdings) {
    totalWeight += h.weight;
    const q = quotes[h.code];
    if (!q || q.pct === null || q.pct === undefined) continue;
    weighted += h.weight * q.pct;
  }
  if (!totalWeight) return null;
  return (weighted / 100) * linkScale(pos) + pos.tail.beta * idx.pct;
}

export function estimateFund(pos, quotes, fund, usdCnyPct) {
  if (!pos || !pos.holdings.length) return null;
  const etf = pos.holdings.some(h => h.etf);
  const tail = tailEstimate(pos, quotes, etf);
  if (tail !== null) return tail;
  const hasUs = pos.holdings.some(h => h.market === 'us');
  let weighted = 0;
  let totalWeight = 0;
  let used = 0;
  for (const h of pos.holdings) {
    totalWeight += h.weight;
    const q = quotes[h.code];
    if (!q || q.pct === null) continue;
    weighted += h.weight * q.pct;
    used += 1;
  }
  if (!used || totalWeight <= 0) return null;
  const scale = estimateScale(pos, etf, totalWeight);
  let est = (weighted * scale) / 100;
  // 人民币份额的 QDII：美股资产还要叠加上美元兑人民币的变动
  if (hasUs && !etf && Number.isFinite(usdCnyPct) && !/美元/.test((fund && fund.name) || '')) {
    const ratio =
      pos.stockRatio && pos.stockRatio > 0 && pos.stockRatio <= 100 ? pos.stockRatio / 100 : 0.95;
    est += usdCnyPct * ratio;
  }
  // ETF 联接：holdings 换成了跟踪 ETF 的重仓，上面算的是 ETF 净值变化，再乘联接基金持有 ETF 的仓位
  if (pos.linkRatio && pos.linkRatio > 0 && !etf) {
    est *= Math.min(pos.linkRatio, 110) / 100;
  }
  return est;
}
