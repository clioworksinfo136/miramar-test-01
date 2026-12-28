import {
  type ComputeLocationInput,
  type ComputeTypeDetailInput,
  evaluateTrackCompute,
  findLinkedTypeDetail,
  sortChainKey,
} from "./trackCompute";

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

/**
 * The CSS named colours. The colours in TypeDetail are typed by hand, and
 * this file runs in the trip-path Lambda as well as the browser, so the
 * names are spelled out here: there is no CSS.supports to ask on the
 * server, and the endpoint must answer the same colour the map draws.
 */
const NAMED_COLORS: Record<string, string> = Object.fromEntries(
  (
    "aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 " +
    "azure f0ffff beige f5f5dc bisque ffe4c4 black 000000 " +
    "blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a " +
    "burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e " +
    "coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c " +
    "cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b " +
    "darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b " +
    "darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 " +
    "darkorchid 9932cc darkred 8b0000 darksalmon e9967a " +
    "darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f " +
    "darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 " +
    "deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 " +
    "dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 " +
    "forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff " +
    "gold ffd700 goldenrod daa520 gray 808080 green 008000 " +
    "greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 " +
    "indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c " +
    "lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 " +
    "lemonchiffon fffacd lightblue add8e6 lightcoral f08080 " +
    "lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 " +
    "lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 " +
    "lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa " +
    "lightslategray 778899 lightslategrey 778899 lightsteelblue b0c4de " +
    "lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 " +
    "magenta ff00ff maroon 800000 mediumaquamarine 66cdaa " +
    "mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db " +
    "mediumseagreen 3cb371 mediumslateblue 7b68ee " +
    "mediumspringgreen 00fa9a mediumturquoise 48d1cc " +
    "mediumvioletred c71585 midnightblue 191970 mintcream f5fffa " +
    "mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080 " +
    "oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 " +
    "orangered ff4500 orchid da70d6 palegoldenrod eee8aa " +
    "palegreen 98fb98 paleturquoise afeeee palevioletred db7093 " +
    "papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb " +
    "plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 " +
    "red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 " +
    "salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee " +
    "sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd " +
    "slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f " +
    "steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 " +
    "tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 " +
    "white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32"
  )
    .split(" ")
    .reduce<Array<[string, string]>>((pairs, word, i, all) => {
      if (i % 2 === 0) pairs.push([word, all[i + 1]]);
      return pairs;
    }, [])
);

/**
 * A colour as [r, g, b], or null when it cannot be read. Takes a name, a
 * #hex, or an rgb()/rgba() string. Names are matched with their spaces
 * removed, because the field holds "light blue" and CSS spells it
 * "lightblue".
 */
export function cssColorToRgb(
  raw?: string | null
): [number, number, number] | null {
  const text = (raw ?? "").trim().toLowerCase();
  if (!text) return null;

  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(text);
  if (rgb) {
    const parts = [rgb[1], rgb[2], rgb[3]].map((v) =>
      Math.max(0, Math.min(255, Math.round(Number(v))))
    );
    if (parts.every(Number.isFinite)) {
      return [parts[0], parts[1], parts[2]];
    }
  }

  const named = NAMED_COLORS[text.replace(/\s+/g, "")];
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(named ?? text);
  if (!hex) return null;
  const digits =
    hex[1].length === 3
      ? hex[1]
          .split("")
          .map((c) => c + c)
          .join("")
      : hex[1];
  return [
    parseInt(digits.slice(0, 2), 16),
    parseInt(digits.slice(2, 4), 16),
    parseInt(digits.slice(4, 6), 16),
  ];
}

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
