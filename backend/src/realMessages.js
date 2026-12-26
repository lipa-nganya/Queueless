/**
 * Whether this server may send real SMS, WhatsApp, email and push messages.
 *
 * Only the API on Google Cloud may: Cloud Run always sets K_SERVICE. Anywhere
 * else, such as a developer's computer with real credentials in backend/.env,
 * every channel acts as if it were not configured, so nobody gets a message by
 * accident. Set SEND_REAL_MESSAGES=1 to test real sending on purpose.
 */
export function realMessagesAllowed() {
  return Boolean(process.env.K_SERVICE) || process.env.SEND_REAL_MESSAGES === "1";
}
