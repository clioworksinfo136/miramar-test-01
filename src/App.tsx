import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import mapboxgl, { type GeoJSONSourceSpecification } from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import type { Schema } from "../amplify/data/resource";
import { generateClient } from "aws-amplify/data";
import { getUrl, list, remove, uploadData } from "aws-amplify/storage";
import {
  LocationPopup,
  type LocationOptionalUpdates,
} from "./LocationPopup";
import { useAuthenticator } from "@aws-amplify/ui-react";
import {
  DateFormModal,
  WEATHER_FLAGS,
  type DateRecordInput,
  type DatePhotoChanges,
} from "./DateFormModal";
import EquipmentUsageModal, {
  type UsageEntry,
} from "./EquipmentUsageModal";
import WorkforceModal, { type WorkforceLine } from "./WorkforceModal";
import { buildTrips } from "./tripPaths";
import amplifyOutputs from "../amplify_outputs.json";
import {
  type ComputedTrackRecord,
  type TrackComputePlan,
  type TrackGeometryKind,
  evaluateTrackCompute,
  extractRawGeometry,
  describeRollup,
  findLinkedTypeDetail,
  normalizeTrackGeometry,
  rollUpTypeDetails,
} from "./trackCompute";
import miramarBoundary from "./miramar-boundary.json";
import "./App.css";

const client = generateClient<Schema>();

const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN;
const MAP_STYLES = {
  streets: "mapbox://styles/mapbox/streets-v12",
  light: "mapbox://styles/mapbox/light-v11",
  satellite: "mapbox://styles/mapbox/satellite-streets-v12",
} as const;
type MapStyleKey = keyof typeof MAP_STYLES;

// Municipal limits of the City of Miramar, FL, taken from the OpenStreetMap
// administrative boundary in miramar-boundary.json. The city is a long
// east-west strip, so framing it by bounds beats a centre point plus zoom.
/**
 * What the map opens on: the centreline2 corridor, which is where the work
 * is, rather than the whole city it sits in. Taken from that tileset's own
 * metadata (qiaoxin136.hwda9t), so it frames the layer exactly. A narrow
 * strip, about 45 m across and 860 m long, so the height is what decides
 * the zoom.
 */
const CENTERLINE2_BOUNDS: [[number, number], [number, number]] = [
  [-80.327652, 25.971011], // south-west
  [-80.327197, 25.978774], // north-east
];

// Panning range mapped to the horizontal (bottom) and vertical (right) scrollbars.
const SCROLL_LNG_RANGE: [number, number] = [-80.52, -80.12];
const SCROLL_LAT_RANGE: [number, number] = [25.90, 26.05];

const BOUNDARY_SOURCE = "miramar-boundary";
/** The point the user just clicked, before it is saved. */
const PICKED_COLOR = "#c2185b";
const SAVED_COLOR = "#7551c2";

const CATEGORY_COLORS: Record<string, string> = {
  pipe: "#7551c2",
  fitting: "#e65100",
  valve: "#0288d1",
};

const FALLBACK_CATEGORY_PALETTE = [
  "#2e7d32",
  "#00897b",
  "#6d4c41",
  "#d81b60",
  "#3949ab",
  "#f9a825",
];

function colorForCategory(category?: string | null): string {
  const key = (category ?? "").trim().toLowerCase();
  if (!key) return SAVED_COLOR;
  if (CATEGORY_COLORS[key]) return CATEGORY_COLORS[key];
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_CATEGORY_PALETTE[hash % FALLBACK_CATEGORY_PALETTE.length];
}

/**
 * A colour as the browser will take it, or null. The values are typed by
 * hand into TypeDetail - "light blue", "dark grey" - so the spaced form is
 * tried first and then the closed-up one, which is how CSS spells them.
 * Anything the browser will not accept returns null rather than reaching
 * Mapbox, where a bad colour throws and takes the whole layer with it.
 */
function cssColor(raw?: string | null): string | null {
  const text = (raw ?? "").trim().toLowerCase();
  if (!text) return null;
  for (const value of [text, text.replace(/\s+/g, "")]) {
    try {
      if (typeof CSS !== "undefined" && CSS.supports("color", value)) {
        return value;
      }
    } catch {
      // CSS.supports is missing: fall through to the category colour.
    }
  }
  return null;
}

/**
 * What a point is drawn in: its type's own colour from TypeDetail. The type
 * is resolved the way Compute resolves it, so a point is the same type in
 * both places. A type with no colour on file, or one the browser will not
 * read, leaves the point its category's colour.
 */
function colorForLocation(
  location: Location,
  typeDetails: TypeDetailRow[]
): string {
  const td = findLinkedTypeDetail(location, typeDetails);
  return cssColor(td?.color) ?? colorForCategory(location.category);
}

const BOUNDARY_LAYER = "miramar-boundary-line";

// The CAD drawing's layers, uploaded to Mapbox Studio and served as vector
// tiles: the two centrelines, the water valves, the station lines and
// points, and the water fittings. Each tileset holds one layer, named after the upload.
// Every feature is drawn: no filter. All sit below the survey points, so a
// point is never hidden.
const CENTERLINE_SOURCE = "miramar-centerline-tiles";
const CENTERLINE_LAYER = "miramar-centerline-tiles-line";
const CENTERLINE_TILESET = "mapbox://qiaoxin136.cxaqlj";
const CENTERLINE_SOURCE_LAYER = "miramar-centerline.zip-yrxxgy";
const CENTERLINE2_SOURCE = "miramar-centerline2-tiles";
const CENTERLINE2_LAYER = "miramar-centerline2-tiles-line";
const CENTERLINE2_TILESET = "mapbox://qiaoxin136.hwda9t";
const CENTERLINE2_SOURCE_LAYER = "miramar-center-2.zip-19dlp5";
const VALVE_SOURCE = "miramar-water-valve-tiles";
const VALVE_LAYER = "miramar-water-valve-tiles-line";
const VALVE_TILESET = "mapbox://qiaoxin136.t4k2ni";
const VALVE_SOURCE_LAYER = "miramar-water-valve.zip-ojie0z";
const STATION_POINT_SOURCE = "miramar-station-point-tiles";
const STATION_POINT_LAYER = "miramar-station-point-tiles-circle";
const STATION_POINT_TILESET = "mapbox://qiaoxin136.vssf6u";
const STATION_POINT_SOURCE_LAYER = "miramar-station-point.zip-592np0";
const STATION_SOURCE = "miramar-station-tiles";
const STATION_LAYER = "miramar-station-tiles-line";
/** Invisible and wide, so a 1px station line can actually be hovered. */
const STATION_HIT_LAYER = "miramar-station-tiles-hit";
const STATION_TILESET = "mapbox://qiaoxin136.r84gb4";
const STATION_SOURCE_LAYER = "miramar-station-line.zip-ml6q0x";
/**
 * The eight plan sheets, laid over the ground south to north.
 *
 * Placed from the drawings themselves rather than by eye. Each sheet labels
 * its stations every 100 ft, and those labels sit 373.4 px apart on every
 * sheet, which fixes the scale at 3.7338 px per foot. Chaining the labels
 * shows the sheets abut: consecutive ones meet within about a foot, with no
 * gap and no overlap. Sheets 3 to 6 draw the main exactly vertical, so the
 * capture frame is turned 1.804 deg off grid north, the direction the
 * alignment runs along that straight stretch.
 *
 * The chain is tied to the ground by the station ticks of the alignment
 * layer (qiaoxin136.r84gb4), which label themselves and run the whole job
 * from 10+00 to 39+97, the length of the job. Each sheet is fitted to the
 * ticks inside it: sheets 2 to 8 land within 0.5 ft, sheet 1 within 1.9 ft
 * on the 7 ticks it holds. Sheet 8 is the short one at the north end, where
 * the main stops; it carries no 100 ft label, so its station comes from
 * abutting sheet 7, which puts the drawn end of the main within 2 ft of the
 * last tick at 39+97.
 *
 * Note the station POINT tileset (qiaoxin136.vssf6u, the one behind the
 * nearest-station function) sits about 9.8 ft west of these ticks along the
 * whole run. The ticks are the ones to trust here: they agree with the 20"
 * sleeve surveyed at N 595511.90 E 877186.90 and printed on sheet 1, which
 * the point tileset does not.
 *
 * Corners are in the order an image source wants: top-left, top-right,
 * bottom-right, bottom-left.
 */
type SheetCorners = [
  [number, number],
  [number, number],
  [number, number],
  [number, number],
];

type PlanSheet = {
  readonly n: number;
  readonly path: string;
  readonly source: string;
  readonly layer: string;
  readonly coords: SheetCorners;
  readonly set: "plan" | "forcemain";
};

const SHEET_PREFIX = "drawings/sw-136th-ave/";

const SHEET_COORDS: ReadonlyArray<SheetCorners> = [
  [[-80.3276632, 25.9707846], [-80.3270691, 25.9707987],
   [-80.3270319, 25.9695178], [-80.3276260, 25.9695037]],
  [[-80.3277009, 25.9720648], [-80.3271060, 25.9720789],
   [-80.3270688, 25.9707972], [-80.3276637, 25.9707831]],
  [[-80.3277383, 25.9733408], [-80.3271451, 25.9733548],
   [-80.3271079, 25.9720747], [-80.3277011, 25.9720606]],
  [[-80.3277735, 25.9746187], [-80.3271794, 25.9746328],
   [-80.3271422, 25.9733511], [-80.3277363, 25.9733370]],
  [[-80.3278080, 25.9758978], [-80.3272156, 25.9759119],
   [-80.3271784, 25.9746310], [-80.3277708, 25.9746169]],
  [[-80.3278448, 25.9771743], [-80.3272531, 25.9771884],
   [-80.3272160, 25.9759082], [-80.3278076, 25.9758941]],
  [[-80.3278809, 25.9784537], [-80.3272884, 25.9784678],
   [-80.3272512, 25.9771876], [-80.3278437, 25.9771735]],
  [[-80.3278984, 25.9790986], [-80.3272814, 25.9791132],
   [-80.3272627, 25.9784695], [-80.3278797, 25.9784548]],
];

const PLAN_SHEETS: ReadonlyArray<PlanSheet> = SHEET_COORDS.map((coords, i) => {
  const n = i + 1;
  const tag = String(n).padStart(2, "0");
  return {
    n,
    path: `${SHEET_PREFIX}sheet-${tag}.png`,
    source: `miramar-sheet-${tag}`,
    layer: `miramar-sheet-${tag}-raster`,
    coords,
    set: "plan",
  };
});

const FORCEMAIN_PREFIX = "drawings/forcemain/";

// The force main sheets, south to north. Scale 3.7314 px/ft with the strip
// turned -1.794 deg from grid north, both read off the station labels
// printed on the sheets; that fixes the sheets across the corridor to under
// a foot, and their edges meet within a foot of each other.
//
// Along the run it does not, because this series carries its own stationing,
// about 47 ft off the raw water main's. So the set is positioned by matching
// its aerial base against the eight raw water main sheets, which are already
// registered: +47.2 ft north, -0.8 ft east of where the station labels alone
// would put it.
//
// Across the run each sheet is then nudged west, 0.5 to 3.9 ft, to put the
// FM line it draws onto centerline2, which the survey's own station points
// follow to within half a foot. The nudge is sideways only, so it leaves
// the along-the-run registration alone, and it brings the drawn line to
// within a quarter of a foot of centerline2 on every sheet.
const FORCEMAIN_COORDS: ReadonlyArray<SheetCorners> = [
  [[-80.32770085, 25.97206338], [-80.32710966, 25.97207737],
   [-80.32707262, 25.97079781], [-80.32766380, 25.97078383]],
  [[-80.32773681, 25.97334070], [-80.32714644, 25.97335466],
   [-80.32710938, 25.97207437], [-80.32769975, 25.97206041]],
  [[-80.32777287, 25.97461807], [-80.32718167, 25.97463205],
   [-80.32714465, 25.97335323], [-80.32773584, 25.97333925]],
  [[-80.32780895, 25.97589520], [-80.32721856, 25.97590917],
   [-80.32718154, 25.97463035], [-80.32777192, 25.97461639]],
  [[-80.32784503, 25.97717278], [-80.32725463, 25.97718674],
   [-80.32721764, 25.97590866], [-80.32780803, 25.97589470]],
  [[-80.32788282, 25.97845208], [-80.32728915, 25.97846612],
   [-80.32725211, 25.97718657], [-80.32784577, 25.97717253]],
  [[-80.32790018, 25.97909689], [-80.32730814, 25.97911089],
   [-80.32728960, 25.97847038], [-80.32788164, 25.97845637]],
];

const FORCEMAIN_SHEETS: ReadonlyArray<PlanSheet> = FORCEMAIN_COORDS.map(
  (coords, i) => {
    const n = i + 1;
    const tag = String(n).padStart(2, "0");
    return {
      n,
      path: `${FORCEMAIN_PREFIX}forcemain-${tag}.png`,
      source: `miramar-forcemain-${tag}`,
      layer: `miramar-forcemain-${tag}-raster`,
      coords,
      set: "forcemain",
    };
  }
);

const ALL_SHEETS: ReadonlyArray<PlanSheet> = [
  ...PLAN_SHEETS,
  ...FORCEMAIN_SHEETS,
];

const FITTING_SOURCE = "miramar-water-fitting-tiles";
const FITTING_LAYER = "miramar-water-fitting-tiles-line";
const FITTING_TILESET = "mapbox://qiaoxin136.4h5nsd";
const FITTING_SOURCE_LAYER = "miramar-water-fitting.zip-urq75x";
const LOCATION_SOURCE = "location01";
const LOCATION_LAYER = "location01-points";
const RULER_SOURCE = "ruler-measure";
const RULER_LINE_LAYER = "ruler-measure-line";
const RULER_POINTS_LAYER = "ruler-measure-points";
const RULER_COLOR = "#c2185b";

type Location = Schema["Location01"]["type"];
type TypeDetailRow = Schema["TypeDetail"]["type"];
type CategoryRow = Schema["Category"]["type"];
type DateRow = Schema["Date"]["type"];
type EquipmentRow = Schema["Equipment"]["type"];
type UsageRow = Schema["EquipmentUsage"]["type"];

/** The trip-path Lambda's public endpoint, once the backend publishes it. */
const TRIPS_ENDPOINT: string | undefined = (
  amplifyOutputs as { custom?: { tripPathApi?: { tripsEndpoint?: string } } }
).custom?.tripPathApi?.tripsEndpoint;

/**
 * Categories in the order the Category table itself gives, by its `rank`.
 * The order used to be written in here, which meant editing the app to
 * change it; it is the catalogue's to decide, beside the categories.
 *
 * A row with no rank sorts after every ranked one, by name, so a category
 * added without one lands at the end rather than jumping to the front on a
 * missing value.
 */
function compareCategories(a: CategoryRow, b: CategoryRow) {
  const rank = (row: CategoryRow) =>
    typeof row.rank === "number" ? row.rank : Number.POSITIVE_INFINITY;
  return (
    rank(a) - rank(b) ||
    (a.category ?? "")
      .trim()
      .localeCompare((b.category ?? "").trim(), undefined, {
        sensitivity: "base",
      })
  );
}
type WorkforceRow = Schema["ContractorWorkforce"]["type"];
type WorkforceKind = "contractor" | "subcontractor";

const WORKFORCE_PARTY: Record<WorkforceKind, string> = {
  contractor: "CONTRACTOR",
  subcontractor: "SUBCONTRACTOR",
};

/** The two work force tables have the same fields, so one client shape
 *  serves both. Undefined until the backend with them is deployed. */
function workforceModel(kind: WorkforceKind) {
  const models = client.models as unknown as Record<string, unknown>;
  const name =
    kind === "contractor" ? "ContractorWorkforce" : "SubcontractorWorkforce";
  return models[name] as typeof client.models.ContractorWorkforce | undefined;
}
type TrackRow = Schema["Track"]["type"];

const TRACK_BASE_COLUMNS = [
  "track",
  "geometry",
  "yd2",
  "unitprice",
  "totalprice",
  "quan",
  "width",
  "fitting",
  "valve",
  "weight",
  "numpoint",
] as const;

const HISTORY_BASE_COLUMNS = [
  "track",
  "date",
  "time",
  "category",
  "type",
  "length",
  "width",
  "diameter",
  "station",
  "username",
  "description",
  "lat",
  "lng",
  "photos",
] as const;

/** Track first, lowest number up; inside a track, newest date and time first. */
function historyOrder(a: Location, b: Location): number {
  return (
    (a.track ?? 0) - (b.track ?? 0) ||
    (b.date ?? "").localeCompare(a.date ?? "") ||
    (b.time ?? "").localeCompare(a.time ?? "") ||
    (b.createdAt ?? "").localeCompare(a.createdAt ?? "")
  );
}

function historyCell(column: string, value: unknown): string {
  if (value == null || value === "") return "—";
  if (Array.isArray(value)) {
    const kept = value.filter(Boolean).length;
    return kept ? String(kept) : "—";
  }
  if ((column === "lat" || column === "lng") && typeof value === "number") {
    return value.toFixed(6);
  }
  return String(value);
}

const ROW_SYSTEM_KEYS = new Set([
  "id",
  "__typename",
  "createdAt",
  "updatedAt",
]);

function sortTrackRows(rows: TrackRow[]): TrackRow[] {
  return [...rows].sort(
    (a, b) =>
      (a.track ?? 0) - (b.track ?? 0) || (a.id ?? "").localeCompare(b.id ?? "")
  );
}

function areTrackRowsEqual(a: TrackRow[], b: TrackRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const r1 = a[i] as Record<string, unknown>;
    const r2 = b[i] as Record<string, unknown>;
    const keys = new Set([...Object.keys(r1), ...Object.keys(r2)]);
    for (const k of keys) {
      if (typeof r1[k] === "function" || typeof r2[k] === "function") continue;
      if (r1[k] !== r2[k]) return false;
    }
  }
  return true;
}

type GraphqlResultPayload = {
  data?: Record<string, unknown> | null;
  errors?: Array<{ message: string }>;
};

type RawGraphqlCallable = {
  graphql?: (opts: {
    query: string;
    variables?: Record<string, unknown>;
  }) => Promise<GraphqlResultPayload>;
};

type IntrospectedTypeRef = {
  kind?: string;
  name?: string | null;
  ofType?: IntrospectedTypeRef | null;
};

const liveScalarFieldsCache = new Map<
  string,
  { fields: string[]; fetchedAt: number }
>();

async function runRawGraphql(
  query: string,
  variables?: Record<string, unknown>
): Promise<GraphqlResultPayload> {
  const gqlFn = (client as unknown as RawGraphqlCallable).graphql;
  if (typeof gqlFn !== "function") {
    return { errors: [{ message: "GraphQL client unavailable" }] };
  }
  try {
    return await gqlFn.call(client, { query, variables });
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "errors" in err &&
      Array.isArray((err as GraphqlResultPayload).errors)
    ) {
      return err as GraphqlResultPayload;
    }
    return {
      errors: [
        { message: err instanceof Error ? err.message : "GraphQL failure" },
      ],
    };
  }
}

function isScalarOrEnumField(typeRef?: IntrospectedTypeRef | null): boolean {
  let cur = typeRef;
  while (cur) {
    if (cur.kind === "SCALAR" || cur.kind === "ENUM") return true;
    if (
      cur.kind === "OBJECT" ||
      cur.kind === "INTERFACE" ||
      cur.kind === "UNION" ||
      cur.kind === "LIST"
    ) {
      return false;
    }
    cur = cur.ofType ?? null;
  }
  return false;
}

/**
 * Queries AppSync schema introspection so `TypeDetail` (`geometry`, `shape`, etc.)
 * and `Track` fields are always fetched accurately even when local `amplify_outputs.json`
 * has not been regenerated yet.
 */
async function getLiveScalarFields(typeName: string): Promise<string[] | null> {
  const cached = liveScalarFieldsCache.get(typeName);
  if (cached && Date.now() - cached.fetchedAt < 30_000) {
    return cached.fields;
  }

  const res = await runRawGraphql(
    `query IntrospectModelFields($name: String!) {
      __type(name: $name) {
        fields {
          name
          type {
            kind
            name
            ofType {
              kind
              name
              ofType {
                kind
                name
              }
            }
          }
        }
      }
    }`,
    { name: typeName }
  );

  if (res.errors?.length || !res.data?.__type) {
    return null;
  }

  const typeInfo = res.data.__type as {
    fields?: Array<{ name: string; type?: IntrospectedTypeRef | null }>;
  };
  const fields = (typeInfo.fields ?? [])
    .filter((f) => isScalarOrEnumField(f.type))
    .map((f) => f.name);

  if (fields.length === 0) return null;
  liveScalarFieldsCache.set(typeName, { fields, fetchedAt: Date.now() });
  return fields;
}

async function listAllLiveGraphqlRows<T>(
  typeName: string,
  listFieldName: string,
  fallbackFn?: () => Promise<T[]>
): Promise<T[]> {
  const fields = await getLiveScalarFields(typeName);
  if (!fields || fields.length === 0) {
    return fallbackFn ? fallbackFn() : [];
  }

  const query = `query ListLiveItems($limit: Int, $nextToken: String) {
    ${listFieldName}(limit: $limit, nextToken: $nextToken) {
      items { ${fields.join(" ")} }
      nextToken
    }
  }`;

  const out: T[] = [];
  let nextToken: string | null | undefined = undefined;
  do {
    const res = await runRawGraphql(query, {
      limit: 1000,
      nextToken: nextToken ?? null,
    });
    if (res.errors?.length) {
      liveScalarFieldsCache.delete(typeName);
      if (fallbackFn) return fallbackFn();
      throw new Error(res.errors.map((e) => e.message).join("; "));
    }
    const container = res.data?.[listFieldName] as
      | { items?: Array<T | null>; nextToken?: string | null }
      | undefined;
    if (!container) {
      if (fallbackFn) return fallbackFn();
      break;
    }
    for (const item of container.items ?? []) {
      if (item != null) out.push(item);
    }
    nextToken = container.nextToken;
  } while (nextToken);

  return out;
}

/**
 * The nominal size a type's own text names: 24 from "24 inch Ductile Iron
 * Pipe", 30 from "30in 90 Bend". Anchored on the unit, so a class, a bid
 * number or the task code is never read as a size.
 */
function inchesFromTypeText(text?: string | null): number | null {
  const match = /(\d+(?:\.\d+)?)\s*(?:inches|inch|in\b|")/i.exec(text ?? "");
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Catalogue rows split by the nominal size their own text names, largest
 * main first. A fitting is named for the main it fits - `20" FM 45 Degree
 * Bend` - so this is what turns a flat list of them into one group per
 * diameter. A row whose text names no size keeps its place in a group of
 * its own at the end, rather than being dropped or guessed at.
 */
function groupTypesByDiameter(
  rows: TypeDetailRow[]
): Array<{ label: string; rows: TypeDetailRow[] }> {
  const byInches = new Map<number | null, TypeDetailRow[]>();
  for (const row of rows) {
    const inches =
      inchesFromTypeText(row.task) ?? inchesFromTypeText(typeLabel(row));
    const found = byInches.get(inches);
    if (found) found.push(row);
    else byInches.set(inches, [row]);
  }
  return [...byInches.entries()]
    .sort(([a], [b]) => (b ?? -1) - (a ?? -1))
    .map(([inches, groupRows]) => ({
      label: inches == null ? "Size not in the name" : `${inches}"`,
      rows: groupRows,
    }));
}

/** Whether a catalogue row, or the chosen category, is pipe. */
function isPipeRow(row?: TypeDetailRow | null, category?: string): boolean {
  return (
    (category ?? "").trim().toLowerCase() === "pipe" ||
    (row?.category ?? "").trim().toLowerCase() === "pipe"
  );
}

/**
 * The figures step 6 restates, keyed by track. Step 3 leaves a track that
 * is billed by weight holding a count of pieces, so the report would
 * otherwise show that count priced at the per-ton rate.
 */
function restatedByTrack(
  locations: Parameters<typeof rollUpTypeDetails>[0],
  typeDetails: Parameters<typeof rollUpTypeDetails>[1],
  computedTracks: Parameters<typeof rollUpTypeDetails>[2]
): Map<number, { quan: number; totalprice: number | null }> {
  const out = new Map<number, { quan: number; totalprice: number | null }>();
  for (const r of rollUpTypeDetails(locations, typeDetails, computedTracks)) {
    for (const fix of r.trackQuanFixes) {
      out.set(fix.track, { quan: fix.quan, totalprice: fix.totalprice });
    }
  }
  return out;
}

/**
 * A Track row as the function left it, in one line. Read from the stored
 * row rather than worked out again, so it reports what is actually in the
 * table - step 6's restatement included.
 */
function describeTrackRow(row: TrackRow): string {
  const money = (value: number | null | undefined) =>
    value == null
      ? "—"
      : `$${value.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;
  const quan = row.quan ?? 0;
  const numpoint = row.numpoint ?? 0;
  // A point track whose quantity is not its count of pieces was weighed:
  // step 6 restated it in the unit the task is billed in.
  const weighed = row.geometry === "point" && quan !== numpoint;
  const unit = weighed
    ? "ton"
    : row.geometry === "point"
      ? "points"
      : row.geometry === "line"
        ? "ft"
        : "yd²";
  const pieces = weighed ? ` (${numpoint} piece(s))` : "";
  const carried =
    row.fitting == null
      ? ""
      : `, fitting ${row.fitting}, valve ${row.valve}, weight ${row.weight}`;
  return `Track ${row.track} — ${row.geometry}, ${numpoint} point(s), width ${row.width ?? 0}, quan ${quan} ${unit}${pieces}, unit ${money(row.unitprice)}, total ${money(row.totalprice)}${carried}`;
}

/** What a Track row ends this run holding, in one line. */
function describeComputedTrack(
  rec: ComputedTrackRecord,
  restated?: Map<number, { quan: number; totalprice: number | null }>
): string {
  const money = (value: number | null) =>
    value == null
      ? "—"
      : `$${value.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;
  const fix = restated?.get(rec.track);
  const quan = fix ? fix.quan : rec.quan;
  const totalprice = fix ? fix.totalprice : rec.totalprice;
  const unit = fix
    ? "ton"
    : rec.geometry === "point"
      ? "points"
      : rec.geometry === "line"
        ? "ft"
        : "yd²";
  const carried =
    rec.fitting == null
      ? ""
      : `, fitting ${rec.fitting}, valve ${rec.valve}, weight ${rec.weight}`;
  const pieces = fix ? ` (${rec.numpoint} piece(s))` : "";
  return `Track ${rec.track} — ${rec.geometry}, ${rec.numpoint} point(s), width ${rec.width}, quan ${quan} ${unit}${pieces}, unit ${money(rec.unitprice)}, total ${money(totalprice)}${carried}`;
}

/** Where Compute keeps the GeoJSON it generates. */
const GEOJSON_PREFIXES = ["locations/", "geojson/"] as const;

/**
 * Clears the generated GeoJSON before Compute writes it again, so no file
 * from an earlier run is left behind to be read as current. Only .json
 * sitting directly under a prefix goes: a point's photos live a folder
 * deeper, under locations/<id>/, and are never touched.
 */
async function clearGeneratedGeoJson(): Promise<{
  removed: number;
  error?: string;
}> {
  let removed = 0;
  let failed = 0;

  for (const prefix of GEOJSON_PREFIXES) {
    let items: Array<{ path: string }> = [];
    try {
      const res = await list({ path: prefix, options: { listAll: true } });
      items = res.items ?? [];
    } catch {
      // A prefix this bucket does not hold, or does not grant, is not an
      // error: there is nothing of ours there to clear.
      continue;
    }

    const doomed = items.filter((item) => {
      const rest = item.path.slice(prefix.length);
      return rest.endsWith(".json") && !rest.includes("/");
    });

    const results = await Promise.allSettled(
      doomed.map((item) => remove({ path: item.path }))
    );
    for (const result of results) {
      if (result.status === "fulfilled") removed += 1;
      else failed += 1;
    }
  }

  return {
    removed,
    error: failed ? `${failed} file(s) could not be deleted` : undefined,
  };
}

/** What a Date record can carry, used to tell the fullest duplicate apart. */
const DATE_VALUE_FIELDS = [
  "contractor",
  "representative",
  "title",
  "project_number",
  "contract_number",
  "temperature",
  "clear",
  "cloudy",
  "partly_cloudy",
  "windy",
  "rain",
  "no_rain",
  "shift",
  "equipment",
  "remark",
  "generalobservations",
  "contractorName",
  "contractorTitle",
] as const;

function filledFieldCount(row: DateRow): number {
  const rec = row as unknown as Record<string, unknown>;
  return DATE_VALUE_FIELDS.reduce((count, field) => {
    const value = rec[field];
    // An unticked box is not something filled in, so false does not count;
    // otherwise every row would look equally complete.
    if (value === false) return count;
    return value == null || String(value).trim() === "" ? count : count + 1;
  }, 0);
}

/** The weather or shift boxes a row has ticked, for one table cell. */
function flagSummary(
  row: DateRow,
  flags: ReadonlyArray<readonly [string, string]>
): string {
  const rec = row as unknown as Record<string, unknown>;
  const on = flags.filter(([key]) => rec[key] === true).map(([, label]) => label);
  return on.length ? on.join(", ") : "\u2014";
}

/**
 * Brings the Date table back in line with the points: one record per date,
 * and no record for a date nothing was surveyed on.
 *
 * A date with no point left behind goes entirely. Where a date does have
 * points and carries more than one record, the row with the most filled-in
 * fields survives, the oldest of them when they carry the same, so nothing
 * typed in is thrown away. Rows with no date at all match no point and are
 * left alone rather than guessed at.
 */
async function tidyDateRows(): Promise<{
  removedDuplicates: number;
  duplicateDates: string[];
  removedOrphans: number;
  orphanDates: string[];
  error?: string;
}> {
  const empty = {
    removedDuplicates: 0,
    duplicateDates: [] as string[],
    removedOrphans: 0,
    orphanDates: [] as string[],
  };
  const dateModel = client.models.Date;
  if (!dateModel) return empty;

  const rows: DateRow[] = [];
  let nextToken: string | null | undefined = undefined;
  do {
    const res: {
      data: DateRow[] | null;
      nextToken?: string | null;
      errors?: Array<{ message: string }>;
    } = await dateModel.list({ limit: 1000, nextToken });
    if (res.errors?.length) {
      return { ...empty, error: res.errors.map((e) => e.message).join("; ") };
    }
    if (res.data?.length) rows.push(...res.data);
    nextToken = res.nextToken;
  } while (nextToken);

  // The dates that actually have a point on them. Read fresh rather than
  // taken from the screen, since this decides what gets deleted.
  const surveyed = new Set<string>();
  let pointToken: string | null | undefined = undefined;
  do {
    const res: {
      data: Location[] | null;
      nextToken?: string | null;
      errors?: Array<{ message: string }>;
    } = await client.models.Location01.list({
      limit: 1000,
      nextToken: pointToken,
    });
    if (res.errors?.length) {
      return { ...empty, error: res.errors.map((e) => e.message).join("; ") };
    }
    for (const row of res.data ?? []) {
      const key = (row.date ?? "").trim();
      if (key) surveyed.add(key);
    }
    pointToken = res.nextToken;
  } while (pointToken);

  const byDate = new Map<string, DateRow[]>();
  for (const row of rows) {
    const key = (row.date ?? "").trim();
    if (!key) continue;
    const list = byDate.get(key);
    if (list) list.push(row);
    else byDate.set(key, [row]);
  }

  const doomed: DateRow[] = [];
  const duplicateDates: string[] = [];
  const orphanDates: string[] = [];
  let removedOrphans = 0;

  for (const [date, list] of byDate) {
    // Nothing was surveyed that day, so the whole date goes, copies and all.
    if (!surveyed.has(date)) {
      orphanDates.push(date);
      removedOrphans += list.length;
      doomed.push(...list);
      continue;
    }
    if (list.length < 2) continue;
    const ordered = [...list].sort(
      (a, b) =>
        filledFieldCount(b) - filledFieldCount(a) ||
        (a.createdAt ?? "").localeCompare(b.createdAt ?? "")
    );
    duplicateDates.push(`${date} x${list.length}`);
    doomed.push(...ordered.slice(1));
  }

  orphanDates.sort();
  if (doomed.length === 0) return empty;

  const results = await Promise.all(
    doomed.map((row) => dateModel.delete({ id: row.id }))
  );
  const failed = results.filter((r) => r.errors?.length).length;
  // Which of the two kinds a failure belonged to is not worth unpicking, so
  // the counts are reported as planned and the failure said plainly.
  return {
    removedDuplicates: doomed.length - removedOrphans,
    duplicateDates,
    removedOrphans,
    orphanDates,
    error: failed ? `${failed} row(s) could not be deleted` : undefined,
  };
}

/**
 * Categories whose work is measured as a strip - a run walked on the
 * ground, widened by hand - whatever geometry their types carry. The
 * pavement a crew measures along the road is one, by name.
 */
const WIDTH_BY_CATEGORY = new Set(["pavement-linear"]);

/**
 * Whether this point needs a width in feet: every line type, and every
 * type in a category measured as a strip. One rule, so the box that asks
 * for it and the check that insists on it cannot come apart.
 */
function widthNeeded(
  typeGeometry: TrackGeometryKind | null,
  category: string | null | undefined
): boolean {
  return (
    typeGeometry === "line" ||
    WIDTH_BY_CATEGORY.has((category ?? "").trim().toLowerCase())
  );
}

/** The geometry a TypeDetail row resolves to, read as the compute reads it. */
function geometryOfType(row?: TypeDetailRow | null): TrackGeometryKind | null {
  if (!row) return null;
  return normalizeTrackGeometry(
    extractRawGeometry(row as unknown as Record<string, unknown>)
  );
}

/**
 * Whether the Date table already holds this date. DynamoDB applies the
 * filter after the page limit, so a small limit searches only the first
 * rows and calls a date that is there missing: page until it is found.
 */
async function dateRecordExists(
  date: string
): Promise<{ exists: boolean; error?: string }> {
  let nextToken: string | null | undefined = undefined;
  do {
    const res: {
      data: Array<{ id: string }> | null;
      nextToken?: string | null;
      errors?: Array<{ message: string }>;
    } = await client.models.Date.list({
      filter: { date: { eq: date } },
      limit: 1000,
      nextToken,
    });
    if (res.errors?.length) {
      return {
        exists: false,
        error: res.errors.map((e) => e.message).join("; "),
      };
    }
    if (res.data?.length) return { exists: true };
    nextToken = res.nextToken;
  } while (nextToken);
  return { exists: false };
}

/** Great-circle distance between two points, in feet. */
function distanceFeet(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371008.8; // mean Earth radius, metres
  const rad = (value: number) => (value * Math.PI) / 180;
  const lat1 = rad(a.lat);
  const lat2 = rad(b.lat);
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h)) * 3.280839895;
}

/** Orders a track's points by date, then time, then creation as a tiebreak. */
function chainOrder(row: Location): string {
  return `${row.date ?? ""} ${row.time ?? "00:00:00"} ${row.createdAt ?? ""}`;
}

/** AWSTime wants HH:MM:SS; <input type="time"> gives HH:MM. */
function toAwsTime(value: string): string | undefined {
  if (!value) return undefined;
  return value.length === 5 ? `${value}:00` : value;
}

/** How a TypeDetail row reads in the dropdown and on a saved record. */
function typeLabel(row: TypeDetailRow): string {
  return `${(row.taskNumber ?? "").trim()} ${(row.task ?? "").trim()}`.trim();
}

function syncLocationSource(
  map: mapboxgl.Map,
  items: Location[],
  typeDetails: TypeDetailRow[]
) {
  const source = map.getSource(LOCATION_SOURCE) as
    | mapboxgl.GeoJSONSource
    | undefined;
  if (!source) return;

  source.setData({
    type: "FeatureCollection",
    features: items
      .filter(
        (location) =>
          Number.isFinite(location.lng) && Number.isFinite(location.lat)
      )
      .map((location) => ({
        type: "Feature" as const,
        geometry: {
          type: "Point" as const,
          coordinates: [location.lng, location.lat],
        },
        properties: {
          id: location.id,
          color: colorForLocation(location, typeDetails),
          date: location.date ?? "",
          time: location.time ?? "",
          track: location.track,
          category: location.category ?? "",
          type: location.type ?? "",
        },
      })),
  });
}

function syncRulerSource(
  map: mapboxgl.Map,
  pts: Array<{ lat: number; lng: number }>
) {
  const source = map.getSource(RULER_SOURCE) as
    | mapboxgl.GeoJSONSource
    | undefined;
  if (!source) return;

  const pointFeatures = pts.map((pt) => ({
    type: "Feature" as const,
    geometry: {
      type: "Point" as const,
      coordinates: [pt.lng, pt.lat] as [number, number],
    },
    properties: {},
  }));

  const lineFeatures =
    pts.length >= 2
      ? [
          {
            type: "Feature" as const,
            geometry: {
              type: "LineString" as const,
              coordinates: pts.map((pt) => [pt.lng, pt.lat] as [number, number]),
            },
            properties: {},
          },
        ]
      : [];

  source.setData({
    type: "FeatureCollection",
    features: [...pointFeatures, ...lineFeatures],
  });
}

function App() {
  const scrollRootRef = useRef<HTMLDivElement>(null);
  /** When the map last moved the scrollbars itself, so the scroll event that
   *  follows is not read back as the user panning. The browser fires that
   *  event a frame or more later, which a plain boolean cleared on the next
   *  frame does not cover. */
  const programmaticScrollAtRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const pickedMarkerRef = useRef<mapboxgl.Marker | null>(null);
  const popupRef = useRef<mapboxgl.Popup | null>(null);
  const rulerButtonRef = useRef<HTMLButtonElement | null>(null);

  const [activeTab, setActiveTab] = useState<
    "map" | "history" | "date" | "equipment" | "track" | "tracklist"
  >("map");
  const [dateRows, setDateRows] = useState<DateRow[]>([]);
  const [equipmentRows, setEquipmentRows] = useState<EquipmentRow[]>([]);
  const [trackRows, setTrackRows] = useState<TrackRow[]>([]);
  const [newEquipmentId, setNewEquipmentId] = useState("");
  const [newEquipmentName, setNewEquipmentName] = useState("");
  const [newEquipmentCapacity, setNewEquipmentCapacity] = useState("");
  // Capacity is edited in the table itself. The draft holds what is being
  // typed so a reload from the subscription cannot overwrite it mid-edit.
  const [capacityDrafts, setCapacityDrafts] = useState<Record<string, string>>(
    {}
  );
  const [addingEquipment, setAddingEquipment] = useState(false);
  const [equipmentError, setEquipmentError] = useState<string | null>(null);
  // Usage rows grouped by the date they belong to, so the Date table can
  // show a per-day summary without a query per row.
  const [usageByDate, setUsageByDate] = useState<Record<string, UsageRow[]>>(
    {}
  );
  const [usageDateRow, setUsageDateRow] = useState<DateRow | null>(null);
  const [savingUsage, setSavingUsage] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  // Work force lines per kind, grouped by the date they belong to.
  const [workforceByDate, setWorkforceByDate] = useState<
    Record<WorkforceKind, Record<string, WorkforceRow[]>>
  >({ contractor: {}, subcontractor: {} });
  const [workforceEdit, setWorkforceEdit] = useState<{
    kind: WorkforceKind;
    row: DateRow;
  } | null>(null);
  const [savingWorkforce, setSavingWorkforce] = useState(false);
  const [workforceError, setWorkforceError] = useState<string | null>(null);
  const [dateSort, setDateSort] = useState<{
    field: "date" | "temperature";
    dir: "desc" | "asc";
  }>({ field: "date", dir: "desc" });
  const [mapStyle, setMapStyle] = useState<MapStyleKey>("streets");
  // The sheets live in the bucket, so each needs a signed URL before the map
  // can fetch it, keyed by its storage path. Refs as well as state: the layer
  // setup runs inside the map's own effect and would otherwise close over the
  // first value.
  const [sheetUrls, setSheetUrls] = useState<Record<string, string>>({});
  const [showSheets, setShowSheets] = useState(false);
  const [showForcemain, setShowForcemain] = useState(false);
  const sheetUrlsRef = useRef<Record<string, string>>({});
  const showSheetsRef = useRef(false);
  const showForcemainRef = useRef(false);
  useEffect(() => {
    sheetUrlsRef.current = sheetUrls;
  }, [sheetUrls]);
  useEffect(() => {
    showSheetsRef.current = showSheets;
  }, [showSheets]);
  useEffect(() => {
    showForcemainRef.current = showForcemain;
  }, [showForcemain]);
  const sheetsReady = useMemo(
    () => PLAN_SHEETS.filter((sheet) => sheetUrls[sheet.path]),
    [sheetUrls]
  );
  const forcemainReady = useMemo(
    () => FORCEMAIN_SHEETS.filter((sheet) => sheetUrls[sheet.path]),
    [sheetUrls]
  );
  const appliedStyleRef = useRef<MapStyleKey>("streets");

  const [locations, setLocations] = useState<Location[]>([]);
  const locationsRef = useRef<Location[]>([]);
  useEffect(() => {
    locationsRef.current = locations;
  }, [locations]);
  const typeDetailsRef = useRef<TypeDetailRow[]>([]);

  const [measuring, setMeasuring] = useState(false);
  const measuringRef = useRef(false);
  useEffect(() => {
    measuringRef.current = measuring;
  }, [measuring]);
  const [rulerPoints, setRulerPoints] = useState<
    Array<{ lat: number; lng: number }>
  >([]);
  const rulerPointsRef = useRef<Array<{ lat: number; lng: number }>>([]);
  useEffect(() => {
    rulerPointsRef.current = rulerPoints;
  }, [rulerPoints]);

  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [mapReady, setMapReady] = useState(false);
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [popupState, setPopupState] = useState<{
    id: string;
    container: HTMLDivElement;
  } | null>(null);
  const [logoMissing, setLogoMissing] = useState(false);
  // Whoever got through the sign-in wall. App only renders inside it, so
  // there is always someone here.
  const { user, signOut } = useAuthenticator((context) => [context.user]);
  // The login itself, for stamping records. signedInAs is only for the
  // header and falls back to words that are nobody's name.
  const signedInUser = user?.signInDetails?.loginId ?? user?.username ?? null;
  const signedInAs = signedInUser ?? "signed in";
  const [typeDetails, setTypeDetails] = useState<TypeDetailRow[]>([]);
  // The style-reload path redraws the points without a render, so it needs
  // the catalogue from a ref rather than from state.
  useEffect(() => {
    typeDetailsRef.current = typeDetails;
  }, [typeDetails]);
  const [entry, setEntry] = useState({
    date: new Date().toISOString().slice(0, 10),
    time: "",
    track: "0",
    category: "",
    typeId: "",
    width: "",
  });
  const [notice, setNotice] = useState<
    { kind: "warn" | "ok"; text: string } | null
  >(null);
  const [saving, setSaving] = useState(false);
  const [computing, setComputing] = useState(false);
  const [computeWindow, setComputeWindow] = useState<{
    open: boolean;
    status: "running" | "done" | "error";
    steps: Array<{
      state: "pending" | "running" | "done" | "error";
      text: string;
      details?: string[];
    }>;
  }>({ open: false, status: "running", steps: [] });
  const [dateCleanup, setDateCleanup] = useState<{
    state: "running" | "done" | "error";
    text: string;
  } | null>(null);
  const [fileCleanup, setFileCleanup] = useState<{
    state: "running" | "done" | "error";
    text: string;
  } | null>(null);
  const [editingDateRow, setEditingDateRow] = useState<DateRow | null>(null);
  const [deletingDateId, setDeletingDateId] = useState<string | null>(null);
  const [deletingLocationId, setDeletingLocationId] = useState<string | null>(
    null
  );
  const [pendingDatePrompt, setPendingDatePrompt] = useState<{
    date: string;
    track: number;
    chosenType: string;
    lat: number;
    lng: number;
    time: string | undefined;
    category: string;
    width: number | null;
    diameter: number | null;
  } | null>(null);

  // Create the map once.
  useEffect(() => {
    if (!MAPBOX_TOKEN || !containerRef.current || mapRef.current) return;

    mapboxgl.accessToken = MAPBOX_TOKEN;
    const container = containerRef.current;
    const map = new mapboxgl.Map({
      container,
      style: MAP_STYLES.streets,
      bounds: CENTERLINE2_BOUNDS,
      fitBoundsOptions: { padding: 24 },
    });

    const geolocate = new mapboxgl.GeolocateControl({
      positionOptions: {
        enableHighAccuracy: true,
      },
      trackUserLocation: true,
      showUserHeading: true,
    });
    const rulerControl: mapboxgl.IControl = {
      onAdd() {
        const group = document.createElement("div");
        group.className = "mapboxgl-ctrl mapboxgl-ctrl-group";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ruler-ctrl-btn";
        button.title = "Measure distance";
        button.setAttribute("aria-label", "Measure distance");
        button.innerHTML =
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.3 8.7 8.7 21.3a1 1 0 0 1-1.4 0L2.7 16.7a1 1 0 0 1 0-1.4L15.3 2.7a1 1 0 0 1 1.4 0l4.6 4.6a1 1 0 0 1 0 1.4Z"/><path d="m7.5 10.5 2 2"/><path d="m10.5 7.5 2 2"/><path d="m13.5 4.5 2 2"/><path d="m4.5 13.5 2 2"/></svg>';
        button.addEventListener("click", () => {
          setMeasuring((current) => !current);
        });
        rulerButtonRef.current = button;
        group.appendChild(button);
        return group;
      },
      onRemove() {
        rulerButtonRef.current = null;
      },
    };
    map.addControl(new mapboxgl.NavigationControl(), "top-right");
    map.addControl(geolocate, "top-right");
    map.addControl(rulerControl, "top-right");
    map.addControl(new mapboxgl.ScaleControl({ unit: "imperial" }), "bottom-right");

    const ensureCustomLayers = () => {
      // First, so they land under the line work and the survey points.
      for (const sheet of ALL_SHEETS) {
        const url = sheetUrlsRef.current[sheet.path];
        if (!url || map.getSource(sheet.source)) continue;
        map.addSource(sheet.source, {
          type: "image",
          url,
          coordinates: sheet.coords,
        });
        map.addLayer({
          id: sheet.layer,
          type: "raster",
          source: sheet.source,
          layout: {
            visibility: (
              sheet.set === "forcemain"
                ? showForcemainRef.current
                : showSheetsRef.current
            )
              ? "visible"
              : "none",
          },
          paint: { "raster-opacity": 0.85, "raster-fade-duration": 0 },
        });
      }

      if (!map.getSource(BOUNDARY_SOURCE)) {
        map.addSource(BOUNDARY_SOURCE, {
          type: "geojson",
          data: miramarBoundary as GeoJSONSourceSpecification["data"],
        });
        map.addLayer({
          id: BOUNDARY_LAYER,
          type: "line",
          source: BOUNDARY_SOURCE,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#7551c2",
            "line-width": 2.5,
            "line-dasharray": [3, 2],
          },
        });
      }

      if (!map.getSource(CENTERLINE_SOURCE)) {
        map.addSource(CENTERLINE_SOURCE, {
          type: "vector",
          url: CENTERLINE_TILESET,
        });
        map.addLayer({
          id: CENTERLINE_LAYER,
          type: "line",
          source: CENTERLINE_SOURCE,
          "source-layer": CENTERLINE_SOURCE_LAYER,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#9ca3af",
            "line-width": 1,
            "line-dasharray": [3, 3],
          },
        });
      }

      if (!map.getSource(CENTERLINE2_SOURCE)) {
        map.addSource(CENTERLINE2_SOURCE, {
          type: "vector",
          url: CENTERLINE2_TILESET,
        });
        map.addLayer({
          id: CENTERLINE2_LAYER,
          type: "line",
          source: CENTERLINE2_SOURCE,
          "source-layer": CENTERLINE2_SOURCE_LAYER,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#9ca3af",
            "line-width": 1,
            "line-dasharray": [3, 3],
          },
        });
      }

      if (!map.getSource(VALVE_SOURCE)) {
        map.addSource(VALVE_SOURCE, { type: "vector", url: VALVE_TILESET });
        map.addLayer({
          id: VALVE_LAYER,
          type: "line",
          source: VALVE_SOURCE,
          "source-layer": VALVE_SOURCE_LAYER,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#7eb6e8", "line-width": 1 },
        });
      }

      if (!map.getSource(FITTING_SOURCE)) {
        map.addSource(FITTING_SOURCE, {
          type: "vector",
          url: FITTING_TILESET,
        });
        map.addLayer({
          id: FITTING_LAYER,
          type: "line",
          source: FITTING_SOURCE,
          "source-layer": FITTING_SOURCE_LAYER,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#7eb6e8", "line-width": 1 },
        });
      }

      if (!map.getSource(STATION_POINT_SOURCE)) {
        map.addSource(STATION_POINT_SOURCE, {
          type: "vector",
          url: STATION_POINT_TILESET,
        });
        // Hollow, so the line it marks still shows through the middle.
        map.addLayer({
          id: STATION_POINT_LAYER,
          type: "circle",
          source: STATION_POINT_SOURCE,
          "source-layer": STATION_POINT_SOURCE_LAYER,
          paint: {
            "circle-radius": 1,
            "circle-opacity": 0,
            "circle-stroke-color": "#7eb6e8",
            "circle-stroke-width": 1,
          },
        });
      }

      if (!map.getSource(STATION_SOURCE)) {
        map.addSource(STATION_SOURCE, {
          type: "vector",
          url: STATION_TILESET,
        });
        map.addLayer({
          id: STATION_LAYER,
          type: "line",
          source: STATION_SOURCE,
          "source-layer": STATION_SOURCE_LAYER,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#b7bcc5", "line-width": 1 },
        });
        map.addLayer({
          id: STATION_HIT_LAYER,
          type: "line",
          source: STATION_SOURCE,
          "source-layer": STATION_SOURCE_LAYER,
          paint: { "line-color": "#000", "line-width": 12, "line-opacity": 0 },
        });
      }

      if (!map.getSource(LOCATION_SOURCE)) {
        map.addSource(LOCATION_SOURCE, {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: LOCATION_LAYER,
          type: "circle",
          source: LOCATION_SOURCE,
          paint: {
            "circle-radius": 5,
            "circle-color": ["coalesce", ["get", "color"], SAVED_COLOR],
            "circle-stroke-width": 1.5,
            "circle-stroke-color": "#fff",
          },
        });
      }

      if (!map.getSource(RULER_SOURCE)) {
        map.addSource(RULER_SOURCE, {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: RULER_LINE_LAYER,
          type: "line",
          source: RULER_SOURCE,
          filter: ["==", ["geometry-type"], "LineString"],
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": RULER_COLOR,
            "line-width": 2.5,
            "line-dasharray": [2, 2],
          },
        });
        map.addLayer({
          id: RULER_POINTS_LAYER,
          type: "circle",
          source: RULER_SOURCE,
          filter: ["==", ["geometry-type"], "Point"],
          paint: {
            "circle-radius": 4.5,
            "circle-color": "#fff",
            "circle-stroke-width": 2,
            "circle-stroke-color": RULER_COLOR,
          },
        });
      }

      syncLocationSource(map, locationsRef.current, typeDetailsRef.current);
      syncRulerSource(map, rulerPointsRef.current);
    };

    const hoverPopup = new mapboxgl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 10,
      maxWidth: "240px",
      className: "location-hover-popup",
    });

    const showHoverPopup = (event: mapboxgl.MapLayerMouseEvent) => {
      if (measuringRef.current) {
        hoverPopup.remove();
        return;
      }
      const feature = event.features?.[0] as
        | {
            geometry?: { type?: string; coordinates?: [number, number] };
            properties?: Record<string, unknown>;
          }
        | undefined;
      if (!feature?.properties) return;

      const wrap = document.createElement("div");
      wrap.className = "location-hover";
      const rows: Array<[string, string]> = [
        ["Date", String(feature.properties.date || "—")],
        ["Time", String(feature.properties.time || "—")],
        [
          "Track",
          feature.properties.track != null && feature.properties.track !== ""
            ? String(feature.properties.track)
            : "—",
        ],
        ["Category", String(feature.properties.category || "—")],
        ["Type", String(feature.properties.type || "—")],
      ];
      for (const [label, value] of rows) {
        const row = document.createElement("div");
        row.className = "location-hover__row";
        const k = document.createElement("span");
        k.className = "location-hover__label";
        k.textContent = label;
        const v = document.createElement("span");
        v.className = "location-hover__value";
        v.textContent = value;
        row.append(k, v);
        wrap.appendChild(row);
      }

      const coords =
        feature.geometry?.type === "Point" &&
        Array.isArray(feature.geometry.coordinates)
          ? feature.geometry.coordinates
          : ([event.lngLat.lng, event.lngLat.lat] as [number, number]);

      hoverPopup.setLngLat(coords).setDOMContent(wrap).addTo(map);
    };

    map.on("load", () => {
      ensureCustomLayers();

      map.on("mouseenter", LOCATION_LAYER, (event) => {
        if (!measuringRef.current) {
          map.getCanvas().style.cursor = "pointer";
        }
        showHoverPopup(event);
      });
      map.on("mousemove", LOCATION_LAYER, showHoverPopup);
      map.on("mouseleave", LOCATION_LAYER, () => {
        map.getCanvas().style.cursor = measuringRef.current
          ? "crosshair"
          : "";
        hoverPopup.remove();
      });
      // A station line carries its chainage in a Text field.
      const showStationPopup = (event: mapboxgl.MapLayerMouseEvent) => {
        if (measuringRef.current) {
          hoverPopup.remove();
          return;
        }
        const feature = event.features?.[0] as
          | { properties?: Record<string, unknown> }
          | undefined;
        const text = feature?.properties
          ? String(feature.properties.Text ?? "").trim()
          : "";
        if (!text) {
          hoverPopup.remove();
          return;
        }
        const wrap = document.createElement("div");
        wrap.className = "location-hover";
        const row = document.createElement("div");
        row.className = "location-hover__row";
        const k = document.createElement("span");
        k.className = "location-hover__label";
        k.textContent = "Station";
        const v = document.createElement("span");
        v.className = "location-hover__value";
        v.textContent = text;
        row.append(k, v);
        wrap.appendChild(row);
        hoverPopup.setLngLat(event.lngLat).setDOMContent(wrap).addTo(map);
      };

      map.on("mouseenter", STATION_HIT_LAYER, (event) => {
        if (!measuringRef.current) {
          map.getCanvas().style.cursor = "pointer";
        }
        showStationPopup(event);
      });
      map.on("mousemove", STATION_HIT_LAYER, showStationPopup);
      map.on("mouseleave", STATION_HIT_LAYER, () => {
        map.getCanvas().style.cursor = measuringRef.current
          ? "crosshair"
          : "";
        hoverPopup.remove();
      });

      map.on("click", LOCATION_LAYER, (event) => {
        hoverPopup.remove();
        if (measuringRef.current) {
          setRulerPoints((current) => [
            ...current,
            { lat: event.lngLat.lat, lng: event.lngLat.lng },
          ]);
          return;
        }
        const feature = event.features?.[0] as
          | { properties?: Record<string, unknown> }
          | undefined;
        const id = feature?.properties?.id;
        if (typeof id === "string" && id) {
          setPopupState({ id, container: document.createElement("div") });
        }
      });

      setMapReady(true);
    });

    map.on("style.load", () => {
      ensureCustomLayers();
    });

    map.on("click", (event) => {
      if (measuringRef.current) {
        const onExisting = map
          .queryRenderedFeatures(event.point, { layers: [LOCATION_LAYER] })
          .length;
        if (!onExisting) {
          setRulerPoints((current) => [
            ...current,
            { lat: event.lngLat.lat, lng: event.lngLat.lng },
          ]);
        }
        return;
      }
      const onExisting = map
        .queryRenderedFeatures(event.point, { layers: [LOCATION_LAYER] })
        .length;
      if (onExisting) return;
      setPoint({ lat: event.lngLat.lat, lng: event.lngLat.lng });
    });

    // Once the user moves the map, its view is theirs to keep.
    let userMoved = false;
    const markMoved = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) userMoved = true;
    };
    map.on("dragstart", markMoved);
    map.on("zoomstart", markMoved);
    map.on("rotatestart", markMoved);
    geolocate.on("geolocate", () => {
      userMoved = true;
    });

    const syncScrollbarsFromMap = () => {
      const root = scrollRootRef.current;
      if (!root) return;
      const maxX = root.scrollWidth - root.clientWidth;
      const maxY = root.scrollHeight - root.clientHeight;
      if (maxX <= 0 && maxY <= 0) return;

      const center = map.getCenter();
      const [minLng, maxLng] = SCROLL_LNG_RANGE;
      const [minLat, maxLat] = SCROLL_LAT_RANGE;
      const xRatio = Math.min(
        1,
        Math.max(0, (center.lng - minLng) / (maxLng - minLng))
      );
      const yRatio = Math.min(
        1,
        Math.max(0, (maxLat - center.lat) / (maxLat - minLat))
      );

      const nextLeft = xRatio * maxX;
      const nextTop = yRatio * maxY;
      // Moving a scrollbar by less than a pixel only buys an echo.
      if (
        Math.abs(root.scrollLeft - nextLeft) < 1 &&
        Math.abs(root.scrollTop - nextTop) < 1
      ) {
        return;
      }
      programmaticScrollAtRef.current = performance.now();
      root.scrollLeft = nextLeft;
      root.scrollTop = nextTop;
    };

    map.on("move", syncScrollbarsFromMap);
    map.on("load", syncScrollbarsFromMap);

    // The canvas is sized when the map is built; without this it keeps that
    // first size and leaves the rest of the container blank. Re-fitting after
    // a resize keeps the corridor framed while the layout settles, and the
    // userMoved guard stops it snapping back once someone has panned away.
    const resizeObserver = new ResizeObserver(() => {
      map.resize();
      if (!userMoved) {
        map.fitBounds(CENTERLINE2_BOUNDS, { padding: 24, duration: 0 });
      }
      syncScrollbarsFromMap();
    });
    resizeObserver.observe(container);

    mapRef.current = map;

    return () => {
      hoverPopup.remove();
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Live Location01 records. observeQuery() is the shorter call, but its
  // message ingestion throws "Cannot read properties of null (reading 'id')"
  // on every create, so list once and track the three events directly.
  useEffect(() => {
    let active = true;

    const upsert = (item: Location) =>
      setLocations((current) => {
        const index = current.findIndex((entry) => entry.id === item.id);
        if (index === -1) return [...current, item];
        const next = current.slice();
        next[index] = item;
        return next;
      });

    // A list call returns one page - 100 rows when no limit is given - so
    // page to the end; otherwise the map and the History tab quietly stop
    // at the first hundred points.
    void (async () => {
      const all: Location[] = [];
      let nextToken: string | null | undefined = undefined;
      do {
        const res: {
          data: Location[] | null;
          nextToken?: string | null;
        } = await client.models.Location01.list({ limit: 1000, nextToken });
        if (!active) return;
        if (res.data?.length) all.push(...res.data);
        nextToken = res.nextToken;
      } while (nextToken);
      setLocations((current) => {
        const byId = new Map(current.map((entry) => [entry.id, entry]));
        all.forEach((entry) => byId.set(entry.id, entry));
        return [...byId.values()];
      });
    })();

    const subscriptions = [
      client.models.Location01.onCreate().subscribe({ next: upsert }),
      client.models.Location01.onUpdate().subscribe({ next: upsert }),
      client.models.Location01.onDelete().subscribe({
        next: (item) =>
          setLocations((current) =>
            current.filter((entry) => entry.id !== item.id)
          ),
      }),
    ];

    return () => {
      active = false;
      subscriptions.forEach((subscription) => subscription.unsubscribe());
    };
  }, []);

  // Category rows suggest values for the required category field.
  useEffect(() => {
    let active = true;
    const load = () =>
      client.models.Category.list({ limit: 1000 }).then(({ data }) => {
        if (!active || !data) return;
        const seen = new Set<string>();
        const rows = data
          .filter((row) => {
            const name = (row.category ?? "").trim();
            if (!name || seen.has(name)) return false;
            seen.add(name);
            return true;
          })
          .sort(compareCategories);
        setCategories(rows);
      });

    load();

    // A row added in the console should appear without reloading the page.
    const subscriptions = [
      client.models.Category.onCreate().subscribe({ next: () => load() }),
      client.models.Category.onUpdate().subscribe({ next: () => load() }),
      client.models.Category.onDelete().subscribe({ next: () => load() }),
    ];

    return () => {
      active = false;
      subscriptions.forEach((item) => item.unsubscribe());
    };
  }, []);

  // TypeDetail rows fill the Type dropdown (fetched with live schema fields so geometry/shape are always included).
  useEffect(() => {
    let active = true;
    const load = () =>
      listAllLiveGraphqlRows<TypeDetailRow>("TypeDetail", "listTypeDetails", () =>
        client.models.TypeDetail.list({ limit: 1000 }).then(
          ({ data }) => data ?? []
        )
      ).then((data) => {
        if (!active || !data) return;
        const rows = [...data].sort((a, b) =>
          (a.taskNumber ?? "")
            .trim()
            .localeCompare((b.taskNumber ?? "").trim(), undefined, {
              numeric: true,
            })
        );
        setTypeDetails(rows);
      });

    void load();

    const subscriptions = [
      client.models.TypeDetail.onCreate().subscribe({ next: () => void load() }),
      client.models.TypeDetail.onUpdate().subscribe({ next: () => void load() }),
      client.models.TypeDetail.onDelete().subscribe({ next: () => void load() }),
    ];

    return () => {
      active = false;
      subscriptions.forEach((item) => item.unsubscribe());
    };
  }, []);

  // Date table rows for the Date tab.
  useEffect(() => {
    const dateModel = client.models.Date;
    if (!dateModel) return;

    let active = true;
    const load = () =>
      dateModel.list({ limit: 1000 }).then(({ data }) => {
        if (!active || !data) return;
        setDateRows(data);
      });

    load();

    const subscriptions = [
      dateModel.onCreate().subscribe({ next: () => load() }),
      dateModel.onUpdate().subscribe({ next: () => load() }),
      dateModel.onDelete().subscribe({ next: () => load() }),
    ];

    return () => {
      active = false;
      subscriptions.forEach((item) => item.unsubscribe());
    };
  }, []);

  // Equipment table rows for the Equipment tab.
  useEffect(() => {
    const equipmentModel = client.models.Equipment;
    if (!equipmentModel) return;

    let active = true;
    const load = () =>
      equipmentModel.list({ limit: 1000 }).then(({ data }) => {
        if (!active || !data) return;
        const rows = [...data].sort((a, b) =>
          (a.EquipmentID ?? "").localeCompare(
            b.EquipmentID ?? "",
            undefined,
            { numeric: true }
          )
        );
        setEquipmentRows(rows);
      });

    load();

    const subscriptions = [
      equipmentModel.onCreate().subscribe({ next: () => load() }),
      equipmentModel.onUpdate().subscribe({ next: () => load() }),
      equipmentModel.onDelete().subscribe({ next: () => load() }),
    ];

    return () => {
      active = false;
      subscriptions.forEach((item) => item.unsubscribe());
    };
  }, []);

  // Keep Track table rows continuously live with AppSync subscriptions,
  // tab-switch/focus refresh, and polling (catches direct DynamoDB / Lambda writes).
  const trackSyncInFlightRef = useRef(false);
  const trackSyncPendingRef = useRef(false);
  const syncTrackRows = useCallback(async () => {
    if (trackSyncInFlightRef.current) {
      trackSyncPendingRef.current = true;
      return;
    }

    trackSyncInFlightRef.current = true;
    try {
      do {
        trackSyncPendingRef.current = false;
        const trackModel = client.models.Track;
        const collected = await listAllLiveGraphqlRows<TrackRow>(
          "Track",
          "listTracks",
          trackModel
            ? async () => {
                const items: TrackRow[] = [];
                let nextToken: string | null | undefined = undefined;
                do {
                  const res: {
                    data: TrackRow[];
                    nextToken?: string | null;
                    errors?: Array<{ message: string }>;
                  } = await trackModel.list({ limit: 1000, nextToken });
                  if (res.errors?.length) return items;
                  if (res.data?.length) items.push(...res.data);
                  nextToken = res.nextToken;
                } while (nextToken);
                return items;
              }
            : undefined
        );

        const sorted = sortTrackRows(collected);
        setTrackRows((current) =>
          areTrackRowsEqual(current, sorted) ? current : sorted
        );
      } while (trackSyncPendingRef.current);
    } catch {
      // Ignore transient network errors; next poll/event will retry.
    } finally {
      trackSyncInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    let active = true;
    const trackModel = client.models.Track;

    const upsertTrack = (item: TrackRow) => {
      if (!active || !item?.id) return;
      setTrackRows((current) => {
        const idx = current.findIndex((row) => row.id === item.id);
        const next =
          idx === -1
            ? [...current, item]
            : current.map((row, i) => (i === idx ? item : row));
        return sortTrackRows(next);
      });
      void syncTrackRows();
    };

    const removeTrack = (item: TrackRow) => {
      if (!active || !item?.id) return;
      setTrackRows((current) => current.filter((row) => row.id !== item.id));
      void syncTrackRows();
    };

    void syncTrackRows();

    const subscriptions = trackModel
      ? [
          trackModel.onCreate().subscribe({
            next: upsertTrack,
            error: () => undefined,
          }),
          trackModel.onUpdate().subscribe({
            next: upsertTrack,
            error: () => undefined,
          }),
          trackModel.onDelete().subscribe({
            next: removeTrack,
            error: () => undefined,
          }),
        ]
      : [];

    const handleWake = () => {
      if (document.visibilityState === "visible") {
        void syncTrackRows();
      }
    };

    window.addEventListener("focus", handleWake);
    window.addEventListener("online", handleWake);
    document.addEventListener("visibilitychange", handleWake);

    return () => {
      active = false;
      subscriptions.forEach((item) => item.unsubscribe());
      window.removeEventListener("focus", handleWake);
      window.removeEventListener("online", handleWake);
      document.removeEventListener("visibilitychange", handleWake);
    };
  }, [syncTrackRows]);

  const showingTracks = activeTab === "track" || activeTab === "tracklist";

  /**
   * The task each track belongs to. A Track row does not record it - the
   * link lives in the points, where a track's task is whichever of them
   * sets its shape, fittings and valves riding on the run not counting.
   * That rule is the computation's own, so the same function answers it
   * here and the list shows the task a track was actually credited to.
   */
  const taskByTrack = useMemo(() => {
    const out = new Map<number, TypeDetailRow>();
    if (!locations.length || !typeDetails.length) return out;
    const byId = new Map(typeDetails.map((row) => [row.id, row]));
    for (const rec of evaluateTrackCompute(locations, typeDetails)
      .computedTracks) {
      const td = rec.typeDetailId ? byId.get(rec.typeDetailId) : undefined;
      if (td) out.set(rec.track, td);
    }
    return out;
  }, [locations, typeDetails]);

  useEffect(() => {
    if (showingTracks) {
      void syncTrackRows();
    }

    const intervalMs = showingTracks ? 2500 : 10000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void syncTrackRows();
      }
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [showingTracks, syncTrackRows]);

  // Feed the Location01 layer. Rows without coordinates are left out rather
  // than drawn at (0, 0) in the Gulf of Guinea.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    syncLocationSource(map, locations, typeDetails);
  }, [locations, mapReady, typeDetails]);

  // Switch between Light and Satellite map styles.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (appliedStyleRef.current === mapStyle) return;
    appliedStyleRef.current = mapStyle;
    map.setStyle(MAP_STYLES[mapStyle]);
  }, [mapStyle, mapReady]);

  // Ask the bucket for a signed URL per sheet, once. Existence is checked,
  // so an environment whose bucket is missing a sheet simply shows one fewer
  // rather than offering an overlay that never loads.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // One listing says which sheets this environment actually holds, so
      // the six URLs below are signed locally with nothing else to ask for.
      // Checking each one over the network instead set six storage calls
      // racing for credentials, and most came back 400 before Amplify
      // retried them.
      const found: Record<string, string> = {};
      let present: Set<string>;
      try {
        const listings = await Promise.all([
          list({ path: SHEET_PREFIX }),
          list({ path: FORCEMAIN_PREFIX }),
        ]);
        present = new Set(
          listings.flatMap(({ items }) => items.map((item) => item.path))
        );
      } catch {
        return; // Bucket unreachable: leave the buttons disabled.
      }
      if (cancelled) return;
      for (const sheet of ALL_SHEETS) {
        if (!present.has(sheet.path)) continue;
        try {
          const { url } = await getUrl({
            path: sheet.path,
            options: { expiresIn: 3600 },
          });
          found[sheet.path] = url.toString();
        } catch {
          // Skip this one; the rest still draw.
        }
      }
      if (cancelled) return;
      if (!cancelled) setSheetUrls(found);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Put the sheets on the map once their URLs arrive, and show or hide them.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    let cancelled = false;

    const apply = () => {
      if (cancelled) return;
      // Switching basemap throws the layers away and reloads the style;
      // adding a source to a half-loaded style throws, so wait it out.
      if (!map.isStyleLoaded()) {
        map.once("idle", apply);
        return;
      }
      addSheets(map);
    };
    apply();
    return () => {
      cancelled = true;
      map.off("idle", apply);
    };

    function addSheets(map: mapboxgl.Map) {
    for (const sheet of ALL_SHEETS) {
      const url = sheetUrls[sheet.path];
      if (!url) continue;
      if (!map.getSource(sheet.source)) {
        map.addSource(sheet.source, {
          type: "image",
          url,
          coordinates: sheet.coords,
        });
        map.addLayer(
          {
            id: sheet.layer,
            type: "raster",
            source: sheet.source,
            paint: { "raster-opacity": 0.85, "raster-fade-duration": 0 },
          },
          map.getLayer(BOUNDARY_LAYER) ? BOUNDARY_LAYER : undefined
        );
      }
      if (map.getLayer(sheet.layer)) {
        map.setLayoutProperty(
          sheet.layer,
          "visibility",
          (sheet.set === "forcemain" ? showForcemain : showSheets)
            ? "visible"
            : "none"
        );
      }
    }
    }
  }, [sheetUrls, showSheets, showForcemain, mapReady, mapStyle]);

  // Mark the spot the user clicked until it is saved or dismissed.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    pickedMarkerRef.current?.remove();
    pickedMarkerRef.current = null;

    if (!point) return;

    // Scaled well down: at full size the balloon covers the ground around the
    // spot it marks, which is the part being looked at.
    pickedMarkerRef.current = new mapboxgl.Marker({
      color: PICKED_COLOR,
      scale: 0.4,
    })
      .setLngLat([point.lng, point.lat])
      .addTo(map);

    return () => {
      pickedMarkerRef.current?.remove();
      pickedMarkerRef.current = null;
    };
  }, [point, mapReady]);

  // Reflect ruler mode on the map cursor and control button.
  useEffect(() => {
    const map = mapRef.current;
    if (map && mapReady) {
      map.getCanvas().style.cursor = measuring ? "crosshair" : "";
    }
    rulerButtonRef.current?.classList.toggle("is-active", measuring);
  }, [measuring, mapReady]);

  // Draw the ruler line and vertices on the map.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    syncRulerSource(map, rulerPoints);
  }, [rulerPoints, mapReady]);

  // Open a compact, scrollable attribute editor popup for the clicked point.
  useEffect(() => {
    const map = mapRef.current;
    popupRef.current?.remove();
    popupRef.current = null;

    if (!map || !mapReady || !popupState) {
      return;
    }

    const loc = locationsRef.current.find((item) => item.id === popupState.id);
    if (!loc || !Number.isFinite(loc.lng) || !Number.isFinite(loc.lat)) {
      return;
    }

    const popup = new mapboxgl.Popup({
      offset: 10,
      maxWidth: "260px",
      className: "location-popup-wrapper",
    })
      .setLngLat([loc.lng, loc.lat])
      .setDOMContent(popupState.container)
      .addTo(map);

    popup.on("close", () => {
      setPopupState((current) =>
        current?.id === popupState.id ? null : current
      );
    });

    popupRef.current = popup;

    return () => {
      popup.remove();
      popupRef.current = null;
    };
  }, [popupState, mapReady]);

  async function updateLocationOptionalFields(
    id: string,
    updates: LocationOptionalUpdates
  ): Promise<{ ok: boolean; error?: string }> {
    const { data, errors } = await client.models.Location01.update({
      id,
      ...updates,
    });

    if (errors?.length) {
      return { ok: false, error: errors.map((e) => e.message).join("; ") };
    }

    if (data) {
      setLocations((current) =>
        current.map((item) => (item.id === data.id ? data : item))
      );
    }

    return { ok: true };
  }

  async function deleteLocation(
    id: string,
    track: number
  ): Promise<{ ok: boolean; error?: string }> {
    if (client.models.LocationPhoto) {
      const { data: photoRows } = await client.models.LocationPhoto.list({
        filter: { locationId: { eq: id } },
        limit: 1000,
      });
      if (photoRows?.length) {
        await Promise.all(
          photoRows.map((row) =>
            client.models.LocationPhoto.delete({ id: row.id })
          )
        );
      }
    }

    const { errors } = await client.models.Location01.delete({ id });

    if (errors?.length) {
      return { ok: false, error: errors.map((e) => e.message).join("; ") };
    }

    setLocations((current) => current.filter((item) => item.id !== id));
    await relengthTrack(track);
    return { ok: true };
  }

  /**
   * A point's editor is its map popup, so Edit goes there and opens it
   * rather than growing a second editor for the same fields. The map is
   * only hidden behind the other tabs, never unmounted, so it is still
   * there to fly.
   */
  function editLocationFromHistory(row: Location) {
    setActiveTab("map");
    const map = mapRef.current;
    if (map && Number.isFinite(row.lng) && Number.isFinite(row.lat)) {
      map.flyTo({ center: [row.lng, row.lat], zoom: 19, duration: 700 });
    }
    setPopupState({ id: row.id, container: document.createElement("div") });
  }

  async function handleDeleteLocationRow(row: Location) {
    // A table row is a small target for something this final: the photos
    // go with the point and the rest of the track is measured again.
    const when = `${row.date}${row.time ? ` ${row.time}` : ""}`;
    const ok = window.confirm(
      `Delete the point on track ${row.track} from ${when}?\n\n` +
        "Its photos go with it and the track is re-measured. " +
        "This cannot be undone."
    );
    if (!ok) return;

    setDeletingLocationId(row.id);
    // The record's photo rows go with it, but their files in the bucket
    // have to be cleared here, the way the popup's own Delete does.
    const photos = await loadLocationPhotos(row.id).catch(() => []);
    await Promise.all(
      photos.map((item) => remove({ path: item.path }).catch(() => undefined))
    );
    const result = await deleteLocation(row.id, row.track);
    setDeletingLocationId(null);
    if (!result.ok) {
      setNotice({ kind: "warn", text: result.error ?? "Delete failed." });
    }
  }

  const loadLocationPhotos = useCallback(async (locationId: string) => {
    if (!client.models.LocationPhoto) return [];
    const { data } = await client.models.LocationPhoto.list({
      filter: { locationId: { eq: locationId } },
      limit: 1000,
    });
    return (data ?? []).map((row) => ({
      id: row.id,
      path: row.path,
      comment: row.comment ?? "",
    }));
  }, []);

  const createLocationPhoto = useCallback(
    async (locationId: string, path: string) => {
      if (!client.models.LocationPhoto) return null;
      const { data, errors } = await client.models.LocationPhoto.create({
        locationId,
        path,
        comment: "",
      });
      if (errors?.length || !data) return null;
      return {
        id: data.id,
        path: data.path,
        comment: data.comment ?? "",
      };
    },
    []
  );

  const updateLocationPhotoComment = useCallback(
    async (photoId: string, comment: string) => {
      if (!client.models.LocationPhoto) return;
      await client.models.LocationPhoto.update({
        id: photoId,
        comment: comment || null,
      });
    },
    []
  );

  const deleteLocationPhoto = useCallback(async (photoId: string) => {
    if (!client.models.LocationPhoto) return;
    await client.models.LocationPhoto.delete({ id: photoId });
  }, []);


  /**
   * Re-walks one track in date/time order: the first point is 0 and every
   * later point carries its distance from the point before it. Inserting a
   * point in the middle changes the point after it too, so the whole chain
   * is rewritten rather than just the new row.
   */
  async function relengthTrack(
    track: number,
    savedId?: string
  ): Promise<{ saved: number | null; points: number }> {
    const { data } = await client.models.Location01.list({ limit: 1000 });
    const rows = (data ?? [])
      .filter(
        (row) =>
          row.track === track &&
          Number.isFinite(row.lat) &&
          Number.isFinite(row.lng)
      )
      .sort((a, b) => chainOrder(a).localeCompare(chainOrder(b)));

    let previous: Location | null = null;
    let saved: number | null = null;

    for (const row of rows) {
      const length = previous
        ? Math.round(distanceFeet(previous, row) * 100) / 100
        : 0;
      if (Math.abs((row.length ?? 0) - length) > 0.005) {
        await client.models.Location01.update({ id: row.id, length });
      }
      if (row.id === savedId) saved = length;
      previous = row;
    }

    return { saved, points: rows.length };
  }

  /**
   * Asks the backend which survey station a point is nearest to. The stations
   * live in the function's own bundle, so this is one call rather than
   * anything the browser has to carry.
   *
   * No locationId is passed: the function would write the row itself, but it
   * writes straight to the table, which raises no subscription, so neither
   * this screen nor anyone else's would show the station until a reload. The
   * caller saves it through the API instead.
   */
  async function nearestStationFor(
    lat: number,
    lng: number
  ): Promise<string | null> {
    const res = await runRawGraphql(
      `mutation NearestStation($lat: Float!, $lng: Float!) {
        nearestStation(lat: $lat, lng: $lng) {
          ok
          error
          station
          distanceFt
        }
      }`,
      { lat, lng }
    );

    if (res.errors?.length) return null;
    const payload = res.data?.nearestStation as
      | { ok?: boolean; station?: string | null }
      | null
      | undefined;
    if (!payload?.ok) return null;
    return payload.station ?? null;
  }

  async function saveLocationPoint(payload: {
    date: string;
    time: string | undefined;
    track: number;
    category: string;
    chosenType: string;
    lat: number;
    lng: number;
    width: number | null;
    diameter: number | null;
  }) {
    setSaving(true);
    setNotice(null);
    const { data: saved, errors } = await client.models.Location01.create({
      date: payload.date,
      time: payload.time,
      track: payload.track,
      category: payload.category,
      type: payload.chosenType,
      width: payload.width,
      diameter: payload.diameter,
      // Replaced below by the distance from the previous point in the track.
      length: 0,
      lat: payload.lat,
      lng: payload.lng,
      username: signedInUser,
    });

    if (errors?.length) {
      setSaving(false);
      setNotice({ kind: "warn", text: errors.map((e) => e.message).join("; ") });
      return;
    }

    const { saved: length, points } = await relengthTrack(
      payload.track,
      saved?.id
    );

    // A point saves whether or not this works: a failure leaves the row
    // without a station rather than losing the point.
    let station: string | null = null;
    if (saved?.id) {
      station = await nearestStationFor(payload.lat, payload.lng);
      if (station) {
        const { errors: stationErrors } =
          await client.models.Location01.update({ id: saved.id, station });
        if (stationErrors?.length) station = null;
      }
    }

    setSaving(false);

    const where =
      length === 0
        ? `Saved as the first point of track ${payload.track}; length 0.`
        : `Saved at ${length?.toFixed(2)} ft from the previous point in track ${payload.track} (${points} points).`;

    setNotice({
      kind: "ok",
      text: station ? `${where} Station ${station}.` : where,
    });
    setPoint(null);
  }

  async function addLocation() {
    if (!point) {
      setNotice({ kind: "warn", text: "Click a point on the map first." });
      return;
    }

    const track = Number(entry.track);
    const selectedType = typeDetails.find((row) => row.id === entry.typeId);
    const missing = [
      !entry.date && "Date",
      !Number.isFinite(track) && "Track",
      !entry.category.trim() && "Category",
      !selectedType && "Type",
    ].filter(Boolean) as string[];

    if (missing.length) {
      setNotice({ kind: "warn", text: `Fill in ${missing.join(", ")} first.` });
      return;
    }

    const chosenType = typeLabel(selectedType!);

    // A pipe names its own size, so the type's text fills in the diameter,
    // and the width when the box was left empty. A width typed by hand is
    // kept: a trench need not be as wide as the pipe is round.
    const diameter = isPipeRow(selectedType, entry.category)
      ? inchesFromTypeText(chosenType)
      : null;

    // A line track is measured as a strip, so its area columns are the run
    // length times this width; without one they compute as zero.
    const typeGeometry = geometryOfType(selectedType);
    const rawWidth = entry.width.trim();
    const parsedWidth = rawWidth === "" ? diameter : Number(rawWidth);

    if (widthNeeded(typeGeometry, entry.category)) {
      if (parsedWidth == null) {
        setNotice({
          kind: "warn",
          text: "Fill in Width first: this type is measured as a strip.",
        });
        return;
      }
      if (!Number.isFinite(parsedWidth) || (parsedWidth as number) <= 0) {
        setNotice({
          kind: "warn",
          text: "Width must be a number greater than 0.",
        });
        return;
      }
    } else if (rawWidth !== "" && !Number.isFinite(parsedWidth)) {
      setNotice({ kind: "warn", text: "Width must be a number." });
      return;
    }

    const exemptCategories = new Set(["fitting", "valve"]);
    const exemptCategoryIds = new Set(
      categories
        .filter((c) =>
          exemptCategories.has((c.category ?? "").trim().toLowerCase())
        )
        .map((c) => c.id)
    );
    const isExemptType =
      exemptCategories.has(entry.category.trim().toLowerCase()) ||
      exemptCategories.has((selectedType!.category ?? "").trim().toLowerCase()) ||
      (!!selectedType!.categoryId &&
        exemptCategoryIds.has(selectedType!.categoryId));

    if (!isExemptType) {
      const mismatch = locations.find(
        (row) =>
          row.track === track &&
          !exemptCategories.has((row.category ?? "").trim().toLowerCase()) &&
          row.type !== chosenType
      );
      if (mismatch) {
        setNotice({
          kind: "warn",
          text: `Track ${track} already uses type "${mismatch.type}". Select the same type for this track (unless Category is Fitting or Valve).`,
        });
        return;
      }
    }

    const payload = {
      date: entry.date,
      time: toAwsTime(entry.time),
      track,
      category: entry.category.trim(),
      chosenType,
      lat: point.lat,
      lng: point.lng,
      width: parsedWidth,
      diameter,
    };

    if (!client.models.Date) {
      await saveLocationPoint(payload);
      return;
    }

    const dateLookup = await dateRecordExists(entry.date);

    if (dateLookup.error) {
      setNotice({ kind: "warn", text: dateLookup.error });
      return;
    }

    if (!dateLookup.exists) {
      setPendingDatePrompt(payload);
      return;
    }

    await saveLocationPoint(payload);
  }

  /**
   * Brings a day's photos in line with the form: uploads the new files,
   * deletes the saved ones the user removed, and stores the resulting list
   * of paths on the record. Returns an error message if anything failed.
   */
  async function syncDatePhotos(
    dateId: string,
    previous: ReadonlyArray<string>,
    changes: DatePhotoChanges
  ): Promise<string | null> {
    const kept = new Set(changes.kept);
    const dropped = previous.filter((path) => !kept.has(path));
    if (changes.added.length === 0 && dropped.length === 0) return null;

    const problems: string[] = [];
    const stamp = Date.now();
    const uploaded = await Promise.allSettled(
      changes.added.map(async (file, index) => {
        const safe = file.name.replace(/[^\w.-]+/g, "_");
        const path = `daily-photos/${dateId}/${stamp}-${index}-${safe}`;
        await uploadData({
          path,
          data: file,
          options: { contentType: file.type || undefined },
        }).result;
        return path;
      })
    );
    const added: string[] = [];
    for (const result of uploaded) {
      if (result.status === "fulfilled") added.push(result.value);
      else problems.push(`Upload failed: ${String(result.reason)}`);
    }

    const { errors } = await client.models.Date.update({
      id: dateId,
      photos: [...changes.kept, ...added],
    });
    if (errors?.length) {
      problems.push(errors.map((e) => e.message).join("; "));
    } else {
      // Only once the record no longer points at them.
      await Promise.allSettled(dropped.map((path) => remove({ path })));
    }
    return problems.length > 0 ? problems.join(" | ") : null;
  }

  async function handleSaveNewDate(
    values: DateRecordInput,
    photos: DatePhotoChanges
  ): Promise<{ ok: boolean; error?: string }> {
    const { data, errors } = await client.models.Date.create(values);
    if (errors?.length || !data) {
      return {
        ok: false,
        error: errors?.map((e) => e.message).join("; ") ?? "Not saved.",
      };
    }
    const photoError = await syncDatePhotos(data.id, [], photos);
    if (photoError) {
      // The day itself is saved; say so rather than inviting a second save
      // that would create a duplicate day.
      window.alert(`The day was saved, but some photos were not: ${photoError}`);
    }
    const payload = pendingDatePrompt;
    setPendingDatePrompt(null);
    if (payload) {
      await saveLocationPoint(payload);
    }
    return { ok: true };
  }

  async function handleUpdateDateRow(
    values: DateRecordInput,
    photos: DatePhotoChanges
  ): Promise<{ ok: boolean; error?: string }> {
    if (!editingDateRow) return { ok: false, error: "No row selected." };
    const { data, errors } = await client.models.Date.update({
      id: editingDateRow.id,
      ...values,
    });
    if (errors?.length) {
      return { ok: false, error: errors.map((e) => e.message).join("; ") };
    }
    const photoError = await syncDatePhotos(
      editingDateRow.id,
      (editingDateRow.photos ?? []).filter((p): p is string => !!p),
      photos
    );
    if (photoError) return { ok: false, error: photoError };
    const { data: fresh } = await client.models.Date.get({
      id: editingDateRow.id,
    });
    const latest = fresh ?? data;
    if (latest) {
      setDateRows((current) =>
        current.map((item) => (item.id === latest.id ? latest : item))
      );
    }
    setEditingDateRow(null);
    return { ok: true };
  }

  async function handleDeleteDateRow(id: string) {
    setDeletingDateId(id);
    // Nothing cascades on the backend, so the day's usage rows are cleared
    // here; left behind they would be unreachable rows pointing at no date.
    const usageModel = client.models.EquipmentUsage;
    if (usageModel) {
      await Promise.all(
        (usageByDate[id] ?? []).map((item) =>
          usageModel
            .delete({ dateId: item.dateId, equipmentId: item.equipmentId })
            .catch(() => undefined)
        )
      );
    }
    for (const kind of ["contractor", "subcontractor"] as const) {
      const model = workforceModel(kind);
      if (!model) continue;
      await Promise.all(
        (workforceByDate[kind][id] ?? []).map((item) =>
          model.delete({ id: item.id }).catch(() => undefined)
        )
      );
    }
    const doomedRow = dateRows.find((item) => item.id === id);
    const { errors } = await client.models.Date.delete({ id });
    if (!errors?.length) {
      await Promise.allSettled(
        (doomedRow?.photos ?? [])
          .filter((p): p is string => !!p)
          .map((path) => remove({ path }))
      );
    }
    setDeletingDateId(null);
    if (!errors?.length) {
      setDateRows((current) => current.filter((item) => item.id !== id));
    }
  }

  // Every usage row in one pass. There is one row per machine per day, so
  // this stays small; if it ever stops being small, it wants an index query
  // on dateId instead.
  useEffect(() => {
    const usageModel = client.models.EquipmentUsage;
    if (!usageModel) return;

    let cancelled = false;
    const load = () =>
      usageModel.list({ limit: 1000 }).then(({ data }) => {
        if (cancelled || !data) return;
        const grouped: Record<string, UsageRow[]> = {};
        for (const item of data) {
          (grouped[item.dateId] ??= []).push(item);
        }
        setUsageByDate(grouped);
      });

    void load();
    const subs = [
      usageModel.onCreate().subscribe({ next: () => void load() }),
      usageModel.onUpdate().subscribe({ next: () => void load() }),
      usageModel.onDelete().subscribe({ next: () => void load() }),
    ];
    return () => {
      cancelled = true;
      subs.forEach((sub) => sub.unsubscribe());
    };
  }, []);

  // Both work force tables, loaded and kept live the same way as usage.
  useEffect(() => {
    let cancelled = false;
    const subs: { unsubscribe: () => void }[] = [];
    for (const kind of ["contractor", "subcontractor"] as const) {
      const model = workforceModel(kind);
      if (!model) continue;
      const load = () =>
        model.list({ limit: 1000 }).then(({ data }) => {
          if (cancelled || !data) return;
          const grouped: Record<string, WorkforceRow[]> = {};
          for (const item of data) {
            (grouped[item.dateId] ??= []).push(item);
          }
          // Oldest first, so lines reopen in the order they were entered.
          for (const list of Object.values(grouped)) {
            list.sort((a, b) =>
              (a.createdAt ?? "").localeCompare(b.createdAt ?? "")
            );
          }
          setWorkforceByDate((current) => ({ ...current, [kind]: grouped }));
        });
      void load();
      subs.push(
        model.onCreate().subscribe({ next: () => void load() }),
        model.onUpdate().subscribe({ next: () => void load() }),
        model.onDelete().subscribe({ next: () => void load() })
      );
    }
    return () => {
      cancelled = true;
      subs.forEach((sub) => sub.unsubscribe());
    };
  }, []);

  /** The Date table's work force cell: total labor, or a dash if none. */
  function workforceSummary(kind: WorkforceKind, dateId: string) {
    const rows = workforceByDate[kind][dateId];
    if (!rows || rows.length === 0) return "\u2014";
    const total = rows.reduce((sum, row) => sum + (row.NumberofLabor ?? 0), 0);
    return `${total} labor \u00b7 ${rows.length} line${rows.length === 1 ? "" : "s"}`;
  }

  /**
   * Writes the form's lines for the day: new lines are created, kept lines
   * updated, and saved lines the user removed are deleted.
   */
  async function handleSaveWorkforce(lines: WorkforceLine[]) {
    if (!workforceEdit) return;
    const { kind, row } = workforceEdit;
    const model = workforceModel(kind);
    if (!model) {
      setWorkforceError("The work force tables are not deployed yet.");
      return;
    }

    setSavingWorkforce(true);
    setWorkforceError(null);
    const problems: string[] = [];
    const note = (errors?: { message: string }[] | null) => {
      if (errors?.length) problems.push(errors.map((e) => e.message).join("; "));
    };

    const kept = new Set(lines.map((line) => line.id).filter(Boolean));
    for (const item of workforceByDate[kind][row.id] ?? []) {
      if (!kept.has(item.id)) note((await model.delete({ id: item.id })).errors);
    }

    for (const line of lines) {
      const value = Number.parseInt(line.number, 10);
      const fields = {
        NumberofLabor: Number.isFinite(value) ? value : null,
        ClassificationDuties: line.classification.trim() || null,
      };
      const { errors } = line.id
        ? await model.update({ id: line.id, ...fields })
        : await model.create({ dateId: row.id, ...fields });
      note(errors);
    }

    setSavingWorkforce(false);
    if (problems.length > 0) {
      setWorkforceError(problems.join(" | "));
      return;
    }
    setWorkforceEdit(null);
  }

  /**
   * What the Date table shows in its Equipment column. A day with no rows
   * reads as a dash, which is "nothing recorded" rather than "nothing ran".
   */
  function usageSummary(dateId: string) {
    const rows = usageByDate[dateId];
    if (!rows || rows.length === 0) return "\u2014";
    const used = rows.filter((row) => row.used).length;
    const standby = rows.reduce((sum, row) => sum + (row.standbyhours ?? 0), 0);
    const down = rows.reduce((sum, row) => sum + (row.downhours ?? 0), 0);
    if (used === 0 && standby === 0 && down === 0) {
      return `none of ${rows.length}`;
    }
    const parts = [`${used} worked`];
    if (standby > 0) parts.push(`${standby} h standby`);
    if (down > 0) parts.push(`${down} h down`);
    return parts.join(" \u00b7 ");
  }

  /**
   * Saves the machines listed on the form for this day. A machine that was
   * saved before but has been taken off the form is deleted, so the day's
   * record is exactly what the form showed.
   */
  async function handleSaveUsage(entries: UsageEntry[]) {
    const row = usageDateRow;
    const usageModel = client.models.EquipmentUsage;
    if (!row || !usageModel) {
      setUsageError("EquipmentUsage is not deployed yet.");
      return;
    }

    setSavingUsage(true);
    setUsageError(null);

    const existing = new Set(
      (usageByDate[row.id] ?? []).map((item) => item.equipmentId)
    );
    const listed = new Set(entries.map((entry) => entry.equipmentId));
    const problems: string[] = [];

    for (const equipmentId of existing) {
      if (listed.has(equipmentId)) continue;
      const { errors } = await usageModel.delete({
        dateId: row.id,
        equipmentId,
      });
      if (errors?.length) {
        problems.push(errors.map((e) => e.message).join("; "));
      }
    }

    // A blank box is "not recorded", so it is sent as null rather than
    // collapsing to 0, which would read as a measured zero.
    const whole = (raw: string) => {
      const value = Number.parseInt(raw, 10);
      return Number.isFinite(value) ? value : null;
    };

    for (const entry of entries) {
      const payload = {
        dateId: row.id,
        equipmentId: entry.equipmentId,
        used: entry.used,
        standbyhours: whole(entry.standbyHours),
        downhours: whole(entry.downHours),
        comment: entry.comment.trim() || null,
      };
      const { errors } = existing.has(entry.equipmentId)
        ? await usageModel.update(payload)
        : await usageModel.create(payload);
      if (errors?.length) {
        problems.push(errors.map((e) => e.message).join("; "));
      }
    }

    setSavingUsage(false);
    if (problems.length > 0) {
      setUsageError(problems.join(" | "));
      return;
    }
    setUsageDateRow(null);
  }

  /**
   * Machines already on record have no capacity, and the tab had no way to
   * give them one, so the cell is editable in place. It writes on blur
   * rather than on every keystroke.
   */
  async function handleCapacityBlur(row: EquipmentRow) {
    const draft = capacityDrafts[row.id];
    if (draft === undefined) return;
    const next = draft.trim() || null;
    setCapacityDrafts((current) => {
      const rest = { ...current };
      delete rest[row.id];
      return rest;
    });
    if (next === (row.Capacity ?? null)) return;

    const { errors } = await client.models.Equipment.update({
      id: row.id,
      Capacity: next,
    });
    if (errors?.length) {
      setEquipmentError(errors.map((e) => e.message).join("; "));
      return;
    }
    setEquipmentRows((current) =>
      current.map((item) =>
        item.id === row.id ? { ...item, Capacity: next } : item
      )
    );
  }

  async function handleAddEquipment(event: React.FormEvent) {
    event.preventDefault();
    setEquipmentError(null);

    if (!client.models.Equipment) {
      setEquipmentError("Equipment table is not deployed in amplify_outputs.json yet.");
      return;
    }

    const eqId = newEquipmentId.trim();
    const eqName = newEquipmentName.trim();
    const eqCapacity = newEquipmentCapacity.trim();
    if (!eqId && !eqName) {
      setEquipmentError("Enter EquipmentID or Equipment.");
      return;
    }

    setAddingEquipment(true);
    const { data, errors } = await client.models.Equipment.create({
      EquipmentID: eqId || null,
      Equipment: eqName || null,
      Capacity: eqCapacity || null,
    });
    setAddingEquipment(false);

    if (errors?.length) {
      setEquipmentError(errors.map((e) => e.message).join("; "));
      return;
    }

    if (data) {
      setEquipmentRows((current) =>
        [...current.filter((item) => item.id !== data.id), data].sort((a, b) =>
          (a.EquipmentID ?? "").localeCompare(
            b.EquipmentID ?? "",
            undefined,
            { numeric: true }
          )
        )
      );
    }
    setNewEquipmentId("");
    setNewEquipmentName("");
    setNewEquipmentCapacity("");
  }

  async function listAllModelRows<T>(
    listFn: (opts?: {
      limit?: number;
      nextToken?: string | null;
    }) => Promise<{ data: T[]; nextToken?: string | null; errors?: Array<{ message: string }> }>
  ): Promise<T[]> {
    const out: T[] = [];
    let nextToken: string | null | undefined = undefined;
    do {
      const res = await listFn({ limit: 1000, nextToken });
      if (res.errors?.length) {
        throw new Error(res.errors.map((e) => e.message).join("; "));
      }
      if (res.data?.length) out.push(...res.data);
      nextToken = res.nextToken;
    } while (nextToken);
    return out;
  }

  async function fetchAllTypeDetailsLive(): Promise<TypeDetailRow[]> {
    return listAllLiveGraphqlRows<TypeDetailRow>(
      "TypeDetail",
      "listTypeDetails",
      () => listAllModelRows((opts) => client.models.TypeDetail.list(opts))
    );
  }

  async function fetchAllTracksLive(): Promise<TrackRow[]> {
    return listAllLiveGraphqlRows<TrackRow>(
      "Track",
      "listTracks",
      client.models.Track
        ? () => listAllModelRows((opts) => client.models.Track.list(opts))
        : undefined
    );
  }

  async function upsertComputedTracksLive(
    computedTracks: ComputedTrackRecord[],
    preloadedTracks?: TrackRow[]
  ): Promise<void> {
    const liveTrackFields = await getLiveScalarFields("Track");

    if (liveTrackFields && liveTrackFields.length > 0) {
      const allowedInputFields = new Set(
        liveTrackFields.filter(
          (f) =>
            f !== "id" &&
            f !== "__typename" &&
            f !== "createdAt" &&
            f !== "updatedAt"
        )
      );
      const selection = liveTrackFields.join(" ");
      const existingTracks = preloadedTracks ?? (await fetchAllTracksLive());

      const byTrack = new Map<number, TrackRow[]>();
      for (const row of existingTracks) {
        const list = byTrack.get(row.track);
        if (list) list.push(row);
        else byTrack.set(row.track, [row]);
      }

      const activeNums = new Set<number>();
      const ops: Array<Promise<unknown>> = [];

      const buildInput = (rec: ComputedTrackRecord, id?: string) => {
        const candidate: Record<string, unknown> = {
          track: rec.track,
          geometry: rec.geometry,
          numpoint: rec.numpoint,
          unitprice: rec.unitprice,
          width: rec.width,
          quan: rec.quan,
          yd2: rec.yd2,
          totalprice: rec.totalprice,
          ft2: rec.ft2,
          value: rec.value,
          fitting: rec.fitting,
          valve: rec.valve,
          weight: rec.weight,
        };
        const input: Record<string, unknown> = id ? { id } : {};
        for (const [k, v] of Object.entries(candidate)) {
          if (allowedInputFields.has(k)) {
            input[k] = v;
          }
        }
        return input;
      };

      for (const rec of computedTracks) {
        activeNums.add(rec.track);
        const matches = byTrack.get(rec.track) ?? [];
        const primary = matches[0];
        if (primary) {
          ops.push(
            runRawGraphql(
              `mutation UpdateTrackLive($input: UpdateTrackInput!) {
                updateTrack(input: $input) { ${selection} }
              }`,
              { input: buildInput(rec, primary.id) }
            )
          );
          for (const dup of matches.slice(1)) {
            ops.push(
              runRawGraphql(
                `mutation DeleteTrackLive($input: DeleteTrackInput!) {
                  deleteTrack(input: $input) { id }
                }`,
                { input: { id: dup.id } }
              )
            );
          }
        } else {
          ops.push(
            runRawGraphql(
              `mutation CreateTrackLive($input: CreateTrackInput!) {
                createTrack(input: $input) { ${selection} }
              }`,
              { input: buildInput(rec) }
            )
          );
        }
      }

      for (const [tNum, rows] of byTrack.entries()) {
        if (!activeNums.has(tNum)) {
          for (const stale of rows) {
            ops.push(
              runRawGraphql(
                `mutation DeleteTrackLive($input: DeleteTrackInput!) {
                  deleteTrack(input: $input) { id }
                }`,
                { input: { id: stale.id } }
              )
            );
          }
        }
      }

      await Promise.all(ops);
      return;
    }

    if (client.models.Track) {
      const existingTracks =
        preloadedTracks ??
        (await listAllModelRows((opts) => client.models.Track.list(opts)));
      const byTrack = new Map<number, TrackRow[]>();
      for (const row of existingTracks) {
        const list = byTrack.get(row.track);
        if (list) list.push(row);
        else byTrack.set(row.track, [row]);
      }

      const activeNums = new Set<number>();
      const ops: Array<Promise<unknown>> = [];

      for (const rec of computedTracks) {
        activeNums.add(rec.track);
        const matches = byTrack.get(rec.track) ?? [];
        const primary = matches[0];
        if (primary) {
          ops.push(
            client.models.Track.update({
              id: primary.id,
              track: rec.track,
              geometry: rec.geometry,
              numpoint: rec.numpoint,
              unitprice: rec.unitprice,
              width: rec.width,
              quan: rec.quan,
              yd2: rec.yd2,
              totalprice: rec.totalprice,
              fitting: rec.fitting,
              valve: rec.valve,
              weight: rec.weight,
            })
          );
          for (const dup of matches.slice(1)) {
            ops.push(client.models.Track.delete({ id: dup.id }));
          }
        } else {
          ops.push(
            client.models.Track.create({
              track: rec.track,
              geometry: rec.geometry,
              numpoint: rec.numpoint,
              unitprice: rec.unitprice,
              width: rec.width,
              quan: rec.quan,
              yd2: rec.yd2,
              totalprice: rec.totalprice,
              fitting: rec.fitting,
              valve: rec.valve,
              weight: rec.weight,
            })
          );
        }
      }

      for (const [tNum, rows] of byTrack.entries()) {
        if (!activeNums.has(tNum)) {
          for (const stale of rows) {
            ops.push(client.models.Track.delete({ id: stale.id }));
          }
        }
      }

      await Promise.all(ops);
      return;
    }

    const nowIso = new Date().toISOString();
    setTrackRows(
      computedTracks.map((rec) => ({
        id: `local-track-${rec.track}`,
        track: rec.track,
        geometry: rec.geometry,
        numpoint: rec.numpoint,
        unitprice: rec.unitprice,
        width: rec.width,
        quan: rec.quan,
        yd2: rec.yd2,
        totalprice: rec.totalprice,
        fitting: null,
        valve: null,
        weight: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      }))
    );
  }

  async function uploadComputedGeoJson(plan: TrackComputePlan): Promise<string> {
    const summary = `point.json (${plan.pointGeoJson.features.length}), line.json (${plan.lineGeoJson.features.length}), area.json (${plan.areaGeoJson.features.length})`;
    try {
      const pointStr = JSON.stringify(plan.pointGeoJson);
      const lineStr = JSON.stringify(plan.lineGeoJson);
      const areaStr = JSON.stringify(plan.areaGeoJson);

      await Promise.all([
        uploadData({
          path: "locations/point.json",
          data: pointStr,
          options: { contentType: "application/geo+json" },
        }).result,
        uploadData({
          path: "locations/line.json",
          data: lineStr,
          options: { contentType: "application/geo+json" },
        }).result,
        uploadData({
          path: "locations/area.json",
          data: areaStr,
          options: { contentType: "application/geo+json" },
        }).result,
      ]);

      await Promise.allSettled([
        uploadData({
          path: "geojson/point.json",
          data: pointStr,
          options: { contentType: "application/geo+json" },
        }).result,
        uploadData({
          path: "geojson/line.json",
          data: lineStr,
          options: { contentType: "application/geo+json" },
        }).result,
        uploadData({
          path: "geojson/area.json",
          data: areaStr,
          options: { contentType: "application/geo+json" },
        }).result,
      ]);
      return summary;
    } catch {
      return `${summary} (S3 bucket pending deploy)`;
    }
  }

  async function invokeComputeTracksLive(): Promise<{
    unsupported?: boolean;
    parsed?: Record<string, unknown> | null;
    errorMessage?: string;
  }> {
    // Try typed ComputeTracksResult object selection first via live GraphQL
    // (works even when local amplify_outputs.json hasn't added computeTracks yet).
    const typedRes = await runRawGraphql(
      `mutation ComputeTracksLive {
        computeTracks {
          ok
          error
          tracksProcessed
          pointsUpdated
          pointCount
          lineCount
          areaCount
          durationMs
          dateDuplicatesRemoved
          dateDuplicateDates
          dateOrphansRemoved
          dateOrphanDates
          dateError
          filesRemoved
          filesError
          tripCount
          tripsError
          typeDetailUpdated
          typeDetailTasks
          typeDetailPointTasks
          typeDetailAreaTasks
          typeDetailDetails
          typeDetailError
        }
      }`
    );

    if (!typedRes.errors?.length && typedRes.data?.computeTracks != null) {
      const raw = typedRes.data.computeTracks;
      return {
        parsed:
          typeof raw === "string"
            ? (JSON.parse(raw) as Record<string, unknown>)
            : (raw as Record<string, unknown>),
      };
    }

    const typedErrText = (typedRes.errors ?? [])
      .map((e) => e.message)
      .join("; ");

    if (/SubselectionNotAllowed/i.test(typedErrText)) {
      const scalarRes = await runRawGraphql(
        `mutation ComputeTracksScalar { computeTracks }`
      );
      if (!scalarRes.errors?.length && scalarRes.data?.computeTracks != null) {
        const raw = scalarRes.data.computeTracks;
        return {
          parsed:
            typeof raw === "string"
              ? (JSON.parse(raw) as Record<string, unknown>)
              : (raw as Record<string, unknown>),
        };
      }
      const scalarErr = (scalarRes.errors ?? [])
        .map((e) => e.message)
        .join("; ");
      if (
        /serialize|undefined|Unknown field|FieldUndefined|not found|Unauthorized|unavailable/i.test(
          scalarErr
        )
      ) {
        return { unsupported: true };
      }
      return { errorMessage: scalarErr };
    }

    if (
      /serialize|undefined|Unknown field|FieldUndefined|not found|Unauthorized|unavailable/i.test(
        typedErrText
      )
    ) {
      return { unsupported: true };
    }

    return { errorMessage: typedErrText || "Compute mutation failed." };
  }

  /** The two step 0 lines, from whichever side actually did the tidying. */
  /** Step 0's line: the files this run is about to replace. */
  function showFileCleanup(result: {
    filesRemoved: number;
    filesError?: string | null;
  }) {
    setFileCleanup(
      result.filesError
        ? { state: "error", text: `Step 0: GeoJSON files - ${result.filesError}.` }
        : {
            state: "done",
            text: result.filesRemoved
              ? `Step 0: Deleted ${result.filesRemoved} GeoJSON file(s) from the last run.`
              : "Step 0: No GeoJSON files left from an earlier run.",
          }
    );
  }

  /** Step 7's line: the Date table, tidied once everything else is done. */
  function showDateTidy(result: {
    removedDuplicates: number;
    duplicateDates: string[];
    removedOrphans: number;
    orphanDates: string[];
    dateError?: string | null;
  }) {
    const parts: string[] = [];
    if (result.removedDuplicates) {
      parts.push(
        `removed ${result.removedDuplicates} duplicate row(s): ${result.duplicateDates.join(", ")}`
      );
    }
    if (result.removedOrphans) {
      parts.push(
        `removed ${result.removedOrphans} row(s) for ${result.orphanDates.length} date(s) with no point: ${result.orphanDates.join(", ")}`
      );
    }
    setDateCleanup(
      result.dateError
        ? { state: "error", text: `Step 7: Date table - ${result.dateError}.` }
        : parts.length
          ? { state: "done", text: `Step 7: Date table - ${parts.join("; ")}.` }
          : {
              state: "done",
              text: "Step 7: Date table holds one record per surveyed date.",
            }
    );
  }

  /**
   * Step 0 done here, for the fallback path only: the function does its own
   * when it is reachable.
   */
  async function runBrowserStep0() {
    setFileCleanup({
      state: "running",
      text: "Step 0: Deleting the GeoJSON files from the last run…",
    });
    const files = await clearGeneratedGeoJson();
    showFileCleanup({
      filesRemoved: files.removed,
      filesError: files.error ?? null,
    });
  }

  /**
   * Step 7 done here, for the fallback path only: the function does its own
   * when it is reachable. Last, so the table is tidied against the run that
   * has just finished.
   */
  async function runBrowserDateTidy() {
    setDateCleanup({
      state: "running",
      text: "Step 7: Checking the Date table against the points…",
    });
    const cleanup = await tidyDateRows();
    showDateTidy({
      removedDuplicates: cleanup.removedDuplicates,
      duplicateDates: cleanup.duplicateDates,
      removedOrphans: cleanup.removedOrphans,
      orphanDates: cleanup.orphanDates,
      dateError: cleanup.error ?? null,
    });
  }

  async function refreshLocationsAndTracks() {
    const [locRows] = await Promise.all([
      listAllModelRows((opts) => client.models.Location01.list(opts)),
      syncTrackRows(),
    ]);
    setLocations(locRows);
  }

  async function runClientComputeFallback(startedAt: number) {
    // The function could not be reached, so step 0 is done here too.
    await runBrowserStep0();
    setComputeWindow({
      open: true,
      status: "running",
      steps: [
        { state: "running", text: "Step 0: Checking track geometry point counts…" },
        { state: "pending", text: "Step 1: Sorting by Date+Time & computing lengths…" },
        { state: "pending", text: "Step 2: Updating Track geometry, unitPrice & avg width…" },
        { state: "pending", text: "Step 3: Computing Track quantities (point / line / area)…" },
        { state: "pending", text: "Step 4: Saving point.json, line.json & area.json…" },
      ],
    });

    const [allLocations, allTypeDetails] = await Promise.all([
      listAllModelRows((opts) => client.models.Location01.list(opts)),
      fetchAllTypeDetailsLive(),
    ]);

    const plan = evaluateTrackCompute(allLocations, allTypeDetails);
    const restated = restatedByTrack(
      allLocations,
      allTypeDetails,
      plan.computedTracks
    );
    if (!plan.ok) {
      setComputeWindow({
        open: true,
        status: "error",
        steps: [
          { state: "error", text: "Step 0 failed validation:" },
          ...plan.errors.map((errText) => ({
            state: "error" as const,
            text: errText,
          })),
        ],
      });
      return;
    }

    // Step 1: update sequential lengths in Location01.
    setComputeWindow({
      open: true,
      status: "running",
      steps: [
        {
          state: "done",
          text: `Step 0: Validated ${plan.computedTracks.length} track(s).${plan.warnings.length ? ` Note: ${plan.warnings.join(" ")}` : ""}`,
        },
        {
          state: "running",
          text: `Step 1: Updating ${plan.locationLengthUpdates.length} point length(s)…`,
        },
        { state: "pending", text: "Step 2: Updating Track attributes…" },
        { state: "pending", text: "Step 3: Computing Track quantities…" },
        { state: "pending", text: "Step 4: Saving GeoJSON files…" },
      ],
    });

    if (plan.locationLengthUpdates.length > 0) {
      await Promise.all(
        plan.locationLengthUpdates.map((upd) =>
          client.models.Location01.update({
            id: upd.id,
            length: upd.length,
            ...(upd.station !== undefined ? { station: upd.station } : {}),
          })
        )
      );
    }

    // Step 2 & Step 3: upsert Track rows.
    setComputeWindow({
      open: true,
      status: "running",
      steps: [
        {
          state: "done",
          text: `Step 0: Validated ${plan.computedTracks.length} track(s).${plan.warnings.length ? ` Note: ${plan.warnings.join(" ")}` : ""}`,
        },
        {
          state: "done",
          text: `Step 1: Updated ${plan.locationLengthUpdates.length} point length(s).`,
        },
        {
          state: "running",
          text: `Step 2–3: Syncing ${plan.computedTracks.length} Track row(s) & quantities…`,
        },
        { state: "pending", text: "Step 4: Saving GeoJSON files…" },
      ],
    });

    await upsertComputedTracksLive(plan.computedTracks);

    // Step 4: upload point.json, line.json, area.json to Amplify Storage.
    setComputeWindow({
      open: true,
      status: "running",
      steps: [
        {
          state: "done",
          text: `Step 0: Validated ${plan.computedTracks.length} track(s).${plan.warnings.length ? ` Note: ${plan.warnings.join(" ")}` : ""}`,
        },
        {
          state: "done",
          text: `Step 1: Updated ${plan.locationLengthUpdates.length} point length(s).`,
        },
        {
          state: "done",
          text: `Step 2: Updated ${plan.computedTracks.length} Track row(s).`,
          details: plan.computedTracks.map((rec) =>
            describeComputedTrack(rec, restated)
          ),
        },
        {
          state: "done",
          text: `Step 3: Computed quantities for ${plan.computedTracks.length} track(s).`,
        },
        {
          state: "running",
          text: "Step 4: Uploading point.json, line.json & area.json…",
        },
      ],
    });

    const geoSavedNote = await uploadComputedGeoJson(plan);
    await refreshLocationsAndTracks();

    const elapsedMs = Date.now() - startedAt;
    const fallbackSteps: typeof computeWindow.steps = [
        {
          state: "done",
          text: `Step 0: Validated ${plan.computedTracks.length} track(s).${plan.warnings.length ? ` Note: ${plan.warnings.join(" ")}` : ""}`,
        },
        {
          state: "done",
          text: `Step 1: Updated ${plan.locationLengthUpdates.length} point length(s).`,
        },
        {
          state: "done",
          text: `Step 2: Updated ${plan.computedTracks.length} Track row(s).`,
          details: plan.computedTracks.map((rec) =>
            describeComputedTrack(rec, restated)
          ),
        },
        {
          state: "done",
          text: `Step 3: Quantities & prices computed (${elapsedMs} ms).`,
        },
        {
          state: "done",
          text: `Step 4: Saved ${geoSavedNote}.`,
        },
    ];
    setComputeWindow({
      open: true,
      status: "running",
      steps: [
        ...fallbackSteps,
        { state: "running", text: "Step 5: Building trips.json for the animation…" },
      ],
    });
    const tripStep = await runTripStep(allLocations, allTypeDetails);
    setComputeWindow({
      open: true,
      status: "running",
      steps: [
        ...fallbackSteps,
        tripStep,
        {
          state: "running",
          text: "Step 6: Tallying point & area tasks into TypeDetail…",
        },
      ],
    });
    const rollupStep = await runTypeDetailRollupStep(
      allLocations,
      allTypeDetails,
      plan.computedTracks
    );
    setComputeWindow({
      open: true,
      status: "done",
      steps: [...fallbackSteps, tripStep, rollupStep],
    });

    // Step 7, last: the Date table against the points this run used.
    await runBrowserDateTidy();
  }

  /**
   * Step 5: line tracks as deck.gl TripsLayer data. Asks the trip-path
   * Lambda through its endpoint; if that is not deployed or not reachable,
   * builds the same records here from the rows Compute already loaded. The
   * result is saved as trips.json beside the GeoJSON, for the animation app.
   */
  async function runTripStep(
    locRows: Parameters<typeof buildTrips>[0],
    typeDetails: Parameters<typeof buildTrips>[1]
  ): Promise<{ state: "done" | "error"; text: string }> {
    let trips: unknown = null;
    let source = "trip-path Lambda";
    if (TRIPS_ENDPOINT) {
      try {
        const res = await fetch(TRIPS_ENDPOINT, { cache: "no-store" });
        if (res.ok) trips = await res.json();
      } catch {
        // Unreachable: built below instead.
      }
    }
    if (!Array.isArray(trips)) {
      trips = buildTrips(locRows, typeDetails);
      source = "built in the browser";
    }
    const count = (trips as unknown[]).length;
    const body = JSON.stringify(trips);
    try {
      await Promise.all(
        ["locations/trips.json", "geojson/trips.json"].map(
          (path) =>
            uploadData({
              path,
              data: body,
              options: { contentType: "application/json" },
            }).result
        )
      );
    } catch {
      return {
        state: "error",
        text: `Step 5: Built ${count} trip(s) but could not save trips.json.`,
      };
    }
    return {
      state: "done",
      text: `Step 5: Saved trips.json - ${count} line track(s) for the animation (${source}).`,
    };
  }

  /**
   * Step 6: write each task's tally back onto TypeDetail. A point task gets
   * numberOfPoints, an area task gets areainSqYard; a line task is left as
   * step 3 priced it. Only the rows whose number actually moved are written,
   * so a second Compute over unchanged survey data touches nothing.
   */
  async function runTypeDetailRollupStep(
    locRows: Parameters<typeof rollUpTypeDetails>[0],
    typeDetails: Parameters<typeof rollUpTypeDetails>[1],
    computedTracks: Array<{
      track: number;
      typeDetailId?: string | null;
      unitprice?: number | null;
      yd2: number;
      quan: number;
    }>
  ): Promise<{ state: "done" | "error"; text: string; details?: string[] }> {
    const rollups = rollUpTypeDetails(locRows, typeDetails, computedTracks);
    const changed = rollups.filter((r) => r.changed);
    const details = rollups
      .filter((r) => r.tracks.length > 0)
      .map((r) => describeRollup(r));

    if (changed.length === 0) {
      return {
        state: "done",
        text: `Step 6: TypeDetail already current - ${rollups.length} task(s) checked.`,
        details,
      };
    }

    // A track billed by weight still holds step 3's count of pieces. The
    // Track rows were written moments ago, so read back the ids to restate
    // the ones this step weighed.
    const fixes = changed.flatMap((r) => r.trackQuanFixes);
    let idByTrack = new Map<number, string>();
    if (fixes.length > 0 && client.models.Track) {
      const rows = await listAllModelRows((opts) =>
        client.models.Track.list(opts)
      );
      idByTrack = new Map(rows.map((row) => [row.track, row.id]));
    }

    try {
      await Promise.all([
        ...changed
          .filter((r) => r.changedFields.length > 0)
          .map((r) => {
            const patch: Record<string, unknown> = { id: r.id };
            for (const field of r.changedFields) patch[field] = r[field];
            return client.models.TypeDetail.update(
              patch as Parameters<typeof client.models.TypeDetail.update>[0]
            );
          }),
        ...fixes.flatMap((fix) => {
          const id = idByTrack.get(fix.track);
          if (!id) return [];
          return [
            client.models.Track.update({
              id,
              quan: fix.quan,
              totalprice: fix.totalprice,
            }),
          ];
        }),
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "update failed";
      return {
        state: "error",
        text: `Step 6: Could not write TypeDetail totals - ${msg}.`,
        details,
      };
    }

    return {
      state: "done",
      text: `Step 6: Updated ${changed.length} of ${rollups.length} task(s) - quantity and price on every task, plus numberOfPoints on point tasks and areainSqYard on area tasks${fixes.length > 0 ? `, and restated ${fixes.length} track(s) billed by weight` : ""}.`,
      details,
    };
  }

  async function handleCompute() {
    if (computing) return;
    const startedAt = Date.now();
    setComputing(true);
    setNotice(null);
    setComputeWindow({
      open: true,
      status: "running",
      steps: [
        { state: "running", text: "Step 0: Validating track geometry point counts…" },
        { state: "running", text: "Step 1: Computing sequential point lengths…" },
        { state: "running", text: "Step 2–3: Computing Track attributes & quantities…" },
        { state: "running", text: "Step 4: Generating point.json, line.json & area.json…" },
        { state: "pending", text: "Step 5: Building trips.json for the animation…" },
        {
          state: "pending",
          text: "Step 6: Tallying point & area tasks into TypeDetail…",
        },
      ],
    });

    let usedFallback = false;
    try {
      setFileCleanup({
        state: "running",
        text: "Step 0: Deleting the GeoJSON files from the last run…",
      });
      setDateCleanup({
        state: "running",
        text: "Step 7: Checking the Date table against the points…",
      });

      // Both cleanups belong to the function, which does them with the rows
      // it has already scanned - the files first, so step 4 does not delete
      // its own, and the Date table last of all. What comes back is only
      // reported here; the browser repeats the work solely on the fallback
      // path below.
      const liveCall = await invokeComputeTracksLive();
      if (liveCall.unsupported) {
        usedFallback = true;
        await runClientComputeFallback(startedAt);
        return;
      }

      if (liveCall.errorMessage) {
        setComputeWindow({
          open: true,
          status: "error",
          steps: [{ state: "error", text: `Error: ${liveCall.errorMessage}` }],
        });
        return;
      }

      const parsed = liveCall.parsed ?? null;
      if (parsed) {
        const num = (v: unknown) => Number(v ?? 0) || 0;
        const list = (v: unknown) =>
          Array.isArray(v) ? v.map((x) => String(x)) : [];
        const text = (v: unknown) =>
          typeof v === "string" && v.trim() ? v : null;
        showFileCleanup({
          filesRemoved: num(parsed.filesRemoved),
          filesError: text(parsed.filesError),
        });
        showDateTidy({
          removedDuplicates: num(parsed.dateDuplicatesRemoved),
          duplicateDates: list(parsed.dateDuplicateDates),
          removedOrphans: num(parsed.dateOrphansRemoved),
          orphanDates: list(parsed.dateOrphanDates),
          dateError: text(parsed.dateError),
        });
      }

      if (!parsed || parsed.ok === false) {
        const rawErr = String(parsed?.error ?? "Track validation failed.");
        const parts = rawErr
          .split(" | ")
          .map((s) => s.trim())
          .filter(Boolean);
        setComputeWindow({
          open: true,
          status: "error",
          steps: [
            { state: "error", text: "Step 0 failed validation:" },
            ...(parts.length
              ? parts.map((p) => ({ state: "error" as const, text: p }))
              : [{ state: "error" as const, text: rawErr }]),
          ],
        });
        return;
      }

      // The function has done every step. Read back what it wrote - the
      // points for the map, the Track rows for the report - and report
      // that, rather than working any of it out a second time here.
      const [locRows, backendTracks] = await Promise.all([
        listAllModelRows((opts) => client.models.Location01.list(opts)),
        fetchAllTracksLive(),
      ]);
      setLocations(locRows);

      const sortedTracks = sortTrackRows(backendTracks);
      setTrackRows((current) =>
        areTrackRowsEqual(current, sortedTracks) ? current : sortedTracks
      );

      const legacyCounts = (parsed.geoJsonCounts ?? {}) as Record<
        string,
        number
      >;
      const pCount = Number(parsed.pointCount ?? legacyCounts.point ?? 0);
      const lCount = Number(parsed.lineCount ?? legacyCounts.line ?? 0);
      const aCount = Number(parsed.areaCount ?? legacyCounts.area ?? 0);
      const tracksDone = Number(parsed.tracksProcessed ?? 0);
      const ptsUpdated = Number(parsed.pointsUpdated ?? 0);
      const ms = Date.now() - startedAt;

      const mainSteps: typeof computeWindow.steps = [
        { state: "done", text: `Step 0: Validated ${tracksDone} track(s).` },
        {
          state: "done",
          text: `Step 1: Updated ${ptsUpdated} point length(s).`,
        },
        {
          state: "done",
          text: `Step 2–3: Computed ${tracksDone} Track row(s) (${ms} ms).`,
          details: sortedTracks.map(describeTrackRow),
        },
        {
          state: "done",
          text: `Step 4: Saved point.json (${pCount}), line.json (${lCount}), area.json (${aCount}).`,
        },
      ];

      const tripsErr =
        typeof parsed.tripsError === "string" && parsed.tripsError.trim()
          ? parsed.tripsError
          : null;
      const tripCount = Number(parsed.tripCount ?? 0) || 0;
      const tripStep: (typeof computeWindow.steps)[number] = tripsErr
        ? { state: "error", text: `Step 5: trips.json - ${tripsErr}.` }
        : {
            state: "done",
            text: `Step 5: Saved trips.json - ${tripCount} line track(s) for the animation.`,
          };

      const tdErr =
        typeof parsed.typeDetailError === "string" &&
        parsed.typeDetailError.trim()
          ? parsed.typeDetailError
          : null;
      const tdUpdated = Number(parsed.typeDetailUpdated ?? 0) || 0;
      const tdPoint = Number(parsed.typeDetailPointTasks ?? 0) || 0;
      const tdArea = Number(parsed.typeDetailAreaTasks ?? 0) || 0;
      const tdTasks = Number(parsed.typeDetailTasks ?? 0) || tdPoint + tdArea;
      const tdDetails = Array.isArray(parsed.typeDetailDetails)
        ? parsed.typeDetailDetails.map((x) => String(x))
        : [];
      const rollupStep: (typeof computeWindow.steps)[number] = tdErr
        ? {
            state: "error",
            text: `Step 6: Could not write TypeDetail totals - ${tdErr}.`,
            details: tdDetails,
          }
        : {
            state: "done",
            text: tdUpdated
              ? `Step 6: Updated ${tdUpdated} of ${tdTasks} task(s) - quantity and price on every task, plus numberOfPoints on point tasks and areainSqYard on area tasks.`
              : `Step 6: TypeDetail already current - ${tdTasks} task(s) checked (${tdPoint} point, ${tdArea} area).`,
            details: tdDetails,
          };

      setComputeWindow({
        open: true,
        status: "done",
        steps: [...mainSteps, tripStep, rollupStep],
      });
    } catch (err) {
      if (!usedFallback) {
        try {
          await runClientComputeFallback(startedAt);
          return;
        } catch (fallbackErr) {
          const msg =
            fallbackErr instanceof Error
              ? fallbackErr.message
              : err instanceof Error
                ? err.message
                : "Compute failed.";
          setComputeWindow({
            open: true,
            status: "error",
            steps: [{ state: "error", text: `Failed: ${msg}` }],
          });
          return;
        }
      }
      const msg = err instanceof Error ? err.message : "Compute failed.";
      setComputeWindow({
        open: true,
        status: "error",
        steps: [{ state: "error", text: `Failed: ${msg}` }],
      });
    } finally {
      setComputing(false);
    }
  }

  // Category -> TypeDetail. categoryId is the real link; the plain category
  // string is also accepted so rows loaded before the link existed still show.
  const selectedCategoryId = categories.find(
    (row) => (row.category ?? "").trim() === entry.category
  )?.id;

  const visibleTypes = entry.category
    ? typeDetails.filter(
        (row) =>
          (!!row.categoryId && row.categoryId === selectedCategoryId) ||
          (row.category ?? "").trim() === entry.category
      )
    : typeDetails;

  // Fittings come one per size per shape, so the flat list runs long and
  // reads alike all the way down. Grouping them by the main they fit makes
  // the size the first thing chosen. Other categories stay a plain list.
  const typeGroups =
    entry.category.trim().toLowerCase() === "fitting"
      ? groupTypesByDiameter(visibleTypes)
      : null;

  // A line type is billed by its run but measured as a strip, so the point
  // needs a width; so does anything in a category measured that way. Point
  // and area types elsewhere do not, and the box stays hidden.
  const widthRequired = widthNeeded(
    geometryOfType(typeDetails.find((row) => row.id === entry.typeId)),
    entry.category
  );

  const header = (
    <>
      <header className="page__header">
        <div className="page__title-group">
          <h1 className="page__title">West WTP Capacity Expansion and Updates - Offsite Pipeline</h1>
          <hr className="page__rule" />
        </div>
        <div className="page__account">
          <span className="page__account-who" title={signedInAs}>
            {signedInAs}
          </span>
          <button
            type="button"
            className="page__signout"
            onClick={() => signOut()}
          >
            Sign out
          </button>
        </div>
        {logoMissing ? (
          <span className="page__logo page__logo--missing">
            add public/miramar-logo.png
          </span>
        ) : (
          <img
            className="page__logo"
            src="/miramar-logo.png"
            alt="City of Miramar"
            onError={() => setLogoMissing(true)}
          />
        )}
      </header>
      <div className="page__toolbar">
        <div className="page__actions">
          <button
            type="button"
            className="is-toolbar"
            disabled={saving}
            onClick={addLocation}
          >
            {saving ? "Saving…" : "+New"}
          </button>
          <div className="compute-anchor">
            <button
              type="button"
              className="is-toolbar"
              disabled={computing}
              onClick={handleCompute}
            >
              {computing ? "Computing…" : "Compute"}
            </button>
            {computeWindow.open && (
              <div
                className="compute-window"
                role="status"
                aria-live="polite"
                aria-label="Compute progress"
              >
                <div className="compute-window__head">
                  <span
                    className={`compute-window__title compute-window__title--${computeWindow.status}`}
                  >
                    {computeWindow.status === "running"
                      ? "Computing…"
                      : computeWindow.status === "done"
                        ? "Compute Complete"
                        : "Compute Error"}
                  </span>
                  <button
                    type="button"
                    className="compute-window__close"
                    onClick={() =>
                      setComputeWindow((current) => ({
                        ...current,
                        open: false,
                      }))
                    }
                  >
                    Close
                  </button>
                </div>
                <ul className="compute-window__steps">
                  {fileCleanup && (
                    <li
                      className={`compute-window__step compute-window__step--${fileCleanup.state}`}
                    >
                      <span
                        className="compute-window__icon"
                        aria-hidden="true"
                      >
                        {fileCleanup.state === "done"
                          ? "✓"
                          : fileCleanup.state === "error"
                            ? "✗"
                            : "⟳"}
                      </span>
                      <span>{fileCleanup.text}</span>
                    </li>
                  )}
                  {computeWindow.steps.map((step, index) => (
                    <li
                      key={index}
                      className={`compute-window__step compute-window__step--${step.state}`}
                    >
                      <span
                        className="compute-window__icon"
                        aria-hidden="true"
                      >
                        {step.state === "done"
                          ? "✓"
                          : step.state === "error"
                            ? "✗"
                            : step.state === "running"
                              ? "⟳"
                              : "•"}
                      </span>
                      <div className="compute-window__body">
                        <span>{step.text}</span>
                        {step.details?.length ? (
                          <ul className="compute-window__details">
                            {step.details.map((line) => (
                              <li key={line}>{line}</li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    </li>
                  ))}
                  {dateCleanup && (
                    <li
                      className={`compute-window__step compute-window__step--${dateCleanup.state}`}
                    >
                      <span
                        className="compute-window__icon"
                        aria-hidden="true"
                      >
                        {dateCleanup.state === "done"
                          ? "✓"
                          : dateCleanup.state === "error"
                            ? "✗"
                            : "⟳"}
                      </span>
                      <span>{dateCleanup.text}</span>
                    </li>
                  )}
                </ul>
              </div>
            )}
          </div>
        </div>
        <div className="page__fields">
          <label className="field field--date">
            Date
            <input
              type="date"
              value={entry.date}
              onChange={(event) =>
                setEntry((current) => ({ ...current, date: event.target.value }))
              }
            />
          </label>
          <label className="field field--time">
            Time
            <input
              type="time"
              value={entry.time}
              onChange={(event) =>
                setEntry((current) => ({ ...current, time: event.target.value }))
              }
            />
          </label>
          <label className="field field--num">
            Track
            <input
              type="number"
              step="1"
              value={entry.track}
              onChange={(event) =>
                setEntry((current) => ({
                  ...current,
                  track: event.target.value,
                }))
              }
            />
          </label>
          <label className="field field--category">
            Category
            <select
              value={entry.category}
              onChange={(event) => {
                const category = event.target.value;
                setEntry((current) => {
                  const stillValid = typeDetails.some(
                    (row) =>
                      row.id === current.typeId &&
                      (!category ||
                        (row.category ?? "").trim() === category ||
                        (!!row.categoryId &&
                          row.categoryId ===
                            categories.find(
                              (c) => (c.category ?? "").trim() === category
                            )?.id))
                  );
                  return {
                    ...current,
                    category,
                    typeId: stillValid ? current.typeId : "",
                  };
                });
              }}
            >
              <option value="">
                {categories.length ? "Select a category…" : "No Category rows"}
              </option>
              {categories.map((row) => (
                <option key={row.id} value={(row.category ?? "").trim()}>
                  {(row.category ?? "").trim()}
                </option>
              ))}
            </select>
          </label>
          <label className="field field--type">
            Type
            <select
              value={entry.typeId}
              onChange={(event) => {
                const nextId = event.target.value;
                const picked = typeDetails.find((row) => row.id === nextId);
                const inches = isPipeRow(picked, entry.category)
                  ? inchesFromTypeText(picked ? typeLabel(picked) : "")
                  : null;
                setEntry((current) => ({
                  ...current,
                  typeId: nextId,
                  // Let the pipe's own size stand in the box, where it can
                  // still be typed over.
                  width: inches != null ? String(inches) : current.width,
                }));
              }}
            >
              <option value="">
                {!typeDetails.length
                  ? "No TypeDetail rows"
                  : visibleTypes.length
                    ? "Select a type…"
                    : "No types in this category"}
              </option>
              {typeGroups
                ? typeGroups.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.rows.map((row) => (
                        <option key={row.id} value={row.id}>
                          {typeLabel(row)}
                        </option>
                      ))}
                    </optgroup>
                  ))
                : visibleTypes.map((row) => (
                    <option key={row.id} value={row.id}>
                      {typeLabel(row)}
                    </option>
                  ))}
            </select>
          </label>
          {widthRequired && (
            <label className="field field--num field--width">
              Width
              <input
                type="number"
                step="any"
                min="0"
                value={entry.width}
                onChange={(event) =>
                  setEntry((current) => ({
                    ...current,
                    width: event.target.value,
                  }))
                }
              />
            </label>
          )}
        </div>
        {notice && (
          <p className={`page__notice page__notice--${notice.kind}`}>
            {notice.text}
          </p>
        )}
      </div>
      <div className="page__tabs" role="tablist" aria-label="Workspace view">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "map"}
          className={`page__tab${activeTab === "map" ? " is-active" : ""}`}
          onClick={() => setActiveTab("map")}
        >
          Map
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "history"}
          className={`page__tab${activeTab === "history" ? " is-active" : ""}`}
          onClick={() => setActiveTab("history")}
        >
          History
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "date"}
          className={`page__tab${activeTab === "date" ? " is-active" : ""}`}
          onClick={() => setActiveTab("date")}
        >
          Date
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "equipment"}
          className={`page__tab${
            activeTab === "equipment" ? " is-active" : ""
          }`}
          onClick={() => setActiveTab("equipment")}
        >
          Equipment
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "track"}
          className={`page__tab${activeTab === "track" ? " is-active" : ""}`}
          onClick={() => setActiveTab("track")}
        >
          Track
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tracklist"}
          className={`page__tab${
            activeTab === "tracklist" ? " is-active" : ""
          }`}
          onClick={() => setActiveTab("tracklist")}
        >
          Track List
        </button>
      </div>
    </>
  );

  if (!MAPBOX_TOKEN) {
    return (
      <div className="page">
        {header}
        <div className="map-root">
          <div className="panel panel--notice">
            <h2>Map unavailable</h2>
            <p>
              Set <code>VITE_MAPBOX_TOKEN</code> to a Mapbox{" "}
              <strong>public</strong> token (<code>pk.*</code>) in{" "}
              <code>.env.local</code>, then restart the dev server.
            </p>
          </div>
        </div>
      </div>
    );
  }


  const selectedLocation = popupState
    ? locations.find((item) => item.id === popupState.id) ?? null
    : null;

  let rulerFeet = 0;
  for (let i = 1; i < rulerPoints.length; i += 1) {
    rulerFeet += distanceFeet(rulerPoints[i - 1], rulerPoints[i]);
  }

  function handleMapScroll() {
    const root = scrollRootRef.current;
    const map = mapRef.current;
    if (!root || !map) return;
    // The map's own scrollbar update, coming back round: left alone, the two
    // chase each other and a zoom walks the centre off to a corner.
    if (performance.now() - programmaticScrollAtRef.current < 400) return;
    // A zoom moves the scrollbars as a side effect; only a settled map is
    // panned from them.
    if (map.isMoving() || map.isZooming() || map.isRotating()) return;

    const maxX = root.scrollWidth - root.clientWidth;
    const maxY = root.scrollHeight - root.clientHeight;
    if (maxX <= 0 || maxY <= 0) return;

    const [minLng, maxLng] = SCROLL_LNG_RANGE;
    const [minLat, maxLat] = SCROLL_LAT_RANGE;
    const lng = minLng + (root.scrollLeft / maxX) * (maxLng - minLng);
    const lat = maxLat - (root.scrollTop / maxY) * (maxLat - minLat);

    programmaticScrollAtRef.current = performance.now();
    map.jumpTo({ center: [lng, lat] });
  }

  const toggleDateSort = (field: "date" | "temperature") => {
    setDateSort((current) =>
      current.field === field
        ? { field, dir: current.dir === "desc" ? "asc" : "desc" }
        : { field, dir: "desc" }
    );
  };

  const sortedDateRows = [...dateRows].sort((a, b) => {
    if (dateSort.field === "date") {
      return dateSort.dir === "desc"
        ? (b.date ?? "").localeCompare(a.date ?? "")
        : (a.date ?? "").localeCompare(b.date ?? "");
    }
    const av = a[dateSort.field];
    const bv = b[dateSort.field];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return dateSort.dir === "desc" ? bv - av : av - bv;
  });

  return (
    <div className="page">
      {header}
      <div
        ref={scrollRootRef}
        className="map-root"
        style={{ display: activeTab === "map" ? undefined : "none" }}
        onScroll={handleMapScroll}
      >
        <div className="map-scroll-spacer" aria-hidden="true" />
        <div className="map-sticky-stage">
          <div ref={containerRef} className="map-container" />
          <div
            className="map-style-switch"
            role="group"
            aria-label="Map style"
          >
            <button
              type="button"
              className={`map-style-switch__btn${
                mapStyle === "streets" ? " is-active" : ""
              }`}
              onClick={() => setMapStyle("streets")}
            >
              Streets
            </button>
            <button
              type="button"
              className={`map-style-switch__btn${
                mapStyle === "light" ? " is-active" : ""
              }`}
              onClick={() => setMapStyle("light")}
            >
              Light
            </button>
            <button
              type="button"
              className={`map-style-switch__btn${
                mapStyle === "satellite" ? " is-active" : ""
              }`}
              onClick={() => setMapStyle("satellite")}
            >
              Satellite
            </button>
          </div>
          <div className="map-sheet-toggles">
            <button
              type="button"
              className={`map-sheet-toggle${showSheets ? " is-active" : ""}`}
              disabled={sheetsReady.length === 0}
              title={
                sheetsReady.length
                  ? `Raw water main sheets ${sheetsReady[0].n}-${
                      sheetsReady[sheetsReady.length - 1].n
                    }, south to north along the run`
                  : "No raw water main sheets in this environment's bucket"
              }
              onClick={() => setShowSheets((on) => !on)}
            >
              {sheetsReady.length
                ? `Raw Water (${sheetsReady.length})`
                : "Raw Water"}
            </button>
            <button
              type="button"
              className={`map-sheet-toggle${showForcemain ? " is-active" : ""}`}
              disabled={forcemainReady.length === 0}
              title={
                forcemainReady.length
                  ? `Force main sheets ${forcemainReady[0].n}-${
                      forcemainReady[forcemainReady.length - 1].n
                    }, south to north along the run`
                  : "No force main sheets in this environment's bucket"
              }
              onClick={() => setShowForcemain((on) => !on)}
            >
              {forcemainReady.length
                ? `Force Main (${forcemainReady.length})`
                : "Force Main"}
            </button>
          </div>
          {(measuring || rulerPoints.length > 0) && (
          <div className="ruler-hud">
            <span className="ruler-hud__dist">
              {rulerPoints.length < 2
                ? measuring
                  ? "Click map points to measure"
                  : "0 ft"
                : `${rulerFeet.toLocaleString(undefined, {
                    maximumFractionDigits: 1,
                  })} ft${
                    rulerFeet >= 5280
                      ? ` (${(rulerFeet / 5280).toFixed(2)} mi)`
                      : ""
                  }`}
            </span>
            <div className="ruler-hud__actions">
              {rulerPoints.length > 0 && (
                <>
                  <button
                    type="button"
                    className="ruler-hud__btn"
                    onClick={() =>
                      setRulerPoints((current) => current.slice(0, -1))
                    }
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="ruler-hud__btn"
                    onClick={() => setRulerPoints([])}
                  >
                    Clear
                  </button>
                </>
              )}
              {measuring && (
                <button
                  type="button"
                  className="ruler-hud__btn ruler-hud__btn--done"
                  onClick={() => setMeasuring(false)}
                >
                  Done
                </button>
              )}
            </div>
          </div>
        )}
        {popupState &&
          selectedLocation &&
          createPortal(
            <LocationPopup
              key={selectedLocation.id}
              location={selectedLocation}
              onSave={updateLocationOptionalFields}
              onDelete={deleteLocation}
              onLoadPhotos={loadLocationPhotos}
              onCreatePhoto={createLocationPhoto}
              onUpdatePhotoComment={updateLocationPhotoComment}
              onDeletePhoto={deleteLocationPhoto}
              onClose={() => setPopupState(null)}
            />,
            popupState.container
          )}
        </div>
      </div>
      {activeTab === "history" && (
        <div className="date-tab" role="tabpanel">
          {locations.length === 0 ? (
            <p className="date-tab__empty">No Location01 records yet.</p>
          ) : (
            <div className="date-tab__scroll">
              {(() => {
                const cols: string[] = [...HISTORY_BASE_COLUMNS];
                const seen = new Set<string>(cols);
                for (const row of locations) {
                  for (const [key, val] of Object.entries(
                    row as unknown as Record<string, unknown>
                  )) {
                    if (
                      !seen.has(key) &&
                      !ROW_SYSTEM_KEYS.has(key) &&
                      typeof val !== "function"
                    ) {
                      seen.add(key);
                      cols.push(key);
                    }
                  }
                }
                const rows = [...locations].sort(historyOrder);
                return (
                  <table className="date-tab__table history-table">
                    <thead>
                      <tr>
                        {cols.map((col) => (
                          <th key={col}>{col}</th>
                        ))}
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => {
                        const rec = row as unknown as Record<string, unknown>;
                        return (
                          <tr key={row.id}>
                            {cols.map((col) => (
                              <td key={col}>{historyCell(col, rec[col])}</td>
                            ))}
                            <td className="date-tab__actions">
                              <button
                                type="button"
                                className="date-tab__btn"
                                disabled={deletingLocationId === row.id}
                                onClick={() => editLocationFromHistory(row)}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="date-tab__btn date-tab__btn--del"
                                disabled={deletingLocationId === row.id}
                                onClick={() => handleDeleteLocationRow(row)}
                              >
                                {deletingLocationId === row.id
                                  ? "Deleting\u2026"
                                  : "Delete"}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                );
              })()}
            </div>
          )}
        </div>
      )}
      {activeTab === "date" && (
        <div className="date-tab" role="tabpanel">
          {dateRows.length === 0 ? (
            <p className="date-tab__empty">No Date records yet.</p>
          ) : (
            <div className="date-tab__scroll">
              <table className="date-tab__table">
                <thead>
                  <tr>
                    <th>
                      <button
                        type="button"
                        className="date-tab__sort"
                        onClick={() => toggleDateSort("date")}
                      >
                        Date
                        {dateSort.field === "date"
                          ? dateSort.dir === "desc"
                            ? " ▼"
                            : " ▲"
                          : ""}
                      </button>
                    </th>
                    <th>
                      <button
                        type="button"
                        className="date-tab__sort"
                        onClick={() => toggleDateSort("temperature")}
                      >
                        Temperature
                        {dateSort.field === "temperature"
                          ? dateSort.dir === "desc"
                            ? " ▼"
                            : " ▲"
                          : ""}
                      </button>
                    </th>
                    <th>Contractor</th>
                    <th>Representative</th>
                    <th>Title</th>
                    <th>Project Number</th>
                    <th>Contract Number</th>
                    <th>Weather</th>
                    <th>Shift</th>
                    <th>Equipment</th>
                    <th>Contractor Work Force</th>
                    <th>Subcontractor Work Force</th>
                    <th>Remark</th>
                    <th>Contractor Name</th>
                    <th>Contractor Title</th>
                    <th>General Observations</th>
                    <th>Photos</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedDateRows.map((row) => (
                    <tr key={row.id}>
                      <td>{row.date ?? "—"}</td>
                      <td>{row.temperature ?? "—"}</td>
                      <td>{row.contractor ?? "—"}</td>
                      <td>{row.representative ?? "—"}</td>
                      <td>{row.title ?? "—"}</td>
                      <td>{row.project_number ?? "—"}</td>
                      <td>{row.contract_number ?? "—"}</td>
                      <td>{flagSummary(row, WEATHER_FLAGS)}</td>
                      <td>{row.shift ?? "\u2014"}</td>
                      <td>{usageSummary(row.id)}</td>
                      <td>{workforceSummary("contractor", row.id)}</td>
                      <td>{workforceSummary("subcontractor", row.id)}</td>
                      <td>{row.remark ?? "—"}</td>
                      <td>{row.contractorName ?? "—"}</td>
                      <td>{row.contractorTitle ?? "—"}</td>
                      <td>{row.generalobservations ?? "—"}</td>
                      <td>{row.photos?.length ? row.photos.length : "—"}</td>
                      <td className="date-tab__actions">
                        <button
                          type="button"
                          className="date-tab__btn"
                          onClick={() => setEditingDateRow(row)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="date-tab__btn"
                          onClick={() => {
                            setUsageError(null);
                            setUsageDateRow(row);
                          }}
                        >
                          Equipment
                        </button>
                        <button
                          type="button"
                          className="date-tab__btn"
                          onClick={() => {
                            setWorkforceError(null);
                            setWorkforceEdit({ kind: "contractor", row });
                          }}
                        >
                          Contractor
                        </button>
                        <button
                          type="button"
                          className="date-tab__btn"
                          onClick={() => {
                            setWorkforceError(null);
                            setWorkforceEdit({ kind: "subcontractor", row });
                          }}
                        >
                          Subcontractor
                        </button>
                        <button
                          type="button"
                          className="date-tab__btn date-tab__btn--del"
                          disabled={deletingDateId === row.id}
                          onClick={() => handleDeleteDateRow(row.id)}
                        >
                          {deletingDateId === row.id ? "Deleting…" : "Delete"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {activeTab === "equipment" && (
        <div className="date-tab" role="tabpanel">
          <form className="equipment-add" onSubmit={handleAddEquipment}>
            <input
              type="text"
              placeholder="EquipmentID"
              value={newEquipmentId}
              onChange={(e) => setNewEquipmentId(e.target.value)}
            />
            <input
              type="text"
              placeholder="Equipment"
              value={newEquipmentName}
              onChange={(e) => setNewEquipmentName(e.target.value)}
            />
            <input
              type="text"
              placeholder="Size or Capacity"
              value={newEquipmentCapacity}
              onChange={(e) => setNewEquipmentCapacity(e.target.value)}
            />
            <button
              type="submit"
              className="is-toolbar"
              disabled={addingEquipment}
            >
              {addingEquipment ? "Adding…" : "Add"}
            </button>
            {equipmentError && (
              <span className="page__notice page__notice--warn">
                {equipmentError}
              </span>
            )}
          </form>
          {equipmentRows.length === 0 ? (
            <p className="date-tab__empty">No Equipment records yet.</p>
          ) : (
            <div className="date-tab__scroll">
              <table className="date-tab__table">
                <thead>
                  <tr>
                    <th>EquipmentID</th>
                    <th>Equipment</th>
                    <th>Size or Capacity</th>
                  </tr>
                </thead>
                <tbody>
                  {equipmentRows.map((row) => (
                    <tr key={row.id}>
                      <td>{row.EquipmentID ?? "—"}</td>
                      <td>{row.Equipment ?? "—"}</td>
                      <td>
                        <input
                          type="text"
                          className="equipment-capacity"
                          placeholder="—"
                          aria-label={`${row.EquipmentID ?? row.Equipment ?? "Equipment"} size or capacity`}
                          value={capacityDrafts[row.id] ?? row.Capacity ?? ""}
                          onChange={(e) =>
                            setCapacityDrafts((current) => ({
                              ...current,
                              [row.id]: e.target.value,
                            }))
                          }
                          onBlur={() => void handleCapacityBlur(row)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {activeTab === "track" && (
        <div className="date-tab" role="tabpanel">
          {trackRows.length === 0 ? (
            <p className="date-tab__empty">No Track records yet.</p>
          ) : (
            <div className="date-tab__scroll">
              {(() => {
                const cols: string[] = [...TRACK_BASE_COLUMNS];
                const seen = new Set<string>(cols);
                for (const row of trackRows) {
                  for (const [key, val] of Object.entries(
                    row as Record<string, unknown>
                  )) {
                    if (
                      !seen.has(key) &&
                      !ROW_SYSTEM_KEYS.has(key) &&
                      typeof val !== "function"
                    ) {
                      seen.add(key);
                      cols.push(key);
                    }
                  }
                }
                return (
                  <table className="date-tab__table">
                    <thead>
                      <tr>
                        {cols.map((col) => (
                          <th key={col}>{col}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {trackRows.map((row) => {
                        const rec = row as Record<string, unknown>;
                        return (
                          <tr key={row.id}>
                            {cols.map((col) => {
                              const val = rec[col];
                              return (
                                <td key={col}>
                                  {val == null || val === ""
                                    ? "—"
                                    : String(val)}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                );
              })()}
            </div>
          )}
        </div>
      )}
      {activeTab === "tracklist" && (
        <div className="date-tab" role="tabpanel">
          {trackRows.length === 0 ? (
            <p className="date-tab__empty">No Track records yet.</p>
          ) : (
            <div className="date-tab__scroll">
              <table className="date-tab__table">
                <thead>
                  <tr>
                    <th>track</th>
                    <th>task#</th>
                    <th>task</th>
                  </tr>
                </thead>
                <tbody>
                  {[...trackRows]
                    .sort((a, b) => b.track - a.track)
                    .map((row) => {
                      const td = taskByTrack.get(row.track);
                      return (
                        <tr key={row.id}>
                          <td>{row.track}</td>
                          <td>{(td?.taskNumber ?? "").trim() || "\u2014"}</td>
                          <td>{(td?.task ?? "").trim() || "\u2014"}</td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {workforceEdit && (
        <WorkforceModal
          key={`${workforceEdit.kind}:${workforceEdit.row.id}`}
          party={WORKFORCE_PARTY[workforceEdit.kind]}
          date={workforceEdit.row.date ?? ""}
          initial={(
            workforceByDate[workforceEdit.kind][workforceEdit.row.id] ?? []
          ).map((item) => ({
            id: item.id,
            number: item.NumberofLabor ?? null,
            classification: item.ClassificationDuties ?? null,
          }))}
          saving={savingWorkforce}
          error={workforceError}
          onCancel={() => setWorkforceEdit(null)}
          onSave={handleSaveWorkforce}
        />
      )}
      {usageDateRow && (
        <EquipmentUsageModal
          key={usageDateRow.id}
          date={usageDateRow.date ?? ""}
          equipment={equipmentRows}
          initial={(usageByDate[usageDateRow.id] ?? []).map((item) => ({
            equipmentId: item.equipmentId,
            used: item.used ?? false,
            standbyHours: item.standbyhours ?? null,
            downHours: item.downhours ?? null,
            comment: item.comment ?? null,
          }))}
          saving={savingUsage}
          error={usageError}
          onCancel={() => setUsageDateRow(null)}
          onSave={handleSaveUsage}
        />
      )}
      {pendingDatePrompt && (
        <DateFormModal
          date={pendingDatePrompt.date}
          onSubmit={handleSaveNewDate}
          onCancel={() => setPendingDatePrompt(null)}
        />
      )}
      {editingDateRow && (
        <DateFormModal
          key={editingDateRow.id}
          initialPhotos={(editingDateRow.photos ?? []).filter(
            (p): p is string => !!p
          )}
          date={editingDateRow.date ?? ""}
          heading={`Edit Date Entry (${editingDateRow.date ?? ""})`}
          initialValues={{
            contractor: editingDateRow.contractor ?? "",
            representative: editingDateRow.representative ?? "",
            title: editingDateRow.title ?? "",
            project_number: editingDateRow.project_number ?? "",
            contract_number: editingDateRow.contract_number ?? "",
            temperature: editingDateRow.temperature ?? undefined,
            clear: editingDateRow.clear ?? false,
            cloudy: editingDateRow.cloudy ?? false,
            partly_cloudy: editingDateRow.partly_cloudy ?? false,
            windy: editingDateRow.windy ?? false,
            rain: editingDateRow.rain ?? false,
            no_rain: editingDateRow.no_rain ?? false,
            shift: editingDateRow.shift ?? undefined,
            equipment: editingDateRow.equipment ?? "",
            remark: editingDateRow.remark ?? "",
            generalobservations: editingDateRow.generalobservations ?? "",
            contractorName: editingDateRow.contractorName ?? "",
            contractorTitle: editingDateRow.contractorTitle ?? "",
          }}
          onSubmit={handleUpdateDateRow}
          onCancel={() => setEditingDateRow(null)}
        />
      )}
    </div>
  );
}

export default App;
