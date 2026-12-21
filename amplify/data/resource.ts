import { type ClientSchema, a, defineData } from "@aws-amplify/backend";

/*== SCHEMA ===============================================================
Defines a "Location01" database table. The authorization rule below
specifies that any user authenticated via an API key can "create", "read",
"update", and "delete" any "Location01" records.
=========================================================================*/
const schema = a.schema({
  Location01: a
    .model({
      name: a.string().required(),
      description: a.string(),
      address: a.string(),
      latitude: a.float(),
      longitude: a.float(),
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
