/**
 * Google Play data for the admin Performance page.
 *
 * Reads, per Android app: release tracks (Android Publisher API), installs and
 * ratings (the Play Console's monthly CSV reports in Cloud Storage), crash and
 * ANR rates (Play Developer Reporting API) and recent reviews.
 *
 * Credentials (the Play publishing service account), one of:
 *   PLAY_SERVICE_ACCOUNT_JSON  — full service-account JSON string
 *   PLAY_SERVICE_ACCOUNT_PATH  — path to the JSON file
 * Optional:
 *   PLAY_REPORTS_BUCKET — the Play Console's report bucket (Download reports → Copy Cloud Storage URI)
 *
 * Each section fails on its own: a missing permission shows as that section's
 * `error` and the rest of the page still loads.
 */
import crypto from "node:crypto";
import fs from "node:fs";

export const PLAY_APPS = [
  {
    key: "customer",
    name: "Queueless (customer app)",
    packageName: process.env.PLAY_CUSTOMER_PACKAGE || "tech.thewolfgang.queueless.customer",
  },
  {
    key: "vendor",
    name: "Queueless Vendor",
    packageName: process.env.PLAY_VENDOR_PACKAGE || "tech.thewolfgang.queueless.vendor",
  },
];

const REPORTS_BUCKET = process.env.PLAY_REPORTS_BUCKET || "pubsite_prod_5733326054509450958";
const CACHE_MS = 30 * 60 * 1000;
const SCOPES = {
  publisher: "https://www.googleapis.com/auth/androidpublisher",
  reporting: "https://www.googleapis.com/auth/playdeveloperreporting",
  storage: "https://www.googleapis.com/auth/devstorage.read_only",
};

let cached = null; // { at, payload }
let inflight = null;
const tokens = new Map(); // scope -> { token, exp }

function credentials() {
  const raw = String(process.env.PLAY_SERVICE_ACCOUNT_JSON || "").trim();
  if (raw) return JSON.parse(raw);
  const filePath = String(process.env.PLAY_SERVICE_ACCOUNT_PATH || "").trim();
  if (filePath) return JSON.parse(fs.readFileSync(filePath, "utf8"));
  return null;
}

export function playStatsConfigured() {
  return Boolean(
    String(process.env.PLAY_SERVICE_ACCOUNT_JSON || "").trim() ||
      String(process.env.PLAY_SERVICE_ACCOUNT_PATH || "").trim()
  );
}

class PlayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function accessToken(scope) {
  const hit = tokens.get(scope);
  if (hit && hit.exp - 60_000 > Date.now()) return hit.token;
  const key = credentials();
  if (!key) throw new PlayError(0, "not_configured");
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: key.client_email,
    scope,
    aud: key.token_uri,
    iat: now,
    exp: now + 3600,
  })}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), key.private_key).toString("base64url");
  const response = await fetch(key.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${unsigned}.${signature}`,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new PlayError(response.status, "auth_failed");
  tokens.set(scope, { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 });
  return data.access_token;
}

async function google(scope, url, { method = "GET", body, raw = false } = {}) {
  const token = await accessToken(scope);
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let message = text.slice(0, 300);
    try {
      message = JSON.parse(text).error?.message || message;
    } catch {
      /* keep text */
    }
    throw new PlayError(response.status, message);
  }
  if (raw) return Buffer.from(await response.arrayBuffer());
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

// What the admin sees when a section can't load.
function sectionError(error) {
  if (error?.message === "not_configured") return "not_configured";
  if (error?.status === 401 || error?.status === 403) return "no_access";
  if (error?.status === 404) return "no_data";
  console.error("Play stats section failed:", error?.status, error?.message);
  return "unavailable";
}

// ----------------------------------------------------------------- tracks

const TRACK_LABELS = {
  production: "Production",
  beta: "Open testing",
  alpha: "Closed testing",
  internal: "Internal testing",
};

async function tracks(packageName) {
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/edits`;
  // Reading tracks needs a throwaway edit; it is deleted unchanged, so nothing is published.
  const edit = await google(SCOPES.publisher, base, { method: "POST" });
  try {
    const data = await google(SCOPES.publisher, `${base}/${edit.id}/tracks`);
    const order = ["production", "beta", "alpha", "internal"];
    return (data.tracks || [])
      .filter((t) => (t.releases || []).length)
      .sort((a, b) => order.indexOf(a.track) - order.indexOf(b.track))
      .map((t) => ({
        track: t.track,
        label: TRACK_LABELS[t.track] || t.track,
        releases: t.releases.map((r) => ({
          name: r.name || "",
          status: r.status || "",
          versionCodes: r.versionCodes || [],
          userFraction: r.userFraction ?? null,
        })),
      }));
  } finally {
    await google(SCOPES.publisher, `${base}/${edit.id}`, { method: "DELETE" }).catch(() => {});
  }
}

// ----------------------------------------------------- installs and ratings

function yyyymm(date) {
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

// The Play reports are UTF-16 CSV files with a header row.
function parseReport(buffer) {
  let text;
  if (buffer[0] === 0xff && buffer[1] === 0xfe) text = buffer.subarray(2).toString("utf16le");
  else if (buffer[0] === 0xfe && buffer[1] === 0xff) text = Buffer.from(buffer.subarray(2)).swap16().toString("utf16le");
  else text = buffer.toString("utf8").replace(/^﻿/, "");
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return [];
  const split = (line) => line.split(",").map((cell) => cell.trim().replace(/^"|"$/g, ""));
  const header = split(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = split(line);
    return Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ""]));
  });
}

async function monthlyReport(kind, packageName, months) {
  const rows = [];
  let found = false;
  let lastError = null;
  for (const month of months) {
    const object = `stats/${kind}/${kind}_${packageName}_${month}_overview.csv`;
    try {
      const buffer = await google(
        SCOPES.storage,
        `https://storage.googleapis.com/storage/v1/b/${REPORTS_BUCKET}/o/${encodeURIComponent(object)}?alt=media`,
        { raw: true }
      );
      rows.push(...parseReport(buffer));
      found = true;
    } catch (error) {
      if (error.status !== 404) lastError = error;
    }
  }
  if (!found && lastError) throw lastError;
  return rows.sort((a, b) => String(a.Date).localeCompare(String(b.Date)));
}

const num = (value) => {
  const n = Number(String(value ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) && String(value ?? "").trim() !== "" ? n : null;
};

async function installs(packageName) {
  const now = new Date();
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const rows = await monthlyReport("installs", packageName, [yyyymm(lastMonth), yyyymm(now)]);
  if (!rows.length) return { available: false, error: "no_data" };
  const daily = rows.slice(-30).map((row) => ({
    date: row.Date,
    installs: num(row["Daily User Installs"]) ?? num(row["Daily Device Installs"]) ?? 0,
    uninstalls: num(row["Daily User Uninstalls"]) ?? num(row["Daily Device Uninstalls"]) ?? 0,
  }));
  const latest = rows[rows.length - 1];
  return {
    available: true,
    asOf: latest.Date,
    totalUserInstalls: num(latest["Total User Installs"]),
    activeDevices: num(latest["Active Device Installs"]),
    last30: {
      installs: daily.reduce((sum, d) => sum + d.installs, 0),
      uninstalls: daily.reduce((sum, d) => sum + d.uninstalls, 0),
    },
    daily,
  };
}

async function ratings(packageName) {
  const now = new Date();
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const rows = await monthlyReport("ratings", packageName, [yyyymm(lastMonth), yyyymm(now)]);
  const withTotal = rows.filter((row) => num(row["Total Average Rating"]) !== null);
  if (!withTotal.length) return { available: false, error: "no_data" };
  const latest = withTotal[withTotal.length - 1];
  return { available: true, asOf: latest.Date, average: num(latest["Total Average Rating"]) };
}

// ------------------------------------------------------------------ vitals

function civilDate(value) {
  return value ? `${value.year}-${String(value.month).padStart(2, "0")}-${String(value.day).padStart(2, "0")}` : "";
}

async function vitalRate(packageName, metricSet, metric) {
  const base = `https://playdeveloperreporting.googleapis.com/v1beta1/apps/${packageName}/${metricSet}`;
  const meta = await google(SCOPES.reporting, base);
  const end = (meta.freshnessInfo?.freshnesses || []).find((f) => f.aggregationPeriod === "DAILY")?.latestEndTime;
  if (!end) return { rate: null, users: null, asOf: "" };
  const endDate = new Date(Date.UTC(end.year, end.month - 1, end.day));
  const startDate = new Date(endDate);
  startDate.setUTCDate(startDate.getUTCDate() - 27);
  const civil = (d) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), timeZone: end.timeZone });
  const result = await google(SCOPES.reporting, `${base}:query`, {
    method: "POST",
    body: {
      timelineSpec: { aggregationPeriod: "DAILY", startTime: civil(startDate), endTime: civil(endDate) },
      metrics: [`${metric}28dUserWeighted`, "distinctUsers"],
    },
  });
  const rows = result.rows || [];
  if (!rows.length) return { rate: null, users: null, asOf: civilDate(end) };
  const latest = rows[rows.length - 1];
  const value = (name) => {
    const m = (latest.metrics || []).find((entry) => entry.metric === name);
    const decimal = m?.decimalValue?.value;
    return decimal !== undefined ? Number(decimal) : null;
  };
  return { rate: value(`${metric}28dUserWeighted`), users: value("distinctUsers"), asOf: civilDate(end) };
}

async function vitals(packageName) {
  const [crash, anr] = await Promise.all([
    vitalRate(packageName, "crashRateMetricSet", "crashRate"),
    vitalRate(packageName, "anrRateMetricSet", "anrRate"),
  ]);
  return {
    available: crash.rate !== null || anr.rate !== null,
    asOf: crash.asOf || anr.asOf,
    crashRate: crash.rate,
    anrRate: anr.rate,
    users: crash.users ?? anr.users,
    // Google's "bad behaviour" thresholds; above them Play can lower the app's visibility.
    thresholds: { crashRate: 0.0109, anrRate: 0.0047 },
  };
}

// ----------------------------------------------------------------- reviews

async function reviews(packageName) {
  const data = await google(
    SCOPES.publisher,
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/reviews?maxResults=10`
  );
  const items = (data.reviews || []).map((review) => {
    const comment = review.comments?.find((c) => c.userComment)?.userComment || {};
    const seconds = Number(comment.lastModified?.seconds || 0);
    return {
      author: review.authorName || "A Google Play user",
      rating: comment.starRating ?? null,
      text: String(comment.text || "").trim(),
      appVersion: comment.appVersionName || "",
      at: seconds ? new Date(seconds * 1000).toISOString() : null,
    };
  });
  return { available: true, items };
}

// ------------------------------------------------------------------- entry

async function settle(fn) {
  try {
    return await fn();
  } catch (error) {
    return { available: false, error: sectionError(error) };
  }
}

async function appStats(app) {
  const [trackData, installData, ratingData, vitalData, reviewData] = await Promise.all([
    settle(async () => ({ available: true, items: await tracks(app.packageName) })),
    settle(() => installs(app.packageName)),
    settle(() => ratings(app.packageName)),
    settle(() => vitals(app.packageName)),
    settle(() => reviews(app.packageName)),
  ]);
  const live = trackData.items?.some(
    (t) => t.track === "production" && t.releases.some((r) => r.status === "completed" || r.status === "inProgress")
  );
  return {
    key: app.key,
    name: app.name,
    packageName: app.packageName,
    playUrl: live ? `https://play.google.com/store/apps/details?id=${app.packageName}` : null,
    tracks: trackData,
    installs: installData,
    ratings: ratingData,
    vitals: vitalData,
    reviews: reviewData,
  };
}

export async function getPlayStats({ refresh = false } = {}) {
  if (!playStatsConfigured()) return { configured: false, apps: [], fetchedAt: null };
  if (!refresh && cached && Date.now() - cached.at < CACHE_MS) return cached.payload;
  if (inflight) return inflight;
  inflight = (async () => {
    const apps = await Promise.all(PLAY_APPS.map(appStats));
    const payload = { configured: true, apps, fetchedAt: new Date().toISOString() };
    cached = { at: Date.now(), payload };
    return payload;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}
