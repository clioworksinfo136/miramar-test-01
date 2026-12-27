import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { nearestChainage } from "../../../src/trackCompute";
import { STATION_POINTS } from "./stationPoints";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

type Args = {
  lat?: number | null;
  lng?: number | null;
  /** When given, the station is written onto that Location01 row. */
  locationId?: string | null;
};

type Result = {
  ok: boolean;
  error: string | null;
  station: string | null;
  stationFt: number | null;
  distanceFt: number | null;
  updated: boolean;
};

const fail = (error: string): Result => ({
  ok: false,
  error,
  station: null,
  stationFt: null,
  distanceFt: null,
  updated: false,
});

export const handler = async (event: { arguments?: Args }): Promise<Result> => {
  const lat = Number(event?.arguments?.lat);
  const lng = Number(event?.arguments?.lng);
  const locationId = event?.arguments?.locationId ?? null;

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return fail("lat and lng are required numbers.");
  }
  if (!STATION_POINTS.length) {
    return fail("No station points are bundled with this function.");
  }

  // The same lookup Compute uses to fill a missing station, so the two
  // always agree.
  const found = nearestChainage(lat, lng);
  if (!found) return fail("No station points are bundled with this function.");
  const { station, stationFt, distanceFt } = found;
  let updated = false;

  if (locationId) {
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: process.env.LOCATION_TABLE!,
          Key: { id: locationId },
          UpdateExpression: "SET #station = :station, #upd = :upd",
          // The row has to exist: without this a bad id would quietly write a
          // new record holding nothing but an id and a station.
          ConditionExpression: "attribute_exists(id)",
          ExpressionAttributeNames: {
            "#station": "station",
            "#upd": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":station": station,
            ":upd": new Date().toISOString(),
          },
        })
      );
      updated = true;
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name === "ConditionalCheckFailedException") {
        return {
          ok: false,
          error: `No Location01 row with id ${locationId}.`,
          station,
          stationFt,
          distanceFt,
          updated: false,
        };
      }
      return {
        ok: false,
        error: (err as Error)?.message ?? String(err),
        station,
        stationFt,
        distanceFt,
        updated: false,
      };
    }
  }

  return {
    ok: true,
    error: null,
    station,
    stationFt,
    distanceFt,
    updated,
  };
};
