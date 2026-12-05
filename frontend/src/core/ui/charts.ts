// Small inline-SVG charts for dashboards (employer, admin). Colours come from CSS (`.ui-chart-*` in platform.css), never from here.
// Every chart carries role="img" plus a text label so screen readers get the numbers.
import { esc } from './actions';

const fmt = (n: number) => n.toLocaleString('vi-VN');

/** Area chart over equally spaced points; stretches to its box (set the height in CSS). `labels[i]` names `values[i]` in the tooltip and aria-label. */
export function areaChart(values: number[], labels: string[], title: string): string {
  const W = 320, H = 96, pad = 4, max = Math.max(1, ...values);
  const x = (i: number) => values.length < 2 ? W / 2 : (i / (values.length - 1)) * W;
  const y = (v: number) => H - pad - (v / max) * (H - pad * 2);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const area = values.length ? `${line}L${x(values.length - 1).toFixed(1)},${H}L${x(0).toFixed(1)},${H}Z` : '';
  const total = values.reduce((a, b) => a + b, 0);
  const dots = values.map((v, i) => `<circle class="ui-chart-dot" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="6"><title>${esc(labels[i] ?? '')}: ${fmt(v)}</title></circle>`).join('');
  return `<svg class="ui-chart" viewBox="0 0 ${W} ${H + 1}" preserveAspectRatio="none" role="img" aria-label="${esc(title)}: tổng ${fmt(total)}, cao nhất ${fmt(Math.max(0, ...values))}">`
    + `<path class="ui-chart-area" d="${area}"/><path class="ui-chart-line" d="${line}"/>${dots}`
    + `<line class="ui-chart-axis" x1="0" x2="${W}" y1="${H + 0.5}" y2="${H + 0.5}"/></svg>`;
}

export type DonutSegment = { label: string; value: number; tone: 'success' | 'warning' | 'neutral' | 'faint' | 'primary' };

/** Donut with the total in the middle; the legend below is the readable data (colour is never the only cue). */
export function donut(segments: DonutSegment[], centre: string, title: string): string {
  const total = segments.reduce((a, s) => a + s.value, 0);
  const R = 42, C = 2 * Math.PI * R;
  let offset = 0;
  const arcs = total ? segments.filter(s => s.value > 0).map(s => {
    const len = (s.value / total) * C;
    const arc = `<circle class="ui-chart-arc ui-chart-arc--${s.tone}" cx="50" cy="50" r="${R}" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"><title>${esc(s.label)}: ${fmt(s.value)}</title></circle>`;
    offset += len;
    return arc;
  }).join('') : '';
  const legend = segments.map(s => `<li><span class="ui-chart-key ui-chart-key--${s.tone}" aria-hidden="true"></span><span>${esc(s.label)}</span><strong>${fmt(s.value)}</strong></li>`).join('');
  return `<div class="ui-chart-donut"><svg viewBox="0 0 100 100" role="img" aria-label="${esc(title)}: ${esc(segments.map(s => `${s.label} ${s.value}`).join(', '))}">`
    + `<circle class="ui-chart-track" cx="50" cy="50" r="${R}"/>${arcs}`
    + `<text class="ui-chart-centre" x="50" y="50" text-anchor="middle" dominant-baseline="central">${esc(centre)}</text></svg>`
    + `<ul class="ui-chart-legend">${legend}</ul></div>`;
}
