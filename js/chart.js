const TOTAL_MIN = 240;
const PAD_L = 46;
const PAD_R = 10;
const PAD_T = 10;
const AXIS_H = 16;
const GAP = 12;

const FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return `rgba(128,128,128,${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function fmtPrice(v) {
  return v >= 1000 ? v.toFixed(1) : v.toFixed(2);
}

function fmtVol(v) {
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
  if (v >= 1e4) return `${(v / 1e4).toFixed(2)}万`;
  return String(Math.round(v));
}

const IND_KEYS = new Set(['macd', 'kdj', 'rsi']);

function fmtInd(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2);
}

function layout(canvas) {
  const w = Math.max(240, canvas.clientWidth || 540);
  const h = Math.max(180, canvas.clientHeight || 232);
  const volH = Math.max(34, Math.round(h * 0.2));
  const priceH = h - PAD_T - AXIS_H - volH - GAP;
  const plotW = w - PAD_L - PAD_R;
  return {
    w,
    h,
    plotW,
    volH,
    priceH,
    priceBottom: PAD_T + priceH,
    volTop: PAD_T + priceH + GAP,
    volBottom: PAD_T + priceH + GAP + volH
  };
}

function trendLayout(canvas) {
  const w = Math.max(240, canvas.clientWidth || 540);
  const h = Math.max(150, canvas.clientHeight || 240);
  const plotW = w - PAD_L - PAD_R;
  const plotH = Math.max(60, h - PAD_T - AXIS_H);
  return { w, h, plotW, plotH, plotBottom: PAD_T + plotH };
}

function trendClock(idx, total = TOTAL_MIN) {
  if (total === 330) {
    const mins = 570 + idx;
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  }
  const mins = idx <= 120 ? 570 + idx : 780 + (idx - 120);
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

export function hitTestFundTrend(canvas, series, clientX) {
  const pts = series && series.points ? series.points : [];
  if (!pts.length) return -1;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const { plotW } = trendLayout(canvas);
  if (x < PAD_L - 6 || x > PAD_L + plotW + 6) return -1;
  const total = series.total || TOTAL_MIN;
  const idx = ((x - PAD_L) / plotW) * total;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.abs(pts[i].idx - idx);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export function drawFundTrendChart(canvas, series, hoverIdx, theme, navBase) {
  const { w, h, plotW, plotH, plotBottom } = trendLayout(canvas);
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(w * dpr);
  const ch = Math.round(h * dpr);
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = `9.5px ${FONT}`;
  ctx.textBaseline = 'middle';

  const pts = series && series.points ? series.points : [];
  const total = (series && series.total) || TOTAL_MIN;
  const X = idx => PAD_L + (idx / total) * plotW;

  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  const ticks =
    total === 330
      ? [
          { idx: 0, label: '09:30', align: 'left' },
          { idx: 120, label: '11:30', align: 'center' },
          { idx: 210, label: '13:00', align: 'center' },
          { idx: 270, label: '14:00', align: 'center' },
          { idx: 330, label: '15:00', align: 'right' }
        ]
      : [
          { idx: 0, label: '09:30', align: 'left' },
          { idx: 60, label: '10:30', align: 'center' },
          { idx: 120, label: '11:30/13:00', align: 'center' },
          { idx: 180, label: '14:00', align: 'center' },
          { idx: 240, label: '15:00', align: 'right' }
        ];
  for (const t of ticks) {
    const px = Math.round(X(t.idx)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, plotBottom);
    ctx.stroke();
    ctx.textAlign = t.align;
    ctx.fillText(t.label, px, plotBottom + 9);
  }
  if (!pts.length) return;

  let maxAbs = 0;
  for (const p of pts) maxAbs = Math.max(maxAbs, Math.abs(p.pct));
  maxAbs = Math.max(0.3, maxAbs * 1.15);
  const Y = pct => PAD_T + (1 - (pct + maxAbs) / (maxAbs * 2)) * plotH;

  ctx.textAlign = 'right';
  for (const v of [maxAbs, maxAbs / 2, 0, -maxAbs / 2, -maxAbs]) {
    const py = Math.round(Y(v)) + 0.5;
    ctx.strokeStyle = theme.grid;
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.fillStyle = theme.muted;
    ctx.fillText(`${v > 0 ? '+' : ''}${v.toFixed(2)}%`, PAD_L - 6, py);
  }

  const last = pts[pts.length - 1];
  const color = last.pct >= 0 ? theme.up : theme.down;

  ctx.beginPath();
  ctx.moveTo(X(pts[0].idx), Y(0));
  for (const p of pts) ctx.lineTo(X(p.idx), Y(p.pct));
  ctx.lineTo(X(last.idx), Y(0));
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, PAD_T, 0, plotBottom);
  grad.addColorStop(0, hexA(color, 0.22));
  grad.addColorStop(1, hexA(color, 0.02));
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  pts.forEach((p, i) => {
    if (i) ctx.lineTo(X(p.idx), Y(p.pct));
    else ctx.moveTo(X(p.idx), Y(p.pct));
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.3;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(X(last.idx), Y(last.pct), 2.2, 0, Math.PI * 2);
  ctx.fill();

  if (hoverIdx >= 0 && hoverIdx < pts.length) {
    const p = pts[hoverIdx];
    const px = Math.round(X(p.idx)) + 0.5;
    const py = Math.round(Y(p.pct)) + 0.5;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = hexA(theme.text, 0.4);
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, plotBottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(X(p.idx), Y(p.pct), 2.4, 0, Math.PI * 2);
    ctx.fill();

    const lines = [
      trendClock(p.idx, total),
      `${p.pct > 0 ? '+' : ''}${p.pct.toFixed(2)}%`
    ];
    if (navBase) lines.push(`估算 ${(navBase * (1 + p.pct / 100)).toFixed(4)}`);
    const boxW = 98;
    const boxH = lines.length > 2 ? 52 : 38;
    const bx = px > PAD_L + plotW / 2 ? px - boxW - 8 : px + 8;
    const by = PAD_T + 4;
    ctx.fillStyle = 'rgba(20, 24, 28, 0.84)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.font = `10px ${FONT}`;
    lines.forEach((s, i) => ctx.fillText(s, bx + 8, by + 12 + i * 14));
  }
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// 把刻度间隔收敛到 1/2/2.5/5 × 10^n，让 Y 轴标签是整数级数值
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / exp;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nf * exp;
}

export function hitTestFundHistory(canvas, points, clientX) {
  if (!points || points.length < 2) return -1;
  const { plotW } = trendLayout(canvas);
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  if (x < PAD_L - 4 || x > PAD_L + plotW + 4) return -1;
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  const ratio = Math.min(1, Math.max(0, (x - PAD_L) / plotW));
  const t = t0 + ratio * (t1 - t0);
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid;
    else hi = mid;
  }
  return Math.abs(points[lo].t - t) <= Math.abs(points[hi].t - t) ? lo : hi;
}

// 历史视图：单位净值（kind='nav'）或区间累计收益（kind='return'）
// points: [{t, v, pct}]，v 为净值或累计收益率(%)
export function drawFundHistoryChart(canvas, view, hoverIdx, theme) {
  const { w, h, plotW, plotH, plotBottom } = trendLayout(canvas);
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(w * dpr);
  const ch = Math.round(h * dpr);
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = `9.5px ${FONT}`;
  ctx.textBaseline = 'middle';

  const pts = view.points || [];
  if (pts.length < 2) return;
  const isReturn = view.kind === 'return';
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const span = t1 - t0;
  const X = t => PAD_L + (span > 0 ? (t - t0) / span : 0.5) * plotW;

  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  const aligns = ['left', 'center', 'center', 'center', 'right'];
  for (let i = 0; i < 5; i++) {
    const t = t0 + (span * i) / 4;
    const dt = new Date(t);
    const label =
      span > 400 * 864e5
        ? `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`
        : `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    const px = Math.round(X(t)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, plotBottom);
    ctx.stroke();
    ctx.textAlign = aligns[i];
    ctx.fillText(label, px, plotBottom + 9);
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    if (p.v < lo) lo = p.v;
    if (p.v > hi) hi = p.v;
  }
  const gap = hi - lo;
  const padY = Math.max(gap * 0.08, isReturn ? 0.15 : Math.max(hi, 1) * 0.001);
  lo -= padY;
  hi += padY;
  const Y = v => PAD_T + (1 - (v - lo) / (hi - lo)) * plotH;

  const step = niceStep((hi - lo) / 4);
  const first = Math.ceil(lo / step) * step;
  ctx.textAlign = 'right';
  for (let v = first; v <= hi + step * 0.001; v += step) {
    const val = Math.abs(v) < step * 0.001 ? 0 : v;
    const py = Math.round(Y(val)) + 0.5;
    if (py < PAD_T - 1 || py > plotBottom + 1) continue;
    ctx.strokeStyle = theme.grid;
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.fillStyle = theme.muted;
    ctx.fillText(
      isReturn
        ? `${val > 0 ? '+' : ''}${val.toFixed(2)}%`
        : val.toFixed(4),
      PAD_L - 6,
      py
    );
  }

  if (isReturn && lo < 0 && hi > 0) {
    const py = Math.round(Y(0)) + 0.5;
    ctx.strokeStyle = hexA(theme.text, 0.28);
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
  }

  const last = pts[pts.length - 1];
  // 净值/收益曲线不是涨跌方向指示，主曲线固定红色
  const color = theme.up;

  ctx.beginPath();
  ctx.moveTo(X(pts[0].t), plotBottom);
  for (const p of pts) ctx.lineTo(X(p.t), Y(p.v));
  ctx.lineTo(X(last.t), plotBottom);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, PAD_T, 0, plotBottom);
  grad.addColorStop(0, hexA(color, 0.16));
  grad.addColorStop(1, hexA(color, 0.015));
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  pts.forEach((p, i) => {
    if (i) ctx.lineTo(X(p.t), Y(p.v));
    else ctx.moveTo(X(p.t), Y(p.v));
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.3;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(X(last.t), Y(last.v), 2.2, 0, Math.PI * 2);
  ctx.fill();

  if (hoverIdx >= 0 && hoverIdx < pts.length) {
    const p = pts[hoverIdx];
    const px = Math.round(X(p.t)) + 0.5;
    const py = Math.round(Y(p.v)) + 0.5;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = hexA(theme.text, 0.4);
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, plotBottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(px, py, 2.4, 0, Math.PI * 2);
    ctx.fill();

    const dt = new Date(p.t);
    const day = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    const lines = [day];
    if (isReturn) {
      lines.push(`累计收益 ${p.v > 0 ? '+' : ''}${p.v.toFixed(2)}%`);
    } else {
      lines.push(`净值 ${p.v.toFixed(4)}`);
      if (typeof p.pct === 'number') {
        lines.push(`日涨跌 ${p.pct > 0 ? '+' : ''}${p.pct.toFixed(2)}%`);
      }
    }
    const boxW = 120;
    const boxH = lines.length > 2 ? 52 : 38;
    const bx = px > PAD_L + plotW / 2 ? px - boxW - 8 : px + 8;
    const by = PAD_T + 4;
    ctx.fillStyle = 'rgba(20, 24, 28, 0.84)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.font = `10px ${FONT}`;
    lines.forEach((s, i) => ctx.fillText(s, bx + 8, by + 12 + i * 14));
  }
}

export function hitTest(canvas, data, clientX) {  const pts = data && data.points ? data.points : [];
  if (!pts.length) return -1;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const { plotW } = layout(canvas);
  if (x < PAD_L - 6 || x > PAD_L + plotW + 6) return -1;
  const idx = ((x - PAD_L) / plotW) * TOTAL_MIN;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.abs(pts[i].idx - idx);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// months 为数字时按自然月截取；分钟周期传 { weeks } 按自然周截取
function rangeStart(bars, months) {
  if (!months) return 0;
  const last = bars[bars.length - 1].date;
  const y = Number(last.slice(0, 4));
  const m = Number(last.slice(5, 7)) - 1;
  const day = Number(last.slice(8, 10)) || 1;
  let t;
  if (typeof months === 'object') {
    const weeks = Number(months.weeks) || 0;
    if (weeks <= 0) return 0;
    t = new Date(y, m, day);
    t.setDate(t.getDate() - weeks * 7);
  } else {
    if (months <= 0) return 0;
    t = new Date(y, m - months, day);
  }
  const cutoff = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const i = bars.findIndex(b => b.date >= cutoff);
  return i < 0 ? Math.max(0, bars.length - 1) : i;
}

function klineWindow(canvas, bars, months) {
  const { plotW } = layout(canvas);
  const start = rangeStart(bars, months);
  const count = Math.max(1, bars.length - start);
  const ideal = plotW / count;
  // 根数足够时铺满整个绘图区；极少根数（如 1 月月K只有 2 根）限制宽度并居中，避免两根柱子被拉得过于稀疏
  const step = count >= 10 ? ideal : Math.min(48, ideal);
  const xStart = PAD_L + Math.max(0, (plotW - count * step) / 2);
  return { plotW, start, count, step, xStart };
}

export function klineVisibleCount(canvas, bars, months) {
  return bars.length - rangeStart(bars, months);
}

export function hitTestKline(canvas, bars, clientX, months) {
  if (!bars || !bars.length) return -1;
  const { plotW, count, step, xStart } = klineWindow(canvas, bars, months);
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  if (x < xStart - 6 || x > PAD_L + plotW + 6) return -1;
  return Math.max(0, Math.min(count - 1, Math.floor((x - xStart) / step)));
}

const MA_DEFS = [
  { n: 5, color: '#e09b3d' },
  { n: 10, color: '#3f8cff' },
  { n: 20, color: '#a06ee0' }
];

export function maColor(n) {
  const def = MA_DEFS.find(m => m.n === n);
  return def ? def.color : '#888888';
}

function movingAverages(bars) {
  return MA_DEFS.map(({ n, color }) => {
    const out = new Array(bars.length).fill(null);
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= n) sum -= bars[i - n].close;
      if (i >= n - 1) out[i] = sum / n;
    }
    return { n, color, values: out };
  });
}

export function drawKlineChart(canvas, bars, hoverIdx, theme, mode, months) {
  const { w, h, plotW, priceH, priceBottom, volBottom } = layout(canvas);
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(w * dpr);
  const ch = Math.round(h * dpr);
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = `9.5px ${FONT}`;
  ctx.textBaseline = 'middle';

  if (!bars || !bars.length) return;
  const { start, count, step, xStart } = klineWindow(canvas, bars, months);
  const visible = bars.slice(start);
  const candleW = Math.max(1, Math.min(30, step * 0.62));
  const X = i => xStart + (i + 0.5) * step;

  const mas = movingAverages(bars);

  let min = Infinity;
  let max = -Infinity;
  for (const b of visible) {
    if (b.low < min) min = b.low;
    if (b.high > max) max = b.high;
  }
  for (const ma of mas) {
    for (let i = start; i < bars.length; i++) {
      const v = ma.values[i];
      if (v === null) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (max - min < max * 0.004) {
    const mid = (max + min) / 2;
    min = mid - max * 0.002;
    max = mid + max * 0.002;
  }
  const span = max - min || 1;
  const Y = price => PAD_T + (1 - (price - min) / span) * priceH;

  const fmtAxis = mode === 'day' ? d => d.slice(5) : d => d.slice(2, 7);
  const tickIdx = [
    ...new Set([
      0,
      Math.round((count - 1) / 4),
      Math.round((count - 1) / 2),
      Math.round(((count - 1) * 3) / 4),
      count - 1
    ])
  ];

  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  const kept = [];
  for (const i of tickIdx) {
    const px = X(i);
    if (!kept.length || px - kept[kept.length - 1].px >= 58) kept.push({ i, px });
  }
  const lastIdx = count - 1;
  if (kept[kept.length - 1].i !== lastIdx) {
    if (X(lastIdx) - kept[kept.length - 1].px < 58) kept.pop();
    kept.push({ i: lastIdx, px: X(lastIdx) });
  }
  kept.forEach(({ i, px: rawPx }, k) => {
    const px = Math.round(rawPx) + 0.5;
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, volBottom);
    ctx.stroke();
    ctx.textAlign = i === lastIdx ? 'right' : k === 0 ? 'left' : 'center';
    ctx.fillText(fmtAxis(visible[i].date), px, volBottom + 9);
  });

  ctx.textAlign = 'right';
  for (const v of [max, (max + min) / 2, min]) {
    const py = Math.round(Y(v)) + 0.5;
    ctx.strokeStyle = theme.grid;
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.fillStyle = theme.muted;
    ctx.fillText(fmtPrice(v), PAD_L - 6, py);
  }

  for (let i = 0; i < visible.length; i++) {
    const b = visible[i];
    const up = b.close >= b.open;
    const color = up ? theme.up : theme.down;
    const x = X(i);
    const yO = Y(b.open);
    const yC = Y(b.close);
    const yH = Y(b.high);
    const yL = Y(b.low);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, yH);
    ctx.lineTo(Math.round(x) + 0.5, yL);
    ctx.stroke();
    ctx.fillStyle = color;
    const top = Math.min(yO, yC);
    ctx.fillRect(x - candleW / 2, top, candleW, Math.max(1, Math.abs(yC - yO)));
  }

  for (const ma of mas) {
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < visible.length; i++) {
      const v = ma.values[start + i];
      if (v === null) continue;
      const x = X(i);
      const y = Y(v);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (!started) continue;
    ctx.strokeStyle = ma.color;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  let maxVol = 0;
  for (const b of visible) if (b.volume > maxVol) maxVol = b.volume;
  if (maxVol <= 0) maxVol = 1;
  const volAreaH = volBottom - priceBottom - GAP;
  const barW = Math.max(1, Math.min(30, step * 0.62));
  visible.forEach((b, i) => {
    if (!(b.volume > 0)) return;
    const bh = (b.volume / maxVol) * volAreaH;
    ctx.fillStyle = b.close >= b.open ? hexA(theme.up, 0.7) : hexA(theme.down, 0.7);
    ctx.fillRect(X(i) - barW / 2, volBottom - bh, barW, bh);
  });

  ctx.font = `9px ${FONT}`;
  ctx.textAlign = 'left';
  let lx = PAD_L + 4;
  for (const ma of mas) {
    const v = ma.values[bars.length - 1];
    const text = `MA${ma.n} ${v === null ? '—' : fmtPrice(v)}`;
    ctx.fillStyle = ma.color;
    ctx.fillText(text, lx, PAD_T + 5);
    lx += ctx.measureText(text).width + 12;
  }

  if (hoverIdx >= 0 && hoverIdx < visible.length) {
    const b = visible[hoverIdx];
    const prev = hoverIdx > 0 ? visible[hoverIdx - 1].close : start > 0 ? bars[start - 1].close : b.open;
    const px = Math.round(X(hoverIdx)) + 0.5;
    const py = Math.round(Y(b.close)) + 0.5;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = hexA(theme.text, 0.4);
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, volBottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.restore();

    const pct = prev ? (b.close / prev - 1) * 100 : 0;
    const lines = [
      b.date,
      `开 ${fmtPrice(b.open)}  高 ${fmtPrice(b.high)}`,
      `低 ${fmtPrice(b.low)}  收 ${fmtPrice(b.close)}`,
      `涨跌 ${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`,
      `量 ${fmtVol(b.volume)}手`
    ];
    const boxW = 132;
    const boxH = 76;
    const bx = px > PAD_L + plotW / 2 ? px - boxW - 8 : px + 8;
    const by = PAD_T + 14;
    ctx.fillStyle = 'rgba(20, 24, 28, 0.84)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `10px ${FONT}`;
    lines.forEach((s, i) => ctx.fillText(s, bx + 8, by + 12 + i * 14));
  }
}

// 传统布林线配色：上轨黄、中轨白、下轨紫；浅色主题下白线改用中灰保证可见
function bollColors(theme) {
  return theme.dark
    ? { up: '#ffe000', mid: '#ffffff', low: '#ff5ce1' }
    : { up: '#d69a00', mid: '#5f6670', low: '#a732d6' };
}

// MACD / KDJ / RSI 都用同一份前复权 K 线计算，窗口起点之前的数据也参与计算，保证副图连续
function emaSeries(values, n) {
  const k = 2 / (n + 1);
  let prev = null;
  return values.map(v => {
    prev = prev === null ? v : v * k + prev * (1 - k);
    return prev;
  });
}

function macdData(bars) {
  const closes = bars.map(b => b.close);
  const fast = emaSeries(closes, 12);
  const slow = emaSeries(closes, 26);
  const dif = closes.map((_, i) => fast[i] - slow[i]);
  const dea = emaSeries(dif, 9);
  const hist = dif.map((v, i) => (v - dea[i]) * 2);
  return { dif, dea, hist };
}

function kdjData(bars) {
  const k = [];
  const d = [];
  const j = [];
  let kk = 50;
  let dd = 50;
  for (let i = 0; i < bars.length; i++) {
    let high = -Infinity;
    let low = Infinity;
    for (let m = Math.max(0, i - 8); m <= i; m++) {
      if (bars[m].high > high) high = bars[m].high;
      if (bars[m].low < low) low = bars[m].low;
    }
    const rsv = high > low ? ((bars[i].close - low) / (high - low)) * 100 : 50;
    kk = (2 * kk + rsv) / 3;
    dd = (2 * dd + kk) / 3;
    k.push(kk);
    d.push(dd);
    j.push(3 * kk - 2 * dd);
  }
  return { k, d, j };
}

// Wilder 平滑 RSI
function rsiData(bars, n) {
  const out = new Array(bars.length).fill(null);
  if (bars.length <= n) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const ch = bars[i].close - bars[i - 1].close;
    if (ch > 0) gain += ch;
    else loss -= ch;
  }
  let avgG = gain / n;
  let avgL = loss / n;
  const val = () => (avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL));
  out[n] = val();
  for (let i = n + 1; i < bars.length; i++) {
    const ch = bars[i].close - bars[i - 1].close;
    avgG = (avgG * (n - 1) + Math.max(0, ch)) / n;
    avgL = (avgL * (n - 1) + Math.max(0, -ch)) / n;
    out[i] = val();
  }
  return out;
}

function indicatorColors(theme) {
  return {
    a: theme.dark ? '#f2f5f8' : '#3a424b',
    b: '#e0a03d',
    c: '#a06ee0'
  };
}

export function drawBollChart(canvas, bars, bands, hoverIdx, theme, months, mode, panes) {
  const { w, h, plotW } = trendLayout(canvas);
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(w * dpr);
  const ch = Math.round(h * dpr);
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = `9.5px ${FONT}`;
  ctx.textBaseline = 'middle';

  if (!bars || !bars.length || !bands) return;
  const { start, count, step, xStart } = klineWindow(canvas, bars, months);
  const visible = bars.slice(start);
  const X = i => xStart + (i + 0.5) * step;

  // 指标副图排在 BOLL 下方，每块约 80px（标题 12 + 绘图 60 + 间距 8）
  const list = Array.isArray(panes) ? panes.filter(p => IND_KEYS.has(p)) : [];
  const availH = h - PAD_T - AXIS_H;
  const unit = list.length ? Math.min(80, Math.max(54, (availH - 90) / list.length)) : 0;
  const plotH = Math.max(60, availH - list.length * unit);
  const plotBottom = PAD_T + plotH;
  const fullBottom = plotBottom + list.length * unit;

  let min = Infinity;
  let max = -Infinity;
  for (let i = start; i < bars.length; i++) {
    const c = bars[i].close;
    if (c < min) min = c;
    if (c > max) max = c;
    const u = bands.up[i];
    const l = bands.low[i];
    if (u !== null && u > max) max = u;
    if (l !== null && l < min) min = l;
  }
  if (!(max > min)) max = min + 1;
  const pad = (max - min) * 0.04;
  min -= pad;
  max += pad;
  const span = max - min || 1;
  const Y = v => PAD_T + (1 - (v - min) / span) * plotH;

  // 分钟 K 的日期形如 "2026-12-09 10:30"，刻度保留 "12-09 10:30"
  const minuteMode = mode === 'm5' || mode === 'm15' || mode === 'm30';
  const fmtAxis = minuteMode ? d => d.slice(5) : mode === 'day' ? d => d.slice(5) : d => d.slice(2, 7);
  const minGap = minuteMode ? 72 : 58;
  const tickIdx = [
    ...new Set([0, Math.round((count - 1) / 4), Math.round((count - 1) / 2), Math.round(((count - 1) * 3) / 4), count - 1])
  ];
  const kept = [];
  for (const i of tickIdx) {
    const px = X(i);
    if (!kept.length || px - kept[kept.length - 1].px >= minGap) kept.push({ i, px });
  }
  const lastIdx = count - 1;
  if (kept[kept.length - 1].i !== lastIdx) {
    if (X(lastIdx) - kept[kept.length - 1].px < minGap) kept.pop();
    kept.push({ i: lastIdx, px: X(lastIdx) });
  }
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  kept.forEach(({ i, px: rawPx }, k) => {
    const px = Math.round(rawPx) + 0.5;
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, fullBottom);
    ctx.stroke();
    ctx.textAlign = i === lastIdx ? 'right' : k === 0 ? 'left' : 'center';
    ctx.fillText(fmtAxis(visible[i].date), px, fullBottom + 9);
  });

  ctx.textAlign = 'right';
  for (const v of [max, (max + min) / 2, min]) {
    const py = Math.round(Y(v)) + 0.5;
    ctx.strokeStyle = theme.grid;
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.fillStyle = theme.muted;
    ctx.fillText(fmtPrice(v), PAD_L - 6, py);
  }

  const colors = bollColors(theme);
  const plot = (values, color, dash, width) => {
    ctx.beginPath();
    let on = false;
    for (let i = 0; i < visible.length; i++) {
      const v = values[start + i];
      if (v === null) continue;
      const x = X(i);
      const y = Y(v);
      if (!on) {
        ctx.moveTo(x, y);
        on = true;
      } else ctx.lineTo(x, y);
    }
    if (!on) return;
    ctx.save();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.restore();
  };
  plot(bands.up, colors.up, [], 1);
  plot(bands.low, colors.low, [], 1);
  plot(bands.mid, colors.mid, [], 1.2);

  ctx.beginPath();
  let closeOn = false;
  for (let i = 0; i < visible.length; i++) {
    const x = X(i);
    const y = Y(visible[i].close);
    if (!closeOn) {
      ctx.moveTo(x, y);
      closeOn = true;
    } else ctx.lineTo(x, y);
  }
  if (closeOn) {
    ctx.strokeStyle = theme.up;
    ctx.lineWidth = 1.3;
    ctx.stroke();
  }

  const last = bars.length - 1;
  ctx.font = `9px ${FONT}`;
  ctx.textAlign = 'left';
  let lx = PAD_L + 4;
  for (const [label, v, color] of [
    ['上', bands.up[last], colors.up],
    ['中', bands.mid[last], colors.mid],
    ['下', bands.low[last], colors.low]
  ]) {
    const text = `${label} ${v === null ? '—' : fmtPrice(v)}`;
    ctx.fillStyle = color;
    ctx.fillText(text, lx, PAD_T + 5);
    lx += ctx.measureText(text).width + 12;
  }

  if (list.length) {
    drawIndicatorPanes(ctx, {
      theme,
      bars,
      visible,
      start,
      step,
      X,
      plotW,
      plotBottom,
      unit,
      list,
      act: hoverIdx >= 0 && hoverIdx < visible.length ? start + hoverIdx : bars.length - 1
    });
  }

  if (hoverIdx >= 0 && hoverIdx < visible.length) {
    const i = start + hoverIdx;
    const b = visible[hoverIdx];
    const px = Math.round(X(hoverIdx)) + 0.5;
    const py = Math.round(Y(b.close)) + 0.5;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = hexA(theme.text, 0.4);
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, fullBottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = theme.text;
    ctx.beginPath();
    ctx.arc(px, py, 2.4, 0, Math.PI * 2);
    ctx.fill();

    const mid = bands.mid[i];
    const dev = mid ? (b.close / mid - 1) * 100 : null;
    const lines = [
      b.date,
      `收 ${fmtPrice(b.close)}  上 ${bands.up[i] === null ? '—' : fmtPrice(bands.up[i])}`,
      `中 ${mid === null ? '—' : fmtPrice(mid)}  下 ${bands.low[i] === null ? '—' : fmtPrice(bands.low[i])}`,
      `偏离中轨 ${dev === null ? '—' : `${dev > 0 ? '+' : ''}${dev.toFixed(2)}%`}`
    ];
    const boxW = 150;
    const boxH = 66;
    const bx = px > PAD_L + plotW / 2 ? px - boxW - 8 : px + 8;
    const by = PAD_T + 14;
    ctx.fillStyle = 'rgba(20, 24, 28, 0.84)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `10px ${FONT}`;
    lines.forEach((s, k) => ctx.fillText(s, bx + 8, by + 12 + k * 14));
  }
}

function drawIndicatorPanes(ctx, opts) {
  const { theme, bars, visible, start, step, X, plotW, plotBottom, unit, list, act } = opts;
  const ic = indicatorColors(theme);
  const data = {};
  if (list.includes('macd')) data.macd = macdData(bars);
  if (list.includes('kdj')) data.kdj = kdjData(bars);
  if (list.includes('rsi')) data.rsi = [rsiData(bars, 6), rsiData(bars, 12), rsiData(bars, 24)];

  list.forEach((key, idx) => {
    const top = plotBottom + idx * unit;
    const legendY = top + 7;
    const paneTop = top + 12;
    const paneBottom = top + unit - 8;
    const paneH = Math.max(20, paneBottom - paneTop);
    let series;
    let legend;
    if (key === 'macd') {
      const m = data.macd;
      series = [
        { vals: m.dif, color: ic.a },
        { vals: m.dea, color: ic.b }
      ];
      legend = [
        ['MACD(12,26,9)', theme.muted],
        [`DIF ${fmtInd(m.dif[act])}`, ic.a],
        [`DEA ${fmtInd(m.dea[act])}`, ic.b],
        [`MACD ${fmtInd(m.hist[act])}`, m.hist[act] >= 0 ? theme.up : theme.down]
      ];
    } else if (key === 'kdj') {
      const kd = data.kdj;
      series = [
        { vals: kd.k, color: ic.a },
        { vals: kd.d, color: ic.b },
        { vals: kd.j, color: ic.c }
      ];
      legend = [
        ['KDJ(9,3,3)', theme.muted],
        [`K ${fmtInd(kd.k[act])}`, ic.a],
        [`D ${fmtInd(kd.d[act])}`, ic.b],
        [`J ${fmtInd(kd.j[act])}`, ic.c]
      ];
    } else {
      const [r6, r12, r24] = data.rsi;
      series = [
        { vals: r6, color: ic.a },
        { vals: r12, color: ic.b },
        { vals: r24, color: ic.c }
      ];
      legend = [
        ['RSI(6,12,24)', theme.muted],
        [`R6 ${fmtInd(r6[act])}`, ic.a],
        [`R12 ${fmtInd(r12[act])}`, ic.b],
        [`R24 ${fmtInd(r24[act])}`, ic.c]
      ];
    }

    let lo = Infinity;
    let hi = -Infinity;
    const eat = v => {
      if (v === null || !Number.isFinite(v)) return;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    };
    for (const s of series) for (let i = start; i < bars.length; i++) eat(s.vals[i]);
    if (key === 'macd') for (let i = start; i < bars.length; i++) eat(data.macd.hist[i]);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = -1;
      hi = 1;
    }
    if (hi - lo < 1e-6) {
      hi += 1;
      lo -= 1;
    }
    const pad = (hi - lo) * 0.08;
    const pmin = lo - pad;
    const pmax = hi + pad;
    const PY = v => paneTop + (1 - (v - pmin) / (pmax - pmin)) * paneH;

    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1;
    // KDJ 用 J=10（红）/ J=90（绿）两条固定参考线；其余副图保留中性色参考线
    const guides =
      key === 'macd'
        ? [[0, hexA(theme.muted, 0.35)]]
        : key === 'kdj'
          ? [
              [10, hexA(theme.up, 0.9)],
              [90, hexA(theme.down, 0.9)]
            ]
          : [
              [30, hexA(theme.muted, 0.35)],
              [70, hexA(theme.muted, 0.35)]
            ];
    for (const [g, color] of guides) {
      if (g < pmin || g > pmax) continue;
      const gy = Math.round(PY(g)) + 0.5;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(PAD_L, gy);
      ctx.lineTo(PAD_L + plotW, gy);
      ctx.stroke();
    }
    ctx.restore();

    ctx.font = `8.5px ${FONT}`;
    ctx.fillStyle = theme.muted;
    ctx.textAlign = 'right';
    ctx.fillText(fmtInd(hi), PAD_L - 6, paneTop + 4);
    ctx.fillText(fmtInd(lo), PAD_L - 6, paneBottom - 2);

    if (key === 'macd') {
      const barW = Math.max(1, step * 0.55);
      const y0 = PY(0);
      for (let i = 0; i < visible.length; i++) {
        const v = data.macd.hist[start + i];
        if (!Number.isFinite(v)) continue;
        const y1 = PY(v);
        ctx.fillStyle = hexA(v >= 0 ? theme.up : theme.down, theme.dark ? 0.85 : 0.7);
        ctx.fillRect(X(i) - barW / 2, Math.min(y0, y1), barW, Math.max(1, Math.abs(y1 - y0)));
      }
    }

    for (const s of series) {
      ctx.beginPath();
      let on = false;
      for (let i = 0; i < visible.length; i++) {
        const v = s.vals[start + i];
        if (v === null || !Number.isFinite(v)) {
          on = false;
          continue;
        }
        const x = X(i);
        const y = PY(v);
        if (!on) {
          ctx.moveTo(x, y);
          on = true;
        } else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.font = `8.5px ${FONT}`;
    ctx.textAlign = 'left';
    let lx = PAD_L + 4;
    for (const [text, color] of legend) {
      ctx.fillStyle = color;
      ctx.fillText(text, lx, legendY);
      lx += ctx.measureText(text).width + 8;
    }
  });
}

export function drawMinuteChart(canvas, data, hoverIdx, theme, maLines) {
  const { w, h, plotW, priceH, priceBottom, volBottom } = layout(canvas);
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(w * dpr);
  const ch = Math.round(h * dpr);
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = `9.5px ${FONT}`;
  ctx.textBaseline = 'middle';

  const pts = data && data.points ? data.points : [];
  const X = idx => PAD_L + (idx / TOTAL_MIN) * plotW;

  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  for (const t of [
    { idx: 0, label: '09:30', align: 'left' },
    { idx: 60, label: '10:30', align: 'center' },
    { idx: 120, label: '11:30/13:00', align: 'center' },
    { idx: 180, label: '14:00', align: 'center' },
    { idx: 240, label: '15:00', align: 'right' }
  ]) {
    const px = Math.round(X(t.idx)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, volBottom);
    ctx.stroke();
    ctx.textAlign = t.align;
    ctx.fillText(t.label, px, volBottom + 9);
  }
  if (!pts.length) return;

  const prevClose = data.prevClose || pts[0].price;
  let min = prevClose;
  let max = prevClose;
  for (const p of pts) {
    if (p.price < min) min = p.price;
    if (p.price > max) max = p.price;
  }
  for (const m of maLines || []) {
    if (!(m.value > 0)) continue;
    if (m.value < min) min = m.value;
    if (m.value > max) max = m.value;
  }
  if (max - min < prevClose * 0.006) {
    const mid = (max + min) / 2;
    min = mid - prevClose * 0.003;
    max = mid + prevClose * 0.003;
  }
  const span = max - min || 1;
  const Y = price => PAD_T + (1 - (price - min) / span) * priceH;

  ctx.textAlign = 'right';
  for (const v of [max, (max + min) / 2, min]) {
    const py = Math.round(Y(v)) + 0.5;
    ctx.strokeStyle = theme.grid;
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.fillStyle = theme.muted;
    ctx.fillText(fmtPrice(v), PAD_L - 6, py);
  }

  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = hexA(theme.muted, 0.7);
  const baseY = Math.round(Y(prevClose)) + 0.5;
  ctx.beginPath();
  ctx.moveTo(PAD_L, baseY);
  ctx.lineTo(PAD_L + plotW, baseY);
  ctx.stroke();
  ctx.restore();

  for (const m of maLines || []) {
    if (!(m.value > 0)) continue;
    const y = Math.round(Y(m.value)) + 0.5;
    if (Math.abs(y - baseY) < 4) continue;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = hexA(m.color, 0.85);
    ctx.beginPath();
    ctx.moveTo(PAD_L, y);
    ctx.lineTo(PAD_L + plotW, y);
    ctx.stroke();
    ctx.restore();
  }

  const last = pts[pts.length - 1];
  const color = last.price >= prevClose ? theme.up : theme.down;

  ctx.beginPath();
  ctx.moveTo(X(pts[0].idx), priceBottom);
  for (const p of pts) ctx.lineTo(X(p.idx), Y(p.price));
  ctx.lineTo(X(last.idx), priceBottom);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, PAD_T, 0, priceBottom);
  grad.addColorStop(0, hexA(color, 0.22));
  grad.addColorStop(1, hexA(color, 0.02));
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  pts.forEach((p, i) => {
    if (i) ctx.lineTo(X(p.idx), Y(p.price));
    else ctx.moveTo(X(p.idx), Y(p.price));
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.3;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(X(last.idx), Y(last.price), 2.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = `9px ${FONT}`;
  ctx.textAlign = 'left';
  let maLx = PAD_L + 4;
  for (const m of maLines || []) {
    if (!(m.value > 0)) continue;
    const text = `MA${m.n} ${fmtPrice(m.value)}`;
    ctx.fillStyle = m.color;
    ctx.fillText(text, maLx, PAD_T + 5);
    maLx += ctx.measureText(text).width + 12;
  }

  let maxVol = 0;
  for (const p of pts) if (p.vol > maxVol) maxVol = p.vol;
  if (maxVol <= 0) maxVol = 1;
  const volAreaH = volBottom - priceBottom - GAP;
  const barW = Math.max(1, (plotW / TOTAL_MIN) * 0.66);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.vol <= 0) continue;
    const bh = (p.vol / maxVol) * volAreaH;
    const ref = i > 0 ? pts[i - 1].price : prevClose;
    ctx.fillStyle =
      p.price > ref ? hexA(theme.up, 0.7) : p.price < ref ? hexA(theme.down, 0.7) : hexA(theme.muted, 0.55);
    ctx.fillRect(X(p.idx) - barW / 2, volBottom - bh, barW, bh);
  }

  if (hoverIdx >= 0 && hoverIdx < pts.length) {
    const p = pts[hoverIdx];
    const px = Math.round(X(p.idx)) + 0.5;
    const py = Math.round(Y(p.price)) + 0.5;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = hexA(theme.text, 0.4);
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, volBottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(X(p.idx), Y(p.price), 2.4, 0, Math.PI * 2);
    ctx.fill();

    const pct = prevClose ? (p.price / prevClose - 1) * 100 : 0;
    const lines = [
      `${p.t.slice(0, 2)}:${p.t.slice(2)}`,
      `${p.price.toFixed(2)}  ${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`,
      `量 ${fmtVol(p.vol)}手`
    ];
    const boxW = 94;
    const boxH = 52;
    const bx = px > PAD_L + plotW / 2 ? px - boxW - 8 : px + 8;
    const by = PAD_T + 4;
    ctx.fillStyle = 'rgba(20, 24, 28, 0.84)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.font = `10px ${FONT}`;
    lines.forEach((s, i) => ctx.fillText(s, bx + 8, by + 12 + i * 14));
  }
}

export function hitTestMulti(canvas, data, clientX) {
  const pts = data && data.points ? data.points : [];
  if (!pts.length) return -1;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const { plotW } = layout(canvas);
  if (x < PAD_L - 6 || x > PAD_L + plotW + 6) return -1;
  const total = (data.dayCount || 1) * 48;
  const idx = ((x - PAD_L) / plotW) * total;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const dd = Math.abs(pts[i].idx - idx);
    if (dd < bestD) {
      bestD = dd;
      best = i;
    }
  }
  return best;
}

// 近5日/10日分时叠加：每天一条折线（5分钟粒度），越早的交易日越淡，当日最浓
export function drawMultiDayMinuteChart(canvas, data, hoverIdx, theme) {
  const { w, h, plotW, priceH, priceBottom, volBottom } = layout(canvas);
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(w * dpr);
  const ch = Math.round(h * dpr);
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = `9.5px ${FONT}`;
  ctx.textBaseline = 'middle';

  const pts = data && data.points ? data.points : [];
  if (!pts.length) return;
  const days = data.dates || [];
  const dayCount = data.dayCount || days.length || 1;
  const total = dayCount * 48;
  const X = idx => PAD_L + (idx / total) * plotW;

  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  const dayStep = plotW / dayCount;
  const showDate = dayStep >= 46;
  for (let d = 0; d < dayCount; d++) {
    const px = Math.round(X(d * 48)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, volBottom);
    ctx.stroke();
    if (showDate && days[d]) {
      ctx.textAlign = 'center';
      ctx.fillText(days[d].slice(5), px + dayStep / 2, volBottom + 9);
    }
  }

  let min = Infinity;
  let max = -Infinity;
  for (const p of pts) {
    if (p.price < min) min = p.price;
    if (p.price > max) max = p.price;
  }
  const todayPrev = pts[pts.length - 1].prevClose || pts[0].price;
  if (max - min < todayPrev * 0.006) {
    const mid = (max + min) / 2;
    min = mid - todayPrev * 0.003;
    max = mid + todayPrev * 0.003;
  }
  const span = max - min || 1;
  const Y = price => PAD_T + (1 - (price - min) / span) * priceH;

  ctx.textAlign = 'right';
  for (const v of [max, (max + min) / 2, min]) {
    const py = Math.round(Y(v)) + 0.5;
    ctx.strokeStyle = theme.grid;
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.fillStyle = theme.muted;
    ctx.fillText(fmtPrice(v), PAD_L - 6, py);
  }

  // 当日昨收参考虚线（与单日分时一致）
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = hexA(theme.muted, 0.7);
  const baseY = Math.round(Y(todayPrev)) + 0.5;
  ctx.beginPath();
  ctx.moveTo(PAD_L, baseY);
  ctx.lineTo(PAD_L + plotW, baseY);
  ctx.stroke();
  ctx.restore();

  // 按日分组画折线与量柱：颜色按当日涨跌，透明度按新旧
  const dayOf = new Map();
  days.forEach((date, i) => dayOf.set(date, i));
  const firstOfDay = new Map();
  const lastOfDay = new Map();
  for (const p of pts) {
    if (!firstOfDay.has(p.date)) firstOfDay.set(p.date, p);
    lastOfDay.set(p.date, p.price);
  }
  const dayUp = new Map();
  for (const [date, firstP] of firstOfDay) {
    dayUp.set(date, lastOfDay.get(date) >= (firstP.prevClose || lastOfDay.get(date)));
  }
  let curDay = -1;
  let dayAlpha = 1;
  let dayColor = theme.up;
  let path = null;
  const flush = () => {
    if (!path) return;
    ctx.beginPath();
    path.forEach((p, i) => (i ? ctx.lineTo(X(p.idx), Y(p.price)) : ctx.moveTo(X(p.idx), Y(p.price))));
    ctx.strokeStyle = hexA(dayColor, dayAlpha);
    ctx.lineWidth = curDay === dayCount - 1 ? 1.3 : 1;
    ctx.lineJoin = 'round';
    ctx.stroke();
    path = null;
  };
  let maxVol = 0;
  for (const p of pts) if (p.vol > maxVol) maxVol = p.vol;
  if (maxVol <= 0) maxVol = 1;
  const volAreaH = volBottom - priceBottom - GAP;
  const barW = Math.max(1, (plotW / total) * 0.66);
  for (const p of pts) {
    const di = dayOf.get(p.date) ?? 0;
    if (di !== curDay) {
      flush();
      curDay = di;
      dayAlpha = dayCount > 1 ? 0.22 + (0.78 * di) / (dayCount - 1) : 1;
      dayColor = dayUp.get(p.date) ? theme.up : theme.down;
    }
    if (p.vol > 0) {
      const bh = (p.vol / maxVol) * volAreaH;
      const upBar = p.price >= p.open;
      ctx.fillStyle = hexA(upBar ? theme.up : theme.down, dayAlpha * 0.7);
      ctx.fillRect(X(p.idx) - barW / 2, volBottom - bh, barW, bh);
    }
    if (!path) path = [];
    path.push(p);
  }
  flush();

  const last = pts[pts.length - 1];
  const lastColor = last.price >= last.prevClose ? theme.up : theme.down;
  ctx.fillStyle = lastColor;
  ctx.beginPath();
  ctx.arc(X(last.idx), Y(last.price), 2.2, 0, Math.PI * 2);
  ctx.fill();

  if (hoverIdx >= 0 && hoverIdx < pts.length) {
    const p = pts[hoverIdx];
    const px = Math.round(X(p.idx)) + 0.5;
    const py = Math.round(Y(p.price)) + 0.5;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = hexA(theme.text, 0.4);
    ctx.beginPath();
    ctx.moveTo(px, PAD_T);
    ctx.lineTo(px, volBottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(PAD_L, py);
    ctx.lineTo(PAD_L + plotW, py);
    ctx.stroke();
    ctx.restore();

    const pct = p.prevClose ? (p.price / p.prevClose - 1) * 100 : 0;
    const lines = [
      `${p.date.slice(5)} ${p.t}`,
      `${fmtPrice(p.price)}  ${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`,
      `量 ${fmtVol(p.vol)}手`
    ];
    const boxW = 108;
    const boxH = 52;
    const bx = px > PAD_L + plotW / 2 ? px - boxW - 8 : px + 8;
    const by = PAD_T + 4;
    ctx.fillStyle = 'rgba(20, 24, 28, 0.84)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.font = `10px ${FONT}`;
    lines.forEach((s, i) => ctx.fillText(s, bx + 8, by + 12 + i * 14));
  }
}
