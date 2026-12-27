import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
} from "aws-lambda";
import type {
  ComputeLocationInput,
  ComputeTypeDetailInput,
} from "../../../src/trackCompute";
import {
  DEFAULT_TRIP_REFERENCE,
  buildTrips,
  pointTimeMs,
} from "../../../src/tripPaths";

/**
 * GET /trips - every line track in Location01 as a deck.gl TripsLayer
 * record, points in Date + Time order:
 *
 *   [{ track, color, type, category, timestamps, path }, ...]
 *
 * timestamps are days since the reference date (2026-06-01 unless the
 * caller passes ?ref=YYYY-MM-DD), one per point, so TripsLayer's
 * currentTime runs in days. path is [[lng, lat], ...] in the same order.
 *
 * Optional query parameters:
 *   ref    reference date, YYYY-MM-DD
 *   track  only this track number
 */

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function reply(statusCode: number, body: unknown): APIGatewayProxyResult {
  return {
    statusCode,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      // Field crews add points through the day; a minute is fresh enough
      // for an animation and spares the tables on every replay.
      "Cache-Control": "public, max-age=60",
    },
    body: JSON.stringify(body),
  };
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

export const handler = async (
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> => {
  if (event?.httpMethod === "OPTIONS") return reply(204, "");

  const params = event?.queryStringParameters ?? {};
  const refText = (params.ref ?? DEFAULT_TRIP_REFERENCE).trim();
  const refMs = pointTimeMs(refText);
  if (refMs == null) {
    return reply(400, { error: "ref must be a date, YYYY-MM-DD." });
  }
  let onlyTrack: number | null = null;
  if (params.track != null && params.track !== "") {
    onlyTrack = Number(params.track);
    if (!Number.isInteger(onlyTrack)) {
      return reply(400, { error: "track must be a whole number." });
    }
  }

  try {
    const [locations, typeDetails] = await Promise.all([
      scanAll<ComputeLocationInput>(process.env.LOCATION_TABLE!),
      scanAll<ComputeTypeDetailInput>(process.env.TYPE_DETAIL_TABLE!),
    ]);

    const trips = buildTrips(locations, typeDetails, { refMs, onlyTrack });
    return reply(200, trips);
  } catch (err) {
    console.error("trip-path failed", err);
    return reply(500, { error: "Could not build the trips." });
  }
};
