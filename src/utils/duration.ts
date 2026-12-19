// Pass lengths for display: the one place the heat-up subtraction lives, so
// tiles, badge, compact slots and hero can never disagree.
import type { SaunaState } from "../types";

/**
 * A pass length as shown. With include_heat_up off the heater's warm-up
 * estimate is taken off (never below zero) and the value is approximate, shown
 * with a leading "~". estimated_heat_up_time is deliberately NOT used here: it
 * counts from now to the target, not the warm-up of the pass that ended.
 * Without heat_up_time the whole length is shown, unmarked.
 */
export function passLength(
  minutes: number | undefined,
  heatUpMinutes: number | undefined,
  includeHeatUp: boolean,
): { minutes: number; approx: boolean } | undefined {
  if (minutes === undefined) return undefined;
  if (includeHeatUp || heatUpMinutes === undefined) {
    return { minutes, approx: false };
  }
  return { minutes: Math.max(0, minutes - heatUpMinutes), approx: true };
}

/**
 * The state with the two pass lengths adjusted for display. Every surface
 * renders from this state, so the rule applies once.
 */
export function withPassLengths(
  s: SaunaState,
  includeHeatUp: boolean,
): SaunaState {
  const last = passLength(
    s.lastSessionDuration,
    s.heatUpMinutes,
    includeHeatUp,
  );
  const record = passLength(
    s.recordDurationMin,
    s.heatUpMinutes,
    includeHeatUp,
  );
  return {
    ...s,
    lastSessionDuration: last?.minutes,
    recordDurationMin: record?.minutes,
    passLengthApprox: last?.approx === true || record?.approx === true,
  };
}
