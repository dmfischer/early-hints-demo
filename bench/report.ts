// The self-contained HTML report. The results are embedded in the page so it
// opens with a double-click; only Chart.js comes from a CDN.
import { writeFile } from 'node:fs/promises';
import type { LoadRecord } from './measure.js';
import { CSS_DELAY_MS, formatRows, type Check, type SummaryRow } from './stats.js';

export interface Meta {
  date: string;
  options: { runs: number; thinks: number[]; base: string; headed: boolean; seed: number };
  chromium: string;
  os: string;
  node: string;
}

export interface ReportData {
  meta: Meta;
  headline: string;
  rows: SummaryRow[];
  checks: Check[];
  records: LoadRecord[];
}

const CHART_JS = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js';

export async function writeReport(path: string, data: ReportData): Promise<void> {
  await writeFile(path, renderReport(data));
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function renderTable(rows: SummaryRow[]): string {
  const formatted = formatRows(rows);
  if (formatted.length === 0) return '';
  const head = Object.keys(formatted[0]).map((key) => `<th>${escapeHtml(key)}</th>`).join('');
  const body = formatted
    .map((row) => `<tr>${Object.values(row).map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
    .join('\n');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function renderChecks(checks: Check[]): string {
  // The word "pass"/"warn" carries the result, so it doesn't rely on colour alone.
  const items = checks
    .map(
      (check) =>
        `<li class="${check.ok ? 'pass' : 'warn'}"><span class="badge">${check.ok ? '✓ pass' : '! warn'}</span>` +
        `<span><strong>${escapeHtml(check.label)}</strong><br><span class="muted">${escapeHtml(check.detail)}</span></span></li>`,
    )
    .join('\n');
  return `<ul class="checks">${items}</ul>`;
}

function renderReport(data: ReportData): string {
  const { meta } = data;
  // Escaping "<" keeps a "</script>" inside the data from ending the script tag early.
  const json = JSON.stringify(data).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Early Hints Benchmark</title>
<style>
  :root {
    color-scheme: light dark;
    --surface: #ffffff;
    --text: #1f1f1f;
    --text-muted: #5f5f5f;
    --grid: #e4e4e4;
    --series-on: #257de0;
    --series-off: #f47230;
    --pass: #006c10;
    --warn: #a15c00;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --surface: #191919;
      --text: #efefef;
      --text-muted: #9c9c9c;
      --grid: #333333;
      --series-on: #338ced;
      --series-off: #e76624;
      --pass: #4cc35e;
      --warn: #f2a600;
    }
  }
  body { margin: 0; background: var(--surface); color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 920px; margin: 0 auto; padding: 24px 16px 48px; }
  h1 { font-size: 1.5rem; margin: 0 0 4px; }
  h2 { font-size: 1.1rem; margin: 32px 0 8px; }
  .headline { font-size: 1.15rem; margin: 12px 0; }
  .muted { color: var(--text-muted); }
  .chart { position: relative; height: 320px; }
  .table-wrap { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
  th, td { padding: 6px 10px; border-bottom: 1px solid var(--grid); text-align: right; white-space: nowrap; }
  th { font-weight: 600; }
  .checks { list-style: none; padding: 0; margin: 0; }
  .checks li { display: flex; gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--grid); }
  .badge { flex: none; width: 4.5em; font-weight: 600; }
  .pass .badge { color: var(--pass); }
  .warn .badge { color: var(--warn); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 16px; margin: 0; }
  dt { color: var(--text-muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
  <h1>Early Hints Benchmark</h1>
  <p class="muted">${escapeHtml(meta.date)} · ${meta.options.runs} loads per cell · Chromium ${escapeHtml(meta.chromium)} (${meta.options.headed ? 'headed' : 'headless'})</p>
  <p class="headline">${escapeHtml(data.headline)}</p>
  <p class="muted">Delays are simulated on localhost (CSS ${CSS_DELAY_MS} ms, image 500 ms). These numbers show the mechanism, not real-world gains.</p>

  <h2>LCP vs server think time</h2>
  <p class="muted">Median, with the 25th–75th percentile range shaded.</p>
  <div class="chart"><canvas id="lcp" aria-label="Median LCP against think time, hints off and on"></canvas></div>

  <h2>LCP gain vs server think time</h2>
  <p class="muted">Median LCP with hints off minus median with hints on. The gain should level off near the CSS fetch time.</p>
  <div class="chart"><canvas id="gain" aria-label="Median LCP gain against think time"></canvas></div>

  <h2>FCP vs server think time</h2>
  <p class="muted">Median, with the 25th–75th percentile range shaded.</p>
  <div class="chart"><canvas id="fcp" aria-label="Median FCP against think time, hints off and on"></canvas></div>

  <h2>Summary</h2>
  <p class="muted">Gain is the difference of the two medians. Expected gain is min(think, ${CSS_DELAY_MS} ms).</p>
  <div class="table-wrap">${renderTable(data.rows)}</div>

  <h2>Sanity checks</h2>
  ${renderChecks(data.checks)}

  <h2>Run details</h2>
  <dl>
    <dt>Base URL</dt><dd>${escapeHtml(meta.options.base)}</dd>
    <dt>Think times</dt><dd>${meta.options.thinks.join(', ')} ms</dd>
    <dt>Shuffle seed</dt><dd>${meta.options.seed} (rerun with --seed ${meta.options.seed} for the same order)</dd>
    <dt>OS</dt><dd>${escapeHtml(meta.os)}</dd>
    <dt>Node</dt><dd>${escapeHtml(meta.node)}</dd>
  </dl>
</main>

<script type="application/json" id="data">${json}</script>
<script src="${CHART_JS}"></script>
<script>
${CLIENT_SCRIPT}
</script>
</body>
</html>
`;
}

// Runs in the report page. Kept as plain JavaScript with no template literals,
// so it can sit inside the TypeScript template above without escaping.
const CLIENT_SCRIPT = `
(function () {
  var data = JSON.parse(document.getElementById('data').textContent);
  var rows = data.rows;
  var css = getComputedStyle(document.documentElement);
  function token(name) { return css.getPropertyValue(name).trim(); }
  var color = { on: token('--series-on'), off: token('--series-off'), muted: token('--text-muted'), grid: token('--grid') };

  if (typeof Chart === 'undefined') {
    document.querySelectorAll('.chart').forEach(function (el) {
      el.textContent = 'Charts need Chart.js from the internet. The table below has the same numbers.';
    });
    return;
  }
  Chart.defaults.color = color.muted;
  Chart.defaults.borderColor = color.grid;
  Chart.defaults.font.family = 'system-ui, sans-serif';

  // Points as {x: think, y}, skipping cells with no data. The x axis is numeric
  // because the think times aren't evenly spaced, and the curve's shape matters.
  function points(get) {
    return rows
      .map(function (row) { var y = get(row); return y == null ? null : { x: row.think, y: y }; })
      .filter(Boolean);
  }

  // Three datasets per mode: invisible p25 and p75 lines with the gap between
  // them filled, then the median line on top. "band" hides the first two from
  // the legend and tooltip.
  function withBand(metric, mode, label) {
    function stat(key) { return points(function (row) { var s = row[mode][metric]; return s && s[key]; }); }
    var c = color[mode];
    return [
      { label: label + ' p25', data: stat('p25'), band: true, borderWidth: 0, pointRadius: 0, pointHitRadius: 0, fill: false },
      { label: label + ' p75', data: stat('p75'), band: true, borderWidth: 0, pointRadius: 0, pointHitRadius: 0, fill: '-1', backgroundColor: c + '29' },
      { label: label, data: stat('median'), borderColor: c, backgroundColor: c, borderWidth: 2, pointRadius: 4, pointHoverRadius: 6 }
    ];
  }

  function options(yTitle) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { type: 'linear', title: { display: true, text: 'Server think time (ms)' }, grid: { display: false } },
        y: { beginAtZero: true, title: { display: true, text: yTitle } }
      },
      plugins: {
        legend: { labels: { filter: function (item, chart) { return !chart.datasets[item.datasetIndex].band; } } },
        tooltip: {
          filter: function (item) { return !item.dataset.band; },
          callbacks: {
            title: function (items) { return 'think ' + items[0].parsed.x + ' ms'; },
            label: function (item) { return item.dataset.label + ': ' + Math.round(item.parsed.y) + ' ms'; }
          }
        }
      }
    };
  }

  function lineChart(id, metric, yTitle) {
    new Chart(document.getElementById(id), {
      type: 'line',
      data: { datasets: withBand(metric, 'off', 'Hints off').concat(withBand(metric, 'on', 'Hints on')) },
      options: options(yTitle)
    });
  }

  lineChart('lcp', 'lcp', 'Median LCP (ms)');
  lineChart('fcp', 'fcp', 'Median FCP (ms)');

  // The reference line has a point at every think time so it lines up with the
  // gain series in the tooltip.
  var cssDelay = ${CSS_DELAY_MS};
  new Chart(document.getElementById('gain'), {
    type: 'line',
    data: {
      datasets: [
        { label: 'LCP gain', data: points(function (row) { return row.gainMs; }), borderColor: color.on, backgroundColor: color.on, borderWidth: 2, pointRadius: 4, pointHoverRadius: 6 },
        { label: 'CSS fetch time (' + cssDelay + ' ms)', data: rows.map(function (row) { return { x: row.think, y: cssDelay }; }), borderColor: color.muted, backgroundColor: color.muted, borderWidth: 1.5, borderDash: [6, 4], pointRadius: 0 }
      ]
    },
    options: options('Median LCP gain (ms)')
  });
})();
`;
