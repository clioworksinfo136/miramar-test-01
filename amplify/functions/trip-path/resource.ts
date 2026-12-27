import { defineFunction } from "@aws-amplify/backend";

export const tripPath = defineFunction({
  name: "trip-path",
  entry: "./handler.ts",
  runtime: 22,
  memoryMB: 512,
  timeoutSeconds: 29,
  // Reads the data tables, so it lives with them; otherwise the data stack
  // and the function stack would each depend on the other.
  resourceGroupName: "data",
});
