import crypto from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  type ComputeLocationInput,
  type ComputeTypeDetailInput,
  describeRollup,
  evaluateTrackCompute,
  rollUpTypeDetails,
} from "../../../src/trackCompute";
import { buildTrips } from "../../../src/tripPaths";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const s3 = new S3Client({});

type ExistingTrackItem = {
  id: string;
  track: number;
};

type DateItem = {
  id: string;
  date?: string | null;
  createdAt?: string | null;
  [key: string]: unknown;
};

/**
 * Which columns count as something the user filled in. Weather and shift
 * are in here, so a row with the day's conditions ticked beats an empty
 * one when duplicates are weighed up.
 */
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

function filledFieldCount(row: DateItem): number {
  return DATE_VALUE_FIELDS.reduce((count, field) => {
    const value = row[field];
    // An unticked box is not something filled in, so false does not count;
    // otherwise every row would look equally complete.
    if (value === false) return count;
    return value == null || String(value).trim() === "" ? count : count + 1;
  }, 0);
}

/** The prefixes Compute's own JSON is written under, and cleared from. */
const GEOJSON_PREFIXES = ["", "geojson/", "locations/"] as const;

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

/**
 * Step 0: one Date record per surveyed date, and none for a date nothing
 * was surveyed on. Where a date has several rows the fullest is kept, ties
 * going to the oldest; a date with no point at all goes entirely.
 */
async function tidyDateTable(
  dateTable: string,
  locations: ComputeLocationInput[]
): Promise<{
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

  let rows: DateItem[];
  try {
    rows = await scanAll<DateItem>(dateTable);
  } catch (err) {
    return { ...empty, error: (err as Error).message };
  }

  const surveyed = new Set<string>();
  for (const loc of locations) {
    const key = (loc.date ?? "").trim();
    if (key) surveyed.add(key);
  }

  const byDate = new Map<string, DateItem[]>();
  for (const row of rows) {
    const key = (row.date ?? "").trim();
    if (!key) continue;
    const list = byDate.get(key);
    if (list) list.push(row);
    else byDate.set(key, [row]);
  }

  const doomed: DateItem[] = [];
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

  let failed = 0;
  await runBatched(
    doomed.map((row) => async () => {
      try {
        await ddb.send(
          new DeleteCommand({ TableName: dateTable, Key: { id: row.id } })
        );
      } catch {
        failed += 1;
      }
    })
  );

  return {
    removedDuplicates: doomed.length - removedOrphans,
    duplicateDates,
    removedOrphans,
    orphanDates,
    error: failed ? `${failed} row(s) could not be deleted` : undefined,
  };
}

/**
 * Step 0: clear the JSON this run is about to replace, so no file from an
 * earlier run is left to be read as current. Only .json sitting directly
 * under a prefix goes: a point's photos live a folder deeper, under
 * locations/<id>/, and are never touched.
 */
async function clearGeneratedJson(
  bucketName: string
): Promise<{ removed: number; error?: string }> {
  let removed = 0;
  let failed = 0;

  for (const prefix of GEOJSON_PREFIXES) {
    const doomed: string[] = [];
    let ContinuationToken: string | undefined;
    try {
      do {
        const res = await s3.send(
          new ListObjectsV2Command({
            Bucket: bucketName,
            Prefix: prefix,
            ContinuationToken,
          })
        );
        for (const item of res.Contents ?? []) {
          const key = item.Key;
          if (!key || !key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.endsWith(".json") && !rest.includes("/")) doomed.push(key);
        }
        ContinuationToken = res.NextContinuationToken;
      } while (ContinuationToken);
    } catch {
      // A prefix this bucket does not hold is not an error: there is
      // nothing of ours there to clear.
      continue;
    }

    await runBatched(
      doomed.map((Key) => async () => {
        try {
          await s3.send(
            new DeleteObjectCommand({ Bucket: bucketName, Key })
          );
          removed += 1;
        } catch {
          failed += 1;
        }
      })
    );
  }

  return {
    removed,
    error: failed ? `${failed} file(s) could not be deleted` : undefined,
  };
}

export const handler = async () => {
  const startedAt = Date.now();
  const locationTable = process.env.LOCATION_TABLE!;
  const typeDetailTable = process.env.TYPE_DETAIL_TABLE!;
  const trackTable = process.env.TRACK_TABLE!;
  const dateTable = process.env.DATE_TABLE!;
  const bucketName = process.env.BUCKET_NAME!;

  // Parallel full scans of all three tables for minimum latency.
  const [locations, typeDetails, existingTracks] = await Promise.all([
    scanAll<ComputeLocationInput>(locationTable),
    scanAll<ComputeTypeDetailInput>(typeDetailTable),
    scanAll<ExistingTrackItem>(trackTable),
  ]);

  // Step 0. Only the clear-down runs here, and it must finish before step 4
  // writes or this run's own files would be deleted again. The Date tidy
  // runs at the end instead, after step 6.
  const fileClear = await clearGeneratedJson(bucketName);

  const step0 = {
    filesRemoved: fileClear.removed,
    filesError: fileClear.error ?? null,
  };

  /** Reported when the run stops before the Date tidy gets its turn. */
  const noDateTidy = {
    dateDuplicatesRemoved: 0,
    dateDuplicateDates: [] as string[],
    dateOrphansRemoved: 0,
    dateOrphanDates: [] as string[],
    dateError: null,
  };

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
      ...step0,
      // The points did not survive validation, so the Date table is left
      // exactly as it was rather than tidied against a run that failed.
      ...noDateTidy,
      tripCount: 0,
      tripsError: null,
      typeDetailUpdated: 0,
      typeDetailTasks: 0,
      typeDetailPointTasks: 0,
      typeDetailAreaTasks: 0,
      typeDetailDetails: [],
      typeDetailError: null,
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
  // The row each track ends this run in, whether it was already there or is
  // being inserted now, so step 6 can restate one it finds billed by weight.
  const trackRowId = new Map<number, string>();

  // Step 2 & Step 3: upsert computed Track records.
  for (const rec of plan.computedTracks) {
    activeTrackNums.add(rec.track);
    const matches = existingByTrack.get(rec.track) ?? [];
    const primary = matches[0];
    const rowId = primary?.id ?? crypto.randomUUID();
    trackRowId.set(rec.track, rowId);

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
              id: rowId,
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
  const s3Promises: Array<Promise<unknown>> = prefixes.flatMap((prefix) => [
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

  // Step 5: line tracks as deck.gl TripsLayer records, beside the GeoJSON.
  // Built here from the rows already scanned rather than fetched from the
  // trip-path endpoint, so Compute never saves what an older deployment of
  // that function would have said.
  const trips = buildTrips(locations, typeDetails);
  const tripBody = JSON.stringify(trips);
  for (const prefix of ["geojson/", "locations/"]) {
    s3Promises.push(
      s3.send(
        new PutObjectCommand({
          Bucket: bucketName,
          Key: `${prefix}trips.json`,
          Body: tripBody,
          ContentType: "application/json",
        })
      )
    );
  }

  let tripsError: string | null = null;
  try {
    await Promise.all([runBatched(ddbTasks, 25), Promise.all(s3Promises)]);
  } catch (err) {
    // The DynamoDB writes and the files go up together; which half failed
    // is in the message, and the run carries on to step 6 either way.
    tripsError = (err as Error).message;
  }

  // Step 6: what each task amounts to on the ground, written back onto
  // TypeDetail. A point task gets its count of points, an area task the
  // yd2 of the tracks its points sit on; a line task is left alone.
  const rollups = rollUpTypeDetails(locations, typeDetails, plan.computedTracks);
  const changed = rollups.filter((r) => r.changed);
  const pointTasks = rollups.filter((r) => r.geometry === "point").length;
  const areaTasks = rollups.filter((r) => r.geometry === "area").length;
  const typeDetailDetails = rollups
    .filter((r) => r.tracks.length > 0)
    .map((r) => describeRollup(r));

  let typeDetailFailed = 0;
  const typeDetailWrites: Array<() => Promise<void>> = [];

  for (const r of changed) {
    // The task's own columns: only the ones that moved, each under a
    // placeholder, since "quantity" and the rest could otherwise collide
    // with reserved words. A task may appear here for its Track rows alone,
    // with nothing of its own to write.
    if (r.changedFields.length > 0) {
      typeDetailWrites.push(async () => {
        const names: Record<string, string> = { "#upd": "updatedAt" };
        const values: Record<string, unknown> = { ":upd": now };
        const sets: string[] = ["#upd = :upd"];
        r.changedFields.forEach((field, i) => {
          names[`#f${i}`] = field;
          values[`:v${i}`] = r[field];
          sets.push(`#f${i} = :v${i}`);
        });
        try {
          await ddb.send(
            new UpdateCommand({
              TableName: typeDetailTable,
              Key: { id: r.id },
              UpdateExpression: `SET ${sets.join(", ")}`,
              ExpressionAttributeNames: names,
              ExpressionAttributeValues: values,
            })
          );
        } catch {
          typeDetailFailed += 1;
        }
      });
    }

    // A track this task owns that step 3 left holding a count of pieces,
    // restated in the unit the task is billed in.
    for (const fix of r.trackQuanFixes) {
      const id = trackRowId.get(fix.track);
      if (!id) continue;
      typeDetailWrites.push(async () => {
        try {
          await ddb.send(
            new UpdateCommand({
              TableName: trackTable,
              Key: { id },
              UpdateExpression: "SET #q = :q, #tp = :tp, #upd = :upd",
              ExpressionAttributeNames: {
                "#q": "quan",
                "#tp": "totalprice",
                "#upd": "updatedAt",
              },
              ExpressionAttributeValues: {
                ":q": fix.quan,
                ":tp": fix.totalprice,
                ":upd": now,
              },
            })
          );
        } catch {
          typeDetailFailed += 1;
        }
      });
    }
  }

  await runBatched(typeDetailWrites);

  // Last of all: one Date record per surveyed date, and none for a date
  // nothing was surveyed on. It runs here rather than first so the table is
  // tidied against the run that has just finished, and so a run that fails
  // earlier leaves the Date table alone.
  const dateTidy = await tidyDateTable(dateTable, locations);

  return {
    ok: true,
    dateDuplicatesRemoved: dateTidy.removedDuplicates,
    dateDuplicateDates: dateTidy.duplicateDates,
    dateOrphansRemoved: dateTidy.removedOrphans,
    dateOrphanDates: dateTidy.orphanDates,
    dateError: dateTidy.error ?? null,
    tracksProcessed: plan.computedTracks.length,
    pointsUpdated: plan.locationLengthUpdates.length,
    pointCount: plan.pointGeoJson.features.length,
    lineCount: plan.lineGeoJson.features.length,
    areaCount: plan.areaGeoJson.features.length,
    ...step0,
    tripCount: trips.length,
    tripsError,
    typeDetailUpdated: changed.length - typeDetailFailed,
    typeDetailTasks: rollups.length,
    typeDetailPointTasks: pointTasks,
    typeDetailAreaTasks: areaTasks,
    typeDetailDetails,
    typeDetailError: typeDetailFailed
      ? `${typeDetailFailed} task(s) could not be written`
      : null,
    durationMs: Date.now() - startedAt,
  };
};
