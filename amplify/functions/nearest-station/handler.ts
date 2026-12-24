import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { distanceFeetPure } from "../../../src/trackCompute";
import { STATION_POINTS, type StationPoint } from "./stationPoints";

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

/**
 * Chainage as a drawing writes it: hundreds of feet, a plus, then the rest.
 * Rounded to the foot: a worked-out chainage lands anywhere between two
 * stations, and a few of the surveyed ones carry hundredths besides.
 */
function formatStation(feet: number): string {
  const whole = Math.round(feet);
  const hundreds = Math.floor(whole / 100);
  const remainder = whole - hundreds * 100;
  return `${hundreds}+${String(remainder).padStart(2, "0")}`;
}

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

  // A few hundred stations, so the two nearest are a straight scan. The same
  // distance function the app and the track compute use, so a station worked
  // out here and a length measured there agree.
  type Hit = { point: StationPoint; ft: number };
  let first: Hit | null = null;
  let second: Hit | null = null;
  for (const candidate of STATION_POINTS) {
    const ft = distanceFeetPure({ lat, lng }, candidate);
    if (!first || ft < first.ft) {
      second = first;
      first = { point: candidate, ft };
    } else if (!second || ft < second.ft) {
      second = { point: candidate, ft };
    }
  }
  if (!first) return fail("No station points are bundled with this function.");

  // The chainage between those two, in proportion to how far the point is
  // from each: the nearer station pulls harder, so the far one's weight is
  // the near one's distance and the other way about. A point sitting on a
  // station gets that station's own chainage back, since its distance is
  // nothing and the other side carries all the weight.
  const spread = second ? first.ft + second.ft : 0;
  const chainageFt =
    second && spread > 0
      ? (first.point.stationFt * second.ft + second.point.stationFt * first.ft) /
        spread
      : first.point.stationFt;

  const distanceFt = Math.round(first.ft * 100) / 100;
  const stationFt = Math.round(chainageFt);
  const station = formatStation(chainageFt);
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
