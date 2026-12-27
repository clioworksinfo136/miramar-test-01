import crypto from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  type ComputeLocationInput,
  type ComputeTypeDetailInput,
  evaluateTrackCompute,
} from "../../../src/trackCompute";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const s3 = new S3Client({});

type ExistingTrackItem = {
  id: string;
  track: number;
};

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

async function runBatched<T>(
  tasks: Array<() => Promise<T>>,
  concurrency = 25
): Promise<void> {
  let index = 0;
  async function worker() {
    while (index < tasks.length) {
      const current = index;
      index += 1;
      await tasks[current]();
    }
  }
  const workers = Array.from(
    { length: Math.min(concurrency, tasks.length) },
    () => worker()
  );
  await Promise.all(workers);
}

export const handler = async () => {
  const startedAt = Date.now();
  const locationTable = process.env.LOCATION_TABLE!;
  const typeDetailTable = process.env.TYPE_DETAIL_TABLE!;
  const trackTable = process.env.TRACK_TABLE!;
  const bucketName = process.env.BUCKET_NAME!;

  // Parallel full scans of all three tables for minimum latency.
  const [locations, typeDetails, existingTracks] = await Promise.all([
    scanAll<ComputeLocationInput>(locationTable),
    scanAll<ComputeTypeDetailInput>(typeDetailTable),
    scanAll<ExistingTrackItem>(trackTable),
  ]);

  const plan = evaluateTrackCompute(locations, typeDetails);

  if (!plan.ok) {
    return {
      ok: false,
      error: plan.errors.join(" | "),
      tracksProcessed: 0,
      pointsUpdated: 0,
      pointCount: 0,
      lineCount: 0,
      areaCount: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  const now = new Date().toISOString();
  const ddbTasks: Array<() => Promise<unknown>> = [];

  // Step 1: update changed Location01 lengths, and the station of any
  // point that had none and was given one.
  for (const upd of plan.locationLengthUpdates) {
    const withStation = upd.station !== undefined;
    ddbTasks.push(() =>
      ddb.send(
        new UpdateCommand({
          TableName: locationTable,
          Key: { id: upd.id },
          UpdateExpression: withStation
            ? "SET #len = :len, #st = :st, #upd = :upd"
            : "SET #len = :len, #upd = :upd",
          ExpressionAttributeNames: withStation
            ? { "#len": "length", "#st": "station", "#upd": "updatedAt" }
            : { "#len": "length", "#upd": "updatedAt" },
          ExpressionAttributeValues: withStation
            ? { ":len": upd.length, ":st": upd.station, ":upd": now }
            : { ":len": upd.length, ":upd": now },
        })
      )
    );
  }

  // Group existing Track rows by track integer so duplicates or deleted tracks are cleaned up.
  const existingByTrack = new Map<number, ExistingTrackItem[]>();
  for (const item of existingTracks) {
    const tNum = Number(item.track);
    if (!Number.isFinite(tNum)) continue;
    const key = Math.trunc(tNum);
    const list = existingByTrack.get(key);
    if (list) list.push(item);
    else existingByTrack.set(key, [item]);
  }

  const activeTrackNums = new Set<number>();

  // Step 2 & Step 3: upsert computed Track records.
  for (const rec of plan.computedTracks) {
    activeTrackNums.add(rec.track);
    const matches = existingByTrack.get(rec.track) ?? [];
    const primary = matches[0];

    if (primary) {
      ddbTasks.push(() =>
        ddb.send(
          new UpdateCommand({
            TableName: trackTable,
            Key: { id: primary.id },
            UpdateExpression:
              "SET #geo = :geo, #np = :np, #up = :up, #w = :w, #q = :q, #yd2 = :yd2, #tp = :tp, #fit = :fit, #val = :val, #wt = :wt, #upd = :upd",
            ExpressionAttributeNames: {
              "#geo": "geometry",
              "#np": "numpoint",
              "#up": "unitprice",
              "#w": "width",
              "#q": "quan",
              "#yd2": "yd2",
              "#tp": "totalprice",
              "#fit": "fitting",
              "#val": "valve",
              "#wt": "weight",
              "#upd": "updatedAt",
            },
            ExpressionAttributeValues: {
              ":geo": rec.geometry,
              ":np": rec.numpoint,
              ":up": rec.unitprice,
              ":w": rec.width,
              ":q": rec.quan,
              ":yd2": rec.yd2,
              ":tp": rec.totalprice,
              ":fit": rec.fitting,
              ":val": rec.valve,
              ":wt": rec.weight,
              ":upd": now,
            },
          })
        )
      );
      for (const dup of matches.slice(1)) {
        ddbTasks.push(() =>
          ddb.send(
            new DeleteCommand({
              TableName: trackTable,
              Key: { id: dup.id },
            })
          )
        );
      }
    } else {
      ddbTasks.push(() =>
        ddb.send(
          new PutCommand({
            TableName: trackTable,
            Item: {
              id: crypto.randomUUID(),
              __typename: "Track",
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
              createdAt: now,
              updatedAt: now,
            },
          })
        )
      );
    }
  }

  // Delete stale Track rows whose track no longer has any Location01 points.
  for (const [trackNum, rows] of existingByTrack.entries()) {
    if (!activeTrackNums.has(trackNum)) {
      for (const stale of rows) {
        ddbTasks.push(() =>
          ddb.send(
            new DeleteCommand({
              TableName: trackTable,
              Key: { id: stale.id },
            })
          )
        );
      }
    }
  }

  // Step 4: Save point.json, line.json, area.json to Amplify S3 bucket.
  const pointBody = JSON.stringify(plan.pointGeoJson);
  const lineBody = JSON.stringify(plan.lineGeoJson);
  const areaBody = JSON.stringify(plan.areaGeoJson);

  const prefixes = ["", "geojson/", "locations/"];
  const s3Promises = prefixes.flatMap((prefix) => [
    s3.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: `${prefix}point.json`,
        Body: pointBody,
        ContentType: "application/geo+json",
      })
    ),
    s3.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: `${prefix}line.json`,
        Body: lineBody,
        ContentType: "application/geo+json",
      })
    ),
    s3.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: `${prefix}area.json`,
        Body: areaBody,
        ContentType: "application/geo+json",
      })
    ),
  ]);

  await Promise.all([runBatched(ddbTasks, 25), Promise.all(s3Promises)]);

  return {
    ok: true,
    tracksProcessed: plan.computedTracks.length,
    pointsUpdated: plan.locationLengthUpdates.length,
    pointCount: plan.pointGeoJson.features.length,
    lineCount: plan.lineGeoJson.features.length,
    areaCount: plan.areaGeoJson.features.length,
    durationMs: Date.now() - startedAt,
  };
};
