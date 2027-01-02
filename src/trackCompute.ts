import { cssColorToRgb } from "./colors";

import { STATION_POINTS } from "../amplify/functions/nearest-station/stationPoints";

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
  /** What the task is paid in - LF, SY, EA, TON. It decides what a line
   *  track's billable quantity is: its run, or the strip it covers. */
  unitMeasure?: string | null;
  unitWeight?: number | null;
  /** Not used in the arithmetic: the map draws a point in its type's colour. */
  color?: string | null;
  /** What step 6 last wrote, read back so an unchanged row is not rewritten. */
  numberOfPoints?: number | null;
  areainSqYard?: number | null;
  quantity?: number | null;
  price?: number | null;
}

export type TrackGeometryKind = "point" | "line" | "area";

export interface ComputedTrackRecord {
  track: number;
  /**
   * The task this track IS, as TypeDetail holds it - the one that set its
   * geometry. Null where no type could be resolved. Points of another task
   * may still sit on the track: a valve on a pipe run belongs to the valve
   * task, but the run's length belongs to the pipe task alone.
   */
  typeDetailId: string | null;
  geometry: TrackGeometryKind;
  numpoint: number;
  unitprice: number | null;
  width: number;
  quan: number;
  ft2: number;
  yd2: number;
  totalprice: number | null;
  value: number | null;
  /** Points of that category on a pipe track; null when the track is not pipe. */
  fitting: number | null;
  valve: number | null;
  /** Each fitting type's unitWeight times how many of it the track carries. */
  weight: number | null;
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
  /**
   * Tracks that are still short of points for their shape. They are not an
   * error: a run being surveyed starts with one point. Such a track gets a
   * Track row with a quantity of 0 and no line or area on the map until it
   * has enough points.
   */
  warnings: string[];
  /**
   * Per point: its new length, and its station when Compute had to work one
   * out because the point had none.
   */
  locationLengthUpdates: Array<{ id: string; length: number; station?: string }>;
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

function cleanText(value?: string | null): string {
  return (value ?? "")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00A0\s]+/g, " ")
    .trim()
    .toLowerCase();
}

function stripLeadingHash(value?: string | null): string {
  return cleanText(value).replace(/^#+\s*/, "");
}

function readStringProp(
  obj: unknown,
  ...candidates: string[]
): string | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const rec = obj as Record<string, unknown>;
  for (const key of candidates) {
    const direct = rec[key];
    if (typeof direct === "string" && direct.trim()) {
      return direct.trim();
    }
  }
  const lowerSet = new Set(candidates.map((c) => c.toLowerCase()));
  for (const [k, v] of Object.entries(rec)) {
    if (lowerSet.has(k.toLowerCase()) && typeof v === "string" && v.trim()) {
      return v.trim();
    }
  }
  return undefined;
}

function readNumberProp(
  obj: unknown,
  ...candidates: string[]
): number | null {
  if (!obj || typeof obj !== "object") return null;
  const rec = obj as Record<string, unknown>;
  for (const key of candidates) {
    const val = rec[key];
    if (val != null && val !== "" && Number.isFinite(Number(val))) {
      return Number(val);
    }
  }
  const lowerSet = new Set(candidates.map((c) => c.toLowerCase()));
  for (const [k, v] of Object.entries(rec)) {
    if (
      lowerSet.has(k.toLowerCase()) &&
      v != null &&
      v !== "" &&
      Number.isFinite(Number(v))
    ) {
      return Number(v);
    }
  }
  return null;
}

/**
 * The colour on a type, as TypeDetail holds it - "blue", "light blue".
 * Only the surrounding whitespace comes off: the value is passed on as
 * written, so the GeoJSON says what the table says.
 */
function tdColor(td?: ComputeTypeDetailInput): string | null {
  const text = (td?.color ?? "").trim();
  return text || null;
}

/**
 * The same colour as [r, g, b], for anything that cannot read "light
 * blue" - a style expression, a map SDK, a plotter. null where the
 * colour is missing or not a colour, so the two fields agree.
 */
function tdColorRgb(
  td?: ComputeTypeDetailInput
): [number, number, number] | null {
  return cssColorToRgb(tdColor(td));
}

export function extractRawGeometry(
  record?: Record<string, unknown> | ComputeTypeDetailInput | ComputeLocationInput | null
): string | undefined {
  const geo = readStringProp(record, "geometry");
  const shape = readStringProp(record, "shape");
  if (geo && shape) {
    // If one column explicitly specifies non-default geometry (area / point)
    // while the other was left at "line", honor the explicit non-line geometry;
    // otherwise prefer `geometry` over `shape`.
    const gNorm = normalizeTrackGeometry(geo);
    const sNorm = normalizeTrackGeometry(shape);
    if (gNorm === "line" && sNorm !== "line") return shape;
    return geo;
  }
  return geo ?? shape;
}

function tdTaskNumber(td: ComputeTypeDetailInput): string {
  return readStringProp(td, "taskNumber", "task#", "task_number") ?? "";
}

function tdTaskName(td: ComputeTypeDetailInput): string {
  return readStringProp(td, "task", "name") ?? "";
}

function tdCategory(td: ComputeTypeDetailInput): string {
  return readStringProp(td, "category") ?? "";
}

function tdUnitPrice(td: ComputeTypeDetailInput): number | null {
  return readNumberProp(td, "unitPrice", "unitprice", "unit-price", "unit_price");
}

/**
 * Whether the task is paid by area rather than by the run. Most line items
 * are priced per linear foot, but pavement measured along the road is
 * priced per square yard, so its quantity is the strip, not the chain.
 * Written loosely because the catalogue is typed by hand: SY, S.Y., SQ YD
 * and "square yards" all mean the same thing.
 */
function tdBillsByArea(td: ComputeTypeDetailInput): boolean {
  const unit = (readStringProp(td, "unitMeasure", "unitmeasure", "unit_measure") ?? "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
  return unit === "SY" || unit === "SQYD" || unit === "SQYDS" ||
    unit === "SQUAREYARD" || unit === "SQUAREYARDS";
}

function tdUnitWeight(td: ComputeTypeDetailInput): number | null {
  return readNumberProp(
    td,
    "unitWeight",
    "unitweight",
    "unit-weight",
    "unit_weight"
  );
}

/**
 * A fitting is bought by the ton, not by the piece: every Fitting task in
 * the catalogue is measured in TON and carries a unitWeight. So a fitting
 * task's quantity is the weight it adds up to, where another point task's
 * is simply how many there are.
 */
function isFittingTask(td?: ComputeTypeDetailInput | null): boolean {
  return td != null && cleanText(tdCategory(td)) === "fitting";
}

/**
 * Each point's own type's unitWeight, added up. A type with no unitWeight
 * on file adds nothing, rather than guessing a figure for it.
 */
function sumUnitWeight(
  rows: ComputeLocationInput[],
  typeDetails: ComputeTypeDetailInput[]
): number {
  let total = 0;
  for (const row of rows) {
    const rowTd = findLinkedTypeDetail(row, typeDetails);
    const w = rowTd ? tdUnitWeight(rowTd) : null;
    if (w != null) total += w;
  }
  return round2(total);
}

function typeLabel(td: ComputeTypeDetailInput): string {
  return `${tdTaskNumber(td)} ${tdTaskName(td)}`.trim();
}

function canonicalTypeLabel(td: ComputeTypeDetailInput): string {
  const num = tdTaskNumber(td);
  const task = tdTaskName(td);
  if (!num) return task;
  if (!task) return num;
  if (stripLeadingHash(task).startsWith(stripLeadingHash(num))) {
    return task;
  }
  return `${num} ${task}`.trim();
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
  const v = cleanText(raw);
  if (!v) return "line";
  if (
    v === "point" ||
    v === "points" ||
    v === "pt" ||
    v === "pts" ||
    v === "node" ||
    /^point\b/.test(v)
  ) {
    return "point";
  }
  if (
    v === "area" ||
    v === "areas" ||
    v === "polygon" ||
    v === "polygons" ||
    v === "poly" ||
    v === "surface" ||
    /^area\b|^polygon\b|^poly\b/.test(v)
  ) {
    return "area";
  }
  return "line";
}

/**
 * Chainage as a drawing writes it: hundreds of feet, a plus, then the rest.
 * Rounded to the foot: a worked-out chainage lands anywhere between two
 * stations, and a few of the surveyed ones carry hundredths besides.
 */
export function formatStation(feet: number): string {
  const whole = Math.round(feet);
  const hundreds = Math.floor(whole / 100);
  const remainder = whole - hundreds * 100;
  return `${hundreds}+${String(remainder).padStart(2, "0")}`;
}

/**
 * Feet from a station as written: "30+78" is 3078, "40+41.74" is 4041.74.
 * A bare number is taken as feet. Anything else is null.
 */
export function parseStationFt(raw: string | null | undefined): number | null {
  const text = (raw ?? "").trim().replace(/\s+/g, "");
  if (!text) return null;
  const match = /^(-?\d+)\+(\d+(?:\.\d+)?)$/.exec(text);
  if (match) {
    const hundreds = Number(match[1]);
    const rest = Number(match[2]);
    return hundreds * 100 + (hundreds < 0 ? -rest : rest);
  }
  const plain = Number(text);
  return Number.isFinite(plain) ? plain : null;
}

/**
 * The chainage of a point from the surveyed station points: interpolated
 * between the two nearest, in proportion to how far the point is from each.
 * The nearer station pulls harder, so the far one's weight is the near one's
 * distance and the other way about; a point sitting on a station gets that
 * station's own chainage back.
 */
export function nearestChainage(
  lat: number,
  lng: number
): { station: string; stationFt: number; distanceFt: number } | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  type Hit = { stationFt: number; ft: number };
  let first: Hit | null = null;
  let second: Hit | null = null;
  for (const candidate of STATION_POINTS) {
    const ft = distanceFeetPure({ lat, lng }, candidate);
    const hit = { stationFt: candidate.stationFt, ft };
    if (!first || ft < first.ft) {
      second = first;
      first = hit;
    } else if (!second || ft < second.ft) {
      second = hit;
    }
  }
  if (!first) return null;
  const spread = second ? first.ft + second.ft : 0;
  const chainageFt =
    second && spread > 0
      ? (first.stationFt * second.ft + second.stationFt * first.ft) / spread
      : first.stationFt;
  return {
    station: formatStation(chainageFt),
    stationFt: Math.round(chainageFt),
    distanceFt: Math.round(first.ft * 100) / 100,
  };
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

function extractLeadingTaskCode(
  raw?: string | null
): { code: string; rest: string } | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  const match = cleaned.match(
    /^(#+\s*[a-z0-9][a-z0-9.-]*|\d+[-.]\d+[a-z0-9.-]*)(?:\s+(.*))?$/i
  );
  if (!match) return null;
  const code = match[1].replace(/^#+\s*/, "").trim();
  if (!code || !/\d/.test(code)) return null;
  const rest = (match[2] ?? "").trim();
  return { code, rest };
}

function wordOverlapScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 10;
  const wordsA = a.split(/\s+/).filter(Boolean);
  const wordsB = new Set(b.split(/\s+/).filter(Boolean));
  let score = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) {
      score += 2;
    } else if (
      w.length >= 4 &&
      [...wordsB].some(
        (bw) => bw.length >= 4 && bw.slice(0, 4) === w.slice(0, 4)
      )
    ) {
      score += 1;
    }
  }
  return score;
}

function pickBestTypeDetail(
  candidates: ComputeTypeDetailInput[],
  targetCat: string,
  targetRest = ""
): ComputeTypeDetailInput | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];

  let best = candidates[0];
  let bestScore = -Infinity;
  for (const td of candidates) {
    let score = 0;
    const rawGeo = extractRawGeometry(td);
    if (rawGeo) {
      score += 100;
      if (normalizeTrackGeometry(rawGeo) !== "line") score += 10;
    }
    if (targetCat && cleanText(tdCategory(td)) === targetCat) {
      score += 50;
    }
    if (targetRest) {
      score += wordOverlapScore(stripLeadingHash(tdTaskName(td)), targetRest);
    }
    if (tdUnitPrice(td) !== null) {
      score += 5;
    }
    if (score > bestScore) {
      bestScore = score;
      best = td;
    }
  }
  return best;
}

export function findLinkedTypeDetail(
  loc: ComputeLocationInput,
  typeDetails: ComputeTypeDetailInput[]
): ComputeTypeDetailInput | undefined {
  const rawLocType = readStringProp(loc, "type");
  const targetClean = cleanText(rawLocType);
  if (!targetClean) return undefined;

  const targetNoHash = stripLeadingHash(rawLocType);
  const targetCat = cleanText(readStringProp(loc, "category"));
  const parsedCode = extractLeadingTaskCode(rawLocType);

  // 1. Exact normalized label ("taskNumber task") match.
  const exactMatches = typeDetails.filter(
    (td) =>
      cleanText(typeLabel(td)) === targetClean ||
      cleanText(canonicalTypeLabel(td)) === targetClean
  );
  if (exactMatches.length > 0) {
    return pickBestTypeDetail(exactMatches, targetCat, parsedCode?.rest);
  }

  // 2. Hash-insensitive label match (e.g. "#0-17 Stablized Subgrade" <-> "0-17 Stablized Subgrade").
  const hashInsensitiveMatches = typeDetails.filter(
    (td) =>
      stripLeadingHash(typeLabel(td)) === targetNoHash ||
      stripLeadingHash(canonicalTypeLabel(td)) === targetNoHash
  );
  if (hashInsensitiveMatches.length > 0) {
    return pickBestTypeDetail(
      hashInsensitiveMatches,
      targetCat,
      parsedCode?.rest
    );
  }

  // 3. Task name match (full or remainder after leading task code).
  const taskMatches = typeDetails.filter((td) => {
    const tName = stripLeadingHash(tdTaskName(td));
    if (!tName) return false;
    if (tName === targetNoHash) return true;
    if (
      parsedCode?.rest &&
      tName === parsedCode.rest &&
      (!tdTaskNumber(td) || stripLeadingHash(tdTaskNumber(td)) === parsedCode.code)
    ) {
      return true;
    }
    return false;
  });
  if (taskMatches.length > 0) {
    return pickBestTypeDetail(taskMatches, targetCat, parsedCode?.rest);
  }

  // 4. Leading task code match (e.g. "#0-17" / "0-17").
  if (parsedCode) {
    const codeMatches = typeDetails.filter((td) => {
      const tdCode = stripLeadingHash(tdTaskNumber(td));
      if (tdCode && tdCode === parsedCode.code) return true;
      if (!tdCode) {
        const embedded = extractLeadingTaskCode(tdTaskName(td));
        if (embedded && embedded.code === parsedCode.code) return true;
      }
      return false;
    });
    if (codeMatches.length > 0) {
      return pickBestTypeDetail(codeMatches, targetCat, parsedCode.rest);
    }
  }

  // 5. Fallback to taskNumber or id.
  const fallbackMatches = typeDetails.filter(
    (td) =>
      stripLeadingHash(tdTaskNumber(td)) === targetNoHash ||
      td.id === (rawLocType ?? "").trim()
  );
  return pickBestTypeDetail(fallbackMatches, targetCat);
}

/** The fields step 6 maintains on a TypeDetail row. */
export type TypeDetailRollupField =
  | "numberOfPoints"
  | "areainSqYard"
  | "quantity"
  | "price";

/** One row step 6 wants to write back onto TypeDetail. */
export interface TypeDetailRollup {
  id: string;
  /** "12 Furnish and Install ...", for the line Compute reports. */
  label: string;
  geometry: TrackGeometryKind;
  /** A point task: how many Location01 rows carry it. Null on the others. */
  numberOfPoints: number | null;
  /** An area task: the yd2 of its tracks, added up. Null on the others. */
  areainSqYard: number | null;
  /**
   * Every task: its tracks' quantities added up, in whatever unit the task
   * is billed in - points for a point task, feet for a line, square yards
   * for an area. The one figure that means the same thing for all three.
   */
  quantity: number | null;
  /**
   * unitPrice x quantity - what the measured work comes to. Null where the
   * task has no unit price on file, and then left as stored rather than
   * blanked, since there is nothing to compute it from.
   */
  price: number | null;
  /** The tracks its points sit on, lowest first - shown in the report. */
  tracks: number[];
  /**
   * Track rows this task owns whose quan step 3 left as a count of pieces
   * when the task is billed by weight. Empty for every task but a fitting.
   */
  trackQuanFixes: Array<{
    track: number;
    quan: number;
    totalprice: number | null;
  }>;
  /**
   * Only the task's own columns whose stored value has moved. Empty beside
   * a non-empty trackQuanFixes means only a Track row needs restating.
   */
  changedFields: TypeDetailRollupField[];
  changed: boolean;
}

/** Whether a stored float differs from a computed one, to the nearest cent. */
function floatMoved(stored: number | null | undefined, computed: number): boolean {
  if (stored == null) return true;
  return Math.abs(stored - computed) > 0.005;
}

/**
 * Step 6: what each task in TypeDetail amounts to on the ground.
 *
 * Every task gets a quantity - its tracks' step 3 quantities added up, in
 * the unit it is billed in. A point task also gets its count of rows and
 * an area task the yd2 of its tracks, which for those two are the same
 * number by another name; a line task gets the quantity alone, since its
 * run length is not a count or an area.
 *
 * Rows are matched to tasks the way the rest of Compute matches them - each
 * Location01 row is resolved through findLinkedTypeDetail - so a point
 * counted here is the same point priced and coloured elsewhere. A task with
 * nothing surveyed against it comes back 0, not null: zero is the true
 * count, and leaving it blank would read as "not yet computed".
 */
export function rollUpTypeDetails(
  locations: ComputeLocationInput[],
  typeDetails: ComputeTypeDetailInput[],
  computedTracks: Array<{
    track: number;
    typeDetailId?: string | null;
    geometry?: TrackGeometryKind;
    unitprice?: number | null;
    yd2: number;
    quan: number;
  }>
): TypeDetailRollup[] {
  // The points of each track, so a track billed by weight can be weighed
  // here rather than in step 3.
  const rowsByTrack = new Map<number, ComputeLocationInput[]>();
  for (const loc of locations) {
    const track = Math.trunc(Number(loc.track));
    if (!Number.isFinite(track)) continue;
    const list = rowsByTrack.get(track);
    if (list) list.push(loc);
    else rowsByTrack.set(track, [loc]);
  }

  // Each task's own points, and the tracks they sit on. Built by walking the
  // points rather than searching per task, so one pass does both numbers.
  const tally = new Map<string, { points: number; tracks: Set<number> }>();
  for (const loc of locations) {
    const td = findLinkedTypeDetail(loc, typeDetails);
    if (!td) continue;
    let entry = tally.get(td.id);
    if (!entry) {
      entry = { points: 0, tracks: new Set() };
      tally.set(td.id, entry);
    }
    entry.points += 1;
    if (typeof loc.track === "number" && Number.isFinite(loc.track)) {
      entry.tracks.add(loc.track);
    }
  }

  // The tracks each task owns - the ones it gave their geometry to. Only
  // these hand over their measured quantity, so a valve surveyed onto a
  // pipe run cannot claim the run's length as its own.
  const owned = new Map<
    string,
    Array<{
      track: number;
      yd2: number;
      quan: number;
      unitprice: number | null;
      geometry: TrackGeometryKind | null;
    }>
  >();
  for (const tr of computedTracks) {
    const ownerId = tr.typeDetailId ?? null;
    if (!ownerId) continue;
    const list = owned.get(ownerId);
    const entry = {
      track: tr.track,
      yd2: tr.yd2,
      quan: tr.quan,
      unitprice: tr.unitprice ?? null,
      geometry: tr.geometry ?? null,
    };
    if (list) list.push(entry);
    else owned.set(ownerId, [entry]);
  }

  const rollups: TypeDetailRollup[] = [];
  for (const td of typeDetails) {
    const geometry = normalizeTrackGeometry(extractRawGeometry(td));
    const entry = tally.get(td.id);
    const ownTracks = (owned.get(td.id) ?? []).sort((a, b) => a.track - b.track);

    let numberOfPoints: number | null = null;
    let areainSqYard: number | null = null;
    let quantity: number;
    let tracks: number[];
    let price: number | null = null;
    let trackQuanFixes: TypeDetailRollup["trackQuanFixes"] = [];

    if (geometry === "point") {
      // A point task's figures come from its own points wherever they were
      // surveyed - including on another task's track, which is exactly
      // where fittings and valves live. numberOfPoints is always the count
      // of pieces; the quantity follows the unit the task is billed in, so
      // a fitting is weighed and everything else is counted.
      numberOfPoints = entry?.points ?? 0;
      const weighed = isFittingTask(td);
      quantity = weighed
        ? round2((tdUnitWeight(td) ?? 0) * numberOfPoints)
        : numberOfPoints;
      tracks = [...(entry?.tracks ?? [])].sort((a, b) => a - b);

      if (weighed) {
        // Step 3 left this task's own tracks holding a count of pieces, so
        // restate each in tons - what its points weigh, summed one point at
        // a time, since a track may carry more than this task's pieces.
        // Only a track the task owns is restated: fittings riding on a pipe
        // run leave that run its length.
        trackQuanFixes = ownTracks.flatMap((t) => {
          const quan = sumUnitWeight(rowsByTrack.get(t.track) ?? [], typeDetails);
          if (!floatMoved(t.quan, quan)) return [];
          return [
            {
              track: t.track,
              quan,
              totalprice:
                t.unitprice != null ? round2(quan * t.unitprice) : null,
            },
          ];
        });
      }
    } else {
      // A line or area task is billed by what its own tracks measure.
      const totalQuan = ownTracks.reduce((sum, t) => sum + t.quan, 0);
      quantity = round2(totalQuan);
      tracks = ownTracks.map((t) => t.track);
      if (geometry === "area") {
        areainSqYard = round2(ownTracks.reduce((sum, t) => sum + t.yd2, 0));
      }
    }

    // The measured work's value, in step with the quantity just worked out.
    const unitPrice = tdUnitPrice(td);
    if (unitPrice != null) price = round2(quantity * unitPrice);

    const changedFields: TypeDetailRollupField[] = [];
    if (floatMoved(td.quantity, quantity)) changedFields.push("quantity");
    if (price !== null && floatMoved(td.price, price)) {
      changedFields.push("price");
    }
    if (
      numberOfPoints !== null &&
      (td.numberOfPoints ?? null) !== numberOfPoints
    ) {
      changedFields.push("numberOfPoints");
    }
    if (areainSqYard !== null && floatMoved(td.areainSqYard, areainSqYard)) {
      changedFields.push("areainSqYard");
    }

    rollups.push({
      id: td.id,
      label: typeLabel(td),
      geometry,
      numberOfPoints,
      areainSqYard,
      quantity,
      price,
      tracks,
      trackQuanFixes,
      changedFields,
      // There is work to do if the task's own columns moved or one of its
      // Track rows still needs restating - the two are written separately.
      changed: changedFields.length > 0 || trackQuanFixes.length > 0,
    });
  }
  return rollups;
}

/**
 * A task's tallies as one line for Compute's report. The quantity carries
 * its own unit, so the three geometries read alike.
 */
export function describeRollup(r: TypeDetailRollup): string {
  const unit =
    r.geometry === "line"
      ? "ft"
      : r.geometry === "area"
        ? "yd2"
        : r.numberOfPoints !== null && r.quantity !== r.numberOfPoints
          ? `ton (${r.numberOfPoints} piece(s))`
          : "point(s)";
  const where = r.tracks.length
    ? ` from track ${r.tracks.join(", ")}`
    : "";
  const money =
    r.price == null
      ? ""
      : ` = $${r.price.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;
  return `${r.label} - quantity ${r.quantity} ${unit}${where}${money}`;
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
  const warnings: string[] = [];

  const exemptCategories = new Set(["fitting", "valve"]);

  for (const trackNum of sortedTrackNums) {
    const rows = [...(byTrack.get(trackNum) ?? [])].sort((a, b) =>
      sortChainKey(a).localeCompare(sortChainKey(b))
    );

    const nonExemptRows = rows.filter(
      (r) => !exemptCategories.has(cleanText(readStringProp(r, "category")))
    );
    const primaryPool = nonExemptRows.length > 0 ? nonExemptRows : rows;

    let firstTd: ComputeTypeDetailInput | undefined;
    let rawTrackGeo: string | undefined;

    for (const r of primaryPool) {
      const td = findLinkedTypeDetail(r, typeDetails);
      if (td && !firstTd) {
        firstTd = td;
      }
      const candidateGeo = extractRawGeometry(td) ?? extractRawGeometry(r);
      if (candidateGeo) {
        if (td) firstTd = td;
        rawTrackGeo = candidateGeo;
        break;
      }
    }

    const geometry = normalizeTrackGeometry(rawTrackGeo);

    // Step 0: a line needs 2 points, an area 3 - three corners already
    // enclose a polygon. Every point on the track counts, fittings and
    // valves included: they sit on the run and are surveyed along it.
    // A track short of points is noted, not refused: refusing it used to
    // stop every other track from being written too, so a single first
    // point left the whole Track table empty.
    if (geometry === "line" && rows.length < 2) {
      warnings.push(
        `Track ${trackNum} (line) has ${rows.length} point; its length counts once a 2nd point is added.`
      );
    } else if (geometry === "area" && rows.length < 3) {
      warnings.push(
        `Track ${trackNum} (area) has ${rows.length} point(s); its area counts once it has 3.`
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
      warnings,
      locationLengthUpdates: [],
      allComputedLengths: new Map(),
      computedTracks: [],
      pointGeoJson: emptyCollection(),
      lineGeoJson: emptyCollection(),
      areaGeoJson: emptyCollection(),
    };
  }

  const locationLengthUpdates: TrackComputePlan["locationLengthUpdates"] = [];
  const allComputedLengths = new Map<string, number>();
  const computedTracks: ComputedTrackRecord[] = [];
  const pointGeoJson = emptyCollection();
  const lineGeoJson = emptyCollection();
  const areaGeoJson = emptyCollection();

  for (const { trackNum, rows, geometry, firstTypeDetail } of sortedTracks) {
    // Step 1: lengths along the track, in Date+Time order. The first point
    // is 0; every later one is how far along the line it sits from the point
    // before it, by station: |this station - previous station|. Absolute,
    // because a crew may work down-station as well as up. A point with no
    // station gets one worked out from its position first, and that station
    // is saved with it.
    let prevFt: number | null = null;
    let totalLengthFt = 0;

    for (const [index, row] of rows.entries()) {
      let stationFt = parseStationFt(row.station);
      let filledStation: string | undefined;
      if (stationFt == null) {
        const found = nearestChainage(row.lat, row.lng);
        if (found) {
          filledStation = found.station;
          stationFt = found.stationFt;
        }
      }

      const length =
        index === 0 || stationFt == null || prevFt == null
          ? 0
          : round2(Math.abs(stationFt - prevFt));
      totalLengthFt += length;
      allComputedLengths.set(row.id, length);
      if (
        filledStation !== undefined ||
        typeof row.length !== "number" ||
        !Number.isFinite(row.length) ||
        Math.abs(row.length - length) > 0.005
      ) {
        locationLengthUpdates.push(
          filledStation !== undefined
            ? { id: row.id, length, station: filledStation }
            : { id: row.id, length }
        );
      }
      prevFt = stationFt;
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

    const unitprice = firstTypeDetail ? tdUnitPrice(firstTypeDetail) : null;

    // Step 2: what a pipe track carries. Fittings and valves sit on a
    // pipeline, so only a pipe track counts them; any other track leaves the
    // three columns empty rather than claiming a measured zero. The weight is
    // taken a type at a time - each fitting type's unitWeight times how many
    // of that type the track holds - so one bend size never stands in for
    // another.
    const isPipeTrack =
      firstTypeDetail != null && cleanText(tdCategory(firstTypeDetail)) === "pipe";

    let fitting: number | null = null;
    let valve: number | null = null;
    let weight: number | null = null;

    if (isPipeTrack) {
      const rowCategory = (r: ComputeLocationInput) =>
        cleanText(readStringProp(r, "category"));
      const fittingRows = rows.filter((r) => rowCategory(r) === "fitting");

      fitting = fittingRows.length;
      valve = rows.filter((r) => rowCategory(r) === "valve").length;

      const byType = new Map<
        string,
        { unitWeight: number | null; count: number }
      >();
      for (const row of fittingRows) {
        const rowTd = findLinkedTypeDetail(row, typeDetails);
        const key = rowTd
          ? rowTd.id
          : `unmatched:${cleanText(readStringProp(row, "type"))}`;
        const seen = byType.get(key);
        if (seen) seen.count += 1;
        else
          byType.set(key, {
            unitWeight: rowTd ? tdUnitWeight(rowTd) : null,
            count: 1,
          });
      }

      let total = 0;
      for (const entry of byType.values()) {
        // A type with no unitWeight on file adds nothing, rather than
        // guessing a figure for it.
        if (entry.unitWeight != null) total += entry.unitWeight * entry.count;
      }
      weight = round2(total);
    }

    // Step 3: Track quantities.
    let ft2 = 0;
    let yd2 = 0;
    let quan = 0;

    if (geometry === "point") {
      // The plain count of pieces. A fitting is billed by the ton rather
      // than the piece, but that is step 6's business: it weighs the task
      // and restates this quantity, so the weight is worked out in one
      // place for the Track row and for TypeDetail alike.
      quan = numpoint;
      ft2 = 0;
      yd2 = 0;
    } else if (geometry === "line") {
      // A line track is walked as a chain and covers a strip: its run times
      // the average width. Which of the two it is paid for is the task's own
      // unit. Priced per linear foot - pipe, curb - the quantity is the run,
      // and the area is reference only; a track whose points carry no width
      // is then still priced on its length rather than costing nothing.
      // Priced per square yard - pavement measured along the road - it is
      // the strip, and the width the crew entered is what earns the money.
      ft2 = round2(totalLengthFt * avgWidth);
      yd2 = round2(ft2 / 9);
      quan =
        firstTypeDetail && tdBillsByArea(firstTypeDetail)
          ? yd2
          : round2(totalLengthFt);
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
      typeDetailId: firstTypeDetail?.id ?? null,
      geometry,
      numpoint,
      unitprice,
      width: avgWidth,
      quan,
      ft2,
      yd2,
      totalprice,
      value: totalprice,
      fitting,
      valve,
      weight,
    });

    // Step 4: GeoJSON generation.
    for (const row of rows) {
      const rowTd = findLinkedTypeDetail(row, typeDetails);
      const rawRowGeo = extractRawGeometry(rowTd) ?? extractRawGeometry(row);
      const rowGeo = rawRowGeo ? normalizeTrackGeometry(rawRowGeo) : geometry;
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
            color: tdColor(rowTd),
            colorRgb: tdColorRgb(rowTd),
            diameter: row.diameter ?? null,
            width: row.width ?? null,
            station: row.station ?? null,
            username: row.username ?? null,
            description: row.description ?? null,
          },
        });
      }
    }

    // A shape that is not drawable yet - one point of a line, or under
    // three of an area - is left off the map rather than written invalid.
    //
    // A pipe run is left out of line.json altogether. The pipe is already
    // drawn from its own tileset, and line.json is for the line items that
    // are not: curb, striping, and the rest. The track is still measured
    // and priced like any other; only the drawn line is withheld.
    if (geometry === "line" && rows.length >= 2 && !isPipeTrack) {
      lineGeoJson.features.push({
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: rows.map((r) => [r.lng, r.lat]),
        },
        properties: {
          track: trackNum,
          numpoint,
          color: tdColor(firstTypeDetail),
          colorRgb: tdColorRgb(firstTypeDetail),
          lengthFt: round2(totalLengthFt),
          width: avgWidth,
          ft2,
          yd2,
          quan,
          unitprice,
          totalprice,
        },
      });
    } else if (geometry === "area" && rows.length >= 3) {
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
          color: tdColor(firstTypeDetail),
          colorRgb: tdColorRgb(firstTypeDetail),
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
    warnings,
    locationLengthUpdates,
    allComputedLengths,
    computedTracks,
    pointGeoJson,
    lineGeoJson,
    areaGeoJson,
  };
}
