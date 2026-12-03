// Lightweight charts: SVG for the shapes, HTML for text so labels never
// stretch with the container. Hover state lives on the element itself and
// the data-sig attribute keeps background re-renders from resetting it.
// Charts are keyed by that signature too: the hover handlers close over the
// marker and tip they were built with, so a chart whose data changed must be
// replaced, never patched (patching kept the old nodes but the new handlers).
import { h, s, lazy } from '../lib/dom.js';
import { number, signed, dateCompact, time } from '../lib/i18n.js';
import { formatMetric } from '../domain/analysis.js';

let gradientSeq = 0;

/** Rating progression; `points` are chronological {id, date, score, delta}. */
/**
 * A smooth curve through the points that never overshoots them (monotone cubic,
 * Fritsch–Carlson): a rating line must not invent peaks it never had.
 */
export function smoothPath(coords) {
  const n = coords.length;
  const at = ([x, y]) => x.toFixed(1) + ',' + y.toFixed(1);
  if (n < 3) return coords.map((point, i) => (i ? 'L' : 'M') + at(point)).join(' ');
  const dx = [], slope = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = coords[i + 1][0] - coords[i][0];
    slope[i] = (coords[i + 1][1] - coords[i][1]) / (dx[i] || 1);
  }
  const tangent = [slope[0]];
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) { tangent[i] = 0; continue; }
    const a = 2 * dx[i] + dx[i - 1], b = dx[i] + 2 * dx[i - 1];
    tangent[i] = (a + b) / (a / slope[i - 1] + b / slope[i]);
  }
  tangent[n - 1] = slope[n - 2];
  let d = 'M' + at(coords[0]);
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = coords[i], [x1, y1] = coords[i + 1], third = dx[i] / 3;
    d += ' C' + at([x0 + third, y0 + tangent[i] * third]) + ' ' + at([x1 - third, y1 - tangent[i + 1] * third]) + ' ' + at([x1, y1]);
  }
  return d;
}

/**
 * The rating line. With a `sig` naming its data the chart is built only when that changes;
 * the sig is part of its key too, so a changed chart is replaced whole, never patched (its
 * hover closures belong to the elements they were built with).
 */
export function ratingChart(points, options = {}) {
  const sig = options.sig ? 'rating:' + options.sig : '';
  return sig ? lazy('div', { key: sig, sig }, () => buildRatingChart(points, options)) : buildRatingChart(points, options);
}

function buildRatingChart(points, { onSelect, label, sig = '', dots = false, peakLabel = '' } = {}) {
  const W = 1000, H = 300;
  const scores = points.map(p => p.score);
  let lo = Math.min(...scores), hi = Math.max(...scores);
  const pad = Math.max(12, (hi - lo) * 0.12);
  lo -= pad; hi += pad;
  const x = i => points.length === 1 ? W / 2 : (i / (points.length - 1)) * W;
  const y = v => H - ((v - lo) / (hi - lo)) * H;
  const coords = points.map((p, i) => [x(i), y(p.score)]);
  const line = smoothPath(coords);
  const area = line + ` L${coords.at(-1)[0].toFixed(1)},${H} L${coords[0][0].toFixed(1)},${H} Z`;
  const gradient = 'rating-fill-' + (++gradientSeq);
  const stroke = gradient + '-line';

  const marker = h('span', { class: 'chart-marker' });
  const rule = h('span', { class: 'chart-rule' });
  const tip = h('div', { class: 'chart-tip', role: 'status' });

  let selected = points.length - 1;
  let ticks = [];
  const show = index => {
    ticks[selected]?.classList.remove('is-active');
    selected = Math.max(0, Math.min(points.length - 1, index));
    ticks[selected]?.classList.add('is-active');
    const point = points[selected];
    const left = (coords[selected][0] / W) * 100;
    const top = (coords[selected][1] / H) * 100;
    marker.style.setProperty('--x', left + '%');
    marker.style.setProperty('--y', top + '%');
    rule.style.setProperty('--x', left + '%');
    tip.style.setProperty('--x', left + '%');
    tip.classList.toggle('is-right', left > 70);
    tip.replaceChildren(
      h('span', { class: 'chart-tip-date' }, point.date ? dateCompact(point.date) + ' · ' + time(point.date) : '—'),
      h('strong', { class: 'num' }, number(point.score)),
      h('span', { class: ['num', point.delta > 0 ? 'tone-win' : point.delta < 0 ? 'tone-loss' : 'tone-neutral'] }, signed(point.delta)));
  };

  const plot = h('div', {
    class: 'chart-plot', tabindex: '0', role: 'img', 'aria-label': label,
    onPointermove(event) {
      const rect = this.getBoundingClientRect();
      const ratio = (event.clientX - rect.left) / rect.width;
      show(Math.round(ratio * (points.length - 1)));
      this.classList.add('is-hover');
    },
    onPointerleave() { this.classList.remove('is-hover'); show(points.length - 1); },
    onClick() { if (onSelect && points[selected]) onSelect(points[selected].id); },
    onKeydown(event) {
      const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity };
      if (event.key in moves) {
        event.preventDefault();
        const step = moves[event.key];
        show(Number.isFinite(step) ? selected + step : step < 0 ? 0 : points.length - 1);
        this.classList.add('is-hover');
      } else if (event.key === 'Enter' && onSelect) {
        onSelect(points[selected].id);
      }
    },
  },
  s('svg', { class: 'chart-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    s('defs', null,
      s('linearGradient', { id: gradient, x1: '0', y1: '0', x2: '0', y2: '1' },
        s('stop', { offset: '0%', 'stop-color': 'var(--accent)', 'stop-opacity': '.26' }),
        s('stop', { offset: '55%', 'stop-color': 'var(--accent)', 'stop-opacity': '.07' }),
        s('stop', { offset: '100%', 'stop-color': 'var(--accent)', 'stop-opacity': '0' })),
      // The line grows brighter towards today.
      s('linearGradient', { id: stroke, x1: '0', y1: '0', x2: String(W), y2: '0', gradientUnits: 'userSpaceOnUse' },
        s('stop', { offset: '0%', 'stop-color': 'var(--accent)', 'stop-opacity': '.45' }),
        s('stop', { offset: '100%', 'stop-color': 'var(--accent)', 'stop-opacity': '1' }))),
    [0.25, 0.5, 0.75].map(f => s('line', { class: 'chart-grid', x1: 0, x2: W, y1: H * f, y2: H * f })),
    s('path', { class: 'chart-area', d: area, fill: `url(#${gradient})` }),
    s('path', { class: 'chart-line', d: line, stroke: `url(#${stroke})` })),
  rule, marker, tip);

  show(selected);

  // Today's point, and the season peak as a quiet mark with its score.
  const place = index => ({ '--x': (coords[index][0] / W) * 100 + '%', '--y': (coords[index][1] / H) * 100 + '%' });
  const now = h('span', { class: 'chart-now', style: place(points.length - 1), 'aria-hidden': 'true' });
  const peakIndex = scores.indexOf(Math.max(...scores));
  const peak = peakLabel && points.length >= 3 ? [
    h('span', { class: 'chart-peak-dot', style: place(peakIndex), 'aria-hidden': 'true' }),
    h('span', {
      class: ['chart-peak', { 'is-right': coords[peakIndex][0] / W > 0.8, 'is-left': coords[peakIndex][0] / W < 0.15 }], style: place(peakIndex), 'aria-hidden': 'true',
    }, peakLabel + ' ' + number(points[peakIndex].score)),
  ] : [];
  plot.append(now, ...peak);

  // Wins and losses as a ribbon of ticks under the plot: the line stays clean.
  const ribbon = dots && points.length <= 120 ? h('div', { class: 'chart-ribbon', 'aria-hidden': 'true' },
    ticks = points.map((point, index) => h('span', {
      class: ['ribbon-tick', { 'is-active': index === selected }], 'data-tone': point.delta > 0 ? 'win' : point.delta < 0 ? 'loss' : 'neutral',
      style: { '--x': (coords[index][0] / W) * 100 + '%', '--i': String(index) },
    }))) : null;

  return h('div', { class: ['chart', { 'has-ribbon': !!ribbon }], key: 'rating:' + sig, 'data-sig': 'rating:' + sig },
    h('div', { class: 'chart-axis chart-axis-y' },
      h('span', { class: 'num' }, number(Math.round(hi - pad))),
      h('span', { class: 'num' }, number(Math.round(lo + pad)))),
    plot,
    ribbon,
    h('div', { class: 'chart-axis chart-axis-x' },
      h('span', null, points[0]?.date ? dateCompact(points[0].date) : ''),
      h('span', null, points.at(-1)?.date ? dateCompact(points.at(-1).date) : '')));
}

/** Damage lead over time: above the line you are ahead, below it the opponent. */
export function momentumChart(points, options = {}) {
  const sig = options.sig ? 'momentum:' + options.sig : '';
  return sig ? lazy('figure', { key: sig, sig }, () => buildMomentumChart(points, options)) : buildMomentumChart(points, options);
}

function buildMomentumChart(points, { label, marker = null, sig = '' } = {}) {
  const W = 1000, H = 220;
  const end = points.at(-1)?.t || 1;
  const peak = Math.max(1, ...points.map(p => Math.abs(p.diff)));
  const x = t => (t / end) * W;
  const y = v => H / 2 - (v / peak) * (H / 2 - 8);
  const line = points.map((p, i) => (i ? 'L' : 'M') + x(p.t).toFixed(1) + ',' + y(p.diff).toFixed(1)).join(' ');
  const area = line + ` L${x(points.at(-1).t).toFixed(1)},${H / 2} L${x(points[0].t).toFixed(1)},${H / 2} Z`;
  const id = 'momentum-' + (++gradientSeq);
  return h('figure', { class: 'momentum-chart', key: 'momentum:' + sig, 'data-sig': 'momentum:' + sig, role: 'img', 'aria-label': label },
    s('svg', { class: 'chart-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      s('defs', null,
        s('clipPath', { id: id + '-up' }, s('rect', { x: 0, y: 0, width: W, height: H / 2 })),
        s('clipPath', { id: id + '-down' }, s('rect', { x: 0, y: H / 2, width: W, height: H / 2 }))),
      s('path', { class: 'momentum-area is-ahead', d: area, 'clip-path': `url(#${id}-up)` }),
      s('path', { class: 'momentum-area is-behind', d: area, 'clip-path': `url(#${id}-down)` }),
      s('line', { class: 'momentum-zero', x1: 0, x2: W, y1: H / 2, y2: H / 2 }),
      s('path', { class: 'momentum-line', d: line }),
      marker !== null ? s('line', { class: 'momentum-marker', x1: x(marker), x2: x(marker), y1: 0, y2: H }) : null));
}

/** Tiny occupancy line for lobby rows. */
export function sparkline(values, { max, tone = 'accent' } = {}) {
  if (values.length < 2) return h('span', { class: 'sparkline is-empty', 'aria-hidden': 'true' });
  const W = 80, H = 24;
  const top = Math.max(max || 0, ...values, 1);
  const d = values.map((v, i) => (i ? 'L' : 'M') + ((i / (values.length - 1)) * W).toFixed(1) + ',' + (H - 2 - (v / top) * (H - 4)).toFixed(1)).join(' ');
  return s('svg', { class: 'sparkline sparkline-' + tone, viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    s('path', { d }));
}

/** Larger occupancy history with a keyboard-accessible readout. */
export function occupancyChart(samples, { max, label, format }) {
  const W = 600, H = 120;
  const top = Math.max(max || 0, ...samples.map(p => p.players), 1);
  const first = samples[0].at.getTime(), last = samples.at(-1).at.getTime();
  const coords = samples.map(p => [((p.at.getTime() - first) / Math.max(1, last - first)) * W, H - 6 - (p.players / top) * (H - 12)]);
  const d = coords.map(([cx, cy], i) => (i ? 'L' : 'M') + cx.toFixed(1) + ',' + cy.toFixed(1)).join(' ');
  const marker = h('span', { class: 'chart-marker' });
  const readout = h('p', { class: 'chart-readout num' });
  let selected = samples.length - 1;
  const show = index => {
    selected = Math.max(0, Math.min(samples.length - 1, index));
    marker.style.setProperty('--x', (coords[selected][0] / W) * 100 + '%');
    marker.style.setProperty('--y', (coords[selected][1] / H) * 100 + '%');
    readout.textContent = format(samples[selected]);
  };
  const plot = h('div', {
    class: 'chart-plot chart-plot-sm', tabindex: '0', role: 'img', 'aria-label': label,
    onPointermove(event) {
      const rect = this.getBoundingClientRect();
      const xPos = ((event.clientX - rect.left) / rect.width) * W;
      let best = 0;
      coords.forEach(([cx], i) => { if (Math.abs(cx - xPos) < Math.abs(coords[best][0] - xPos)) best = i; });
      show(best);
    },
    onKeydown(event) {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        show(selected + (event.key === 'ArrowRight' ? 1 : -1));
      }
    },
  },
  s('svg', { class: 'chart-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    s('line', { class: 'chart-grid', x1: 0, x2: W, y1: H - 6, y2: H - 6 }),
    s('path', { class: 'chart-line chart-line-step', d })),
  marker);
  show(selected);
  const sig = 'occupancy:' + top + ':' + samples.map(p => p.at.getTime() + '=' + p.players).join(',');
  return h('div', { class: 'occupancy', key: sig, 'data-sig': sig }, plot, readout);
}

/**
 * Several series over match time. `lines` are {label, values, tone} with tone
 * 'team-1', 'team-2' or 'accent'; `frames` are physics frames (25 per second).
 */
export function nearestReplayFrame(frames, frame) {
  return frames.reduce((best, sample, i) => Math.abs(sample - frame) < Math.abs(frames[best] - frame) ? i : best, 0);
}

export function seriesChart(lines, frames, { label = '', format = number, height = 160, sig, axisMax } = {}) {
  const W = 1000, H = 300;
  const usable = lines.filter(line => line.values?.some(Number.isFinite));
  const all = usable.flatMap(line => line.values.filter(Number.isFinite));
  if (!all.length || frames.length < 2) return h('div', { class: 'chart-empty chart-empty-sm' }, '—');
  const hi = Math.max(...all, axisMax ?? 1), lo = Math.min(0, ...all);
  const last = Math.max(1, frames.at(-1));
  const x = frame => (Math.max(0, frame) / last) * W;
  const y = v => H - ((v - lo) / (hi - lo || 1)) * H;
  const clock = frame => formatMetric('time', Math.max(0, frame) / 25);
  const read = value => Number.isFinite(value) ? format(value) : '—';
  const path = values => frames.map((frame, i) => Number.isFinite(values[i])
    ? (Number.isFinite(values[i - 1]) ? 'L' : 'M') + x(frame).toFixed(1) + ',' + y(values[i]).toFixed(1) : '').join(' ');
  const paths = usable.map(line => s('path', {
    class: 'series-line', 'data-tone': line.tone, 'vector-effect': 'non-scaling-stroke',
    d: path(line.values),
  }));
  const rule = h('span', { class: 'series-rule', 'aria-hidden': 'true' });
  const marks = usable.map(line => h('span', { class: 'series-point', 'data-tone': line.tone, 'aria-hidden': 'true' }));
  const tip = h('div', { class: 'series-tip', role: 'status' });
  let selected = -1;
  const show = (plot, index) => {
    const bounded = Math.max(0, Math.min(index, frames.length - 1));
    if (selected === bounded && plot.classList.contains('is-inspecting')) return;
    selected = bounded;
    const left = x(frames[selected]) / W * 100;
    plot.style.setProperty('--x', left + '%');
    tip.classList.toggle('tip-left', left > 48);
    for (const [i, mark] of marks.entries()) {
      const v = usable[i].values[selected];
      mark.hidden = !Number.isFinite(v);
      if (!mark.hidden) mark.style.setProperty('--y', y(v) / H * 100 + '%');
    }
    tip.replaceChildren(h('strong', { class: 'num' }, clock(frames[selected])), ...usable.map(line =>
      h('span', { class: 'series-key', 'data-tone': line.tone },
        h('i', { 'aria-hidden': 'true' }), h('span', { class: 'series-tip-label' }, line.label),
        h('strong', { class: 'num' }, read(line.values[selected])))));
    plot.classList.add('is-inspecting');
  };
  const inspectPointer = (plot, event) => {
    const bounds = plot.getBoundingClientRect();
    if (bounds.width) show(plot, nearestReplayFrame(frames, (event.clientX - bounds.left) / bounds.width * last));
  };
  return h('figure', { class: 'series-chart', key: sig, 'data-sig': sig, style: { '--h': height + 'px' } },
    h('div', {
      class: 'series-plot', tabindex: '0', role: 'group', 'aria-label': label,
      onPointermove(event) { if (event.pointerType !== 'touch') inspectPointer(this, event); },
      onPointerdown(event) { inspectPointer(this, event); },
      onPointerleave(event) { if (event.pointerType !== 'touch') this.classList.remove('is-inspecting'); },
      onFocus() { show(this, selected < 0 ? frames.length - 1 : selected); },
      onBlur() { this.classList.remove('is-inspecting'); },
      onKeydown(event) {
        if (event.key === 'Escape') { this.classList.remove('is-inspecting'); return; }
        const current = selected < 0 ? frames.length - 1 : selected;
        const steps = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: frames.length - 1 };
        if (!Object.hasOwn(steps, event.key)) return;
        event.preventDefault();
        show(this, steps[event.key]);
      },
    },
      s('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        s('line', { class: 'series-grid', x1: 0, x2: W, y1: H / 2, y2: H / 2 }), ...paths),
      h('span', { class: 'series-max num' }, format(hi)),
      h('span', { class: 'series-end num' }, clock(last)),
      rule, marks, tip),
    h('figcaption', { class: 'series-legend' }, usable.map(line => h('span', { class: 'series-key', 'data-tone': line.tone },
      h('i', { 'aria-hidden': 'true' }), line.label, h('strong', { class: 'num' }, read(line.values[frames.length - 1]))))));
}
