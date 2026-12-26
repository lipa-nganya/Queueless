import { query } from "./db.js";

const DAY_MS = 24 * 60 * 60 * 1000;
// Kenya is UTC+3 all year (no daylight saving).
const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;

/** The most recent midnight in Nairobi. */
export function lastMidnight(now = Date.now()) {
  return new Date(Math.floor((now + NAIROBI_OFFSET_MS) / DAY_MS) * DAY_MS - NAIROBI_OFFSET_MS);
}

/**
 * Closes every queue place taken before `midnight`. A customer who checked in
 * early from a booking keeps their place until the midnight after the booked
 * day. Bookings themselves are never touched.
 * Safe to run more than once, or from several servers at the same time.
 */
export async function clearQueuesBefore(midnight) {
  const result = await query(
    `
      UPDATE queue_entries qe
      SET status = 'expired', left_at = $1
      WHERE qe.status = 'waiting'
        AND qe.joined_at < $1
        AND NOT EXISTS (
          SELECT 1 FROM bookings bk
          WHERE bk.id = qe.booking_id AND bk.scheduled_for >= $1
        )
    `,
    [midnight]
  );
  return result.rowCount;
}

/**
 * Clears the queues at midnight, without a timer: Cloud Run stops the API when
 * nobody is using it, so a timer could miss midnight. Instead the first request
 * of each day clears them before it is answered, and nobody sees an old queue.
 */
export function dailyQueueReset(onCleared) {
  let doneFor = 0;
  let running = null;

  return async function resetQueues(_req, _res, next) {
    const midnight = lastMidnight();
    if (doneFor >= midnight.getTime()) return next();
    running ??= clearQueuesBefore(midnight)
      .then((count) => {
        doneFor = midnight.getTime();
        onCleared();
        if (count) console.log(`Daily queue reset: cleared ${count} waiting place(s).`);
      })
      // Leave doneFor unset so the next request tries again.
      .catch((error) => console.error("Daily queue reset failed:", error))
      .finally(() => {
        running = null;
      });
    await running;
    return next();
  };
}
