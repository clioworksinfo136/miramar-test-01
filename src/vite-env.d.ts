/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Mapbox public access token (pk.*). Set in .env.local or Amplify env vars. */
  readonly VITE_MAPBOX_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
