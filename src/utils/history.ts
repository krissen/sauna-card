// Stage B data source for the temperature graph: a one-shot fetch of a sensor's
// recorded history, so the heatup/cooldown curve covers the whole session (not
// just samples seen since the card mounted) and survives a page reload.
//
// Uses the WebSocket command `history/history_during_period` (the REST
// `history/period` endpoint is being phased out). Verified against the HA core
// history websocket_api and the frontend's own history fetch.

import type { Hass } from "../types";
import type { TempSample } from "../graph-phase";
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
  if (!hass.callWS) return [];
  let res: Record<string, HistoryRow[]>;
  try {
    res = await hass.callWS<Record<string, HistoryRow[]>>({
      type: "history/history_during_period",
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      entity_ids: [entityId],
      // Include the state at start_time so a curve that began before the window
      // still has a leading point; take every change for a smooth line; drop
      // attributes — we only read the numeric state.
      include_start_time_state: true,
      significant_changes_only: false,
      minimal_response: true,
      no_attributes: true,
    });
  } catch {
    return [];
  }

  const rows = res?.[entityId] ?? [];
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

/** The most recent completed on-period (power on → off) of a switch. */
export interface SwitchSession {
  /** When the switch turned on (epoch ms; clamped to the window start). */
  onTime: number;
  /** When it turned off — the cooldown shutoff (epoch ms). */
  offTime: number;
}

/**
 * The most recent completed on→off session of a switch over [start, end], or
 * null when there is none (never on, still on at the end, or history
 * unavailable). Used to reconstruct a cooldown window after a page reload: when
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
}

/** A history answer: a value, nothing there, or a failed request. */
export type HistoryAnswer<T> =
  | { status: "value"; value: T }
  | { status: "empty" }
  | { status: "error" };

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
  } catch {
    return { status: "error" };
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
    ? { status: "value", value: { sessions, running: prevOn } }
    : { status: "empty" };
}
