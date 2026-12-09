// 通用的日期与数值展示格式
export const pad2 = n => String(n).padStart(2, '0');

export function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function dateKeyOf(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function fmtPct(v) {
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
}

export function fmtMoney(v) {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e8) return `${(abs / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${(abs / 1e4).toFixed(2)}万`;
  return abs.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function signedMoney(v) {
  const abs = Math.abs(v);
  const text = abs >= 10000 ? `${(abs / 10000).toFixed(2)}万` : abs.toFixed(2);
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}${text}`;
}

export function fmtLots(v) {
  if (v >= 1e4) return `${(v / 1e4).toFixed(2)}万`;
  return String(Math.round(v));
}

export function fmtAmount(wan) {
  if (wan >= 1e4) return `${(wan / 1e4).toFixed(2)}亿`;
  return `${Math.round(wan)}万`;
}
