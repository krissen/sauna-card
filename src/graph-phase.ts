// Pure, DOM-free logic for the heatup/cooldown temperature graph. Kept separate
// from the card so the phase model and buffer maths are trivially unit-testable.

import type { SaunaStatus } from "./types";

/** One observed (time, temperature) point. `t` is epoch ms. */
export interface TempSample {
  t: number;
  temp: number;
}

/**
 * A cooldown window in progress. `baselineTemp` is the temperature the sauna
 * started a session from (≈ room temperature) — cooldown is "interesting" until
 * the sauna falls back to it. `startedAt` is when the window opened (epoch ms).
 */
export interface CooldownAnchor {
  startedAt: number;
  baselineTemp: number;
  /** When the heat-up that preceded this cooldown began, when known. Carried
   * on the anchor so the whole-session curve survives the tracker forgetting
   * the start after a long off. */
  heatupStart?: number;
}

/** Heatup is fast (minutes → ~1h); cap the live buffer well above a cold start. */
export const HEATUP_WINDOW_MS = 2 * 3600_000;
/** Cooldown is slow (up to a day); sample sparsely rather than on every change. */
export const COOLDOWN_SAMPLE_INTERVAL_MS = 5 * 60_000;
/** A cooldown window never stays open longer than this, even if still warm. */
export const COOLDOWN_MAX_MS = 24 * 3600_000;

/** Gap that separates two sauna sessions in an on/off history or a sample
 * buffer. Comfortably above the hold-phase PID gap (HOLD_GRACE_MS, 10 min). */
export const SESSION_GAP_MS = 30 * 60_000;

/** One row of an entity's state history: epoch ms and the raw state. */
export interface StateSample {
  t: number;
  state: string;
}

/** A state that means "running": anything but the explicit off-ish values, so
 * a climate's "heat" counts like a binary sensor's "on". */
function isOnState(state: string): boolean {
  return (
    state !== "" && !["off", "unavailable", "unknown", "none"].includes(state)
  );
}

/** A state that means "off": the heater is not running. */
function isOffState(state: string): boolean {
  return state === "off" || state === "none";
}

/** What an on/off history says about its last session. */
export interface OnClusterSummary {
  /** Start of the last continuous on-cluster, if there was any on state. */
  start?: number;
  /** True when the history ends in an off period longer than the gap, so its
   * last cluster is a finished session, not one still running at `now`. */
  ended: boolean;
}

/**
 * One pass over an on/off history, giving both the start of its last
 * continuous on-cluster and whether that cluster has ended. A cluster is
 * broken by an off period longer than `gapMs`, measured from the off flank to
 * the next on flank (not between on flanks): a brief off inside one session (a
 * PID pause, a thermostat cycle) must not split it. Rows that are neither on
 * nor off (unavailable) are ignored. Start and ended share this one pass so
 * they can never classify a state differently.
 */
export function onClusterSummary(
  rows: readonly StateSample[],
  gapMs: number = SESSION_GAP_MS,
  now = 0,
): OnClusterSummary {
  let start: number | undefined;
  let offAt: number | undefined;
  // The first off row of the current off period, kept until an on row ends it.
  let offSince: number | undefined;
  for (const r of rows) {
    if (isOnState(r.state)) {
      if (start === undefined || (offAt !== undefined && r.t - offAt > gapMs)) {
        start = r.t;
      }
      // Each off period is a boundary candidate exactly once: the on row
      // consumes it, so a later unavailable gap cannot reuse it.
      offAt = undefined;
      offSince = undefined;
    } else if (isOffState(r.state)) {
      // The first off row starts the off period; a later off row (e.g. after an
      // unavailable blip) must not shorten the measured gap.
      offAt ??= r.t;
      offSince ??= r.t;
    }
  }
  return {
    start,
    ended: offSince !== undefined && now - offSince > gapMs,
  };
}

/** Start of the last continuous on-cluster; see onClusterSummary. */
export function lastOnClusterStart(
  rows: readonly StateSample[],
  gapMs: number = SESSION_GAP_MS,
): number | undefined {
  return onClusterSummary(rows, gapMs).start;
}

/** Halve a sample buffer that is over `max`, keeping the first and last point,
 * so a long pass keeps its whole span at a bounded cost instead of losing its
 * beginning to a fixed time window. */
export function thinTo(
  samples: readonly TempSample[],
  max: number,
): TempSample[] {
  let out = [...samples];
  while (out.length > max) {
    const next: TempSample[] = [];
    for (let i = 0; i < out.length; i++) {
      if (i === 0 || i === out.length - 1 || i % 2 === 0) next.push(out[i]);
    }
    out = next;
  }
  return out;
}

/**
 * Which graph window, if any, is open right now. Heatup takes precedence (a
 * fresh session supersedes a lingering cooldown). Cooldown stays open while an
 * anchor is set and the sauna is still above its baseline; the time-based 24h
 * expiry is the card's responsibility (it clears the anchor via
 * `isCooldownExpired`, after which this returns null).
 */
export function graphPhase(
  status: SaunaStatus,
  currentTemp: number | undefined,
  targetTemp: number | undefined,
  anchor: CooldownAnchor | undefined,
): "heatup" | "cooldown" | null {
  if (
    status === "heating" &&
    currentTemp !== undefined &&
    targetTemp !== undefined &&
    currentTemp < targetTemp
  ) {
    return "heatup";
  }
  // Cooldown is only meaningful while the sauna is off (or briefly unavailable).
  // Once it's powered back on — heating, ready or idle — an active session, not a
  // cooldown, owns the view, even if the anchor hasn't been cleared yet.
  if (anchor && (status === "off" || status === "unknown")) {
    // Back to baseline → done. Unknown temp (brief unavailability) keeps the
    // window open rather than dropping it.
    if (currentTemp !== undefined && currentTemp <= anchor.baselineTemp) {
      return null;
    }
    return "cooldown";
  }
  return null;
}

/**
 * Decide whether a powered→off transition should open a cooldown window, and with
 * what baseline. Extracted from the card's stateful graph driver as a pure
 * function so the transition is unit-testable.
 *
 * Opens only on a powered (heating/ready/idle) → off transition for which a
 * session-start (pre-heat) temperature was captured. Without it — the card
 * mounted mid-session, or was reloaded and lost the in-memory value — there is no
 * live baseline, and the recorder-reconstruction path must rebuild the window
 * instead. Returns the new anchor, or null to open nothing. Note this path does
 * NOT gate on currentTemp vs target: a session stopped below target still opens a
 * cooldown (reconstruction, by contrast, only fires above target).
 */
export function cooldownAnchorOnStop(
  prevStatus: SaunaStatus | undefined,
  status: SaunaStatus | undefined,
  sessionStartTemp: number | undefined,
  configTarget: number | undefined,
  defaultBaseline: number,
  now: number,
): CooldownAnchor | null {
  const wasPowered =
    prevStatus === "heating" || prevStatus === "ready" || prevStatus === "idle";
  if (wasPowered && status === "off" && sessionStartTemp !== undefined) {
    return {
      startedAt: now,
      baselineTemp: configTarget ?? sessionStartTemp ?? defaultBaseline,
    };
  }
  return null;
}

/** Cooldown baseline (°C, ≈ room temperature) used when neither an explicit
 * cooldown_target_temp nor a captured ambient (session-start) temperature is
 * available, notably after a page reload. */
export const DEFAULT_COOLDOWN_TARGET = 25;

/** When the pass ended: the later of what the power signals date
 * (SaunaState.powerChangedAt) and what the element saw itself, which also
 * covers a pass that only shows in the power meter. Undefined when neither. */
export function passEndedAt(
  powerChangedAt: number | undefined,
  seenOffAt: number | undefined,
): number | undefined {
  return powerChangedAt === undefined || seenOffAt === undefined
    ? (powerChangedAt ?? seenOffAt)
    : Math.max(powerChangedAt, seenOffAt);
}

/**
 * Whether an off sauna is still cooling down: off, above the limit the cooldown
 * graph uses, and within the window's 24h cap. The open window's baseline and
 * start win; without one (the badge, a reloaded card, no graph) the configured
 * target or the default stands in, as in the card's reconstruction, and the cap
 * counts from `offSince`, when the pass ended (see passEndedAt: the
 * latest of the heating, ready and switch signals that went off, so a pass
 * started from the app counts too). A restart of Home Assistant resets the
 * signals' change time to the restart, which at worst keeps "cooling down" for
 * up to a day after it: acceptable. An unknown start or temperature is not
 * cooling, so a room warmer than the limit cannot show it forever.
 */
export function isCooling(
  status: SaunaStatus,
  currentTemp: number | undefined,
  targetC: number | undefined,
  anchor: CooldownAnchor | undefined,
  offSince: number | undefined,
  now: number,
): boolean {
  const since = anchor?.startedAt ?? offSince;
  if (status !== "off" || currentTemp === undefined || since === undefined) {
    return false;
  }
  if (now - since > COOLDOWN_MAX_MS) return false;
  return (
    currentTemp > (anchor?.baselineTemp ?? targetC ?? DEFAULT_COOLDOWN_TARGET)
  );
}

/** True once a cooldown window should close: back to baseline, or aged out. */
export function isCooldownExpired(
  anchor: CooldownAnchor,
  currentTemp: number | undefined,
  now: number,
): boolean {
  if (now - anchor.startedAt > COOLDOWN_MAX_MS) return true;
  if (currentTemp !== undefined && currentTemp <= anchor.baselineTemp) {
    return true;
  }
  return false;
}

/**
 * Merge recorder-fetched samples into live ones, de-duplicated by timestamp
 * (remote wins on a tie — it's the authoritative recorded value) and sorted
 * ascending in time. Stage B is additive: it fills history without clobbering
 * the live tail.
 */
export function mergeHistory(
  live: readonly TempSample[],
  remote: readonly TempSample[],
): TempSample[] {
  const byT = new Map<number, TempSample>();
  for (const s of live) byT.set(s.t, s);
  for (const s of remote) byT.set(s.t, s);
  return [...byT.values()].sort((a, b) => a.t - b.t);
}
