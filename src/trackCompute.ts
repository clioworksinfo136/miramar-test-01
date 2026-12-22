export interface ComputeLocationInput {
  id: string;
  date?: string | null;
  time?: string | null;
  track: number;
  category?: string | null;
  type?: string | null;
  length?: number | null;
  lat: number;
  lng: number;
  width?: number | null;
  diameter?: number | null;
  station?: string | null;
  username?: string | null;
  description?: string | null;
  createdAt?: string | null;
}

export interface ComputeTypeDetailInput {
  id: string;
  category?: string | null;
  categoryId?: string | null;
  taskNumber?: string | null;
  task?: string | null;
  shape?: string | null;
  geometry?: string | null;
  unitPrice?: number | null;
}

export type TrackGeometryKind = "point" | "line" | "area";

export interface ComputedTrackRecord {
  track: number;
  geometry: TrackGeometryKind;
  numpoint: number;
  unitprice: number | null;
  width: number;
  quan: number;
  ft2: number;
  yd2: number;
  totalprice: number | null;
  value: number | null;
}

export interface GeoJsonFeatureCollection {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    geometry:
      | { type: "Point"; coordinates: [number, number] }
      | { type: "LineString"; coordinates: Array<[number, number]> }
      | { type: "Polygon"; coordinates: Array<Array<[number, number]>> };
    properties: Record<string, unknown>;
  }>;
}

export interface TrackComputePlan {
  ok: boolean;
  errors: string[];
  locationLengthUpdates: Array<{ id: string; length: number }>;
  allComputedLengths: Map<string, number>;
  computedTracks: ComputedTrackRecord[];
  pointGeoJson: GeoJsonFeatureCollection;
  lineGeoJson: GeoJsonFeatureCollection;
  areaGeoJson: GeoJsonFeatureCollection;
}

const EARTH_RADIUS_M = 6371008.8;
const M_TO_FT = 3.280839895;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function norm(value?: string | null): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function typeLabel(td: ComputeTypeDetailInput): string {
  return `${(td.taskNumber ?? "").trim()} ${(td.task ?? "").trim()}`.trim();
}

function padTime(time?: string | null): string {
  const raw = (time ?? "").trim();
  if (!raw) return "00:00:00";
  const parts = raw.split(":");
  const hh = (parts[0] ?? "00").padStart(2, "0");
  const mm = (parts[1] ?? "00").padStart(2, "0");
  const ss = (parts[2] ?? "00").padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function sortChainKey(row: ComputeLocationInput): string {
  return `${(row.date ?? "").trim()} ${padTime(row.time)} ${row.createdAt ?? ""} ${row.id}`;
}

export function normalizeTrackGeometry(raw?: string | null): TrackGeometryKind {
  const v = norm(raw);
  if (v === "point" || v === "points" || v === "pt") return "point";
  if (v === "area" || v === "polygon" || v === "poly") return "area";
  return "line";
}

export function distanceFeetPure(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = rad(a.lat);
  const lat2 = rad(b.lat);
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h)) * M_TO_FT;
}

/** Local equirectangular Shoelace polygon area in square feet. */
export function polygonAreaFt2(
  points: Array<{ lat: number; lng: number }>
): number {
  if (points.length < 3) return 0;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const avgLat =
    points.reduce((sum, p) => sum + p.lat, 0) / points.length;
  const avgLng =
    points.reduce((sum, p) => sum + p.lng, 0) / points.length;
  const cosLat = Math.cos(rad(avgLat));
  const rFt = EARTH_RADIUS_M * M_TO_FT;

  const xy = points.map((p) => ({
    x: rad(p.lng - avgLng) * cosLat * rFt,
    y: rad(p.lat - avgLat) * rFt,
  }));

  let area2 = 0;
  for (let i = 0; i < xy.length; i += 1) {
    const j = (i + 1) % xy.length;
    area2 += xy[i].x * xy[j].y - xy[j].x * xy[i].y;
  }
  return Math.abs(area2) / 2;
}

function findLinkedTypeDetail(
  loc: ComputeLocationInput,
  typeDetails: ComputeTypeDetailInput[]
): ComputeTypeDetailInput | undefined {
  const targetType = norm(loc.type);
  if (!targetType) return undefined;
  const targetCat = norm(loc.category);

  // 1. Exact label ("taskNumber task") match, preferring matching category.
  const labelMatches = typeDetails.filter(
    (td) => norm(typeLabel(td)) === targetType
  );
  if (labelMatches.length > 0) {
    return (
      labelMatches.find((td) => targetCat && norm(td.category) === targetCat) ??
      labelMatches[0]
    );
  }

  // 2. Fallback to task name, taskNumber, or id.
  return (
    typeDetails.find(
      (td) =>
        norm(td.task) === targetType &&
        (!targetCat || norm(td.category) === targetCat)
    ) ??
    typeDetails.find((td) => norm(td.task) === targetType) ??
    typeDetails.find((td) => norm(td.taskNumber) === targetType) ??
    typeDetails.find((td) => td.id === (loc.type ?? "").trim())
  );
}

export function evaluateTrackCompute(
  locations: ComputeLocationInput[],
  typeDetails: ComputeTypeDetailInput[]
): TrackComputePlan {
  const emptyCollection = (): GeoJsonFeatureCollection => ({
    type: "FeatureCollection",
    features: [],
  });

  // Group valid Location01 rows by integer track number.
  const byTrack = new Map<number, ComputeLocationInput[]>();
  for (const raw of locations) {
    const trackNum = Number(raw.track);
    const lat = Number(raw.lat);
    const lng = Number(raw.lng);
    if (
      !Number.isFinite(trackNum) ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      continue;
    }
    const normalizedRow: ComputeLocationInput = {
      ...raw,
      track: Math.trunc(trackNum),
      lat,
      lng,
    };
    const list = byTrack.get(normalizedRow.track);
    if (list) list.push(normalizedRow);
    else byTrack.set(normalizedRow.track, [normalizedRow]);
  }

  const sortedTrackNums = [...byTrack.keys()].sort((a, b) => a - b);
  const sortedTracks: Array<{
    trackNum: number;
    rows: ComputeLocationInput[];
    geometry: TrackGeometryKind;
    firstTypeDetail: ComputeTypeDetailInput | undefined;
  }> = [];

  const errors: string[] = [];

  for (const trackNum of sortedTrackNums) {
    const rows = [...(byTrack.get(trackNum) ?? [])].sort((a, b) =>
      sortChainKey(a).localeCompare(sortChainKey(b))
    );
    const first = rows[0];
    const firstTd = first ? findLinkedTypeDetail(first, typeDetails) : undefined;
    const geometry = normalizeTrackGeometry(
      firstTd?.geometry ?? firstTd?.shape
    );

    // Step 0: line >= 2 points; area > 3 points.
    if (geometry === "line" && rows.length < 2) {
      errors.push(
        `Track ${trackNum} (geometry: line) has ${rows.length} point(s); needs at least 2 points.`
      );
    } else if (geometry === "area" && rows.length <= 3) {
      errors.push(
        `Track ${trackNum} (geometry: area) has ${rows.length} point(s); needs more than 3 points.`
      );
    }

    sortedTracks.push({
      trackNum,
      rows,
      geometry,
      firstTypeDetail: firstTd,
    });
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      locationLengthUpdates: [],
      allComputedLengths: new Map(),
      computedTracks: [],
      pointGeoJson: emptyCollection(),
      lineGeoJson: emptyCollection(),
      areaGeoJson: emptyCollection(),
    };
  }

  const locationLengthUpdates: Array<{ id: string; length: number }> = [];
  const allComputedLengths = new Map<string, number>();
  const computedTracks: ComputedTrackRecord[] = [];
  const pointGeoJson = emptyCollection();
  const lineGeoJson = emptyCollection();
  const areaGeoJson = emptyCollection();

  for (const { trackNum, rows, geometry, firstTypeDetail } of sortedTracks) {
    // Step 1: sequential distances along sorted Date+Time chain.
    let prev: ComputeLocationInput | null = null;
    let totalLengthFt = 0;

    for (const row of rows) {
      const length = prev ? round2(distanceFeetPure(prev, row)) : 0;
      totalLengthFt += length;
      allComputedLengths.set(row.id, length);
      if (
        typeof row.length !== "number" ||
        !Number.isFinite(row.length) ||
        Math.abs(row.length - length) > 0.005
      ) {
        locationLengthUpdates.push({ id: row.id, length });
      }
      prev = row;
    }

    // Step 2: Track attributes.
    const numpoint = rows.length;
    const widths = rows
      .map((r) => (r.width == null ? NaN : Number(r.width)))
      .filter((w) => Number.isFinite(w));
    const avgWidth =
      widths.length > 0
        ? round2(widths.reduce((s, w) => s + w, 0) / widths.length)
        : 0;

    const rawUnitPrice =
      firstTypeDetail?.unitPrice == null
        ? NaN
        : Number(firstTypeDetail.unitPrice);
    const unitprice = Number.isFinite(rawUnitPrice) ? rawUnitPrice : null;

    // Step 3: Track quantities.
    let ft2 = 0;
    let yd2 = 0;
    let quan = 0;

    if (geometry === "point") {
      quan = numpoint;
      ft2 = 0;
      yd2 = 0;
    } else if (geometry === "line") {
      quan = round2(totalLengthFt * avgWidth);
      ft2 = quan;
      yd2 = round2(ft2 / 9);
    } else {
      const rawFt2 = polygonAreaFt2(rows);
      ft2 = round2(rawFt2);
      yd2 = round2(rawFt2 / 9);
      quan = yd2;
    }

    const totalprice =
      unitprice != null ? round2(quan * unitprice) : null;

    computedTracks.push({
      track: trackNum,
      geometry,
      numpoint,
      unitprice,
      width: avgWidth,
      quan,
      ft2,
      yd2,
      totalprice,
      value: totalprice,
    });

    // Step 4: GeoJSON generation.
    for (const row of rows) {
      const rowTd = findLinkedTypeDetail(row, typeDetails);
      const rowGeo =
        rowTd?.geometry || rowTd?.shape
          ? normalizeTrackGeometry(rowTd.geometry ?? rowTd.shape)
          : geometry;
      if (rowGeo === "point") {
        pointGeoJson.features.push({
          type: "Feature",
          geometry: {
            type: "Point",
            coordinates: [row.lng, row.lat],
          },
          properties: {
            id: row.id,
            track: trackNum,
            date: row.date ?? null,
            time: row.time ?? null,
            category: row.category ?? null,
            type: row.type ?? null,
            diameter: row.diameter ?? null,
            width: row.width ?? null,
            station: row.station ?? null,
            username: row.username ?? null,
            description: row.description ?? null,
          },
        });
      }
    }

    if (geometry === "line") {
      lineGeoJson.features.push({
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: rows.map((r) => [r.lng, r.lat]),
        },
        properties: {
          track: trackNum,
          numpoint,
          lengthFt: round2(totalLengthFt),
          width: avgWidth,
          ft2,
          yd2,
          quan,
          unitprice,
          totalprice,
        },
      });
    } else if (geometry === "area") {
      const ring: Array<[number, number]> = rows.map((r) => [r.lng, r.lat]);
      if (ring.length > 0) {
        const firstCoord = ring[0];
        const lastCoord = ring[ring.length - 1];
        if (
          firstCoord[0] !== lastCoord[0] ||
          firstCoord[1] !== lastCoord[1]
        ) {
          ring.push([firstCoord[0], firstCoord[1]]);
        }
      }
      areaGeoJson.features.push({
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [ring],
        },
        properties: {
          track: trackNum,
          numpoint,
          ft2,
          yd2,
          quan,
          unitprice,
          totalprice,
        },
      });
    }
  }

  return {
    ok: true,
    errors: [],
    locationLengthUpdates,
    allComputedLengths,
    computedTracks,
    pointGeoJson,
    lineGeoJson,
    areaGeoJson,
  };
}
