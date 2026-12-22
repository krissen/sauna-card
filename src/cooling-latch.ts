import type { SaunaState } from "./types";

/**
 * Remembers that the cooling-down status of a pass is over. The rule behind it
 * (off, above the limit, within 24 hours) is a function of the temperature, so
 * a room that warms past the limit, or a sensor that wobbles around it, would
 * bring "Cooling down" back for a pass that already showed Off. Once an off
 * sauna is seen below the limit (or past the cap), that pass stays closed: the
 * status and the recorder rebuild both read `closed`. A later pass end is a new
 * pass and opens it again; a power-on seen by the element dates the next end
 * later still. The card and the badge each own one.
 */
export class CoolingLatch {
  private _closedAt?: { endedAt: number };

  /** Feed once per update: `raw` is the unlatched cooling rule, `end` when the
   * pass ended. A momentary unknown state, temperature or end changes nothing
   * (a pass without a datable end shows Off by the rule itself). */
  observe(
    status: SaunaState["status"],
    temp: number | undefined,
    raw: boolean,
    end: number | undefined,
  ): void {
    if (
      status === "off" &&
      temp !== undefined &&
      end !== undefined &&
      !raw &&
      !this.closed(end)
    ) {
      this._closedAt = { endedAt: end };
    }
  }

  /** The pass that ended at `end` has already shown Off. An end that has gone
   * missing is taken to be the same pass. */
  closed(end: number | undefined): boolean {
    const c = this._closedAt;
    return c !== undefined && (end === undefined || end <= c.endedAt);
  }

  reset(): void {
    this._closedAt = undefined;
  }
}
