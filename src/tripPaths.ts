import {
  type ComputeLocationInput,
  type ComputeTypeDetailInput,
  evaluateTrackCompute,
  findLinkedTypeDetail,
  sortChainKey,
} from "./trackCompute";
import { cssColorToRgb } from "./colors";

/**
 * Line tracks as deck.gl TripsLayer records. Shared by the trip-path Lambda
 * (behind GET /trips) and by Compute's Step 5, so the endpoint and the saved
 * trips.json always say the same thing.
 */
export type TripRecord = {
  track: number;
  /**
   * [r, g, b], ready for TripsLayer's getColor. The track's own colour,
   * read from its type in TypeDetail, so a trip matches the points it is
   * drawn through. A type with no colour on file falls back to the
   * palette below, which at least keeps two tracks apart.
   */
  color: [number, number, number];
  type: string | null;
  category: string | null;
  /** Days since the reference date, one per point. */
  timestamps: number[];
  /** [[lng, lat], ...], in the same Date + Time order. */
  path: Array<[number, number]>;
};

export const DEFAULT_TRIP_REFERENCE = "2026-06-01";

const DAY_MS = 86_400_000;

/** Where a type carries no colour: distinct, and a track keeps its own. */
const PALETTE: Array<[number, number, number]> = [
  [253, 128, 93],
  [23, 184, 190],
  [168, 85, 247],
  [250, 204, 21],
  [34, 197, 94],
  [59, 130, 246],
  [244, 63, 94],
  [249, 115, 22],
];

/** Milliseconds since epoch (UTC) for an AWSDate plus an optional AWSTime. */
export function pointTimeMs(date: string, time?: string | null): number | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(date.trim());
  if (!day) return null;
  let ms = Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?/.exec(
    (time ?? "").trim()
  );
  if (clock) {
    const fraction = clock[4] ? Number(`0.${clock[4]}`) : 0;
    ms +=
      ((Number(clock[1]) * 60 + Number(clock[2])) * 60 +
        Number(clock[3] ?? 0) +
        fraction) *
      1000;
  }
  return ms;
}

function cleanType(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/["']/g, "").trim();
  return text || null;
}

export function buildTrips(
  locations: ComputeLocationInput[],
  typeDetails: ComputeTypeDetailInput[],
  options: { refMs?: number; onlyTrack?: number | null } = {}
): TripRecord[] {
  const refMs = options.refMs ?? pointTimeMs(DEFAULT_TRIP_REFERENCE)!;
  const onlyTrack = options.onlyTrack ?? null;

  // Which tracks are lines, by the same rule Compute uses, so the answer
  // does not depend on Compute having been run since the last point.
  const plan = evaluateTrackCompute(locations, typeDetails);
  const lineTracks = new Set(
    plan.computedTracks.filter((t) => t.geometry === "line").map((t) => t.track)
  );

  const byTrack = new Map<number, ComputeLocationInput[]>();
  for (const row of locations) {
    const track = Math.trunc(Number(row.track));
    if (!lineTracks.has(track)) continue;
    if (onlyTrack != null && track !== onlyTrack) continue;
    if (
      !row.date ||
      pointTimeMs(row.date, row.time) == null ||
      !Number.isFinite(Number(row.lat)) ||
      !Number.isFinite(Number(row.lng))
    ) {
      continue;
    }
    const list = byTrack.get(track);
    if (list) list.push(row);
    else byTrack.set(track, [row]);
  }

  return [...byTrack.keys()]
    .sort((a, b) => a - b)
    .map((track, index) => {
      // Date + Time order, ties broken the way Compute breaks them.
      const rows = byTrack
        .get(track)!
        .slice()
        .sort((a, b) => sortChainKey(a).localeCompare(sortChainKey(b)));
      const first = rows[0];
      // The colour the track's points are drawn in, taken from its type
      // the way Compute resolves types, so the trip and the points agree.
      const fromType = cssColorToRgb(
        findLinkedTypeDetail(first, typeDetails)?.color
      );
      return {
        track,
        color: fromType ?? PALETTE[index % PALETTE.length],
        type: cleanType(first?.type),
        category: first?.category ?? null,
        timestamps: rows.map(
          (r) =>
            Math.round(
              ((pointTimeMs(r.date!, r.time)! - refMs) / DAY_MS) * 10_000
            ) / 10_000
        ),
        path: rows.map((r) => [Number(r.lng), Number(r.lat)] as [number, number]),
      };
    });
}
