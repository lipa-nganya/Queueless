/**
 * Runtime settings an admin can change from the Settings page, stored in the
 * `settings` table so they survive a redeploy.
 *
 * Values are cached in memory because they are read on hot paths (every OTP
 * send) and change rarely. A single process owns its cache, so a write through
 * `setSetting` refreshes it immediately.
 */
import { query } from "./db.js";
import { realMessagesAllowed } from "./realMessages.js";

export const SMS_ENABLED = "sms_enabled";
export const WHATSAPP_ENABLED = "whatsapp_enabled";
export const QUEUE_ALERT_CHANNEL = "queue_alert_channel";
export const VENDOR_QUEUE_TEXTS_ENABLED = "vendor_queue_texts_enabled";
export const CONTACT_PHONE = "contact_phone";
export const CONTACT_EMAIL = "contact_email";
export const HQ_ALERT_PHONES = "hq_alert_phones";

export const QUEUE_ALERT_CHANNELS = ["whatsapp", "sms"];

const DEFAULT_CONTACT_PHONE = "+254712674333";

const cache = new Map();
let loaded = false;

function parseBool(value) {
  return String(value).toLowerCase() === "true";
}

export async function loadSettings() {
  const result = await query("SELECT key, value FROM settings");
  cache.clear();
  for (const row of result.rows) cache.set(row.key, row.value);
  loaded = true;
  return cache;
}

async function ensureLoaded() {
  if (!loaded) await loadSettings();
}

export async function getSetting(key, fallback = null) {
  await ensureLoaded();
  return cache.has(key) ? cache.get(key) : fallback;
}

export async function getBoolSetting(key, fallback = false) {
  const value = await getSetting(key, null);
  return value === null ? fallback : parseBool(value);
}

export async function getQueueAlertChannel() {
  const value = String((await getSetting(QUEUE_ALERT_CHANNEL, "whatsapp")) || "whatsapp")
    .trim()
    .toLowerCase();
  return QUEUE_ALERT_CHANNELS.includes(value) ? value : "whatsapp";
}

export async function setSetting(key, value, adminId = null) {
  const stored = typeof value === "boolean" ? String(value) : String(value ?? "");
  await query(
    `
      INSERT INTO settings (key, value, updated_at, updated_by)
      VALUES ($1, $2, NOW(), $3)
      ON CONFLICT (key)
      DO UPDATE SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by
    `,
    [key, stored, adminId]
  );
  cache.set(key, stored);
  return stored;
}

/**
 * Seeds defaults on boot. OTP_MODE used to be the only switch, so it decides
 * the starting value the first time this runs and is ignored afterwards.
 */
export async function seedSettings() {
  const smsFromEnv = (process.env.OTP_MODE || "web").toLowerCase() === "sms";
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
    [SMS_ENABLED, String(smsFromEnv)]
  );
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
    [CONTACT_PHONE, DEFAULT_CONTACT_PHONE]
  );
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
    [CONTACT_EMAIL, ""]
  );
  // Default on when Meta credentials are present so local join alerts work
  // immediately after configuring .env.
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
    [WHATSAPP_ENABLED, String(whatsappProviderConfigured())]
  );
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
    [QUEUE_ALERT_CHANNEL, "whatsapp"]
  );
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
    [VENDOR_QUEUE_TEXTS_ENABLED, "true"]
  );
  await loadSettings();
}

/**
 * True when Advanta has enough configuration to actually deliver a message.
 * The sender ID counts: Advanta rejects any send from one its account has not
 * had approved, so a missing value is as broken as a missing key.
 */
export function smsProviderConfigured() {
  return Boolean(
    realMessagesAllowed() &&
      process.env.ADVANTA_API_KEY &&
      process.env.ADVANTA_PARTNER_ID &&
      process.env.ADVANTA_SHORTCODE
  );
}

export function whatsappProviderConfigured() {
  return Boolean(
    realMessagesAllowed() && process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID
  );
}
