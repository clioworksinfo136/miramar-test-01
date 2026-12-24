import { defineFunction } from "@aws-amplify/backend";

export const nearestStation = defineFunction({
  name: "nearest-station",
  entry: "./handler.ts",
  runtime: 22,
  // The stations are a few hundred rows held in the bundle, so the work is a
  // single pass over them and one write.
  memoryMB: 256,
  timeoutSeconds: 15,
  resourceGroupName: "data",
});
