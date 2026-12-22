import crypto from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const s3 = new S3Client({});

type LocationItem = {
  id: string;
  date?: string;
  time?: string;
  track: number;
  category?: string;
  type?: string;
  length?: number;
  lat: number;
  lng: number;
  width?: number;
  station?: string;
  description?: string;
  createdAt?: string;
};

type TypeDetailItem = {
  id: string;
  taskNumber?: string;
  task?: string;
  shape?: string;
  geometry?: string;
  unitPrice?: number;
};

type TrackItem = {
  id: string;
  track: number;
};

const EARTH_RADIUS_M = 6371008.8;
const M_TO_FT = 3.280839895;

function distanceFeet(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const rad = (v: number) => (v * Math.PI) / 180;
  const lat1 = rad(a.lat);
  const lat2 = rad(b.lat);
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h)) * M_TO_FT;
}

/** Geodesic-projected Shoelace polygon area in square feet. */
function polygonAreaFt2(points: Array<{ lat: number; lng: number }>): number {
  if (points.length < 3) return 0;
  const rad = (v: number) => (v * Math.PI) / 180;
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

function chainOrder(row: LocationItem): string {
  return `${row.date ?? ""} ${row.time ?? "00:00:00"} ${row.createdAt ?? ""}`;
}

function typeLabel(row: TypeDetailItem): string {
  return `${(row.taskNumber ?? "").trim()} ${(row.task ?? "").trim()}`.trim();
}

function normalizeGeometry(raw?: string | null): "point" | "line" | "area" {
  const val = (raw ?? "").trim().toLowerCase();
  if (val === "point" || val === "points") return "point";
  if (val === "area" || val === "polygon") return "area";
  return "line";
}

async function scanAll<T>(tableName: string): Promise<T[]> {
  const items: T[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const res = await ddb.send(
      new ScanCommand({ TableName: tableName, ExclusiveStartKey })
    );
    if (res.Items?.length) items.push(...(res.Items as T[]));
    ExclusiveStartKey = res.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (ExclusiveStartKey);
  return items;
}

export const handler = async () => {
  const locationTable = process.env.LOCATION_TABLE!;
  const typeDetailTable = process.env.TYPE_DETAIL_TABLE!;
  const trackTable = process.env.TRACK_TABLE!;
  const bucketName = process.env.BUCKET_NAME!;

  // Parallel full scans of all three tables for minimum latency.
  const [locations, typeDetails, existingTracks] = await Promise.all([
    scanAll<LocationItem>(locationTable),
    scanAll<TypeDetailItem>(typeDetailTable),
    scanAll<TrackItem>(trackTable),
  ]);

  const typeMap = new Map<string, TypeDetailItem>();
  for (const td of typeDetails) {
    const label = typeLabel(td);
    if (label) typeMap.set(label, td);
    if (td.task?.trim() && !typeMap.has(td.task.trim())) {
      typeMap.set(td.task.trim(), td);
    }
  }

  // Group Location01 points by track.
  const byTrack = new Map<number, LocationItem[]>();
  for (const loc of locations) {
    if (
      !Number.isFinite(loc.track) ||
      !Number.isFinite(loc.lat) ||
      !Number.isFinite(loc.lng)
    ) {
      continue;
    }
    const list = byTrack.get(loc.track);
    if (list) list.push(loc);
    else byTrack.set(loc.track, [loc]);
  }

  // Sort each track by Date + Time and resolve its linked TypeDetail from the first point.
  const sortedTracks = new Map<
    number,
    {
      rows: LocationItem[];
      geometry: "point" | "line" | "area";
      firstTypeDetail: TypeDetailItem | undefined;
    }
  >();

  const validationErrors: string[] = [];

  for (const [trackNum, rows] of byTrack.entries()) {
    const sorted = [...rows].sort((a, b) =>
      chainOrder(a).localeCompare(chainOrder(b))
    );
    const first = sorted[0];
    const firstTd = first?.type ? typeMap.get(first.type.trim()) : undefined;
    const geometry = normalizeGeometry(firstTd?.geometry ?? firstTd?.shape);

    // Step 0: geometry validation.
    if (geometry === "line" && sorted.length < 2) {
      validationErrors.push(
        `Track ${trackNum} (line) has ${sorted.length} point(s); requires >= 2.`
      );
    } else if (geometry === "area" && sorted.length <= 3) {
      validationErrors.push(
        `Track ${trackNum} (area) has ${sorted.length} point(s); requires > 3.`
      );
    }

    sortedTracks.set(trackNum, {
      rows: sorted,
      geometry,
      firstTypeDetail: firstTd,
    });
  }

  if (validationErrors.length > 0) {
    return {
      ok: false,
      error: validationErrors.join(" "),
    };
  }

  const now = new Date().toISOString();
  const locationUpdates: Promise<unknown>[] = [];
  const trackWrites: Promise<unknown>[] = [];

  const existingTrackByNum = new Map<number, TrackItem>();
  for (const t of existingTracks) {
    if (Number.isFinite(t.track)) existingTrackByNum.set(t.track, t);
  }

  const pointFeatures: Array<Record<string, unknown>> = [];
  const lineFeatures: Array<Record<string, unknown>> = [];
  const areaFeatures: Array<Record<string, unknown>> = [];

  for (const [trackNum, { rows, geometry, firstTypeDetail }] of sortedTracks) {
    // Step 1: compute sequential lengths along the track.
    let prev: LocationItem | null = null;
    let totalLengthFt = 0;

    for (const row of rows) {
      const length = prev
        ? Math.round(distanceFeet(prev, row) * 100) / 100
        : 0;
      totalLengthFt += length;
      if (Math.abs((row.length ?? 0) - length) > 0.005) {
        locationUpdates.push(
          ddb.send(
            new UpdateCommand({
              TableName: locationTable,
              Key: { id: row.id },
              UpdateExpression: "SET #len = :len, #upd = :upd",
              ExpressionAttributeNames: {
                "#len": "length",
                "#upd": "updatedAt",
              },
              ExpressionAttributeValues: {
                ":len": length,
                ":upd": now,
              },
            })
          )
        );
      }
      prev = row;
    }

    // Step 2 & Step 3: Track attributes + quantities.
    const numpoint = rows.length;
    const widthValues = rows
      .map((r) => r.width)
      .filter((w): w is number => typeof w === "number" && Number.isFinite(w));
    const avgWidth =
      widthValues.length > 0
        ? Math.round(
            (widthValues.reduce((s, w) => s + w, 0) / widthValues.length) * 100
          ) / 100
        : 0;

    const unitprice =
      typeof firstTypeDetail?.unitPrice === "number" &&
      Number.isFinite(firstTypeDetail.unitPrice)
        ? firstTypeDetail.unitPrice
        : null;

    let ft2: number | null = null;
    let yd2: number | null = null;
    let quan = 0;

    if (geometry === "point") {
      quan = numpoint;
    } else if (geometry === "line") {
      quan = Math.round(totalLengthFt * avgWidth * 100) / 100;
      ft2 = quan;
      yd2 = Math.round((ft2 / 9) * 100) / 100;
    } else {
      const areaFt2 = polygonAreaFt2(rows);
      ft2 = Math.round(areaFt2 * 100) / 100;
      yd2 = Math.round((areaFt2 / 9) * 100) / 100;
      quan = yd2;
    }

    const totalprice =
      unitprice != null ? Math.round(quan * unitprice * 100) / 100 : null;

    const existing = existingTrackByNum.get(trackNum);
    if (existing) {
      trackWrites.push(
        ddb.send(
          new UpdateCommand({
            TableName: trackTable,
            Key: { id: existing.id },
            UpdateExpression:
              "SET #geo = :geo, #np = :np, #up = :up, #w = :w, #q = :q, #ft2 = :ft2, #yd2 = :yd2, #tp = :tp, #val = :val, #upd = :upd",
            ExpressionAttributeNames: {
              "#geo": "geometry",
              "#np": "numpoint",
              "#up": "unitprice",
              "#w": "width",
              "#q": "quan",
              "#ft2": "ft2",
              "#yd2": "yd2",
              "#tp": "totalprice",
              "#val": "value",
              "#upd": "updatedAt",
            },
            ExpressionAttributeValues: {
              ":geo": geometry,
              ":np": numpoint,
              ":up": unitprice,
              ":w": avgWidth,
              ":q": quan,
              ":ft2": ft2,
              ":yd2": yd2,
              ":tp": totalprice,
              ":val": totalprice,
              ":upd": now,
            },
          })
        )
      );
    } else {
      trackWrites.push(
        ddb.send(
          new PutCommand({
            TableName: trackTable,
            Item: {
              id: crypto.randomUUID(),
              __typename: "Track",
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
              createdAt: now,
              updatedAt: now,
            },
          })
        )
      );
    }

    // Step 4: GeoJSON feature generation.
    if (geometry === "point") {
      for (const row of rows) {
        pointFeatures.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [row.lng, row.lat] },
          properties: {
            id: row.id,
            track: trackNum,
            date: row.date ?? null,
            time: row.time ?? null,
            category: row.category ?? null,
            type: row.type ?? null,
          },
        });
      }
    } else if (geometry === "line") {
      lineFeatures.push({
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: rows.map((r) => [r.lng, r.lat]),
        },
        properties: {
          track: trackNum,
          numpoint,
          lengthFt: Math.round(totalLengthFt * 100) / 100,
          width: avgWidth,
          quan,
        },
      });
    } else {
      const ring = rows.map((r) => [r.lng, r.lat]);
      const firstCoord = ring[0];
      const lastCoord = ring[ring.length - 1];
      if (
        firstCoord[0] !== lastCoord[0] ||
        firstCoord[1] !== lastCoord[1]
      ) {
        ring.push([...firstCoord]);
      }
      areaFeatures.push({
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
        },
      });
    }
  }

  const s3Writes = [
    s3.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: "locations/point.json",
        Body: JSON.stringify({
          type: "FeatureCollection",
          features: pointFeatures,
        }),
        ContentType: "application/geo+json",
      })
    ),
    s3.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: "locations/line.json",
        Body: JSON.stringify({
          type: "FeatureCollection",
          features: lineFeatures,
        }),
        ContentType: "application/geo+json",
      })
    ),
    s3.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: "locations/area.json",
        Body: JSON.stringify({
          type: "FeatureCollection",
          features: areaFeatures,
        }),
        ContentType: "application/geo+json",
      })
    ),
  ];

  // Execute all DynamoDB updates/writes and S3 GeoJSON uploads in parallel.
  await Promise.all([...locationUpdates, ...trackWrites, ...s3Writes]);

  return {
    ok: true,
    tracksProcessed: sortedTracks.size,
    pointsUpdated: locationUpdates.length,
    geoJsonCounts: {
      point: pointFeatures.length,
      line: lineFeatures.length,
      area: areaFeatures.length,
    },
  };
};
