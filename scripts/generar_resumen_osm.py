#!/usr/bin/env python3
"""Genera una vista ligera de data/espana-osm.json para la primera carga.

Une los fragmentos contiguos de cada grupo y simplifica su trazado. Solo sirve
para dibujar la red mientras llega el extracto completo, que conserva la
geometría y los atributos originales. No necesita PyOsmium.
"""
import argparse
import json
import math
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOLERANCE = 0.001  # grados de latitud, unos 110 m: menos de un píxel en la vista nacional
SCALE = 10000


def join_lines(lines):
    """Encadena líneas del mismo grupo que comparten un extremo."""
    ends = defaultdict(list)
    for i, line in enumerate(lines):
        ends[line[0]].append(i)
        ends[line[-1]].append(i)
    used = [False] * len(lines)

    def extend(chain):
        while True:
            tail = chain[-1]
            candidates = ends[tail]
            while candidates and used[candidates[-1]]:
                candidates.pop()
            if not candidates:
                return chain
            i = candidates.pop()
            used[i] = True
            line = lines[i]
            chain.extend(line[1:] if line[0] == tail else line[-2::-1])

    chains = []
    for i, line in enumerate(lines):
        if used[i]:
            continue
        used[i] = True
        chain = extend(list(line))
        chain.reverse()
        chains.append(extend(chain))
    return chains


def simplify(points, tolerance=TOLERANCE):
    """Douglas-Peucker iterativo; conserva siempre los dos extremos."""
    k = math.cos(math.radians(points[0][0]))
    xy = [(lon * k, lat) for lat, lon in points]
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = xy[a]
        dx, dy = xy[b][0] - ax, xy[b][1] - ay
        length = dx * dx + dy * dy
        worst, index = tolerance, None
        for i in range(a + 1, b):
            px, py = xy[i][0] - ax, xy[i][1] - ay
            t = max(0.0, min(1.0, (px * dx + py * dy) / length)) if length else 0.0
            distance = math.hypot(px - t * dx, py - t * dy)
            if distance > worst:
                worst, index = distance, i
        if index is not None:
            keep[index] = True
            stack += [(a, index), (index, b)]
    return [p for p, kept in zip(points, keep) if kept]


def encode(points):
    """[lat, lon, dlat, dlon, ...] en diezmilésimas de grado."""
    out, lat0, lon0 = [], 0, 0
    for lat, lon in points:
        lat, lon = round(lat * SCALE), round(lon * SCALE)
        if out and (lat, lon) == (lat0, lon0):
            continue
        out += [lat - lat0, lon - lon0]
        lat0, lon0 = lat, lon
    return out


def build_overview(network):
    groups = defaultdict(list)
    for feature in network['features']:
        groups[feature[1]].append([tuple(p) for p in feature[6]])
    lines = {}
    for group, group_lines in groups.items():
        encoded = (encode(simplify(chain)) for chain in join_lines(group_lines))
        lines[group] = [line for line in encoded if len(line) >= 4]
    overview = {key: network[key] for key in ('source', 'source_date', 'created_utc', 'attribution', 'license', 'counts') if key in network}
    overview.update(total=len(network['features']), scale=SCALE, lines=lines)
    return overview


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--network', type=Path, default=ROOT / 'data/espana-osm.json')
    parser.add_argument('--output', type=Path, default=ROOT / 'data/espana-osm-resumen.json')
    args = parser.parse_args()
    overview = build_overview(json.loads(args.network.read_text(encoding='utf-8')))
    args.output.write_text(json.dumps(overview, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'{args.output}: {args.output.stat().st_size:,} bytes')


if __name__ == '__main__':
    main()
