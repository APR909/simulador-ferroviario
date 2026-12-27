// ADIF LTV snapshot using the same fixed ArcGIS sources as limitaciones.py.
export const LTV_BASE = 'https://services7.arcgis.com/XTupIrLX53AjaJqO/arcgis/rest/services/LTV_2/FeatureServer';
export const TRACK_BASE = 'https://services7.arcgis.com/XTupIrLX53AjaJqO/arcgis/rest/services/Tramos_en_servicio_Adif_p%C3%BAblico/FeatureServer';
export const SOURCES = {
  mapped: {
    url: `${LTV_BASE}/0`, id_field: 'OBJECTID', where: '1=1', geometry: true,
    fields: ['OBJECTID', 'LTVID', 'CODLINEA', 'DESCLINEA', 'PKINI', 'PKFIN', 'RESTRICCIONVELOCIDAD', 'VIAS', 'DESCPSINI', 'DESCPSFIN'],
  },
  unlocated: {
    url: `${LTV_BASE}/1`, id_field: 'OBJECTID', where: '1=1', geometry: false,
    fields: ['OBJECTID', 'LTVID', 'CODLINEA', 'DESCLINEA', 'PKINI', 'PKFIN', 'RESTRICCIONVELOCIDAD', 'VIAS', 'DESCPSINI', 'DESCPSFIN', 'OBSERVACIONES'],
  },
  load: {
    url: `${LTV_BASE}/2`, id_field: 'OBJECTID', where: '1=1', geometry: false,
    fields: ['OBJECTID', 'FICHERO_LTV_VIGOR', 'FECHA_LTV_VIGOR', 'HORA_LTV_VIGOR', 'FECHA_LTV_CARGA', 'HORA_LTV_CARGA'],
  },
  tracks: {
    url: `${TRACK_BASE}/0`, id_field: 'FID', where: "COD_TIPO_R='A'", geometry: false,
    fields: ['FID', 'COD_LINEA', 'COD_TIPO_R', 'PKI', 'PKD'],
  },
};
export const SOURCE_PAGE = 'https://www.arcgis.com/home/item.html?id=5e62ef71f0614bb3b007df238607e8bf';
export const TRACK_PAGE = 'https://www.arcgis.com/home/item.html?id=4ec7c0fb3cab42b0b488d65e65eeb7aa';
export const VIEWER_PAGE = 'https://ltv-adif.hub.arcgis.com/';
export const ATTRIBUTION = '© Administrador de infraestructuras ferroviarias';
export const CACHE_SECONDS = 300;
export const STALE_SECONDS = 6 * 3600;
export const FUTURE_TOLERANCE = 60;
export const MAX_RECORDS = 20_000;
export const BATCH_SIZE = 150;

function finite(value) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function clean(value, limit = 200) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  if (typeof value === 'boolean') return '';
  return String(value).trim().slice(0, limit);
}

function integer(value) {
  const number = finite(value);
  if (number === null || !Number.isInteger(number) || number < 0 || number >= 2 ** 53) return null;
  return number;
}

function dataTimestamp(value) {
  const number = finite(value);
  if (number === null || number < 946684800000 || number >= 253402300800000) return null;
  return number / 1000;
}

export function arcgisUrl(base, suffix = '', params = {}) {
  return `${base}${suffix}?${new URLSearchParams(params)}`;
}

export function metadataFrom(result, source) {
  if (!result || typeof result !== 'object' || 'error' in result) throw new Error('Metadatos ArcGIS no disponibles');
  const fields = result.fields;
  if (!Array.isArray(fields)) throw new Error('ArcGIS no ofrece el esquema esperado');
  const names = new Set(fields.filter(item => item && typeof item === 'object').map(item => item.name));
  if (!source.fields.every(field => names.has(field))) throw new Error('El esquema ArcGIS ha cambiado');
  if (source.geometry && result.geometryType !== 'esriGeometryPoint') throw new Error('La capa LTV ya no contiene puntos');
  const edits = result.editingInfo && typeof result.editingInfo === 'object' ? result.editingInfo : {};
  return {
    data_edited_at: dataTimestamp(edits.dataLastEditDate),
    schema_edited_at: dataTimestamp(edits.schemaLastEditDate),
  };
}

export async function queryAll(fetcher, source) {
  const idData = await fetcher(arcgisUrl(source.url, '/query', { f: 'json', where: source.where, returnIdsOnly: 'true' }));
  if (!idData || typeof idData !== 'object' || 'error' in idData) throw new Error('No se pudo consultar los IDs ArcGIS');
  const rawIds = idData.objectIds;
  if (idData.objectIdFieldName !== source.id_field || !Array.isArray(rawIds)) throw new Error('Lista de IDs ArcGIS no válida');
  const ids = rawIds.map(integer);
  if (ids.some(value => value === null) || ids.length !== new Set(ids).size || ids.length > MAX_RECORDS) {
    throw new Error('IDs ArcGIS ambiguos o demasiados registros');
  }
  const results = [];
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const batch = ids.slice(offset, offset + BATCH_SIZE);
    const args = {
      f: 'json', where: source.where, objectIds: batch.join(','),
      outFields: source.fields.join(','), returnGeometry: source.geometry ? 'true' : 'false',
    };
    if (source.geometry) args.outSR = '4326';
    const result = await fetcher(arcgisUrl(source.url, '/query', args));
    if (!result || typeof result !== 'object' || 'error' in result || result.exceededTransferLimit) {
      throw new Error('Respuesta ArcGIS truncada o inválida');
    }
    const features = result.features;
    if (!Array.isArray(features)) throw new Error('ArcGIS no devolvió una lista de registros');
    if (source.geometry && features.length) {
      const ref = result.spatialReference;
      if (!ref || typeof ref !== 'object' || ![ref.wkid, ref.latestWkid].includes(4326)) {
        throw new Error('Las coordenadas LTV no están en WGS84');
      }
    }
    const seen = [];
    for (const feature of features) {
      const attrs = feature && typeof feature === 'object' ? feature.attributes : null;
      if (!attrs || typeof attrs !== 'object' || !source.fields.every(field => field in attrs)) {
        throw new Error('Registro ArcGIS sin atributos esperados');
      }
      seen.push(integer(attrs[source.id_field]));
    }
    if (seen.includes(null) || seen.length !== new Set(seen).size || seen.length !== batch.length || batch.some(id => !seen.includes(id))) {
      throw new Error('Registro ArcGIS omitido, duplicado o cambiado durante la consulta');
    }
    results.push(...features);
  }
  return results;
}

export function catalogRanges(features) {
  const ranges = {};
  for (const feature of features) {
    const attrs = feature.attributes;
    if (attrs.COD_TIPO_R !== 'A') throw new Error('El catálogo devolvió un tramo no clasificado A');
    const match = clean(attrs.COD_LINEA).match(/^(\d{3})\s*-/);
    const start = finite(attrs.PKI), end = finite(attrs.PKD);
    if (match && start !== null && end !== null) {
      (ranges[match[1]] ||= []).push([Math.min(start, end), Math.max(start, end)]);
    }
  }
  if (!Object.keys(ranges).length) throw new Error('Catálogo AV sin tramos clasificables');
  return ranges;
}

export function onHighSpeedLine(attrs, ranges) {
  const code = clean(attrs.CODLINEA);
  if (!(code in ranges)) return 'other';
  const start = finite(attrs.PKINI), end = finite(attrs.PKFIN);
  if (start === null || end === null) return 'unknown';
  const lo = Math.min(start, end), hi = Math.max(start, end);
  for (const [a, b] of ranges[code]) {
    if (lo === hi && a - 1e-4 <= lo && lo <= b + 1e-4) return 'av';
    if (Math.min(hi, b) - Math.max(lo, a) > 1e-4) return 'av';
  }
  return 'other';
}

export function localSourceTime(dateValue, timeValue) {
  const milliseconds = finite(dateValue);
  const clock = clean(timeValue, 80);
  if (milliseconds === null || !/^\d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d:\d\d$/.test(clock)) return null;
  const day = new Date(milliseconds).toISOString().slice(0, 10);
  const instant = Date.parse(`${day}T${clock}`);
  return Number.isFinite(instant) ? instant / 1000 : null;
}

export function loadMetadata(features, now) {
  const candidates = [];
  for (const feature of features) {
    const attrs = feature.attributes;
    const effective = localSourceTime(attrs.FECHA_LTV_VIGOR, attrs.HORA_LTV_VIGOR);
    const loaded = localSourceTime(attrs.FECHA_LTV_CARGA, attrs.HORA_LTV_CARGA);
    if (effective !== null && effective <= now + FUTURE_TOLERANCE) {
      candidates.push({
        file_effective_at: effective, file_loaded_at: loaded,
        file_name: clean(attrs.FICHERO_LTV_VIGOR, 80),
      });
    }
  }
  return candidates.length ? candidates.reduce((best, item) => item.file_effective_at > best.file_effective_at ? item : best) : {
    file_effective_at: null, file_loaded_at: null, file_name: '',
  };
}

function validPoint(geometry) {
  if (!geometry || typeof geometry !== 'object') return null;
  const lon = finite(geometry.x), lat = finite(geometry.y);
  if (lat === null || lon === null) return null;
  const inside = (lat >= 35 && lat <= 44.4 && lon >= -9.8 && lon <= 4.6) || (lat >= 27.4 && lat <= 29.8 && lon >= -18.5 && lon <= -13);
  return inside ? { latitude: lat, longitude: lon } : null;
}

function normalizeRecord(feature, table) {
  const attrs = feature.attributes;
  let speed = finite(attrs.RESTRICCIONVELOCIDAD);
  if (speed === null || speed < 0 || speed > 500) speed = null;
  const objectId = integer(attrs.OBJECTID);
  return {
    id: `${table}-${objectId}`, ltv_id: integer(attrs.LTVID),
    line_code: clean(attrs.CODLINEA, 10), line_name: clean(attrs.DESCLINEA, 150),
    pk_start: finite(attrs.PKINI), pk_end: finite(attrs.PKFIN), speed_kmh: speed,
    tracks: clean(attrs.VIAS, 80), from: clean(attrs.DESCPSINI, 100), to: clean(attrs.DESCPSFIN, 100),
    location: table === 'mapped' ? validPoint(feature.geometry) : null,
  };
}

export function classifyRecords(mapped, unlocated, ranges) {
  const points = [], withoutPosition = [];
  let unknown = 0;
  for (const [table, features] of [['mapped', mapped], ['unlocated', unlocated]]) {
    for (const feature of features) {
      const cls = onHighSpeedLine(feature.attributes, ranges);
      if (cls === 'unknown') unknown += 1;
      if (cls !== 'av') continue;
      const record = normalizeRecord(feature, table);
      if (record.location) points.push(record);
      else withoutPosition.push(record);
    }
  }
  const sortKey = (a, b) => a.line_code.localeCompare(b.line_code)
    || ((a.pk_start ?? Infinity) - (b.pk_start ?? Infinity))
    || a.id.localeCompare(b.id);
  return { points: points.sort(sortKey), unlocated: withoutPosition.sort(sortKey), unknown };
}

export function snapshotStatus(snapshot, now) {
  if (snapshot.error) return 'error';
  const edited = snapshot.source_edited_at, effective = snapshot.file_effective_at;
  if (edited == null || effective == null || edited > now + FUTURE_TOLERANCE || effective > now + FUTURE_TOLERANCE) return 'unknown';
  return now - Math.min(edited, effective) > STALE_SECONDS ? 'stale' : 'recent';
}

function sameMeta(before, after) {
  return JSON.stringify(before) === JSON.stringify(after);
}

export async function collectLimitations(fetcher, now) {
  const names = Object.keys(SOURCES);
  const before = Object.fromEntries(await Promise.all(names.map(async name => {
    const source = SOURCES[name];
    return [name, metadataFrom(await fetcher(arcgisUrl(source.url, '', { f: 'json' })), source)];
  })));
  const data = Object.fromEntries(await Promise.all(names.map(async name => [name, await queryAll(fetcher, SOURCES[name])])));
  const after = Object.fromEntries(await Promise.all(names.map(async name => {
    const source = SOURCES[name];
    return [name, metadataFrom(await fetcher(arcgisUrl(source.url, '', { f: 'json' })), source)];
  })));
  if (!sameMeta(before, after)) throw new Error('Las capas ADIF cambiaron durante la consulta');
  const ranges = catalogRanges(data.tracks);
  const classified = classifyRecords(data.mapped, data.unlocated, ranges);
  const edits = ['mapped', 'unlocated', 'load'].map(name => before[name].data_edited_at);
  const edited = edits.every(value => value !== null) ? Math.min(...edits) : null;
  return {
    source_edited_at: edited,
    catalog_edited_at: before.tracks.data_edited_at,
    ...loadMetadata(data.load, now),
    records: classified.points,
    unlocated: classified.unlocated,
    unknown_classification: classified.unknown,
    fetched_at: Math.trunc(now),
  };
}

export function presentLimitations(cached, now) {
  const result = {
    ...cached,
    records: Array.isArray(cached.records) ? cached.records.map(record => ({ ...record, location: record.location ? { ...record.location } : null })) : [],
    unlocated: Array.isArray(cached.unlocated) ? cached.unlocated.map(record => ({ ...record })) : [],
    kind: 'adif-ltv', generated_at: Math.trunc(now), cache_seconds: CACHE_SECONDS,
    stale_seconds: STALE_SECONDS, source_url: SOURCE_PAGE, catalog_url: TRACK_PAGE,
    viewer_url: VIEWER_PAGE, attribution: ATTRIBUTION,
  };
  result.status = snapshotStatus(result, now);
  if (result.status === 'error') {
    result.records = [];
    result.unlocated = [];
    result.count = null;
  } else {
    result.count = result.records.length;
  }
  return result;
}
