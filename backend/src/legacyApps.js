/**
 * Forces Android users on Railway-era builds (2.1.2 and older) to update.
 *
 * Those builds have no update check of their own, but they are the only apps
 * that still call the API through a *.up.railway.app address: 2.1.3 and newer
 * use api.queueless.co.ke. Every screen in them shows the `error` text the API
 * returns, so refusing their requests puts this message in front of the user.
 *
 * Only the Android apps (OkHttp) are refused, so browsers and health checks on
 * the Railway address keep working.
 */
const LEGACY_HOST = /\.up\.railway\.app$/i;

export const UPDATE_REQUIRED_MESSAGE =
  "This version of the app no longer works. Open the Google Play Store and update Queueless to continue.";

export function requireSupportedApp(req, res, next) {
  const isAndroidApp = /^okhttp\//i.test(req.get("user-agent") || "");
  if (!isAndroidApp || !LEGACY_HOST.test(req.hostname || "")) return next();
  res.set("Cache-Control", "no-store");
  return res.status(426).json({ error: UPDATE_REQUIRED_MESSAGE, update_required: true });
}
