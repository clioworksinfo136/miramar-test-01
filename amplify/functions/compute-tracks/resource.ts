import { defineFunction } from "@aws-amplify/backend";

export const computeTracks = defineFunction({
  name: "compute-tracks",
  entry: "./handler.ts",
  runtime: 22,
  memoryMB: 1024,
  timeoutSeconds: 60,
  resourceGroupName: "data",
});
