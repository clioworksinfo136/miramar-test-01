import { type ClientSchema, a, defineData } from "@aws-amplify/backend";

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
      type: a.string(),
      diameter: a.float(),
      length: a.float().required(),
      lat: a.float().required(),
      lng: a.float().required(),
      username: a.string(),
      description: a.string(),
      width: a.float(),
      photos: a.string().array(),
      station: a.string(),
    })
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
