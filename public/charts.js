// Hand-drawn SVG charts for Stats. The server sends finished numbers; this only draws them.
// Colors come from theme tokens (CSS custom properties), never raw values.

const NS = 'http://www.w3.org/2000/svg';
const W = 720;
const H = 240;
const M = { top: 12, right: 64, bottom: 28, left: 40 }; // right margin holds the p50/p85 labels
const plotW = W - M.left - M.right;
const plotH = H - M.top - M.bottom;

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v != null && v !== false) el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

/** 1, 2 or 5 × 10^k, at least v (and at least 1). */
function niceMax(v) {
  if (v <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * p).find((n) => n >= v);
}

function frame(label, max, unit, ...content) {
  const y = (v) => M.top + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  return s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label },
    ticks.map((t) => s('g', {},
      s('line', { class: 'grid', x1: M.left, x2: W - M.right, y1: y(t), y2: y(t) }),
      s('text', { class: 'tick', x: M.left - 6, y: y(t) + 4, 'text-anchor': 'end' }, `${+t.toFixed(1)}${unit}`))),
    content);
}

// At most ~10 x labels, whatever the number of bars.
const every = (n) => Math.max(1, Math.ceil(n / 10));
// A local YYYY-MM-DD day or a time in ms, as "Nov 30".
const short = (d) => new Date(typeof d === 'string' ? `${d}T00:00` : d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
/** "Nov 2026" for a month's first day. */
export const monthLabel = (day) => new Date(`${day}T00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

/**
 * Bars, stacked when there is more than one series. `series` is [{ label, color, values }],
 * one value per label; `partial` (optional) marks bars drawn faded, with `partialNote` in the tooltip.
 * `format` turns a label (a local YYYY-MM-DD day) into text.
 */
export function bars({ label, labels, series, partial = [], partialNote = 'partial week', format = short, unit = '' }) {
  const totals = labels.map((_, i) => series.reduce((sum, ser) => sum + ser.values[i], 0));
  const max = niceMax(Math.max(0, ...totals));
  const slot = plotW / Math.max(1, labels.length);
  const bw = Math.max(1, slot * 0.7);
  const y = (v) => (v / max) * plotH;
  const step = every(labels.length);
  return frame(label, max, unit, labels.map((l, i) => {
    let base = M.top + plotH;
    const x = M.left + i * slot + (slot - bw) / 2;
    const parts = series.map((ser) => {
      const v = ser.values[i];
      base -= y(v);
      return v > 0 && s('rect', { class: 'bar', x, y: base, width: bw, height: y(v), style: `fill: var(--type-${ser.color})` },
        s('title', {}, `${format(l)}${ser.label ? ` · ${ser.label}` : ''}: ${v} ${v === 1 ? 'item' : 'items'}${partial[i] ? ` (${partialNote})` : ''}`));
    });
    return s('g', { class: partial[i] ? 'partial' : null },
      parts,
      series.length === 1 && totals[i] > 0 && slot > 14 && s('text', { class: 'value', x: x + bw / 2, y: base - 4, 'text-anchor': 'middle' }, String(totals[i])),
      i % step === 0 && s('text', { class: 'tick', x: x + bw / 2, y: H - 8, 'text-anchor': 'middle' }, format(l)));
  }));
}

/** Lead time scatter: x = finish time in [from, to), y = days, with optional p50/p85 lines. */
export function scatter({ label, points, from, to, lines, onPick }) {
  const t0 = new Date(`${from}T00:00`).getTime();
  const t1 = new Date(`${to}T00:00`).getTime() + 86_400_000;
  const max = niceMax(Math.max(0, ...points.map((p) => p.days), ...lines.map((l) => l.value)));
  const x = (t) => M.left + ((t - t0) / (t1 - t0)) * plotW;
  const y = (v) => M.top + plotH - (v / max) * plotH;
  const days = Math.round((t1 - t0) / 86_400_000);
  const ticks = [];
  const first = new Date(t0);
  for (let d = 0; d < days; d += every(days)) ticks.push(new Date(first.getFullYear(), first.getMonth(), first.getDate() + d).getTime());
  return frame(label, max, 'd',
    ticks.map((t) => s('text', { class: 'tick', x: x(t), y: H - 8, 'text-anchor': 'middle' }, short(t))),
    lines.map((l) => s('g', { class: 'pline' },
      s('line', { x1: M.left, x2: W - M.right, y1: y(l.value), y2: y(l.value) }),
      s('text', { x: W - M.right + 6, y: y(l.value) + 4 }, `${l.label} ${l.value}d`))),
    points.map((p) => s('circle', {
      class: 'dot', cx: x(p.finished), cy: y(p.days), r: 5, tabindex: '0', role: 'button',
      'aria-label': `${p.heading}: ${p.days} days`,
      onclick: () => onPick(p),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(p); } },
    }, s('title', {}, `${p.heading}\n${p.days} days, finished ${new Date(p.finished).toLocaleDateString()}`))));
}
