import { type ClientSchema, a, defineData } from "@aws-amplify/backend";
import { computeTracks } from "../functions/compute-tracks/resource";
import { nearestStation } from "../functions/nearest-station/resource";

/*== SCHEMA ===============================================================
Defines a "Location01" database table. The authorization rule below
specifies that any user authenticated via an API key can "create", "read",
"update", and "delete" any "Location01" records.
=========================================================================*/
const schema = a.schema({
  Location01: a
    .model({
      date: a.date().required(),
      time: a.time(),
      track: a.integer().required(),
      category: a.string().required(),
      type: a.string().required(),
      diameter: a.float(),
      length: a.float().required(),
      lat: a.float().required(),
      lng: a.float().required(),
      username: a.string(),
      description: a.string(),
      width: a.float(),
      photos: a.string().array(),
      photoItems: a.hasMany("LocationPhoto", "locationId"),
      station: a.string(),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  LocationPhoto: a
    .model({
      locationId: a.id().required(),
      location: a.belongsTo("Location01", "locationId"),
      path: a.string().required(),
      comment: a.string(),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  Category: a
    .model({
      rank:a.integer(),
      category: a.string().required(),
      typeDetails: a.hasMany("TypeDetail", "categoryId"),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  // taskNumber, unitPrice and unitMeasure stand for "task#", "unit-price" and
  // "unit-measure": GraphQL field names allow only letters, digits and
  // underscores, so # and - cannot appear in them.
  TypeDetail: a
    .model({
      // category keeps the plain name the rows were loaded with; categoryId
      // is the link to a Category record. categoryRef cannot be called
      // "category" because that field name is already taken.
      category: a.string(),
      categoryId: a.id(),
      categoryRef: a.belongsTo("Category", "categoryId"),
      taskNumber: a.string(),
      task: a.string(),
      shape: a.string(),
      geometry: a.string(),
      estimatedQuantity: a.float(),
      unitPrice: a.float(),
      unitMeasure: a.string(),
      quantity: a.float(),
      price: a.float(),
      weight: a.float(),
      unitWeight: a.float(),
      numberOfPoints: a.integer(),
      areainSqYard: a.float(),
      color: a.string(),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  Date: a
    .model({
      date: a.date(),
      contractor: a.string(),
      representative: a.string(),
      title: a.string(),
      project_number: a.string(),
      contract_number: a.string(),
      temperature: a.integer(),
      clear: a.boolean(),
      cloudy: a.boolean(),
      windy: a.boolean(),
      partly_cloudy: a.boolean(),
      rain: a.boolean(),
      no_rain: a.boolean(),
      shift: a.enum(["Day", "Night"]),
      remark: a.string(),
      equipment: a.string(),
      equipmentUsages: a.hasMany("EquipmentUsage", "dateId"),
      contractorWorkforces: a.hasMany("ContractorWorkforce", "dateId"),
      subcontractorWorkforces: a.hasMany("SubcontractorWorkforce", "dateId"),
      contractorName: a.string(),
      contractorTitle: a.string(),
      generalobservations: a.string(),
      // Storage paths of the day's photos, under daily-photos/<dateId>/.
      photos: a.string().array(),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  Equipment: a
    .model({
      EquipmentID: a.string(),
      Equipment: a.string(),
      Capacity: a.string(),
      usages: a.hasMany("EquipmentUsage", "equipmentId"),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  EquipmentUsage: a
    .model({
      dateId: a.id().required(),
      dateRef: a.belongsTo("Date", "dateId"),
      equipmentId: a.id().required(),
      equipmentRef: a.belongsTo("Equipment", "equipmentId"),
      // "used" is not the same fact as "hours": a machine mobilised but idle
      // is used with 0 hours, which a missing row could never say.
      used: a.boolean().required().default(false),
      standbyhours: a.integer(),
      downhours: a.integer(),
      comment: a.string(),
    })
    .identifier(["dateId", "equipmentId"])
    .authorization((allow) => [allow.publicApiKey()]),

  // One line of the day's work force: how many, and doing what.
  ContractorWorkforce: a
    .model({
      dateId: a.id().required(),
      dateRef: a.belongsTo("Date", "dateId"),
      NumberofLabor: a.integer(),
      ClassificationDuties: a.string(),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  // One line of the day's work force: how many, and doing what.
  SubcontractorWorkforce: a
    .model({
      dateId: a.id().required(),
      dateRef: a.belongsTo("Date", "dateId"),
      NumberofLabor: a.integer(),
      ClassificationDuties: a.string(),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  Track: a
    .model({
      track: a.integer().required(),
      geometry: a.string().default("line"),
      yd2: a.float(),
      unitprice: a.float(),
      totalprice: a.float(),
      quan: a.float(),
      width: a.float(),
      fitting:a.integer(),
      valve:a.integer(),
      weight: a.float(),
      numpoint: a.integer(),
    })
    .authorization((allow) => [allow.publicApiKey()]),

  ComputeTracksResult: a.customType({
    ok: a.boolean().required(),
    error: a.string(),
    tracksProcessed: a.integer(),
    pointsUpdated: a.integer(),
    pointCount: a.integer(),
    lineCount: a.integer(),
    areaCount: a.integer(),
    durationMs: a.integer(),

    // Step 0: the Date table brought back in line with the points, and
    // last run's GeoJSON cleared. Each part reports its own error, so one
    // failing does not hide what the others did.
    dateDuplicatesRemoved: a.integer(),
    dateDuplicateDates: a.string().array(),
    dateOrphansRemoved: a.integer(),
    dateOrphanDates: a.string().array(),
    dateError: a.string(),
    filesRemoved: a.integer(),
    filesError: a.string(),

    // Step 5: trips.json for the animation.
    tripCount: a.integer(),
    tripsError: a.string(),

    // Step 6: the point and area tallies written back onto TypeDetail.
    typeDetailUpdated: a.integer(),
    typeDetailTasks: a.integer(),
    typeDetailPointTasks: a.integer(),
    typeDetailAreaTasks: a.integer(),
    typeDetailDetails: a.string().array(),
    typeDetailError: a.string(),
  }),

  computeTracks: a
    .mutation()
    .returns(a.ref("ComputeTracksResult"))
    .handler(a.handler.function(computeTracks))
    .authorization((allow) => [allow.publicApiKey()]),

  NearestStationResult: a.customType({
    ok: a.boolean().required(),
    error: a.string(),
    // Chainage as the drawing writes it, e.g. "26+80".
    station: a.string(),
    stationFt: a.float(),
    distanceFt: a.float(),
    // Whether a Location01 row was written, which only happens when a
    // locationId is passed.
    updated: a.boolean(),
  }),

  nearestStation: a
    .mutation()
    .arguments({
      lat: a.float().required(),
      lng: a.float().required(),
      // Omit it to ask which station a point is nearest without saving.
      locationId: a.id(),
    })
    .returns(a.ref("NearestStationResult"))
    .handler(a.handler.function(nearestStation))
    .authorization((allow) => [allow.publicApiKey()]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "apiKey",
    // API Key is used for a.allow.publicApiKey() rules
    apiKeyAuthorizationMode: {
      expiresInDays: 30,
    },
  },
});
