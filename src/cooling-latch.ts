import type { SaunaState } from "./types";

/**
 * Remembers that the cooling-down status of a pass is over. The rule behind it
 * (off, above the limit, within 24 hours) is a function of the temperature, so
 * a room that warms past the limit, or a sensor that wobbles around it, would
 * bring "Cooling down" back for a pass that already showed Off. Once an off
 * sauna is seen below the limit (or past the cap), that pass stays closed: the
 * status and the recorder rebuild both read `closed`. A later pass end is a new
 * pass and opens it again; a power-on seen by the element dates the next end
 * later still. The card and the badge each own one. A pass belongs to one
 * sauna: the latch is keyed by the device and the entities that date it, so an
 * element repointed to another sauna never carries a closed pass across.
 */
export class CoolingLatch {
  private _closedAt?: { key: string; endedAt: number };

  /** Feed once per update: `raw` is the unlatched cooling rule, `end` when the
   * pass ended. A momentary unknown state, temperature or end changes nothing
   * (a pass without a datable end shows Off by the rule itself). */
  observe(s: SaunaState, raw: boolean, end: number | undefined): void {
    if (
      s.status === "off" &&
      s.currentTemp !== undefined &&
      end !== undefined &&
      !raw &&
      !this.closed(s, end)
    ) {
      this._closedAt = { key: latchKey(s), endedAt: end };
    }
  }

  /** The pass that ended at `end` has already shown Off. An end that has gone
   * missing is taken to be the same pass. */
  closed(s: SaunaState, end: number | undefined): boolean {
    const c = this._closedAt;
    return (
      c !== undefined &&
      c.key === latchKey(s) &&
      (end === undefined || end <= c.endedAt)
    );
  }

  reset(): void {
    this._closedAt = undefined;
  }
}

/** Which sauna a pass belongs to: the device and the entities that date it. */
function latchKey(s: SaunaState): string {
  const e = s.entities;
  return [s.deviceId, e.power, e.heating, e.ready, e.currentTemperature].join(
    "|",
  );
}
