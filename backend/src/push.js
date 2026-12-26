/**
 * Firebase Cloud Messaging (FCM) for vendor device push.
 *
 * Configure with either:
 *   FIREBASE_SERVICE_ACCOUNT_JSON  — full service-account JSON string
 *   FIREBASE_SERVICE_ACCOUNT_PATH  — path to the JSON file
 *   FIREBASE_PROJECT_ID            — optional override (else taken from JSON)
 *
 * OTP verification stays on SMS. Vendor lifecycle + queue alerts prefer push.
 */
import { readFileSync } from "node:fs";
import { query } from "./db.js";
import { realMessagesAllowed } from "./realMessages.js";

let messaging = null;
let initAttempted = false;
let initError = null;

function loadServiceAccount() {
  const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (raw) {
    return JSON.parse(raw);
  }
  const filePath = String(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || "").trim();
  if (filePath) {
    return JSON.parse(readFileSync(filePath, "utf8"));
  }
  return null;
}

export function pushConfigured() {
  if (!realMessagesAllowed()) return false;
  try {
    return Boolean(loadServiceAccount());
  } catch {
    return false;
  }
}

/**
 * Public Firebase web client config for vendor browser push (FCM).
 * These values are safe to expose (same as a Firebase web app snippet).
 *
 * Env (preferred):
 *   FIREBASE_WEB_CONFIG_JSON — full JSON: { apiKey, authDomain, projectId,
 *     messagingSenderId, appId, vapidKey, storageBucket? }
 * Or individual:
 *   FIREBASE_WEB_API_KEY, FIREBASE_WEB_AUTH_DOMAIN, FIREBASE_WEB_PROJECT_ID,
 *   FIREBASE_WEB_MESSAGING_SENDER_ID, FIREBASE_WEB_APP_ID, FIREBASE_WEB_VAPID_KEY
 */
export function getFirebaseWebClientConfig() {
  const raw = String(process.env.FIREBASE_WEB_CONFIG_JSON || "").trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.apiKey && parsed?.projectId && parsed?.appId && parsed?.vapidKey) {
        return {
          apiKey: String(parsed.apiKey),
          authDomain: String(parsed.authDomain || `${parsed.projectId}.firebaseapp.com`),
          projectId: String(parsed.projectId),
          storageBucket: parsed.storageBucket
            ? String(parsed.storageBucket)
            : `${parsed.projectId}.appspot.com`,
          messagingSenderId: String(parsed.messagingSenderId || ""),
          appId: String(parsed.appId),
          vapidKey: String(parsed.vapidKey),
        };
      }
    } catch {
      /* fall through */
    }
  }

  const apiKey = String(process.env.FIREBASE_WEB_API_KEY || "").trim();
  const projectId = String(
    process.env.FIREBASE_WEB_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || ""
  ).trim();
  const appId = String(process.env.FIREBASE_WEB_APP_ID || "").trim();
  const vapidKey = String(process.env.FIREBASE_WEB_VAPID_KEY || "").trim();
  const messagingSenderId = String(process.env.FIREBASE_WEB_MESSAGING_SENDER_ID || "").trim();
  if (!apiKey || !projectId || !appId || !vapidKey || !messagingSenderId) {
    return null;
  }
  return {
    apiKey,
    authDomain: String(
      process.env.FIREBASE_WEB_AUTH_DOMAIN || `${projectId}.firebaseapp.com`
    ).trim(),
    projectId,
    storageBucket: String(
      process.env.FIREBASE_WEB_STORAGE_BUCKET || `${projectId}.appspot.com`
    ).trim(),
    messagingSenderId,
    appId,
    vapidKey,
  };
}

export function vendorWebPushEnabled() {
  return Boolean(getFirebaseWebClientConfig());
}

async function getMessaging() {
  if (messaging) return messaging;
  if (initAttempted) {
    if (initError) throw initError;
    return null;
  }
  initAttempted = true;
  try {
    const account = loadServiceAccount();
    if (!account) {
      initError = new Error(
        "Firebase is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_SERVICE_ACCOUNT_PATH."
      );
      throw initError;
    }
    const admin = (await import("firebase-admin")).default;
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert(account),
        projectId: process.env.FIREBASE_PROJECT_ID || account.project_id,
      });
    }
    messaging = admin.messaging();
    return messaging;
  } catch (error) {
    initError = error;
    throw error;
  }
}

export async function upsertVendorPushToken({
  vendorId,
  token,
  platform = "android",
  deviceLabel = null,
}) {
  const value = String(token || "").trim();
  if (!vendorId || !value) return null;
  const result = await query(
    `
      INSERT INTO vendor_push_tokens (vendor_id, token, platform, device_label, updated_at)
      VALUES ($1, $2, $3, $4, NOW())
      ON CONFLICT (token)
      DO UPDATE SET
        vendor_id = EXCLUDED.vendor_id,
        platform = EXCLUDED.platform,
        device_label = COALESCE(EXCLUDED.device_label, vendor_push_tokens.device_label),
        updated_at = NOW()
      RETURNING id, vendor_id, token, platform, device_label, created_at, updated_at
    `,
    [vendorId, value, String(platform || "android").slice(0, 32), deviceLabel]
  );
  return result.rows[0] || null;
}

export async function deleteVendorPushToken({ vendorId = null, token }) {
  const value = String(token || "").trim();
  if (!value) return 0;
  if (vendorId) {
    const result = await query(
      `DELETE FROM vendor_push_tokens WHERE vendor_id = $1 AND token = $2`,
      [vendorId, value]
    );
    return result.rowCount || 0;
  }
  const result = await query(`DELETE FROM vendor_push_tokens WHERE token = $1`, [value]);
  return result.rowCount || 0;
}

export async function listPushTokensForVendorIds(vendorIds = []) {
  const ids = [...new Set((vendorIds || []).map(Number).filter((id) => id > 0))];
  if (!ids.length) return [];
  const result = await query(
    `
      SELECT id, vendor_id, token, platform
      FROM vendor_push_tokens
      WHERE vendor_id = ANY($1::int[])
      ORDER BY updated_at DESC
    `,
    [ids]
  );
  return result.rows;
}

export async function listPushTokensForVendorPhones(phones = []) {
  const normalized = [
    ...new Set(
      (phones || [])
        .map((phone) => String(phone || "").replace(/\D/g, ""))
        .filter((phone) => phone.length >= 10)
    ),
  ];
  if (!normalized.length) return { tokens: [], vendorIds: [] };
  const result = await query(
    `
      SELECT t.id, t.vendor_id, t.token, t.platform, v.phone
      FROM vendor_push_tokens t
      INNER JOIN vendors v ON v.id = t.vendor_id
      WHERE regexp_replace(COALESCE(v.phone, ''), '\\D', '', 'g') = ANY($1::text[])
      ORDER BY t.updated_at DESC
    `,
    [normalized]
  );
  return {
    tokens: result.rows,
    vendorIds: [...new Set(result.rows.map((row) => row.vendor_id))],
  };
}

async function pruneInvalidToken(token) {
  if (!token) return;
  await query(`DELETE FROM vendor_push_tokens WHERE token = $1`, [token]);
}

function isInvalidTokenError(code = "") {
  return (
    code.includes("registration-token-not-registered") ||
    code.includes("invalid-registration-token")
  );
}

/**
 * Send a push to FCM tokens. Android tokens get a notification payload; web
 * tokens get data only, so the vendor service worker alone shows the
 * notification and routes the click (no duplicate from the Firebase SDK).
 * `tokens` may be strings (treated as Android) or { token, platform } rows.
 * Never throws for partial failures — returns per-token results.
 */
export async function sendVendorPush({
  tokens = [],
  title,
  body,
  data = {},
}) {
  const byToken = new Map();
  for (const entry of tokens || []) {
    const token = String(typeof entry === "string" ? entry : entry?.token || "").trim();
    if (!token) continue;
    const platform = typeof entry === "string" ? "android" : String(entry.platform || "android");
    byToken.set(token, platform === "web" ? "web" : "android");
  }
  if (!byToken.size) {
    return { sent: false, reason: "no_tokens", results: [] };
  }
  if (!pushConfigured()) {
    console.log(`[push:web] would notify ${byToken.size} device(s): ${title} — ${body}`);
    return { sent: false, reason: "not_configured", results: [] };
  }

  let client;
  try {
    client = await getMessaging();
  } catch (error) {
    console.error("[push] init failed:", error.message);
    return { sent: false, reason: "init_failed", error: error.message, results: [] };
  }

  const stringData = Object.fromEntries(
    Object.entries({
      title,
      body,
      ...(data || {}),
    }).map(([key, value]) => [key, String(value ?? "")])
  );

  const groups = {
    android: {
      notification: { title, body },
      data: stringData,
      android: {
        priority: "high",
        notification: {
          channelId: "queueless_vendor",
          priority: "high",
        },
      },
    },
    web: {
      data: stringData,
      webpush: {
        headers: { Urgency: "high", TTL: "86400" },
        // A visible notification, not data alone. Chrome drops data-only pushes
        // when the vendor site is in the background, which is how joins from
        // the customer app were reaching the vendor app and not the browser.
        notification: { title, body },
      },
    },
  };

  const results = [];
  for (const [platform, message] of Object.entries(groups)) {
    const platformTokens = [...byToken].filter(([, p]) => p === platform).map(([t]) => t);
    // FCM multicast supports up to 500 tokens.
    for (let i = 0; i < platformTokens.length; i += 500) {
      const chunk = platformTokens.slice(i, i + 500);
      try {
        const response = await client.sendEachForMulticast({ tokens: chunk, ...message });
        response.responses.forEach((entry, index) => {
          const token = chunk[index];
          if (entry.success) {
            results.push({ token, platform, ok: true, id: entry.messageId || null });
            return;
          }
          const code = entry.error?.code || "";
          if (isInvalidTokenError(code)) void pruneInvalidToken(token);
          results.push({
            token,
            platform,
            ok: false,
            error: entry.error?.message || "send failed",
            code,
          });
        });
      } catch (error) {
        console.error("[push] multicast failed:", error.message);
        for (const token of chunk) {
          results.push({ token, platform, ok: false, error: error.message });
        }
      }
    }
  }

  const okCount = results.filter((row) => row.ok).length;
  return {
    sent: okCount > 0,
    reason: okCount > 0 ? null : "all_failed",
    results,
  };
}

/** Most notifications a vendor keeps; older ones are dropped on the next save. */
const VENDOR_NOTIFICATION_LIMIT = 200;

/**
 * Store a notification for each vendor so the vendor apps can list it later.
 * Never throws: a failed save must not stop the push going out.
 */
export async function saveVendorNotifications({ vendorIds = [], title, body, data = {} }) {
  const ids = [...new Set((vendorIds || []).map(Number).filter((id) => id > 0))];
  if (!ids.length) return [];
  // Strings only, like the push payload, so the apps can read data as a string map.
  const stored = Object.fromEntries(
    Object.entries(data || {}).map(([key, value]) => [key, String(value ?? "")])
  );
  try {
    const result = await query(
      `
        INSERT INTO vendor_notifications (vendor_id, type, title, body, data)
        SELECT unnest($1::int[]), $2, $3, $4, $5::jsonb
        RETURNING id, vendor_id
      `,
      [ids, stored.type || "", String(title || ""), String(body || ""), JSON.stringify(stored)]
    );
    await query(
      `
        DELETE FROM vendor_notifications n
        USING (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY vendor_id ORDER BY created_at DESC, id DESC) AS rank
          FROM vendor_notifications
          WHERE vendor_id = ANY($1::int[])
        ) ranked
        WHERE n.id = ranked.id AND ranked.rank > $2
      `,
      [ids, VENDOR_NOTIFICATION_LIMIT]
    );
    return result.rows;
  } catch (error) {
    console.error("[notifications] save failed:", error.message);
    return [];
  }
}

export async function listVendorNotifications({ vendorId, limit = 50 }) {
  const size = Math.min(Math.max(Number(limit) || 50, 1), VENDOR_NOTIFICATION_LIMIT);
  const [list, unread] = await Promise.all([
    query(
      `
        SELECT id, type, title, body, data, read_at, created_at
        FROM vendor_notifications
        WHERE vendor_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2
      `,
      [vendorId, size]
    ),
    query(
      `SELECT COUNT(*)::int AS count FROM vendor_notifications WHERE vendor_id = $1 AND read_at IS NULL`,
      [vendorId]
    ),
  ]);
  return {
    notifications: list.rows.map((row) => ({
      id: row.id,
      type: row.type,
      title: row.title,
      body: row.body,
      data: row.data || {},
      read: Boolean(row.read_at),
      created_at: row.created_at,
    })),
    unread_count: unread.rows[0]?.count || 0,
  };
}

/** Mark the given notifications read, or all of them when `ids` is empty. */
export async function markVendorNotificationsRead({ vendorId, ids = [] }) {
  const list = [...new Set((ids || []).map(Number).filter((id) => id > 0))];
  const result = list.length
    ? await query(
        `
          UPDATE vendor_notifications SET read_at = NOW()
          WHERE vendor_id = $1 AND id = ANY($2::int[]) AND read_at IS NULL
        `,
        [vendorId, list]
      )
    : await query(
        `UPDATE vendor_notifications SET read_at = NOW() WHERE vendor_id = $1 AND read_at IS NULL`,
        [vendorId]
      );
  return result.rowCount || 0;
}

async function vendorIdsForPhones(phones = []) {
  const normalized = [
    ...new Set(
      (phones || [])
        .map((phone) => String(phone || "").replace(/\D/g, ""))
        .filter((phone) => phone.length >= 10)
    ),
  ];
  if (!normalized.length) return [];
  const result = await query(
    `
      SELECT id FROM vendors
      WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[])
    `,
    [normalized]
  );
  return result.rows.map((row) => row.id);
}

export async function notifyVendorsPushByPhones({
  phones,
  title,
  body,
  data = {},
}) {
  await saveVendorNotifications({
    vendorIds: await vendorIdsForPhones(phones).catch(() => []),
    title,
    body,
    data,
  });
  const { tokens } = await listPushTokensForVendorPhones(phones);
  if (!tokens.length) {
    return { sent: false, reason: "no_tokens", results: [] };
  }
  return sendVendorPush({
    tokens,
    title,
    body,
    data,
  });
}

export async function notifyVendorsPushByIds({
  vendorIds,
  title,
  body,
  data = {},
}) {
  await saveVendorNotifications({ vendorIds, title, body, data });
  const tokens = await listPushTokensForVendorIds(vendorIds);
  if (!tokens.length) {
    return { sent: false, reason: "no_tokens", results: [] };
  }
  return sendVendorPush({
    tokens,
    title,
    body,
    data,
  });
}
