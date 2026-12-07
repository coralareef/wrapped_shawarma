export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  /** Owner dashboard password. If unset, the dashboard stays locked (fail closed). */
  ADMIN_TOKEN?: string;
  /** Shown to bank-transfer customers on their order page. */
  BANK_ACCOUNT_DETAILS?: string;
  /** WhatsApp number customers message, digits with country code (e.g. 6737500246). */
  BUSINESS_WHATSAPP?: string;
  PICKUP_AREA_TEXT?: string;
  PICKUP_LOCATION_TEXT?: string;
  PICKUP_MAPS_URL?: string;
  INSTAGRAM_HANDLE?: string;
}

export type AppEnv = { Bindings: Env };
