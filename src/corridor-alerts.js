// Possible corridor incidents for AV/LD/MD, inferred from trains the page
// already has. This is our own estimate, never an official Renfe notice.
// No network access here.

export const CORRIDOR_DELAY_MINUTES = 20;
export const CORRIDOR_ESTIMATED_DELAY_MINUTES = 25;
export const CORRIDOR_MIN_AFFECTED = 3;
export const CORRIDOR_MIN_SHARE = 0.6;
export const CORRIDOR_CANCEL_PAST_SECONDS = 3 * 3600;
export const CORRIDOR_CANCEL_FUTURE_SECONDS = 2 * 3600;

export function corridorStationCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const raw = String(value).trim();
  return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '') : '';
}

function heavyDelay(train) {
  if (!Number.isInteger(train.delay)) return false;
  const limit = train.estimated ? CORRIDOR_ESTIMATED_DELAY_MINUTES : CORRIDOR_DELAY_MINUTES;
  return train.delay >= limit;
}

function pairKey(a, b) {
  return a < b ? a + '|' + b : b + '|' + a;
}

/**
 * trains: [{ id, label, delay, estimated, codes:[station codes in order], names:[], feed }]
 * cancellations: [{ train, departure, codes:[], names:[] }]
 * Returns detected sections, strongest first. Memoize the inputs outside.
 */
export function detectCorridorIncidents(trains, cancellations, nowSec) {
  const runs = [];
  for (const train of trains || []) {
    if (train.feed === 1) continue;
    const codes = (train.codes || []).map(corridorStationCode).filter(Boolean);
    if (codes.length < 2) continue;
    runs.push({
      id: train.id || train.label,
      label: String(train.label || ''),
      codes,
      names: train.names || [],
      affected: heavyDelay(train),
      known: Number.isInteger(train.delay),
      estimated: Boolean(train.estimated),
      cancelled: false,
      later: false,
    });
  }
  const liveLabels = new Set(runs.map(run => run.label).filter(Boolean));
  for (const cancel of cancellations || []) {
    if (!Number.isFinite(cancel.departure)) continue;
    if (cancel.departure < nowSec - CORRIDOR_CANCEL_PAST_SECONDS) continue;
    if (cancel.departure > nowSec + CORRIDOR_CANCEL_FUTURE_SECONDS) continue;
    const codes = (cancel.codes || []).map(corridorStationCode).filter(Boolean);
    if (codes.length < 2) continue;
    const label = String(cancel.train || '');
    if (label && liveLabels.has(label)) continue;
    runs.push({
      id: 'cancel:' + label + ':' + cancel.departure,
      label,
      codes,
      names: cancel.names || [],
      affected: true,
      known: true,
      estimated: false,
      cancelled: true,
      later: cancel.departure > nowSec + 15 * 60,
    });
  }

  const sections = new Map();
  for (const run of runs) {
    const seen = new Set();
    for (let i = 0; i < run.codes.length; i++) {
      for (let j = i + 1; j < run.codes.length; j++) {
        const a = run.codes[i], b = run.codes[j];
        if (a === b) continue;
        const key = pairKey(a, b);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!sections.has(key)) sections.set(key, { a, b, runs: [] });
        sections.get(key).runs.push(run);
      }
    }
  }

  const found = [];
  for (const section of sections.values()) {
    const known = section.runs;
    const affected = known.filter(run => run.affected);
    if (affected.length < CORRIDOR_MIN_AFFECTED) continue;
    if (known.length < CORRIDOR_MIN_AFFECTED) continue;
    if (affected.length / known.length < CORRIDOR_MIN_SHARE) continue;
    found.push({
      a: section.a,
      b: section.b,
      affected: affected.length,
      total: known.length,
      share: affected.length / known.length,
      cancelled: affected.filter(run => run.cancelled).length,
      estimated: affected.some(run => run.estimated && !run.cancelled),
      allEstimated: affected.filter(run => !run.cancelled).every(run => run.estimated),
      later: affected.every(run => run.later),
      labels: affected.map(run => run.label),
      threshold: affected.some(run => run.estimated && !run.cancelled) ? CORRIDOR_ESTIMATED_DELAY_MINUTES : CORRIDOR_DELAY_MINUTES,
    });
  }
  found.sort((x, y) => y.affected - x.affected || y.share - x.share || y.total - x.total);
  return found;
}

/** Best detected section that lies on the selected route, or null. */
export function corridorIncidentForRoute(found, routeCodes) {
  const codes = new Set((routeCodes || []).map(corridorStationCode).filter(Boolean));
  if (codes.size < 2) return null;
  return (found || []).find(section => codes.has(section.a) && codes.has(section.b)) || null;
}

export function corridorStationName(code, trains, cancellations) {
  const want = corridorStationCode(code);
  for (const row of [...(trains || []), ...(cancellations || [])]) {
    const codes = row.codes || [];
    const index = codes.findIndex(item => corridorStationCode(item) === want);
    if (index >= 0 && row.names?.[index]) return row.names[index];
  }
  return want;
}
