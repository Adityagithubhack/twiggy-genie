/**
 * Order lifecycle simulator.
 *
 * Status is DERIVED from elapsed time since `placed_at` — no cron, no
 * background worker, no status column to keep in sync:
 *   placed -> confirmed -> preparing -> out_for_delivery -> delivered
 * advancing one step every STEP_SECONDS (~25s, per the brief's demo pacing).
 * ETA (minutes) is computed once at placement: max item prep + travel time.
 */
export const ORDER_STEPS = [
  "placed",
  "confirmed",
  "preparing",
  "out_for_delivery",
  "delivered",
] as const;

export type OrderStatus = (typeof ORDER_STEPS)[number];

export const STEP_SECONDS = 25;

export function statusFor(placedAt: Date, now = new Date()): {
  status: OrderStatus;
  stepIndex: number;
  secondsToNextStep: number | null;
} {
  const elapsed = Math.max(0, (now.getTime() - placedAt.getTime()) / 1000);
  const stepIndex = Math.min(ORDER_STEPS.length - 1, Math.floor(elapsed / STEP_SECONDS));
  const isFinal = stepIndex === ORDER_STEPS.length - 1;
  return {
    status: ORDER_STEPS[stepIndex],
    stepIndex,
    secondsToNextStep: isFinal ? null : Math.ceil((stepIndex + 1) * STEP_SECONDS - elapsed),
  };
}

/** Great-circle distance in km between two lat/lng points. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * ETA minutes = prep time + travel time (dataset rule).
 * Travel assumes ~22 km/h average city delivery speed, minimum 5 minutes.
 */
export function etaMinutes(
  prepMinutes: number,
  restaurant: { lat: number; lng: number },
  dest: { lat: number; lng: number } | null,
): { eta: number; travel: number; distanceKm: number | null } {
  if (!dest) return { eta: prepMinutes + 15, travel: 15, distanceKm: null };
  const distanceKm = haversineKm(restaurant.lat, restaurant.lng, dest.lat, dest.lng);
  const travel = Math.max(5, Math.round((distanceKm / 22) * 60));
  return { eta: prepMinutes + travel, travel, distanceKm: Math.round(distanceKm * 10) / 10 };
}
