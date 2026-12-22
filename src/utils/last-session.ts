// The most recent session's start, end and cost, shared by the card and the
// badge: exact from the recorder history while it is still retained, otherwise
// from the hour in which the session counter last increased, marked approximate.
// The integration's last-session duration gives the length either way.

import type {
  CostDisplay,
  Hass,
  LastSessionField,
  LastSessionSnapshot,
  SaunaState,
} from "../types";
import {
  fetchSessionsAnswer,
  lastChangedAt,
  type SwitchSession,
} from "./history";
import { formatCost, type CostOptions } from "./costs";
import {
  StatisticTracker,
  fetchStatisticChange,
  lastIncreaseTime,
} from "./statistics";
import { entityUnit } from "./units";
import { numberDisplay } from "./number-format";
import { toNumber } from "./numeric";
import { ENERGY_UNITS } from "./energy";
import { formatSessionTime, timeDisplay } from "./datetime";

/** Every field, in catalog order. */
export const LAST_SESSION_FIELDS: readonly LastSessionField[] = [
  "start",
  "end",
  "cost",
];

/** The field behind an item key, or undefined. */
export function lastSessionFieldOfItem(
  item: string | undefined,
): LastSessionField | undefined {
  switch (item) {
    case "last_session_start":
      return "start";
    case "last_session_end":
      return "end";
    case "last_session_cost":
      return "cost";
    default:
      return undefined;
  }
}

/** How far back the history is searched: Home Assistant's default purge. */
const HISTORY_DAYS = 10;

/** A failed request is retried at the tracker's revalidation pace. */
const RETRY_MS = 5 * 60_000;
/** How long after the first empty history answer the recorder is asked again.
 * It writes with a delay, so the answer right after a pass can be empty, but
 * an installation without any history must not be asked forever. */
const EMPTY_RETRY_HORIZON_MS = 60 * 60_000;

/**
 * How many times an empty increase answer is retried while the counter is
 * above zero. Statistics compile every 5 minutes and aggregate per hour, so a
 * session that just ended shows within the hour plus one compile; 12 tries of
 * 5 minutes cover that. A counter that never moved stops at once.
 */
const MAX_INCREASE_TRIES = 12;

/**
 * A fixed-period change ending at `end` is complete once the 5 minute
 * short-term statistics covering it are compiled. The recorder writes them
 * every 5 minutes (StatisticsShortTerm.duration in
 * homeassistant/components/recorder/statistics.py), and statistic_during_period
 * reads the period's tail from them, so one more minute covers the compile tick.
 */
const COST_MARGIN_MS = 6 * 60_000;

const HOUR_MS = 3600_000;

/**
 * How long after the session a cost sensor may still book its last part: one
 * recalculated every hour is up to an hour late, plus one statistics period.
 * The heater is off by then, so nothing else is added unless a new session
 * starts, and the window stops there.
 */
const COST_SETTLE_MS = HOUR_MS + 5 * 60_000;

/** Slack for the coordinator's polling: the integration can end a few minutes
 * after the switch turns off. Also the shortest session the integration keeps
 * (SESSION_MIN_DURATION_SEC). */
export const HISTORY_TOL_MIN = 5;

/** Merge on-periods separated by a short gap: the integration's session runs
 * through them, since another running signal keeps it active. */
export function mergeSessions(
  sessions: readonly SwitchSession[],
  gapMs = 5 * 60_000,
): SwitchSession[] {
  const out: SwitchSession[] = [];
  for (const one of sessions) {
    const last = out[out.length - 1];
    if (last && one.onTime - last.offTime <= gapMs) {
      out[out.length - 1] = { onTime: last.onTime, offTime: one.offTime };
    } else {
      out.push({ ...one });
    }
  }
  return out;
}

/**
 * The most recent completed switch session that can be the integration's last
 * session, identified by its length: the integration counts from the running
 * signal to heater-off (or the end of the cooldown), so its length is the
 * switch period plus merged gaps and cooldown time, never less. A candidate
 * therefore has to be at most one poll longer and at least half as long; a
 * short heater cycle after a real session is far below that and is skipped.
 */
export function pickSession(
  sessions: readonly SwitchSession[],
  durationMin: number | undefined,
): SwitchSession | undefined {
  for (let i = sessions.length - 1; i >= 0; i--) {
    const length = (sessions[i].offTime - sessions[i].onTime) / 60_000;
    if (durationMin === undefined) {
      // No length to compare with: the integration ignores sessions shorter
      // than five minutes, so the most recent one at least that long is used.
      if (length >= HISTORY_TOL_MIN) return sessions[i];
    } else if (
      length <= durationMin + HISTORY_TOL_MIN &&
      length >= durationMin / 2
    ) {
      return sessions[i];
    }
  }
  return undefined;
}

/** A history candidate that must be checked against the energy before use. */
interface Candidate {
  historyKey: string;
  energyId: string;
  unit?: string;
  session: SwitchSession;
  /** When the next session started, if one has. */
  nextOn?: number;
  retryAt: number;
  tries: number;
  inflight: boolean;
}

const windowOf = (s: SwitchSession, nextOn = Infinity): SessionWindow => ({
  start: s.onTime,
  end: s.offTime,
  costStart: s.onTime,
  costEnd: Math.min(s.offTime + COST_SETTLE_MS, nextOn),
  costReadyAt: s.offTime + COST_MARGIN_MS,
  approximate: false,
});

export interface SessionWindow {
  /** The times shown to the user. */
  start: number;
  end: number;
  /** The window the cost is read over: it always covers the whole session. */
  costStart: number;
  costEnd: number;
  /** When the cost can first be shown; it may still settle until costEnd. */
  costReadyAt: number;
  /** True when the times are derived from the counter, not the history. */
  approximate: boolean;
}

/** What the controller knows, as plain facts for resolveLastSession. */
export interface LastSessionFacts {
  /** The history-matched window, and the length it was matched with. */
  exact?: SessionWindow;
  exactFor?: number;
  /** Whether a history source (power or heating) is mapped at all. */
  historySource: boolean;
  /** Whether the current history key has been answered. */
  historyAnswered: boolean;
  /** The cached increase hour, only for the current counter key. */
  increaseHour?: number;
  /** The current session length in minutes, when it has a value. */
  duration?: number;
  /** When a real increase of the counter was seen. */
  increaseAt?: number;
}

export interface LastSessionPlan {
  /** What the fields may show, or nothing. */
  window?: SessionWindow;
  /** The history answer gave the session that can be shown. */
  historyUsable: boolean;
  /** The counter's increase lookup is what is missing. */
  needIncrease: boolean;
}

/** Tolerance around the counter's increase, in minutes. */
const INCREASE_TOL_MIN = HISTORY_TOL_MIN;

/**
 * Every rule for what the last-session fields may show, as one pure function
 * (no hass, no timers, no calls):
 *
 * - a history session is usable only when it was matched with the current
 *   length and it can be the session the counter counted: the integration's
 *   session runs from about the increase minus the length to the increase, so
 *   the session has to overlap that. The switch period may be as short as half
 *   the length (the cooldown is part of the integration's session), so the
 *   bound uses the length, or twice the session's own length when there is
 *   none, plus the same tolerance as pickSession;
 * - else, once the history has answered (or no history source is mapped at
 *   all, which counts as an unusable history), the counter's hour and the
 *   current length give an approximate window;
 * - the counter lookup is what is missing when the history is settled, no
 *   usable session came out of it, and no hour is cached for the counter key.
 */
export function resolveLastSession(f: LastSessionFacts): LastSessionPlan {
  const length = f.duration;
  const overlaps = (w: SessionWindow): boolean => {
    if (f.increaseAt === undefined) return true;
    const span =
      length !== undefined ? length : (2 * (w.end - w.start)) / 60_000;
    return w.end > f.increaseAt - (span + INCREASE_TOL_MIN) * 60_000;
  };
  const exactUsable =
    f.exact !== undefined && f.exactFor === length && overlaps(f.exact);
  if (exactUsable) {
    return { window: f.exact, historyUsable: true, needIncrease: false };
  }
  // No mapped history source is an unusable history, not a pending one: the
  // counter path runs directly.
  const historySettled = f.historyAnswered || !f.historySource;
  if (historySettled && f.increaseHour !== undefined && length !== undefined) {
    const hour = f.increaseHour;
    const end = hour + HOUR_MS / 2;
    return {
      window: {
        start: end - length * 60_000,
        end,
        costStart: hour - length * 60_000,
        costEnd: hour + HOUR_MS + COST_SETTLE_MS,
        costReadyAt: hour + HOUR_MS + COST_MARGIN_MS,
        approximate: true,
      },
      historyUsable: false,
      needIncrease: false,
    };
  }
  return {
    window: undefined,
    historyUsable: false,
    needIncrease: historySettled && f.increaseHour === undefined,
  };
}

export interface LastSessionOptions {
  lang: string;
  cost?: CostOptions;
}

/**
 * Resolves the last session and keeps its cost statistic up to date. Disposed
 * and remade with the other controllers.
 */
export class LastSessionController {
  private _tracker: StatisticTracker;
  private _hass?: Hass;
  private _state: SaunaState | null = null;
  private _visible: ReadonlySet<LastSessionField> = new Set();
  private _opts: LastSessionOptions = { lang: "en" };
  /** The window from the history, when it still has the session. */
  private _exact?: SessionWindow;
  /** The length `_exact` was matched with, so a changed value hides it. */
  private _exactFor?: number;

  /** The history request key already answered, and whether it has answered. */
  private _historyKey?: string;
  private _historyAnswered = false;
  /** The history request in flight or waiting to be retried, per key: at
   * most one is out. */
  private _historyAttempt?: { key: string; retryAt: number };
  /** When the first empty history answer for this pass came: the recorder is
   * given at most EMPTY_RETRY_HORIZON_MS from then to catch up. */
  private _emptySince?: number;
  /** The counter key already answered, and the hour it last moved in. */
  private _increaseKey?: string;
  /** The increase request in flight or waiting to be retried, per key. */
  private _increaseAttempt?: { key: string; retryAt: number; tries: number };
  /** The hour the counter's last increase was found in, with the counter key
   * it answers for. Only used while that key is the current one. */
  private _increaseAnswer?: { key: string; hour: number };
  /** The counter's last seen value, and when the card saw it increase. Used to
   * refuse an answer that belongs to the previous session while the current
   * one is still being compiled. */
  private _countSeen?: number;
  private _increaseAt?: number;
  private _fetchingIncrease = false;
  /** The sauna and entities shown when the memory was built (see _identity). */
  private _identityKey?: string;
  /** Bumped per history request, so an older answer never overwrites a newer. */
  private _seq = 0;
  private _now = 0;
  private _costReady = false;
  /** When the running entity last turned on, as the card saw it. */
  private _seenOnAt?: number;
  /** Set on dispose, so a late answer is dropped. */
  private _disposed = false;
  /** A history candidate waiting for its energy check. */
  private _candidate?: Candidate;
  private _snapshot: LastSessionSnapshot = {};
  /** Re-runs the last sync, so an async answer is used at once. */
  private _resync?: () => void;

  constructor(private _onUpdate: () => void) {
    this._tracker = new StatisticTracker(() => {
      this._recompute();
      this._onUpdate();
    });
  }

  get snapshot(): LastSessionSnapshot {
    return this._snapshot;
  }

  get disposed(): boolean {
    return this._disposed || this._tracker.disposed;
  }

  dispose(): void {
    this._disposed = true;
    this._candidate = undefined;
    this._tracker.dispose();
  }

  /** Refresh from a hass/config change. */
  sync(
    hass: Hass | undefined,
    state: SaunaState | null,
    visible: ReadonlySet<LastSessionField>,
    opts: LastSessionOptions,
    now = Date.now(),
  ): void {
    this._resync = () => this.sync(hass, state, visible, opts, Date.now());
    this._hass = hass;
    this._state = state;
    this._visible = visible;
    this._opts = opts;
    this._now = now;
    this._trackIdentity(state);
    const running = this._runningId();
    if (running) this._seenOnAt = lastChangedAt(hass, running) ?? now;
    if (!visible.size) {
      this._tracker.sync(hass, "cost", undefined, now);
      this._snapshot = {};
      return;
    }
    this._trackCount();
    this._maybeFetchHistory();
    this._maybeFetchFallback();
    const w = this._window();
    // Only once the statistics can cover the session's end (see COST_MARGIN_MS).
    this._costReady = w !== undefined && now >= w.costReadyAt;
    const costId = opts.cost?.entities?.total;
    this._tracker.sync(
      hass,
      "cost",
      w && this._costReady && visible.has("cost") && costId
        ? {
            statisticId: costId,
            period: {
              fixed: { start: this._costStart(w), end: this._costEnd(w) },
            },
          }
        : undefined,
      now,
    );
    this._recompute();
  }

  /** The power (or heating) entity, while it is on. */
  private _runningId(): string | undefined {
    const id = this._state?.entities.power ?? this._state?.entities.heating;
    return id && this._hass?.states[id]?.state === "on" ? id : undefined;
  }

  /**
   * The recorder writes with a delay, so the history asked right when a session
   * starts or ends can miss it. The start seen live still ends the window, also
   * after that session was turned off.
   */
  private _costEnd(w: SessionWindow): number {
    const ended = w.costReadyAt - COST_MARGIN_MS;
    const on = this._runningId() !== undefined;
    const since = this._seenOnAt;
    // Off, and the last start seen is the shown session's own.
    if (since === undefined || (!on && since <= ended)) return w.costEnd;
    return Math.min(w.costEnd, Math.max(since, ended));
  }

  /**
   * Home Assistant purges the 5 minute statistics with the history. Only the
   * hourly ones are left then, and a start inside an hour would drop the rest
   * of that hour, so an old session is read from the full hour.
   */
  private _costStart(w: SessionWindow): number {
    const purged = this._now - w.costStart > HISTORY_DAYS * 86_400_000;
    return w.approximate || purged
      ? Math.floor(w.costStart / HOUR_MS) * HOUR_MS
      : w.costStart;
  }

  /** The shown sauna and the entities this controller reads. Values and
   * availability are not part of it: only a real re-point changes it. */
  private _identity(s: SaunaState): string {
    return [
      s.deviceId,
      s.entities.records ?? "",
      s.entities.power ?? s.entities.heating ?? "",
      s.entities.lastSessionDuration ?? "",
      s.entities.energy ?? "",
    ].join("|");
  }

  /**
   * Drop every piece of memory when the shown sauna changes: a higher counter
   * on the new one must not look like a pass that just ended, and an answer
   * still on its way for the old one must not land. A missing state is no
   * information, so it never counts as a change (an unavailable sensor is
   * still the same sauna).
   */
  private _trackIdentity(s: SaunaState | null): void {
    if (!s) return;
    const id = this._identity(s);
    if (this._identityKey !== undefined && id !== this._identityKey) {
      this._exact = undefined;
      this._exactFor = undefined;
      this._historyKey = undefined;
      this._historyAnswered = false;
      this._historyAttempt = undefined;
      this._emptySince = undefined;
      this._candidate = undefined;
      // An answer on its way must not land: a new request sequence, and no
      // increase request that an old answer could be taken for.
      this._seq++;
      this._increaseKey = undefined;
      this._increaseAttempt = undefined;
      this._increaseAnswer = undefined;
      this._fetchingIncrease = false;
      this._countSeen = undefined;
      this._increaseAt = undefined;
      this._seenOnAt = undefined;
      this._tracker.sync(this._hass, "cost", undefined, this._now);
    }
    this._identityKey = id;
  }

  /** Notice a real-time increase of the counter (not one that appears at
   * startup, which the statistics already have). While it is recent, a window
   * that ends before it belongs to the previous session and is cleared rather
   * than shown. */
  private _trackCount(): void {
    const countId = this._state?.entities.records;
    const countState = this._hass?.states[countId ?? ""];
    const count = toNumber(countState?.state);
    if (
      this._countSeen !== undefined &&
      count !== undefined &&
      count > this._countSeen
    ) {
      // The increase happened when the counter changed, not when the card saw
      // it: a tab that slept or lost the connection learns it hours late, and
      // both the history overlap and the hour are judged against this time.
      // The recorder's last_changed is on the same clock as the history.
      // shortcut: after a Home Assistant restart last_changed is the restart,
      // so a pass missed at the same moment stays hidden until a card reload.
      const seen = lastChangedAt(this._hass, countId);
      this._increaseAt =
        seen !== undefined ? Math.min(seen, this._now) : this._now;
      // Everything held was for the session that just ended, and the retry
      // horizon starts over from here.
      this._exact = undefined;
      this._emptySince = undefined;
      // The answered key may have shown the previous session: settle it again.
      if (this._historyKey === this._currentHistoryKey()) this._settleHistory();
    }
    this._countSeen = count;
  }

  /** The facts the window rules read, gathered from the controller's fields. */
  private _facts(): LastSessionFacts {
    const state = this._state;
    return {
      exact: this._exact,
      exactFor: this._exactFor,
      historySource: !!(state?.entities.power ?? state?.entities.heating),
      historyAnswered: this._historyAnswered,
      increaseHour: this._currentIncreaseHour(),
      duration: state?.lastSessionDuration,
      increaseAt: this._increaseAt,
    };
  }

  /** The window: all the rules live in resolveLastSession. */
  private _window(): SessionWindow | undefined {
    return resolveLastSession(this._facts()).window;
  }

  /** The cached hour, only while it answers for the current counter key: the
   * same counter when it has no value right now (still the same session), and
   * nothing after another counter or value took over. */
  private _currentIncreaseHour(): number | undefined {
    const ans = this._increaseAnswer;
    const countId = this._state?.entities.records;
    if (!ans || !countId) return undefined;
    if (ans.key.split("|")[0] !== countId) return undefined;
    const state = this._hass?.states[countId]?.state;
    if (toNumber(state) === undefined) return ans.hour;
    return ans.key === `${countId}|${state}` ? ans.hour : undefined;
  }

  /**
   * Fetch the last completed on→off session from the history, once per
   * session. The power switch follows the whole session (the heating sensor
   * cycles with the thermostat), so it is preferred.
   */
  private _maybeFetchHistory(): void {
    const hass = this._hass;
    const state = this._state;
    const entityId = state?.entities.power ?? state?.entities.heating;
    if (!hass?.callWS || !entityId) return;
    const durId = state?.entities.lastSessionDuration;
    // The duration alone does not change between two sessions of the same
    // length, but the running entity's last change does.
    const key = this._currentHistoryKey()!;
    const attempt = this._historyAttempt;
    // A retry for the same key is due after an empty answer even though the
    // key is already answered: the fallback keeps showing meanwhile.
    const retryDue = attempt?.key === key && this._now >= attempt.retryAt;
    if (key === this._historyKey && !retryDue) {
      this._checkCandidate();
      return;
    }
    if (attempt && attempt.key === key && this._now < attempt.retryAt) {
      this._checkCandidate();
      return;
    }
    // One request per key at a time; a new key asks at once and a bumped
    // sequence drops the old key's answer.
    this._historyAttempt = { key, retryAt: Infinity };
    if (key !== this._historyKey) {
      // Another session or another length: nothing built for the old one is
      // shown, and a pending candidate is dropped. A retry for the same key
      // keeps them.
      this._emptySince = undefined;
      this._exact = undefined;
      this._candidate = undefined;
    }
    const seq = ++this._seq;
    const end = new Date(this._now);
    const start = new Date(end.getTime() - HISTORY_DAYS * 86_400_000);
    void fetchSessionsAnswer(hass, entityId, start, end).then((answer) => {
      if (this._disposed || seq !== this._seq) return; // gone, or a newer one
      if (answer.status === "error") {
        // Not "no session": retry at the tracker's pace.
        this._historyAttempt = { key, retryAt: this._now + RETRY_MS };
      } else {
        this._historyKey = key;
        this._historyAnswered = true;
        // Only a session that can be the integration's last one is used; the
        // displayed length and energy are the integration's, so the times must
        // belong to the same session.
        const duration = this._state?.lastSessionDuration;
        // With the length entity present but no value right now (unavailable,
        // unknown, not loaded), show nothing from history: the key changes
        // when the value arrives and the lookup runs again, so this one case
        // is exempt from the retry.
        const waitingForLength = durId !== undefined && duration === undefined;
        const match =
          answer.status === "value" && !waitingForLength
            ? pickSession(mergeSessions(answer.value.sessions), duration)
            : undefined;
        // The session after the match: a completed one, or the running one.
        const nextOn =
          match && answer.status === "value"
            ? (answer.value.sessions.find((s) => s.onTime >= match.offTime)
                ?.onTime ?? answer.value.runningSince)
            : undefined;
        const energyId = this._state?.entities.energy;
        const wantEnergy = this._state?.lastSessionEnergy;
        if (match && durId === undefined && wantEnergy !== undefined) {
          // No length to compare with, but the energy still comes from the
          // integration's last session: the candidate's own energy must agree
          // before its times are shown. Without an energy sensor there is
          // nothing to check it against, so the times stay hidden.
          if (energyId !== undefined) {
            this._candidate = {
              historyKey: key,
              energyId,
              unit: entityUnit(hass, energyId),
              session: match,
              nextOn,
              retryAt: 0,
              tries: 0,
              inflight: false,
            };
          }
        } else if (match) {
          this._exact = windowOf(match, nextOn);
          this._exactFor = duration;
        }
        this._settleHistory(match);
      }
      this._resync?.();
      this._onUpdate();
    });
  }

  /**
   * The one rule for an unusable history answer (empty, a value without a
   * usable session, or a candidate that fell on the energy check): show the
   * fallback and ask again after RETRY_MS, but only for an hour after the
   * first miss, so an installation without the data is not asked forever.
   */
  private _retryUnusable(key: string): void {
    this._emptySince ??= this._now;
    this._historyAttempt =
      this._now - this._emptySince > EMPTY_RETRY_HORIZON_MS
        ? { key, retryAt: Infinity }
        : { key, retryAt: this._now + RETRY_MS };
  }

  /**
   * Decide what an answered history key is worth, at the two events that can
   * change it: a history answer and a counter increase (never on an ordinary
   * sync). A usable session, or one still waiting on something (the energy
   * check, the length value, or a pass with nothing to check it against) is
   * settled; anything else gets the bounded retry.
   */
  private _settleHistory(match?: SwitchSession): void {
    // Only the key that was answered: a newer one is fetched normally.
    const key = this._historyKey;
    if (key === undefined || key !== this._currentHistoryKey()) return;
    if (resolveLastSession(this._facts()).historyUsable) {
      this._historyAttempt = { key, retryAt: Infinity };
      return;
    }
    const state = this._state;
    const waitingForLength =
      state?.entities.lastSessionDuration !== undefined &&
      state?.lastSessionDuration === undefined;
    const cannotCheck =
      this._candidate !== undefined ||
      (match !== undefined &&
        state?.entities.lastSessionDuration === undefined &&
        state?.lastSessionEnergy !== undefined &&
        state?.entities.energy === undefined);
    if (waitingForLength || cannotCheck) {
      this._historyAttempt = { key, retryAt: Infinity };
      return;
    }
    this._retryUnusable(key);
  }

  /**
   * Check a pending history candidate against the energy statistic, with the
   * same rules as the other requests: one at a time, a retry after a failure or
   * before the statistics can cover the session, and a dropped answer when the
   * candidate is no longer the current one.
   */
  private _checkCandidate(): void {
    const cand = this._candidate;
    const hass = this._hass;
    const energyId = this._state?.entities.energy;
    const want = this._state?.lastSessionEnergy;
    if (
      !cand ||
      !hass?.callWS ||
      energyId === undefined ||
      want === undefined
    ) {
      return;
    }
    if (cand.inflight) return;
    const unitNow = entityUnit(hass, energyId);
    if (
      energyId !== cand.energyId ||
      (unitNow !== undefined && unitNow !== cand.unit)
    ) {
      // The energy source changed: an answer would be for another figure.
      // A unit that is merely unavailable is no information: it waits.
      this._dropCandidate();
      return;
    }
    if (
      this._now < Math.max(cand.session.offTime + COST_MARGIN_MS, cand.retryAt)
    ) {
      // The statistics cannot cover the session's end yet, or it is backing off.
      return;
    }
    cand.inflight = true;
    void fetchStatisticChange(
      hass,
      energyId,
      { fixed: { start: cand.session.onTime, end: cand.session.offTime } },
      ENERGY_UNITS,
    ).then((result) => {
      cand.inflight = false;
      if (this._disposed || this._candidate !== cand) return;
      if (!this._candidateCurrent(cand)) {
        this._dropCandidate();
        this._resync?.();
        this._onUpdate();
        return;
      }
      const got = result.status === "value" ? result.value : undefined;
      const slack = Math.max(1, want * 0.2);
      if (got !== undefined && Math.abs(got - want) <= slack) {
        this._exact = windowOf(cand.session, cand.nextOn);
        this._exactFor = this._state?.lastSessionDuration;
        this._candidate = undefined;
      } else {
        cand.tries += 1;
        if (cand.tries >= MAX_INCREASE_TRIES) {
          // Nothing usable from this history answer: settle it again.
          this._dropCandidate();
        } else cand.retryAt = this._now + RETRY_MS;
      }
      this._resync?.();
      this._onUpdate();
    });
  }

  /**
   * When the history is purged, take the hour in which the session counter last
   * increased: the session ended within it, so the cost is read over a window
   * that covers the whole session and the shown times sit in the hour's middle.
   */
  private _maybeFetchFallback(): void {
    const hass = this._hass;
    const state = this._state;
    const plan = resolveLastSession(this._facts());
    if (!hass?.callWS || !plan.needIncrease) return;
    const duration = state?.lastSessionDuration;
    const countId = state?.entities.records;
    if (duration === undefined || !countId) return;
    const key = `${countId}|${hass.states[countId]?.state ?? ""}`;
    if (key === this._increaseKey || this._fetchingIncrease) return;
    const prev = this._increaseAttempt;
    if (prev && prev.key === key && this._now < prev.retryAt) return;
    const tries = prev && prev.key === key ? prev.tries + 1 : 0;
    const attempt = { key, retryAt: Infinity, tries };
    this._increaseAttempt = attempt;
    this._fetchingIncrease = true;
    void lastIncreaseTime(hass, countId, this._now).then((answer) => {
      if (this._disposed || this._increaseAttempt !== attempt) return;
      this._fetchingIncrease = false;
      if (answer.failed) {
        this._increaseAttempt = { key, retryAt: this._now + RETRY_MS, tries };
      } else if (answer.at === undefined) {
        // Never keep a previous session's window under a new counter value.
        this._increaseAnswer = undefined;
        const count = toNumber(hass.states[countId]?.state);
        const more =
          count !== undefined && count > 0 && tries < MAX_INCREASE_TRIES;
        if (more) {
          this._increaseAttempt = { key, retryAt: this._now + RETRY_MS, tries };
        } else {
          // Nothing to wait for any more: stop asking for this key.
          this._increaseKey = key;
        }
      } else if (
        // Final only if the hour can contain the increase the card saw.
        this._increaseAt !== undefined &&
        answer.at < this._increaseAt
      ) {
        // The answer belongs to the previous session: show nothing and ask
        // again at the same pace.
        this._increaseAnswer = undefined;
        const more = tries < MAX_INCREASE_TRIES;
        this._increaseAttempt = more
          ? { key, retryAt: this._now + RETRY_MS, tries }
          : { key, retryAt: Infinity, tries };
        if (!more) this._increaseKey = key;
      } else {
        this._increaseKey = key;
        this._increaseAnswer = { key, hour: answer.at - HOUR_MS };
      }
      this._resync?.();
      this._onUpdate();
    });
  }

  /** Whether the candidate still belongs to the current history key and
   * energy source. An unavailable unit is no information, so it still does. */
  private _candidateCurrent(cand: Candidate): boolean {
    const energyId = this._state?.entities.energy;
    const unit = entityUnit(this._hass, energyId);
    return (
      cand.historyKey === this._currentHistoryKey() &&
      energyId === cand.energyId &&
      (unit === undefined || unit === cand.unit)
    );
  }

  /** Drop the pending candidate: the reason it kept the history key settled
   * is gone, so the key is decided again (a retry, or settled for good). */
  private _dropCandidate(): void {
    this._candidate = undefined;
    this._settleHistory();
  }

  /** The history request key for the current state. */
  private _currentHistoryKey(): string | undefined {
    const hass = this._hass;
    const state = this._state;
    const entityId = state?.entities.power ?? state?.entities.heating;
    if (!hass || !entityId) return undefined;
    const durId = state?.entities.lastSessionDuration;
    return `${entityId}|${hass.states[entityId]?.last_changed ?? ""}|${durId ? (hass.states[durId]?.last_updated ?? "") : ""}`;
  }

  private _recompute(): void {
    const w = this._window();
    const out: LastSessionSnapshot = {};
    if (w) {
      const text = (t: number): string =>
        formatSessionTime(t, timeDisplay(this._hass, this._opts.lang));
      if (this._visible.has("start")) {
        out.start = w.start;
        out.startText = text(w.start);
      }
      if (this._visible.has("end")) {
        out.end = w.end;
        out.endText = text(w.end);
      }
      out.approximate = w.approximate;
      if (this._visible.has("cost") && this._costReady) {
        const change = this._tracker.value("cost");
        if (change !== undefined && change >= 0) {
          const opts = this._opts.cost ?? {};
          const num = numberDisplay(this._hass, this._opts.lang);
          const cost: CostDisplay = formatCost(change, {
            number: num,
            currency: opts.currency,
            showCurrency: opts.showCurrency,
            decimals: opts.decimals,
            sensorUnit: entityUnit(this._hass, opts.entities?.total),
            hassCurrency: this._hass?.config?.currency,
          });
          out.cost = cost;
        }
      }
    }
    this._snapshot = out;
  }
}
