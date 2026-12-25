/**
 * Vite environment types. Every VITE_ variable is embedded in the public
 * browser bundle — only publishable values belong here. Bot tokens, API
 * hashes and other secrets live in server env (api/) without VITE_ prefix.
 */
/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  readonly VITE_APP_GOOGLE_CLIENT_ID?: string;
  readonly VITE_AUTH_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
