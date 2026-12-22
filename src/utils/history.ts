// Stage B data source for the temperature graph: a one-shot fetch of a sensor's
// recorded history, so the heatup/cooldown curve covers the whole session (not
// just samples seen since the card mounted) and survives a page reload.
//
// Uses the WebSocket command `history/history_during_period` (the REST
// `history/period` endpoint is being phased out). Verified against the HA core
// history websocket_api and the frontend's own history fetch.

import type { Hass } from "../types";
import type { StateSample, TempSample } from "../graph-phase";
import { entityTempUnit, toCelsius } from "./temperature";
import { toNumber } from "./numeric";

// One recorded state row, in the compact shape the history WS returns:
// `s` = state value, `lu` = last_updated (epoch seconds, float), `lc` =
// last_changed (omitted when equal to lu).
interface HistoryRow {
  s: string;
  lu: number;
  lc?: number;
}

/**
 * Raw recorded rows for one entity over [start, end], or [] when there is
 * nothing recorded (no `callWS`, recorder gap, entity not recorded). A failed
 * recorder call rejects: an error is not an empty answer.
 */
async function fetchRows(
  hass: Hass,
  entityId: string,
  start: Date,
  end: Date,
): Promise<HistoryRow[]> {
  if (!hass.callWS) return [];
  const res = await hass.callWS<Record<string, HistoryRow[]>>({
    type: "history/history_during_period",
    start_time: start.toISOString(),
    end_time: end.toISOString(),
    entity_ids: [entityId],
    // Include the state at start_time so a curve that began before the window
    // still has a leading point; take every change for a smooth line; drop
    // attributes - we only read the state.
    include_start_time_state: true,
    significant_changes_only: false,
    minimal_response: true,
    no_attributes: true,
  });
  return res?.[entityId] ?? [];
}

/**
 * Fetch numeric (time, temperature) samples for one sensor over [start, end].
 * Returns an empty array when history is unavailable (no `callWS`, recorder gap,
 * or the sensor was unavailable) — callers treat history as additive backfill,
 * so an empty result simply means "nothing to backfill".
 */
export async function fetchHistory(
  hass: Hass,
  entityId: string,
  start: Date,
  end: Date,
): Promise<TempSample[]> {
  const rows = await fetchRows(hass, entityId, start, end);
  const startMs = start.getTime();
  const endMs = end.getTime();
  // Recorded rows are raw states in the sensor's own unit; the graph (and the
  // live samples it merges with) is °C.
  const unit = entityTempUnit(hass, entityId);
  const out: TempSample[] = [];
  for (const r of rows) {
    const parsed = toNumber(r.s);
    if (parsed === undefined) continue; // skips unavailable / unknown / partial numbers
    const temp = toCelsius(parsed, unit);
    const secs = r.lc ?? r.lu;
    if (!Number.isFinite(secs)) continue;
    let t = Math.round(secs * 1000);
    // With include_start_time_state, HA returns the value already active at
    // start_time stamped with its original (possibly much older) timestamp.
    // Clamp it to the window start so it anchors the curve there instead of
    // becoming a far-left tMin that compresses the real curve; drop anything
    // past the requested end.
    if (t > endMs) continue;
    if (t < startMs) t = startMs;
    out.push({ t, temp });
  }
  return out;
}

/**
 * Non-numeric state history (on/off, heat/off) for one entity over [start, end].
 * Used to find when a session actually started, whichever surface started it.
 */
export async function fetchStateHistory(
  hass: Hass,
  entityId: string,
  start: Date,
  end: Date,
): Promise<StateSample[]> {
  const rows = await fetchRows(hass, entityId, start, end);
  const startMs = start.getTime();
  const endMs = end.getTime();
  const out: StateSample[] = [];
  for (const r of rows) {
    const secs = r.lc ?? r.lu;
    if (!Number.isFinite(secs)) continue;
    let t = Math.round(secs * 1000);
    if (t > endMs) continue;
    if (t < startMs) t = startMs;
    out.push({ t, state: r.s });
  }
  return out;
}

/** The most recent completed on-period (power on → off) of a switch. */
export interface SwitchSession {
  /** When the switch turned on (epoch ms; clamped to the window start). */
  onTime: number;
  /** When it turned off — the cooldown shutoff (epoch ms). */
  offTime: number;
}

/**
 * The most recent completed on→off session of a switch over [start, end], or
 * null when there is none (never on or still on at the end). Throws when the
 * request fails. Used to reconstruct a cooldown window after a page reload: when
 * the sauna is off but still warm, this tells us whether — and when — it ran, so
 * the cooldown can be shown and anchored even though the in-memory anchor didn't
 * survive the reload. `onTime` additionally lets the curve extend back over the
 * heatup (the include-heatup option).
 */
export async function fetchLastSession(
  hass: Hass,
  entityId: string,
  start: Date,
  end: Date,
): Promise<SwitchSession | null> {
  const answer = await fetchLastSessionAnswer(hass, entityId, start, end);
  // Callers retry on a throw; only an empty history is "no session".
  if (answer.status === "error") throw answer.error;
  return answer.status === "value" ? answer.value : null;
}

/** fetchLastSession, but only the most recent of several completed sessions. */
export async function fetchLastSessionAnswer(
  hass: Hass,
  entityId: string,
  start: Date,
  end: Date,
): Promise<HistoryAnswer<SwitchSession>> {
  const answer = await fetchSessionsAnswer(hass, entityId, start, end);
  if (answer.status !== "value") return answer;
  const { sessions, running } = answer.value;
  if (running || !sessions.length) return { status: "empty" };
  return { status: "value", value: sessions[sessions.length - 1] };
}

/** The completed sessions of a window, and whether the switch was still on. */
export interface SwitchSessions {
  sessions: SwitchSession[];
  running: boolean;
  /** When the still-open on-period began, while running. */
  runningSince?: number;
}

/** A history answer: a value, nothing there, or a failed request. */
export type HistoryAnswer<T> =
  | { status: "value"; value: T }
  | { status: "empty" }
  | { status: "error"; error: unknown };

/**
 * Every completed on→off session in the window, oldest first, with a failed
 * request told apart from an empty history, so a caller that shows the result
 * can retry an error instead of treating it as "nothing happened".
 */
export async function fetchSessionsAnswer(
  hass: Hass,
  entityId: string,
  start: Date,
  end: Date,
): Promise<HistoryAnswer<SwitchSessions>> {
  if (!hass.callWS) return { status: "empty" };
  let res: Record<string, HistoryRow[]>;
  try {
    res = await hass.callWS<Record<string, HistoryRow[]>>({
      type: "history/history_during_period",
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      entity_ids: [entityId],
      include_start_time_state: true,
      significant_changes_only: false,
      minimal_response: true,
      no_attributes: true,
    });
  } catch (error) {
    return { status: "error", error };
  }

  const rows = res?.[entityId] ?? [];
  const startMs = start.getTime();
  const tOf = (r: HistoryRow): number | null => {
    const secs = r.lc ?? r.lu;
    return Number.isFinite(secs)
      ? Math.max(startMs, Math.round(secs * 1000))
      : null;
  };
  let prevOn = false;
  let onAt: number | null = null;
  const sessions: SwitchSession[] = [];
  for (const r of rows) {
    if (r.s === "on") {
      // The start of an on-period (a real off→on edge or a start-state "on").
      if (!prevOn) onAt = tOf(r) ?? startMs;
      prevOn = true;
    } else if (r.s === "off") {
      if (prevOn && onAt !== null) {
        const offTime = tOf(r);
        if (offTime !== null) sessions.push({ onTime: onAt, offTime });
      }
      prevOn = false;
    }
    // Any other state (unavailable/unknown) leaves prevOn unchanged.
  }
  // A still-open on-period at the end of the window is not a completed session.
  return sessions.length
    ? {
        status: "value",
        value: {
          sessions,
          running: prevOn,
          ...(prevOn && onAt !== null ? { runningSince: onAt } : {}),
        },
      }
    : { status: "empty" };
}

/**
 * The moment the entity last changed, from hass, or undefined. It is the
 * recorder's clock, so it can date an edge the element only saw late (a tab
 * that slept or lost its connection).
 */
export function lastChangedAt(
  hass: Hass | undefined,
  entityId: string | undefined,
): number | undefined {
  const raw = entityId ? hass?.states[entityId]?.last_changed : undefined;
  const at = raw === undefined ? NaN : Date.parse(raw);
  return Number.isFinite(at) ? at : undefined;
}
