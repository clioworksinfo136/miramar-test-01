import { defineStorage } from "@aws-amplify/backend";

export const storage = defineStorage({
  name: "miramarLocationPhotos",
  access: (allow) => ({
    "locations/*": [
      allow.guest.to(["read", "write", "delete"]),
      allow.authenticated.to(["read", "write", "delete"]),
    ],
    "geojson/*": [
      allow.guest.to(["read", "write", "delete"]),
      allow.authenticated.to(["read", "write", "delete"]),
    ],
  }),
});
