import type { SaunaState } from "./types";

/**
 * Window event a card dispatches when an explicit stop succeeds, so other
 * surfaces for the same session (a sauna-badge, another card) can release their
 * own hold latch at once — they own a separate latch and, for an app-started
 * session, may see no hass change to observe the stop. `detail.key` is a
 * sessionKey() identifying the stopped session.
 */
export const SESSION_STOPPED_EVENT = "sauna-card-session-stopped";

export interface SessionStoppedDetail {
  key: string;
}

/**
 * A stable identifier for the controlled session, used to match stop broadcasts
 * across surfaces. serviceDeviceId alone isn't enough: the manual adapter
 * defaults it to "manual" for every card, so two manually mapped saunas would
 * collide. Disambiguate by the controlled entity (power, else thermostat) — what
 * actually differs between manual saunas. For real device ids (Harvia's cloud
 * id) the prefix is already unique and the suffix is just consistent.
 */
export function sessionKey(s: SaunaState): string {
  return `${s.serviceDeviceId}|${controlledEntity(s)}`;
}

/** The entity the card actually drives on/off (power, else thermostat). Used to
 * tell two manually mapped saunas apart, which share serviceDeviceId/deviceId
 * "manual". "" when neither is mapped (then there's no stop control anyway). */
function controlledEntity(s: SaunaState): string {
  return s.entities?.power ?? s.entities?.thermostat ?? "";
}

// During the steady-state hold at target temperature the heater PID-cycles, so a
// session started from the Harvia app — which leaves switch.power, climate mode
// and the per-session `ready` latch all off — has *every* on/off signal go quiet
// in the gaps between pulses (heat_on off, power draw 0). buildSaunaState then
// derives `powerOn` from the raw (off) switch and the UI blips to off mid-session.
//
// This is a small time-based latch that bridges those gaps: once a running
// session is recognized *near target*, keep it "on" through brief quiet spans,
// releasing on a sustained off (grace expiry) or a real cool-down (temperature
// falling well below target). It is stateful across hass updates, so it lives
// here in the UI layer rather than in the pure, shared buildSaunaState. The card
// and badge each own an instance.
//
// The heat-up phase is unaffected: heat_on and draw are continuous while heating
// (PR #33 handles it), and we deliberately arm only near target so heat-up never
// engages the latch.

/** Arm only when within this many °C of target — matches the "ready" band in
 * deriveStatus (build-state.ts). Heat-up stays below it and never arms. */
const HOLD_NEAR_TARGET_C = 2;

/** Release when the temperature has fallen this far below target: a genuine
 * cool-down, not normal PID sag. Wider than the arm band, so the boundary has
 * hysteresis and the latch doesn't flap. */
const HOLD_COOLDOWN_BAND_C = 5;

/** Longest quiet gap to bridge. Must exceed the real hold-phase PID off-gap;
 * validate live against an app-started session and tune if pulses are spaced
 * further apart. Too long delays recognizing a genuine off while still warm. */
const HOLD_GRACE_MS = 10 * 60_000;

/** How long after a stop a running signal may be left over from before it.
 * heat_on follows the heater's next telemetry frame, measured up to 3.5 min
 * after the stop; the integration re-reads everything every 5 min. Within this
 * time such a signal reads as "stopping" and never re-arms the latch; one that
 * lasts longer is believed, since the stop may not have taken effect. */
const STOP_SETTLE_MS = 6 * 60_000;

/**
 * A per-component hold-phase running latch. Advance it once per hass update from
 * the *raw* derived state, then apply it (read-only, any number of times) to
 * correct the state the UI reads.
 */
export class RunningLatch {
  /** Epoch ms until which the hold latch is trusted; undefined when disarmed. */
  private until?: number;
  /** Context key (device | controlled entity | target); a change resets the
   * latch. The controlled entity is included so swapping a manual card's
   * entity_map (same "manual" device + target) still resets it. */
  private ctx?: string;
  /** Last known values for the context: a temporarily missing entity or
   * target is no information, not a new identity. A real re-point (a new,
   * present entity) still changes it. */
  private ctxEntity?: string;
  private ctxTarget?: number;
  /** The device and controlled entity alone: a stop outlives a target change
   * (the integration restores the target right after a stop). */
  private ctxDevice?: string;
  /** Epoch ms before which arming is blocked, after an explicit user stop. */
  private armBlockedUntil?: number;
  /** Epoch ms until which signals that still say running read as "stopping". */
  private stoppingUntil?: number;
  /** switchPower from the previous sample, to detect an external switch-off
   * (true → false) and not mistake its stale running pulse for an app start. */
  private prevSwitchPower?: boolean;
  /** One-shot timer that fires onExpire at the next expiry (`until` or
   * `stoppingUntil`), so the UI re-renders even if no hass update arrives in
   * the meantime. */
  private wakeTimer?: number;

  /**
   * @param onExpire optional callback (e.g. the host's requestUpdate) invoked
   *   when the grace window elapses, so a quiet hold (no further hass updates
   *   after a shutoff while still warm) still drops to off at the grace, not
   *   whenever the next unrelated update happens. Omit it (tests) for a passive
   *   latch with no timers.
   */
  constructor(private readonly onExpire?: () => void) {}

  /**
   * Advance the latch. Call exactly once per hass update, with the raw state
   * (before apply), so the decision isn't taken on an already-corrected value.
   */
  advance(s: SaunaState | null): void {
    // A moment without state says nothing about the device or the pass: keep
    // the latch (and its context) rather than disarming it.
    if (!s) return;
    const now = Date.now();
    const ent = controlledEntity(s);
    if (ent) this.ctxEntity = ent;
    if (s.targetTemp !== undefined) this.ctxTarget = s.targetTemp;
    const device = `${s.deviceId}|${this.ctxEntity ?? ""}`;
    if (device !== this.ctxDevice) {
      this.ctxDevice = device;
      this.armBlockedUntil = undefined;
      this.stoppingUntil = undefined;
      this.prevSwitchPower = undefined;
    }
    const ctx = `${device}|${this.ctxTarget ?? ""}`;
    if (ctx !== this.ctx) {
      this.ctx = ctx;
      this.until = undefined;
    }
    // Every signal has gone quiet, or the sauna was switched on again.
    if (s.powerOn === false || s.switchPower === true) {
      this.stoppingUntil = undefined;
    }

    const nearTarget =
      s.currentTemp !== undefined &&
      s.targetTemp !== undefined &&
      s.currentTemp >= s.targetTemp - HOLD_NEAR_TARGET_C;

    if (s.powerOn === true) {
      if (s.switchPower === true) {
        // An explicit switch/climate is now in control — it has an
        // authoritative off, so drop any latch armed earlier (e.g. while the
        // same session was app-started). Without this, turning that switch off
        // while still warm would enter the off path with a stale `until` and
        // read on until the grace expired — the switch-controlled case the
        // arm gate is meant to avoid.
        this.until = undefined;
      } else if (s.switchPower === false) {
        // An external switch-off (physical switch, another control) can briefly
        // read switchPower false while a stale heat_on/draw pulse still reads
        // running. The previous sample's switchPower being true marks that
        // transition — show "stopping" and suppress arming through the
        // stale-pulse tail, as after an explicit stop. A genuine app-started session is false throughout,
        // so prevSwitchPower is never true for it and this never fires.
        if (this.prevSwitchPower === true) {
          this.armBlockedUntil = this.stoppingUntil = now + STOP_SETTLE_MS;
        }
        // App-started: the switch/climate is known-off yet the heater is
        // running. Arm/refresh only while holding near target — the only case
        // with PID gaps to bridge. Heat-up is excluded too: it isn't near
        // target. We require a known false (not merely "not true"): an
        // undefined switchPower means the control is unavailable/unmapped,
        // which we must not treat as app-started — arming then could mask an
        // outage or a real stop.
        const armBlocked =
          this.armBlockedUntil !== undefined && now < this.armBlockedUntil;
        if (nearTarget && !armBlocked) this.until = now + HOLD_GRACE_MS;
      }
      // switchPower === undefined: control unknown/unmapped — neither arm nor
      // clear; any existing latch simply runs out its grace.
    } else if (this.until !== undefined) {
      // Raw signal says off/undefined. Keep the latch unless it has expired or
      // the temperature shows a real cool-down (or temps are unknown — can't
      // confirm a hold, so don't keep pretending it's on).
      const coolingDown =
        s.currentTemp === undefined ||
        s.targetTemp === undefined ||
        s.currentTemp < s.targetTemp - HOLD_COOLDOWN_BAND_C;
      if (now >= this.until || coolingDown) this.until = undefined;
    }
    this.prevSwitchPower = s.switchPower;

    this.scheduleWake();
  }

  // Re-arm the one-shot wake at the next expiry. apply() is time-based, so a
  // bare re-render then shows the new state without needing a hass update.
  private scheduleWake(): void {
    if (!this.onExpire) return;
    if (this.wakeTimer !== undefined) {
      window.clearTimeout(this.wakeTimer);
      this.wakeTimer = undefined;
    }
    const now = Date.now();
    const next = Math.min(
      ...[this.until, this.stoppingUntil].filter(
        (t): t is number => t !== undefined && t > now,
      ),
    );
    if (next === Infinity) return;
    this.wakeTimer = window.setTimeout(() => {
      this.wakeTimer = undefined;
      // Expired — release here, not via a re-arming advance(). The host's
      // callback then only re-renders (and re-reads the now-released state).
      if (this.until === next) this.until = undefined;
      if (this.stoppingUntil === next) this.stoppingUntil = undefined;
      this.scheduleWake();
      this.onExpire!();
    }, next - now);
  }

  /**
   * Release the latch on an explicit user stop. The post-stop raw state is
   * indistinguishable from a PID gap (app-started: switch off, still warm), so
   * without this the latch would keep reporting on until the grace expired even
   * though the user just stopped. Also suppresses re-arming, so a stale pulse
   * can't re-latch the ended session, and shows signals that still say running
   * as "stopping".
   */
  notifyStopped(): void {
    this.until = undefined;
    this.armBlockedUntil = this.stoppingUntil = Date.now() + STOP_SETTLE_MS;
    this.scheduleWake();
  }

  /** Cancel any pending wake timer. Call from the host's disconnectedCallback. */
  dispose(): void {
    if (this.wakeTimer !== undefined) {
      window.clearTimeout(this.wakeTimer);
      this.wakeTimer = undefined;
    }
  }

  /**
   * Return a state corrected by the latch. While the latch holds, an
   * otherwise-off state reads on and "ready" (hold = at temperature). Right
   * after a stop, a state that still reads on is marked `stopping`: still on
   * (the heater has not confirmed the stop), but without a ready time. A
   * genuine running state, or null, passes through unchanged. Safe to call
   * repeatedly.
   */
  apply(s: SaunaState | null): SaunaState | null {
    if (!s) return s;
    if (s.powerOn === true) {
      if (this.stoppingUntil === undefined || Date.now() >= this.stoppingUntil)
        return s;
      return {
        ...s,
        stopping: true,
        status: "idle",
        readyEtaMinutes: undefined,
        readyAtIso: undefined,
      };
    }
    if (this.until !== undefined && Date.now() < this.until) {
      return { ...s, powerOn: true, status: "ready" };
    }
    return s;
  }
}
