// What counts as a change in the state the server sends every 1.5 s.

// Timestamps the server refreshes on every poll. A change in them alone is not worth a render.
export const VOLATILE = [['game_activity', 'checked_at'], ['casual_status', 'last_scan'], ['status', 'last_scan']];

/** The state as JSON with the volatile timestamps blanked: equal strings mean nothing visible changed. */
export function stableBody(next) {
  const copy = { ...next };
  for (const [key, field] of VOLATILE) {
    if (copy[key] && typeof copy[key] === 'object' && field in copy[key]) copy[key] = { ...copy[key], [field]: null };
  }
  return JSON.stringify(copy);
}
