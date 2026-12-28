// Group GTFS patterns into followable lines. Cercanías codes such as C1
// repeat in different cities, so a line is a connected set of stations,
// not the bare route name. AV / LD / MD products are corridors between
// the published trip endpoints. Times stay tied to the source that
// published them: a schedule is not an observation, and an estimate is
// only shown when the station board marks it as estimated or real.
import { formatTimetableTime, isTimetableBoardFresh, timetableSearchText } from './timetable.js?v=16';
import { t } from './i18n.js';

const BOARD_FUTURE_MS = 30 * 1000;
const BOARD_PAST_MS = 20 * 60 * 1000;
const BOARD_AHEAD_MS = 3 * 60 * 60 * 1000;

export function timetableStationCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const raw = String(value).trim();
  return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '') : '';
}

function routeKey(value) {
  return String(value || '').trim().toLocaleUpperCase('es-ES');
}

function stationCodes(pattern) {
  return (pattern?.visits || []).map(visit => timetableStationCode(visit.station?.code)).filter(Boolean);
}

function mostCommon(values) {
  const counts = new Map();
  for (const value of values) if (value) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))[0]?.[0] || '';
}

function spinePattern(patterns) {
  return [...patterns].sort((a, b) => b.visits.length - a.visits.length || a.code.localeCompare(b.code, 'es', { numeric: true }))[0] || null;
}

function orderedStations(patterns, spine) {
  const seen = new Set(), stations = [];
  const push = station => {
    const code = timetableStationCode(station?.code);
    if (!code || seen.has(code)) return;
    seen.add(code);
    stations.push(station);
  };
  for (const visit of spine?.visits || []) push(visit.station);
  for (const pattern of patterns) for (const visit of pattern.visits) push(visit.station);
  return stations;
}

function commuterAnchor(patterns, spine) {
  const terminals = patterns.flatMap(pattern => [pattern.visits[0]?.station?.name, pattern.visits.at(-1)?.station?.name]);
  return mostCommon(terminals) || spine?.visits[0]?.station?.name || '';
}

function finishLine(partial) {
  const spine = spinePattern(partial.patterns);
  const stations = orderedStations(partial.patterns, spine);
  const codes = new Set(stations.map(station => timetableStationCode(station.code)).filter(Boolean));
  const patternIds = new Set(partial.patterns.map(pattern => pattern.id));
  return { ...partial, spine, stations, codes, patternIds };
}

function commuterLines(patterns) {
  const byRoute = new Map();
  for (const pattern of patterns) {
    const route = pattern.route || 'Cercanías';
    if (!byRoute.has(route)) byRoute.set(route, []);
    byRoute.get(route).push(pattern);
  }
  const lines = [];
  for (const [route, group] of byRoute) {
    const parent = group.map((_, index) => index);
    const find = index => parent[index] === index ? index : (parent[index] = find(parent[index]));
    const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
    const owner = new Map();
    group.forEach((pattern, index) => {
      for (const code of stationCodes(pattern)) {
        if (owner.has(code)) join(index, owner.get(code));
        else owner.set(code, index);
      }
    });
    const components = new Map();
    group.forEach((pattern, index) => {
      const root = find(index);
      if (!components.has(root)) components.set(root, []);
      components.get(root).push(pattern);
    });
    const built = [...components.values()].map(members => {
      const spine = spinePattern(members);
      const anchor = commuterAnchor(members, spine);
      const signature = [...new Set(members.flatMap(stationCodes))].sort().join(',');
      return finishLine({
        id: `cer:${routeKey(route)}:${signature}`,
        feed: 1,
        kind: 'commuter',
        route,
        anchor,
        label: anchor ? `${route} · ${anchor}` : route,
        patterns: members,
      });
    });
    const labels = new Map();
    for (const line of built) labels.set(line.label, (labels.get(line.label) || 0) + 1);
    for (const line of built) {
      if ((labels.get(line.label) || 0) > 1) {
        const other = line.stations.find(station => station.name && station.name !== line.anchor)?.name;
        if (other) line.label = `${line.label} · ${other}`;
      }
      line.search = timetableSearchText([line.label, line.route, ...line.stations.map(station => station.name)].join(' '));
      lines.push(line);
    }
  }
  return lines;
}

function corridorEnds(pattern) {
  const first = pattern.visits[0]?.station, last = pattern.visits.at(-1)?.station;
  const a = timetableStationCode(first?.code), b = timetableStationCode(last?.code);
  if (!a || !b) return null;
  if (a === b) {
    const middle = pattern.visits[Math.floor(pattern.visits.length / 2)]?.station;
    return { key: `${a}|${a}|${timetableStationCode(middle?.code) || a}`, a, b, first, last, middle, circular: true };
  }
  return a < b
    ? { key: `${a}|${b}`, a, b, first, last, circular: false }
    : { key: `${b}|${a}`, a: b, b: a, first: last, last: first, circular: false };
}

function longDistanceLines(patterns) {
  const groups = new Map();
  for (const pattern of patterns) {
    const ends = corridorEnds(pattern);
    if (!ends) continue;
    const route = pattern.route || 'Renfe';
    const id = `av:${routeKey(route)}:${ends.key}`;
    if (!groups.has(id)) groups.set(id, { route, ends, patterns: [] });
    groups.get(id).patterns.push(pattern);
  }
  return [...groups.entries()].map(([id, group]) => {
    const { ends, route } = group;
    const left = ends.circular ? (ends.first?.name || ends.a) : (ends.first?.name || ends.a);
    const right = ends.circular ? (ends.middle?.name || 'recorrido circular') : (ends.last?.name || ends.b);
    const label = ends.circular ? `${route} · ${left} · circular` : `${route} · ${left} ↔ ${right}`;
    const line = finishLine({
      id, feed: 0, kind: 'long_distance', route, anchor: left, label,
      corridor: ends.circular ? [ends.a] : [ends.a, ends.b],
      patterns: group.patterns,
    });
    line.search = timetableSearchText([label, route, ...line.stations.map(station => station.name)].join(' '));
    return line;
  });
}

/** Replacement bus workings published inside the Cercanías GTFS. */
export function isReplacementBusLine(line) {
  const route = String(line?.route || '').trim().toLocaleUpperCase('es-ES');
  const label = String(line?.label || '').trim().toLocaleUpperCase('es-ES');
  return route === 'BUS' || route.startsWith('BUS ') || label.startsWith('BUS ');
}

function defaultLineScore(line, kind) {
  let score = Math.min(line?.stations?.length || 0, 40) + Math.min(line?.patterns?.length || 0, 40);
  const route = String(line?.route || '');
  if (kind === 'commuter' && /^C\d/i.test(route)) score += 100;
  if (kind === 'long_distance' && /^(AVE|AVLO|AVANT)/i.test(route)) score += 100;
  return score;
}

/** Prefer a rail line with detected trains; never default to a BUS working. */
export function pickDefaultTimetableLine(lines, { kind = 'commuter', vehicles = [], matches = new Map() } = {}) {
  const ofKind = (lines || []).filter(line => line?.kind === kind);
  const rail = ofKind.filter(line => !isReplacementBusLine(line));
  const pool = rail.length ? rail : ofKind;
  if (!pool.length) return null;
  const matchMap = matches instanceof Map ? matches : new Map();
  const detected = pool.filter(line => (vehicles || []).some(vehicle => vehicleOnTimetableLine(vehicle, line, matchMap.get(vehicle.id))));
  const ranked = (detected.length ? detected : pool).slice().sort((a, b) =>
    defaultLineScore(b, kind) - defaultLineScore(a, kind) || a.label.localeCompare(b.label, 'es', { numeric: true }));
  return ranked[0] || null;
}

/** Lines present in the timetable snapshot. Empty when the index is missing. */
export function buildTimetableLines(index) {
  const patterns = Array.isArray(index?.patterns) ? index.patterns : [];
  return [...commuterLines(patterns.filter(pattern => pattern.feed === 1)), ...longDistanceLines(patterns.filter(pattern => pattern.feed === 0))]
    .sort((a, b) => Number(isReplacementBusLine(a)) - Number(isReplacementBusLine(b)) || a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label, 'es', { numeric: true }));
}

/** Split a line query into words. "C-1" becomes "c1"; other hyphens separate words. */
export function lineSearchTokens(value) {
  return timetableSearchText(value)
    .replace(/(^|[^a-z0-9])([a-z]{1,3})[-‐‑–—]+(?=\d)/g, '$1$2')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The two ends of the published route drawn for a line. */
export function timetableLineEndpoints(line) {
  const visits = line?.spine?.visits || [];
  let from = visits[0]?.station, to = visits.at(-1)?.station;
  if (line?.kind === 'long_distance' && line.corridor?.length === 2) {
    const ends = line.corridor.map(code => line.stations.find(station => timetableStationCode(station.code) === code));
    if (ends[0] && ends[1]) [from, to] = ends;
  }
  const circular = Boolean(from && to && timetableStationCode(from.code) === timetableStationCode(to.code));
  if (circular) to = visits[Math.floor(visits.length / 2)]?.station || to;
  return { from: from?.name || '', to: to?.name || '', circular };
}

const lineSearchIndex = new WeakMap();
function lineSearchEntry(line) {
  let entry = lineSearchIndex.get(line);
  if (entry) return entry;
  const ends = timetableLineEndpoints(line);
  entry = {
    route: [...new Set(lineSearchTokens(line.route))],
    ends: [...new Set(lineSearchTokens(`${ends.from} ${ends.to}`))],
    stations: [...new Set((line.stations || []).flatMap(station => lineSearchTokens(station.name)))],
  };
  lineSearchIndex.set(line, entry);
  return entry;
}

function lineCodeMatches(token, word) {
  if (word === token) return true;
  return /^[a-z]+\d+$/.test(token) && word.length === token.length + 1 && word.startsWith(token) && /[a-z]$/.test(word);
}

function lineWordMatches(token, word) {
  return /\d/.test(token) ? word === token : word.startsWith(token);
}

/** Search every line type. Each word of the query must match the line code,
 * product or one of its stations; exact codes and endpoints rank first. */
export function searchTimetableLines(lines, query) {
  const pool = Array.isArray(lines) ? lines : [];
  const tokens = [...new Set(lineSearchTokens(query))];
  if (!tokens.length) return pool.slice();
  const routeWords = new Set(pool.flatMap(line => lineSearchEntry(line).route));
  const found = [];
  for (const line of pool) {
    const entry = lineSearchEntry(line);
    let score = 0, matched = true;
    for (const token of tokens) {
      const coded = /\d/.test(token);
      if (entry.route.some(word => coded ? lineCodeMatches(token, word) : word === token)) {
        score += entry.route.includes(token) ? 40 : 30;
        continue;
      }
      if (!coded && routeWords.has(token)) { matched = false; break; }
      if (!coded && entry.route.some(word => word.startsWith(token))) { score += 20; continue; }
      const end = entry.ends.find(word => lineWordMatches(token, word));
      if (end) { score += entry.ends.includes(token) ? 12 : 8; continue; }
      if (entry.stations.some(word => lineWordMatches(token, word))) { score += entry.stations.includes(token) ? 4 : 2; continue; }
      matched = false; break;
    }
    if (matched) found.push({ line, score });
  }
  return found.sort((a, b) =>
    Number(isReplacementBusLine(a.line)) - Number(isReplacementBusLine(b.line)) ||
    b.score - a.score ||
    (b.line.patterns?.length || 0) - (a.line.patterns?.length || 0) ||
    a.line.label.localeCompare(b.line.label, 'es', { numeric: true })).map(item => item.line);
}

/** The station of a line that best matches the place words of a query. */
export function stationForLineQuery(line, query) {
  if (!line) return null;
  const route = lineSearchEntry(line).route;
  const tokens = [...new Set(lineSearchTokens(query))].filter(token => !route.some(word => lineCodeMatches(token, word) || lineWordMatches(token, word)));
  if (!tokens.length) return null;
  let best = null, bestScore = 0;
  for (const station of line.stations || []) {
    const words = lineSearchTokens(station.name);
    const score = tokens.reduce((sum, token) => sum + (words.includes(token) ? 2 : words.some(word => lineWordMatches(token, word)) ? 1 : 0), 0);
    if (score > bestScore) { best = station; bestScore = score; }
  }
  return best;
}

export function lineById(lines, id) {
  return (lines || []).find(line => line.id === id) || null;
}

function codesMatchCorridor(line, origin, destination) {
  const from = timetableStationCode(origin), to = timetableStationCode(destination);
  if (!from || !to || !Array.isArray(line?.corridor) || line.corridor.length < 1) return false;
  if (line.corridor.length === 1) return from === line.corridor[0] && to === line.corridor[0];
  return (from === line.corridor[0] && to === line.corridor[1]) || (from === line.corridor[1] && to === line.corridor[0]);
}

/** A live train belongs to the line only with a matched pattern, or with
 * the published line or product plus endpoints that sit on that line. */
export function vehicleOnTimetableLine(vehicle, line, journey = null) {
  if (!vehicle || !line) return false;
  if (journey?.pattern && line.patternIds.has(journey.pattern.id)) return true;
  const feed = vehicle.type === 'commuter' || vehicle.source === 'cercanias' ? 1 : vehicle.type === 'long_distance' || vehicle.source === 'larga_distancia' ? 0 : -1;
  if (feed !== line.feed) return false;
  if (line.feed === 1) {
    if (routeKey(vehicle.line) !== routeKey(line.route)) return false;
    const origin = timetableStationCode(vehicle.origin_code), destination = timetableStationCode(vehicle.destination_code);
    if (origin || destination) return (!origin || line.codes.has(origin)) && (!destination || line.codes.has(destination)) && Boolean(origin || destination);
    return false;
  }
  if (!codesMatchCorridor(line, vehicle.origin_code, vehicle.destination_code)) return false;
  const product = routeKey(vehicle.service_name);
  return !product || product === routeKey(line.route);
}

function boardProduct(row) {
  return routeKey(row?.commercialProduct || row?.product || '');
}

export function boardRowOnTimetableLine(row, line) {
  if (!row || !line) return false;
  if (line.feed === 1) {
    if (row.trafficType && row.trafficType !== 'CERCANIAS') return false;
    if (routeKey(row.line) !== routeKey(line.route)) return false;
    const origin = timetableStationCode(row.originCode), destination = timetableStationCode(row.destinationCode);
    if (!origin && !destination) return false;
    return (!origin || line.codes.has(origin)) && (!destination || line.codes.has(destination));
  }
  if (row.trafficType && row.trafficType !== 'AVLDMD') return false;
  if (!codesMatchCorridor(line, row.originCode, row.destinationCode)) return false;
  const product = boardProduct(row);
  return !product || product === routeKey(line.route) || routeKey(row.product) === routeKey(line.route);
}

function cancelled(row) {
  return /CANCEL|SUPRIM|ANUL/i.test(`${row?.circulationState || ''} ${row?.announceState || ''}`);
}

/** Upcoming board rows for one station of the selected line.
 * ESTIMATED and REAL use planned time plus the published delay.
 * SCHEDULED stays a published schedule and is not relabeled as an estimate. */
export function lineBoardPasses(board, line, stationCode, now = Date.now()) {
  const code = timetableStationCode(stationCode);
  if (!line || !code || !Number.isFinite(now)) return { status: 'error', rows: [] };
  if (!isTimetableBoardFresh(board, now)) return { status: board ? 'stale' : 'error', rows: [] };
  const rows = [];
  for (const kind of ['arrivals', 'departures']) {
    for (const row of Array.isArray(board[kind]) ? board[kind].slice(0, 500) : []) {
      if (!boardRowOnTimetableLine(row, line) || cancelled(row)) continue;
      if (timetableStationCode(row.stationCode) !== code) continue;
      if (!Number.isFinite(row.plannedTime) || !Number.isInteger(row.delayMinutes) || Math.abs(row.delayMinutes) > 720) continue;
      if (row.timestamp != null && !Number.isFinite(row.timestamp)) continue;
      if (Number.isFinite(row.timestamp) && (now - row.timestamp > 120000 || now - row.timestamp < -BOARD_FUTURE_MS)) continue;
      let basis = '', time = row.plannedTime;
      if (row.timeType === 'ESTIMATED') { basis = 'estimada'; time = row.plannedTime + row.delayMinutes * 60000; }
      else if (row.timeType === 'REAL') {
        basis = 'real';
        time = row.plannedTime + row.delayMinutes * 60000;
        if (time > now + BOARD_FUTURE_MS) continue;
      } else if (row.timeType === 'SCHEDULED') basis = 'programada';
      else continue;
      if (time < now - BOARD_PAST_MS || time > now + BOARD_AHEAD_MS) continue;
      rows.push({
        kind, basis, time, plannedTime: row.plannedTime, delayMinutes: row.delayMinutes,
        trainCode: String(row.trainCode || ''),
        destination: row.destinationName || row.destinationCode || '',
        origin: row.originName || row.originCode || '',
        label: `${row.trainCode || t('line.trainFallback')} · ${kind === 'arrivals' ? t('line.arrival') : t('line.departure')}`,
        when: formatTimetableTime(time),
        planned: formatTimetableTime(row.plannedTime),
      });
    }
  }
  rows.sort((a, b) => a.time - b.time || a.trainCode.localeCompare(b.trainCode, 'es', { numeric: true }));
  return { status: 'ok', rows: rows.slice(0, 16) };
}

function circulationCode(value) {
  const raw = String(value || '').trim();
  return raw ? raw.replace(/^0+(?=\d)/, '') : '';
}

/** One row per train on the line board. A detected vehicle keeps that
 * status when it matches a scheduled journey; the schedule is not listed again. */
export function mergeLineCirculations(live, scheduled, matches = new Map()) {
  const vehicles = Array.isArray(live) ? live.filter(Boolean) : [];
  const journeys = Array.isArray(scheduled) ? scheduled.filter(journey => journey?.key) : [];
  const matchMap = matches instanceof Map ? matches : new Map();
  const usedLive = new Set(), usedJourneys = new Set(), rows = [];

  for (const vehicle of vehicles) {
    const matched = matchMap.get(vehicle.id);
    const journey = matched?.key ? journeys.find(item => item.key === matched.key) : null;
    if (!journey || usedJourneys.has(journey.key)) continue;
    usedLive.add(vehicle.id);
    usedJourneys.add(journey.key);
    rows.push({ status: 'detected', vehicle, journey });
  }

  const remainingLive = vehicles.filter(vehicle => !usedLive.has(vehicle.id));
  const remainingJourneys = journeys.filter(journey => !usedJourneys.has(journey.key));
  for (const vehicle of remainingLive) {
    const code = circulationCode(vehicle.label);
    const liveSame = code ? remainingLive.filter(item => circulationCode(item.label) === code) : [];
    const journeySame = code ? remainingJourneys.filter(item => circulationCode(item.pattern?.code) === code && !usedJourneys.has(item.key)) : [];
    if (code && liveSame.length === 1 && journeySame.length === 1) {
      usedLive.add(vehicle.id);
      usedJourneys.add(journeySame[0].key);
      rows.push({ status: 'detected', vehicle, journey: journeySame[0] });
    }
  }

  for (const vehicle of vehicles) {
    if (!usedLive.has(vehicle.id)) rows.push({ status: 'detected', vehicle, journey: matchMap.get(vehicle.id) || null });
  }
  for (const journey of journeys) {
    if (!usedJourneys.has(journey.key)) rows.push({ status: 'scheduled', vehicle: null, journey });
  }
  return rows;
}
