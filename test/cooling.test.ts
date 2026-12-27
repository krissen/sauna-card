// #83: an off sauna that is still above the cooldown limit shows "Cooling
// down". The matrix is power x temperature x limit source x surface; the status
// itself stays "off", so nothing that reads it changes meaning.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import { isCooling } from "../src/graph-phase";
import { t } from "../src/i18n";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  SaunaCardConfig,
} from "../src/types";

const DEVICE = "d1";
const REG: Record<string, [string, string]> = {
  "switch.power": ["harvia_sauna", "power"],
  "sensor.temp": ["harvia_sauna", "current_temperature"],
  "sensor.draw": ["harvia_sauna", "power"],
  "sensor.remaining": ["harvia_sauna", "remaining_time"],
  "number.session_length": ["harvia_sauna", "on_time"],
};

// The power switch's last change, this long ago; null leaves it out.
const MIN = 60_000;
const MAX_AGE = 24 * 3600_000;

function makeHass(
  power: "on" | "off",
  temp: number,
  age: number | null = MIN,
  changedAt?: number,
): Hass {
  const entities: Record<string, HassRegistryEntry> = {};
  for (const [id, [platform, translation_key]] of Object.entries(REG)) {
    entities[id] = {
      entity_id: id,
      platform,
      translation_key,
      device_id: DEVICE,
    };
  }
  const st = (id: string, state: string): HassEntityState => ({
    entity_id: id,
    state,
    attributes: {},
  });
  return {
    states: {
      "switch.power": {
        ...st("switch.power", power),
        ...(age === null
          ? {}
          : {
              last_changed: new Date(
                changedAt ?? Date.now() - age,
              ).toISOString(),
            }),
      },
      "sensor.temp": st("sensor.temp", String(temp)),
      "number.session_length": st("number.session_length", "40"),
    },
    entities,
    devices: { [DEVICE]: { id: DEVICE, name: "Bastu" } },
    locale: { language: "en" },
  } as unknown as Hass;
}

// The switch's change time as the recorder keeps it: fixed within a pass, new
// when the power flips (or `fresh`: a flip the card never saw).
function changeClock(): (power: "on" | "off", fresh?: boolean) => number {
  let last: string | undefined;
  let at = 0;
  return (power, fresh = false) => {
    if (power !== last || fresh) {
      last = power;
      // Strictly later than the last change: two steps can run within the
      // same millisecond, and an equal end would be the same pass.
      at = Math.max(Date.now() - MIN, at + 1000);
    }
    return at;
  };
}

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

type Limit = "config" | "default" | "anchor";
type Surface = "header" | "tile" | "badge";
const COOLING = "Cooling down";

// The limit under each source: a configured 40, the default 25 (a reloaded
// card), and an open window whose baseline is the session's own 30.
const LIMIT: Record<Limit, number> = { config: 40, default: 25, anchor: 30 };

type Host = SaunaCard | SaunaBadge;

// A card or a badge showing the status, mounted and waiting for its hass. The
// "tile" surface is a card whose only tile is the status.
function mountHost(surface: Surface, cfg: Record<string, unknown> = {}): Host {
  const el: Host = surface === "badge" ? new SaunaBadge() : new SaunaCard();
  el.setConfig(
    (surface === "badge"
      ? {
          type: "custom:sauna-badge",
          content: "single",
          single_item: "status",
          ...cfg,
        }
      : {
          type: "custom:sauna-card",
          ...(surface === "tile" ? { dashboard_tiles: ["status"] } : {}),
          ...cfg,
        }) as never,
  );
  document.body.appendChild(el);
  mounted.push(el);
  return el;
}

// What the surface says about the status.
function statusText(surface: Surface, el: Host): string {
  const root = el.shadowRoot!;
  return norm(
    (surface === "badge"
      ? root
      : root.querySelector(surface === "tile" ? ".tiles" : ".badge")
    )?.textContent,
  );
}

async function read(
  surface: Surface,
  limit: Limit,
  power: "on" | "off",
  temp: number,
  age: number | null = MIN,
): Promise<string> {
  const el = mountHost(
    surface,
    limit === "config" ? { cooldown_target_temp: 40 } : {},
  );
  if (limit === "anchor") {
    (el as unknown as { _cooldownAnchor: unknown })._cooldownAnchor = {
      startedAt: Date.now(),
      baselineTemp: LIMIT.anchor,
    };
  }
  el.hass = makeHass(power, temp, age);
  await el.updateComplete;
  return statusText(surface, el);
}

describe("cooling down status", () => {
  for (const surface of ["header", "tile", "badge"] as Surface[]) {
    // The badge has no window of its own: its limit is the target or default.
    const limits: Limit[] =
      surface === "badge"
        ? ["config", "default"]
        : ["config", "default", "anchor"];
    for (const limit of limits) {
      const lim = LIMIT[limit];
      for (const [name, temp] of [
        ["above", lim + 5],
        ["at", lim],
        ["below", lim - 5],
      ] as const) {
        it(`off, ${name} the ${limit} limit, ${surface}`, async () => {
          const text = await read(surface, limit, "off", temp);
          if (name === "above") {
            expect(text).toContain(COOLING);
          } else {
            expect(text).not.toContain(COOLING);
            expect(text).toContain("Off");
          }
        });
        it(`on, ${name} the ${limit} limit, ${surface}`, async () => {
          const text = await read(surface, limit, "on", temp);
          expect(text).not.toContain(COOLING);
        });
      }
    }
  }

  // Time since the switch went off: just now, just under the cap, over it, unknown.
  // A warm room above the limit is the over-cap and unknown rows.
  for (const surface of ["header", "tile", "badge"] as Surface[]) {
    for (const limit of ["config", "default"] as Limit[]) {
      const hot = LIMIT[limit] + 5;
      for (const [name, age, cooling] of [
        ["just now", MIN, true],
        ["just under the cap", MAX_AGE - 5 * MIN, true],
        ["over the cap", MAX_AGE + 5 * MIN, false],
        ["unknown", null, false],
      ] as const) {
        it(`off ${name}, above the ${limit} limit, ${surface}`, async () => {
          const text = await read(surface, limit, "off", hot, age);
          if (cooling) expect(text).toContain(COOLING);
          else {
            expect(text).not.toContain(COOLING);
            expect(text).toContain("Off");
          }
        });
      }
    }
  }

  // An app-started pass leaves the switch off, long ago; the heating sensor
  // went off just now and dates the end of the pass.
  for (const surface of ["header", "badge"] as Surface[]) {
    for (const [name, heatAge, cooling] of [
      ["the heating sensor just went off", MIN, true],
      ["nothing datable", null, false],
    ] as const) {
      it(`app-started pass: ${name}, ${surface}`, async () => {
        const h = makeHass("off", 60, 3 * MAX_AGE);
        if (heatAge !== null) {
          h.entities!["binary_sensor.heat"] = {
            entity_id: "binary_sensor.heat",
            platform: "harvia_sauna",
            translation_key: "heat_on",
            device_id: DEVICE,
          };
          h.states["binary_sensor.heat"] = {
            entity_id: "binary_sensor.heat",
            state: "off",
            attributes: {},
            last_changed: new Date(Date.now() - heatAge).toISOString(),
          };
        } else {
          delete h.states["switch.power"].last_changed;
        }
        const el = mountHost(surface);
        el.hass = h;
        await el.updateComplete;
        expect(statusText(surface, el).includes(COOLING)).toBe(cooling);
      });
    }
  }

  // A pass that only shows in the power meter: the switch has been off for
  // days, and there is no heating or ready sensor, so no signal dates its end.
  // Only an element that watched the draw stop can date it.
  for (const surface of ["header", "badge"] as Surface[]) {
    const meter = (draw: number): Hass => {
      const h = makeHass("off", 80, 3 * MAX_AGE);
      h.entities!["sensor.draw"] = {
        entity_id: "sensor.draw",
        platform: "harvia_sauna",
        translation_key: "power",
        device_id: DEVICE,
      };
      h.states["sensor.draw"] = {
        entity_id: "sensor.draw",
        state: String(draw),
        attributes: { unit_of_measurement: "W" },
      };
      return h;
    };
    it(`power meter only, the draw stopped while watched, ${surface}`, async () => {
      const el = mountHost(surface);
      el.hass = meter(6000);
      await el.updateComplete;
      el.hass = meter(0);
      await el.updateComplete;
      expect(statusText(surface, el)).toContain(COOLING);
    });

    it(`power meter only, first seen with no draw, ${surface}`, async () => {
      const el = mountHost(surface);
      el.hass = meter(0);
      await el.updateComplete;
      const text = statusText(surface, el);
      expect(text).not.toContain(COOLING);
      expect(text).toContain("Off");
    });
  }

  // Home Assistant in °F: the limit (77 °F = 25 °C) is converted, and so is the
  // sensor, which reports in °F. 76 °F is 24.4 °C, 78 °F is 25.6 °C.
  for (const surface of ["header", "badge"] as Surface[]) {
    for (const [name, temp, cooling] of [
      ["above", 78, true],
      ["at", 77, false],
      ["below", 76, false],
    ] as const) {
      for (const limit of ["config", "default"] as const) {
        it(`in °F, ${name} the ${limit} limit, ${surface}`, async () => {
          const h = makeHass("off", temp);
          (h as unknown as { config: unknown }).config = {
            unit_system: { temperature: "°F" },
          };
          h.states["sensor.temp"].attributes = { unit_of_measurement: "°F" };
          const cfg = limit === "config" ? { cooldown_target_temp: 77 } : {};
          const el = mountHost(surface, cfg);
          el.hass = h;
          await el.updateComplete;
          const text = statusText(surface, el);
          expect(text.includes(COOLING)).toBe(cooling);
        });
      }
    }
  }

  // Once a pass has shown Off it stays Off, whatever the room does after: the
  // rule is a function of the temperature, so only a memory can hold it. A later
  // pass end is a new pass.
  for (const surface of ["header", "badge"] as Surface[]) {
    const drive = (): ((
      power: "on" | "off",
      temp: number,
      fresh?: boolean,
    ) => Promise<string>) => {
      const el = mountHost(surface);
      const clock = changeClock();
      return async (power, temp, fresh = false) => {
        el.hass = makeHass(power, temp, MIN, clock(power, fresh));
        await el.updateComplete;
        const text = statusText(surface, el);
        return text.includes(COOLING) ? "cooling" : "off";
      };
    };

    it(`cooled below the limit, then the room warms past it, ${surface}`, async () => {
      const step = drive();
      expect(await step("off", 60)).toBe("cooling");
      expect(await step("off", 24)).toBe("off");
      expect(await step("off", 26)).toBe("off");
      expect(await step("off", 40)).toBe("off");
    });

    it(`a sensor wobbling around the limit goes Off once, ${surface}`, async () => {
      const step = drive();
      const seen: string[] = [];
      for (const t of [60, 30, 25.5, 24.8, 25.3, 24.9, 25.2]) {
        seen.push(await step("off", t));
      }
      expect(seen).toEqual([
        "cooling",
        "cooling",
        "cooling",
        "off",
        "off",
        "off",
        "off",
      ]);
    });

    it(`first seen below the limit, then warming past it, ${surface}`, async () => {
      const step = drive();
      expect(await step("off", 24.8)).toBe("off");
      expect(await step("off", 25.3)).toBe("off");
    });

    it(`a later pass end is a new pass, ${surface}`, async () => {
      const step = drive();
      expect(await step("off", 60)).toBe("cooling");
      expect(await step("off", 24)).toBe("off");
      expect(await step("off", 26)).toBe("off");
      // The power-on of the next pass was slept through: off and hot again.
      expect(await step("off", 60, true)).toBe("cooling");
      expect(await step("off", 24)).toBe("off");
      expect(await step("off", 26)).toBe("off");
    });

    it(`powering on opens the next pass, ${surface}`, async () => {
      const step = drive();
      await step("off", 60);
      expect(await step("off", 24)).toBe("off");
      await step("on", 30);
      expect(await step("off", 60)).toBe("cooling");
    });
  }

  it("does not depend on the graph being shown", async () => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      show_cooldown_graph: false,
    } as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass("off", 60);
    await card.updateComplete;
    expect(
      norm(card.shadowRoot!.querySelector(".badge")?.textContent),
    ).toContain(COOLING);
  });

  it("keeps the status off and the controls as for an off sauna", async () => {
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" } as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass("off", 60);
    await card.updateComplete;
    const s = (
      card as unknown as { _state(): Record<string, unknown> }
    )._state();
    expect(s.cooling).toBe(true);
    expect(s.status).toBe("off");
    expect(s.powerOn).toBe(false);
    const cooling = card.shadowRoot!.querySelector(".cta")?.outerHTML;
    card.hass = makeHass("off", 20);
    await card.updateComplete;
    expect(card.shadowRoot!.querySelector(".cta")?.outerHTML).toBe(cooling);
  });

  it("shows the session length as remaining time while cooling", async () => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: [{ item: "remaining", empty: "alternative" }],
    } as unknown as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass("off", 60);
    await card.updateComplete;
    const text = norm(card.shadowRoot!.querySelector(".tiles")?.textContent);
    expect(text).toContain("40");
  });

  it("rejects a badge cooldown target that is not a number", () => {
    const el = new SaunaBadge();
    expect(() =>
      el.setConfig({ type: "custom:sauna-badge", cooldown_target_temp: "x" }),
    ).toThrow();
  });

  it("is translated", () => {
    expect(t("state.cooling", "en")).toBe("Cooling down");
    expect(t("state.cooling", "sv")).toBe("Svalnar");
    expect(t("state.cooling", "fi")).toBe("Jäähtyy");
    expect(t("state.cooling", "de")).toBe("Kühlt ab");
  });

  it("isCooling: an expired window and an unknown temperature are not cooling", () => {
    const a = { startedAt: 0, baselineTemp: 25 };
    expect(isCooling("off", 60, undefined, a, undefined, 1000)).toBe(true);
    expect(isCooling("off", 60, undefined, a, undefined, 25 * 3600_000)).toBe(
      false,
    );
    expect(isCooling("off", undefined, undefined, undefined, 0, 0)).toBe(false);
    expect(isCooling("unknown", 60, undefined, undefined, 0, 0)).toBe(false);
  });

  // The whole course through the card's own logic, in a room warmer than the
  // default limit (25): the window closes at its baseline (28), and the status
  // must not fall back to the default limit afterwards.
  describe("the course of one cooldown", () => {
    const stateOf = (card: SaunaCard): { cooling?: boolean } =>
      (card as unknown as { _state(): { cooling?: boolean } })._state();
    let clock = changeClock();
    const step = async (
      card: SaunaCard,
      power: "on" | "off",
      temp: number,
      fresh = false,
    ): Promise<boolean | undefined> => {
      card.hass = makeHass(power, temp, MIN, clock(power, fresh));
      await card.updateComplete;
      return stateOf(card).cooling;
    };
    const newCard = (): SaunaCard => {
      clock = changeClock();
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" } as SaunaCardConfig);
      document.body.appendChild(card);
      mounted.push(card);
      return card;
    };

    it("stays Off once the window has closed, until the next pass", async () => {
      const card = newCard();
      expect(await step(card, "off", 28)).toBe(true);
      // Powered on from off: the pre-heat temperature (28) is captured.
      expect(await step(card, "on", 30)).toBe(false);
      // Switched off: the window opens with baseline 28.
      expect(await step(card, "off", 60)).toBe(true);
      expect(await step(card, "off", 40)).toBe(true);
      // Cooled to the baseline: the window closes. 27 is above the default
      // limit, but the cooldown is over.
      expect(await step(card, "off", 27)).toBe(false);
      expect(await step(card, "off", 27)).toBe(false);
      // A new pass starts: powering on resets, and its own window opens.
      expect(await step(card, "on", 30)).toBe(false);
      expect(await step(card, "off", 60)).toBe(true);
      expect(await step(card, "off", 27)).toBe(false);
    });
  });

  // The recorder knows the pass that just ended: a card that saw its window
  // close must not rebuild it from there, while a card that did not see it
  // (a reload) still can.
  describe("the recorder and a closed window", () => {
    // Only the clock is faked: each update comes ten minutes after the last, as
    // the recorder lookups are paced and a tab sees updates minutes apart.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const ago = (ms: number): number => (Date.now() - ms) / 1000;
    const stub = (): Hass["callWS"] =>
      (async (msg: { entity_ids?: string[] }) => ({
        [msg.entity_ids?.[0] ?? ""]:
          msg.entity_ids?.[0] === "switch.power"
            ? [
                { s: "on", lc: ago(30 * MIN) },
                { s: "off", lc: ago(2 * MIN) },
              ]
            : [],
      })) as unknown as Hass["callWS"];
    const anchorOf = (card: SaunaCard): { baselineTemp: number } | undefined =>
      (card as unknown as { _cooldownAnchor?: { baselineTemp: number } })
        ._cooldownAnchor;
    const flush = async (card: SaunaCard): Promise<void> => {
      for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
      await card.updateComplete;
    };
    let clock = changeClock();
    const step = async (
      card: SaunaCard,
      ws: Hass["callWS"] | undefined,
      power: "on" | "off",
      temp: number,
      fresh = false,
    ): Promise<boolean | undefined> => {
      vi.setSystemTime(Date.now() + 10 * MIN);
      const h = makeHass(power, temp, MIN, clock(power, fresh));
      if (ws) h.callWS = ws;
      card.hass = h;
      await card.updateComplete;
      await flush(card);
      return (card as unknown as { _state(): { cooling?: boolean } })._state()
        .cooling;
    };
    const newCard = (): SaunaCard => {
      clock = changeClock();
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" } as SaunaCardConfig);
      document.body.appendChild(card);
      mounted.push(card);
      return card;
    };

    for (const withWs of [true, false]) {
      it(`a window the card saw close is not rebuilt (28 °C room, recorder ${withWs ? "answers" : "absent"})`, async () => {
        const card = newCard();
        const ws = withWs ? stub() : undefined;
        await step(card, ws, "off", 28);
        await step(card, ws, "on", 30);
        expect(await step(card, ws, "off", 60)).toBe(true);
        // Cooled to the baseline (the 30 it started from): closed, and 27 is above the default 25.
        expect(await step(card, ws, "off", 27)).toBe(false);
        expect(anchorOf(card)).toBeUndefined();
        // Later updates stay closed too.
        expect(await step(card, ws, "off", 27)).toBe(false);
        expect(anchorOf(card)).toBeUndefined();
        // The next pass is watched afresh.
        await step(card, ws, "on", 30);
        expect(await step(card, ws, "off", 60)).toBe(true);
        expect(anchorOf(card)?.baselineTemp).toBe(30);
      });
    }

    for (const withWs of [true, false]) {
      it(`a tab that slept through the next pass shows it again (recorder ${withWs ? "answers" : "absent"})`, async () => {
        const card = newCard();
        const ws = withWs ? stub() : undefined;
        await step(card, ws, "off", 28);
        await step(card, ws, "on", 30);
        await step(card, ws, "off", 60);
        expect(await step(card, ws, "off", 27)).toBe(false);
        // The power-on of the next pass is never seen; the sauna is off and
        // hot again, with a later end.
        expect(await step(card, ws, "off", 60, true)).toBe(true);
        if (withWs) expect(anchorOf(card)?.baselineTemp).toBe(25);
        // That pass closes in its turn, and stays closed.
        expect(await step(card, ws, "off", 24)).toBe(false);
        expect(await step(card, ws, "off", 24)).toBe(false);
      });
    }

    for (const gap of [2 * 60 * MIN, 25 * 60 * MIN]) {
      it(`a tab that slept with a window open through the next pass shows it (${gap / 60 / MIN} h)`, async () => {
        const card = newCard();
        await step(card, undefined, "off", 28);
        await step(card, undefined, "on", 30);
        // The window opens, and the tab goes to sleep with it open.
        expect(await step(card, undefined, "off", 60)).toBe(true);
        // A whole new pass is missed; the sauna is off and hot, with a later end.
        vi.setSystemTime(Date.now() + gap);
        expect(await step(card, undefined, "off", 60, true)).toBe(true);
        expect(await step(card, undefined, "off", 24)).toBe(false);
      });
    }

    it("asks the recorder nothing once the window has closed", async () => {
      const card = newCard();
      let asked = 0;
      const ws = (async (msg: { entity_ids?: string[] }) => {
        if (msg.entity_ids?.[0] === "switch.power") asked++;
        return {};
      }) as unknown as Hass["callWS"];
      await step(card, ws, "off", 28);
      await step(card, ws, "on", 30);
      await step(card, ws, "off", 60);
      await step(card, ws, "off", 27);
      const before = asked;
      await step(card, ws, "off", 27);
      expect(asked).toBe(before);
    });

    it("drops a lookup that lands after the window has closed", async () => {
      const card = newCard();
      let land: (v: Record<string, unknown[]>) => void = () => {};
      let first = true;
      const ws = ((msg: { entity_ids?: string[] }) => {
        if (msg.entity_ids?.[0] !== "switch.power") return Promise.resolve({});
        if (!first) return Promise.resolve({});
        first = false;
        return new Promise((r) => (land = r));
      }) as unknown as Hass["callWS"];
      // The first lookup is still out when the card sees a whole pass.
      await step(card, ws, "off", 60);
      await step(card, ws, "on", 30);
      await step(card, ws, "off", 60);
      expect(await step(card, ws, "off", 27)).toBe(false);
      land({
        "switch.power": [
          { s: "on", lc: ago(30 * MIN) },
          { s: "off", lc: ago(2 * MIN) },
        ],
      });
      await flush(card);
      expect(anchorOf(card)).toBeUndefined();
      expect(
        (card as unknown as { _state(): { cooling?: boolean } })._state()
          .cooling,
      ).toBe(false);
    });

    it("still rebuilds a cooldown after a reload, from the recorder", async () => {
      const card = newCard();
      expect(await step(card, stub(), "off", 60)).toBe(true);
      expect(anchorOf(card)?.baselineTemp).toBe(25);
    });
  });
});
