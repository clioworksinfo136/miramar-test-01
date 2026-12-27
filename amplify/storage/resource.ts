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
    // Site photos attached to a day on the Date tab.
    "daily-photos/*": [
      allow.guest.to(["read", "write", "delete"]),
      allow.authenticated.to(["read", "write", "delete"]),
    ],
    // Plan sheets, turned so chainage runs north the way the map draws it.
    // Read-only for everyone: they come from the drawing set, so the app has
    // no business rewriting them.
    "drawings/*": [
      allow.guest.to(["read"]),
      allow.authenticated.to(["read"]),
    ],
  }),
});
