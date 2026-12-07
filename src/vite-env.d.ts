/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string
  /** Function URL printed by `npm run deploy-auth` */
  readonly VITE_AUTH_URL?: string
}
