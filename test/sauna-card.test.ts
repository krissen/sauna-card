import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { nothing } from "lit";
// Importing the named export evaluates the module, which runs the guarded
// customElements.define that registers the element.
import { SaunaCard, DEFAULT_DASHBOARD_TILES } from "../src/sauna-card";
import { SESSION_STOPPED_EVENT, sessionKey } from "../src/running-latch";
import type { Hass, SaunaState } from "../src/types";

// A Harvia device (power switch, heat_on binary sensor, current/target temp
// sensors) resolved by (domain, translation_key), for driving the graph.
const HARVIA_ENTITIES = {
  "switch.power": {
    entity_id: "switch.power",
    platform: "harvia_sauna",
    translation_key: "power",
    device_id: "d1",
  },
  "binary_sensor.heat": {
    entity_id: "binary_sensor.heat",
    platform: "harvia_sauna",
    translation_key: "heat_on",
    device_id: "d1",
  },
  "sensor.cur": {
    entity_id: "sensor.cur",
    platform: "harvia_sauna",
    translation_key: "current_temperature",
    device_id: "d1",
  },
  "sensor.tgt": {
    entity_id: "sensor.tgt",
    platform: "harvia_sauna",
    translation_key: "target_temperature",
    device_id: "d1",
  },
};

function graphHass(
  power: string,
  heat: string,
  cur: number,
  extra: Record<string, unknown> = {},
): Hass {
  return {
    states: {
      "switch.power": {
        entity_id: "switch.power",
        state: power,
        attributes: {},
      },
      "binary_sensor.heat": {
        entity_id: "binary_sensor.heat",
        state: heat,
        attributes: {},
      },
      "sensor.cur": {
        entity_id: "sensor.cur",
        state: String(cur),
        attributes: {},
      },
      "sensor.tgt": { entity_id: "sensor.tgt", state: "90", attributes: {} },
    },
    entities: HARVIA_ENTITIES,
    devices: { d1: { id: "d1", name: "Bastu" } },
    ...extra,
  } as unknown as Hass;
}

describe("sauna-card", () => {
  it("registers the custom element", () => {
    expect(customElements.get("sauna-card")).toBe(SaunaCard);
  });

  it("provides a stub config without a type (HA supplies it)", () => {
    expect(SaunaCard.getStubConfig()).toEqual({});
  });

  it("rejects null, primitives, arrays and class instances", () => {
    const card = new SaunaCard();
    expect(() => card.setConfig(undefined)).toThrow();
    expect(() => card.setConfig(null)).toThrow();
    expect(() => card.setConfig([])).toThrow();
    expect(() => card.setConfig("x")).toThrow();
    expect(() => card.setConfig(new Date())).toThrow();
  });

  it("accepts a plain-object configuration (an empty object is valid)", () => {
    const card = new SaunaCard();
    expect(() => card.setConfig({})).not.toThrow();
    card.setConfig({ type: "custom:sauna-card" });
    expect(card.getCardSize()).toBe(5);
  });

  it("logs the version banner once per instance, unless opted out", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    // Default (flag absent) logs once, and re-applying config does not re-log.
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    card.setConfig({ type: "custom:sauna-card", name: "x" });
    expect(info).toHaveBeenCalledTimes(1);
    // show_version: false suppresses the banner entirely.
    info.mockClear();
    const silent = new SaunaCard();
    silent.setConfig({ type: "custom:sauna-card", show_version: false });
    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
  });

  it("rejects a non-boolean show_version or debug", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", show_version: "yes" }),
    ).toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", debug: 1 }),
    ).toThrow();
  });

  it("rejects wrong-typed fields and unknown layouts", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", language: 123 }),
    ).toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", layout: "fancy" }),
    ).toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", layout: "compact" }),
    ).not.toThrow();
  });

  it("sizes the compact layout by its controls", () => {
    const card = new SaunaCard();
    // Default (power+temp) adds a controls row, so compact needs one more row.
    card.setConfig({ type: "custom:sauna-card", layout: "compact" });
    expect(card.getCardSize()).toBe(3);
    // Display-only compact is the smallest.
    card.setConfig({
      type: "custom:sauna-card",
      layout: "compact",
      controls: "none",
    });
    expect(card.getCardSize()).toBe(2);
  });

  it("rejects an invalid controls mode", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", controls: "bogus" }),
    ).toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", controls: "power" }),
    ).not.toThrow();
  });

  it("accepts boolean graph flags and rejects non-booleans", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        show_heatup_graph: false,
        show_cooldown_graph: true,
      }),
    ).not.toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", show_heatup_graph: "yes" }),
    ).toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", show_cooldown_graph: 1 }),
    ).toThrow();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        cooldown_include_heatup: true,
      }),
    ).not.toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", cooldown_include_heatup: 1 }),
    ).toThrow();
  });

  it("accepts a numeric cooldown_target_temp and rejects non-numbers", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", cooldown_target_temp: 18 }),
    ).not.toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", cooldown_target_temp: "18" }),
    ).toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", cooldown_target_temp: NaN }),
    ).toThrow();
  });

  it("accepts tile lists and rejects non-array tile config", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        dashboard_tiles: ["humidity", "power"],
        hero_items: ["status"],
      }),
    ).not.toThrow();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        dashboard_tiles: "humidity",
      }),
    ).toThrow();
  });

  it("accepts compact_slots as an object and rejects non-objects", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        layout: "compact",
        compact_slots: { left: "status", mid: "name", right: "current_temp" },
      }),
    ).not.toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", compact_slots: "status" }),
    ).toThrow();
  });

  it("renders tiles whose value is localized without losing `this`", () => {
    // Regression: _itemTile passes the card's _t as a callback; door/status
    // tiles call it, so _t must stay bound (arrow field), not a plain method.
    const entities = {
      "switch.p": {
        entity_id: "switch.p",
        platform: "harvia_sauna",
        translation_key: "power",
        device_id: "d1",
      },
      "binary_sensor.d": {
        entity_id: "binary_sensor.d",
        platform: "harvia_sauna",
        translation_key: "door",
        device_id: "d1",
      },
    };
    const states = {
      "switch.p": { entity_id: "switch.p", state: "on", attributes: {} },
      "binary_sensor.d": {
        entity_id: "binary_sensor.d",
        state: "off",
        attributes: {},
      },
    };
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: ["status", "door"],
    });
    card.hass = {
      states,
      entities,
      devices: { d1: { id: "d1", name: "Bastu" } },
    } as unknown as Hass;
    expect(() => card.render()).not.toThrow();
    expect(card.render()).toBeTruthy();
  });

  it("region-swaps to a heatup sparkline once two samples are in", async () => {
    const entities = {
      "switch.power": {
        entity_id: "switch.power",
        platform: "harvia_sauna",
        translation_key: "power",
        device_id: "d1",
      },
      "binary_sensor.heat": {
        entity_id: "binary_sensor.heat",
        platform: "harvia_sauna",
        translation_key: "heat_on",
        device_id: "d1",
      },
      "sensor.cur": {
        entity_id: "sensor.cur",
        platform: "harvia_sauna",
        translation_key: "current_temperature",
        device_id: "d1",
      },
      "sensor.tgt": {
        entity_id: "sensor.tgt",
        platform: "harvia_sauna",
        translation_key: "target_temperature",
        device_id: "d1",
      },
    };
    const hassAt = (cur: number): Hass =>
      ({
        states: {
          "switch.power": {
            entity_id: "switch.power",
            state: "on",
            attributes: {},
          },
          "binary_sensor.heat": {
            entity_id: "binary_sensor.heat",
            state: "on",
            attributes: {},
          },
          "sensor.cur": {
            entity_id: "sensor.cur",
            state: String(cur),
            attributes: {},
          },
          "sensor.tgt": {
            entity_id: "sensor.tgt",
            state: "90",
            attributes: {},
          },
        },
        entities,
        devices: { d1: { id: "d1", name: "Bastu" } },
      }) as unknown as Hass;

    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(card);

      card.hass = hassAt(60);
      await card.updateComplete;
      // One sample so far → still the normal hero block, no graph yet.
      expect(card.shadowRoot?.querySelector(".graph")).toBeFalsy();
      expect(card.shadowRoot?.querySelector(".hero")).toBeTruthy();

      vi.advanceTimersByTime(60_000);
      card.hass = hassAt(66);
      await card.updateComplete;
      // Two samples → the sparkline takes over the hero region.
      expect(card.shadowRoot?.querySelector(".graph")).toBeTruthy();
      expect(card.shadowRoot?.querySelector(".graph polyline")).toBeTruthy();
      expect(card.shadowRoot?.querySelector(".hero")).toBeFalsy();

      // Opting out hides it again.
      card.setConfig({ type: "custom:sauna-card", show_heatup_graph: false });
      card.hass = hassAt(67);
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph")).toBeFalsy();

      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a cooldown sparkline after a session is switched off", async () => {
    const entities = {
      "switch.power": {
        entity_id: "switch.power",
        platform: "harvia_sauna",
        translation_key: "power",
        device_id: "d1",
      },
      "binary_sensor.heat": {
        entity_id: "binary_sensor.heat",
        platform: "harvia_sauna",
        translation_key: "heat_on",
        device_id: "d1",
      },
      "sensor.cur": {
        entity_id: "sensor.cur",
        platform: "harvia_sauna",
        translation_key: "current_temperature",
        device_id: "d1",
      },
      "sensor.tgt": {
        entity_id: "sensor.tgt",
        platform: "harvia_sauna",
        translation_key: "target_temperature",
        device_id: "d1",
      },
    };
    const mk = (power: string, heat: string, cur: number): Hass =>
      ({
        states: {
          "switch.power": {
            entity_id: "switch.power",
            state: power,
            attributes: {},
          },
          "binary_sensor.heat": {
            entity_id: "binary_sensor.heat",
            state: heat,
            attributes: {},
          },
          "sensor.cur": {
            entity_id: "sensor.cur",
            state: String(cur),
            attributes: {},
          },
          "sensor.tgt": {
            entity_id: "sensor.tgt",
            state: "90",
            attributes: {},
          },
        },
        entities,
        devices: { d1: { id: "d1", name: "Bastu" } },
      }) as unknown as Hass;

    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(card);

      // Off (cold) → heating from 25° captures the cooldown baseline.
      card.hass = mk("off", "off", 25);
      await card.updateComplete;
      card.hass = mk("on", "on", 25);
      await card.updateComplete;
      card.hass = mk("on", "on", 40);
      await card.updateComplete;

      // Switch off while still hot → a cooldown window opens (one sample so far).
      card.hass = mk("off", "off", 70);
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph")).toBeFalsy();

      // A second sparse sample (5 min later) → the cooldown curve takes over.
      vi.advanceTimersByTime(5 * 60_000 + 1);
      card.hass = mk("off", "off", 65);
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeTruthy();
      expect(
        card.shadowRoot?.querySelector(".graph-line.cooldown"),
      ).toBeTruthy();

      // Opting out of the cooldown graph hides it.
      card.setConfig({ type: "custom:sauna-card", show_cooldown_graph: false });
      card.hass = mk("off", "off", 64);
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph")).toBeFalsy();

      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("backfills the heatup curve from recorder history (Stage B)", async () => {
    const entities = {
      "switch.power": {
        entity_id: "switch.power",
        platform: "harvia_sauna",
        translation_key: "power",
        device_id: "d1",
      },
      "binary_sensor.heat": {
        entity_id: "binary_sensor.heat",
        platform: "harvia_sauna",
        translation_key: "heat_on",
        device_id: "d1",
      },
      "sensor.cur": {
        entity_id: "sensor.cur",
        platform: "harvia_sauna",
        translation_key: "current_temperature",
        device_id: "d1",
      },
      "sensor.tgt": {
        entity_id: "sensor.tgt",
        platform: "harvia_sauna",
        translation_key: "target_temperature",
        device_id: "d1",
      },
    };
    // Recorder returns a multi-point heatup history, so the curve is drawable
    // from the very first update — before any second live sample exists.
    // Timestamps inside the 2 h heat-up window: the axis now starts at the
    // last continuous warm-up, so rows older than the window would be dropped.
    const base = Math.round(Date.now() / 1000) - 600;
    const callWS = vi.fn().mockResolvedValue({
      "sensor.cur": [
        { s: "30", lu: base },
        { s: "45", lu: base + 300 },
        { s: "58", lu: base + 540 },
      ],
    });
    const hass = {
      states: {
        "switch.power": {
          entity_id: "switch.power",
          state: "on",
          attributes: {},
        },
        "binary_sensor.heat": {
          entity_id: "binary_sensor.heat",
          state: "on",
          attributes: {},
        },
        "sensor.cur": { entity_id: "sensor.cur", state: "60", attributes: {} },
        "sensor.tgt": { entity_id: "sensor.tgt", state: "90", attributes: {} },
      },
      entities,
      devices: { d1: { id: "d1", name: "Bastu" } },
      callWS,
    } as unknown as Hass;

    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    document.body.appendChild(card);
    // This test is about the temperature backfill: give the graph a known
    // start so it fetches (the start lookup itself is covered elsewhere).
    (
      card as unknown as { _sessionStart: { _start?: number } }
    )._sessionStart._start = Date.now() - 10 * 60000;

    card.hass = hass;
    await card.updateComplete;
    // Let the fire-and-forget history fetch resolve and merge.
    await new Promise((r) => setTimeout(r, 0));
    await card.updateComplete;

    // Two fetches: the session-start lookup (heat_on) and the temperature
    // backfill. The curve still comes from the latter.
    expect(callWS).toHaveBeenCalledTimes(2);
    expect(callWS).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "history/history_during_period",
        entity_ids: ["sensor.cur"],
      }),
    );
    expect(card.shadowRoot?.querySelector(".graph polyline")).toBeTruthy();

    document.body.removeChild(card);
  });

  it("closes the cooldown when a new session starts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(card);

      // Run a session and switch off, then build a cooldown curve.
      card.hass = graphHass("off", "off", 25);
      await card.updateComplete;
      card.hass = graphHass("on", "on", 25);
      await card.updateComplete;
      card.hass = graphHass("on", "on", 40);
      await card.updateComplete;
      card.hass = graphHass("off", "off", 70);
      await card.updateComplete;
      vi.advanceTimersByTime(5 * 60_000 + 1);
      card.hass = graphHass("off", "off", 65);
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeTruthy();

      // Power back on and reach target (status "ready", still above the old
      // baseline): the cooldown must not keep rendering during the new session.
      card.hass = graphHass("on", "off", 88);
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeFalsy();
      expect(card.shadowRoot?.querySelector(".graph")).toBeFalsy();

      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the room baseline through a mid-session idle dip", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(card);

      // Power on cold and run; baseline must be the ~25° session start.
      card.hass = graphHass("off", "off", 25);
      await card.updateComplete;
      card.hass = graphHass("on", "on", 25);
      await card.updateComplete;
      card.hass = graphHass("on", "off", 88); // ready (at target)
      await card.updateComplete;
      card.hass = graphHass("on", "off", 70); // deep dip → idle
      await card.updateComplete;
      card.hass = graphHass("on", "on", 72); // reheats: idle → heating
      await card.updateComplete;

      // Switch off and cool to 60° — above the 25° start but below the 70° dip.
      card.hass = graphHass("off", "off", 68);
      await card.updateComplete;
      vi.advanceTimersByTime(5 * 60_000 + 1);
      card.hass = graphHass("off", "off", 60);
      await card.updateComplete;

      // If the dip had overwritten the baseline (to ~72°), the cooldown would
      // have closed immediately at 68°. It's still open at 60°, so the original
      // room baseline survived.
      expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeTruthy();

      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses cooldown_target_temp as the cooldown baseline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const card = new SaunaCard();
      // Target 15° — below the 25° session start. The cooldown should track down
      // to 15°, so it stays open at 20° (which is below the start but above it).
      card.setConfig({ type: "custom:sauna-card", cooldown_target_temp: 15 });
      document.body.appendChild(card);

      card.hass = graphHass("off", "off", 25);
      await card.updateComplete;
      card.hass = graphHass("on", "on", 25);
      await card.updateComplete;
      card.hass = graphHass("off", "off", 70);
      await card.updateComplete;
      vi.advanceTimersByTime(5 * 60_000 + 1);
      card.hass = graphHass("off", "off", 20);
      await card.updateComplete;

      // At 20° the cooldown is still open because the target (15°) is the
      // baseline, not the 25° session start (which would have closed it).
      expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeTruthy();

      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a cooldown when switched off from an idle thermostat cycle", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(card);

      // Observed session start seeds the baseline.
      card.hass = graphHass("off", "off", 25);
      await card.updateComplete;
      card.hass = graphHass("on", "on", 25);
      await card.updateComplete;
      // Thermostat off-cycle: powered, not heating, below target → "idle".
      card.hass = graphHass("on", "off", 50);
      await card.updateComplete;
      // Switched off from idle — a real shutdown mid-session.
      card.hass = graphHass("off", "off", 60);
      await card.updateComplete;
      vi.advanceTimersByTime(5 * 60_000 + 1);
      card.hass = graphHass("off", "off", 55);
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeTruthy();

      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fetches recorder history per session, not once per same target", async () => {
    const callWS = vi.fn().mockResolvedValue({
      "sensor.cur": [
        { s: "30", lu: 1 },
        { s: "40", lu: 2 },
      ],
    });
    const ws = { callWS };
    vi.useFakeTimers();
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(card);

      vi.setSystemTime(new Date(1_700_000_000_000));
      card.hass = graphHass("off", "off", 25, ws);
      await card.updateComplete;

      const t1 = new Date(1_700_000_100_000);
      vi.setSystemTime(t1);
      card.hass = graphHass("on", "on", 25, ws); // session 1 begins
      await card.updateComplete;

      // End session 1 and cool fully so the cooldown window closes.
      vi.setSystemTime(new Date(1_700_000_200_000));
      card.hass = graphHass("off", "off", 60, ws);
      await card.updateComplete;
      vi.setSystemTime(new Date(1_700_000_300_000));
      card.hass = graphHass("off", "off", 20, ws);
      await card.updateComplete;

      // Session 2, same target, separated by more than the session gap
      // (a short pause is one session now) — must get its own backfill.
      const t2 = new Date(1_700_003_000_000);
      vi.setSystemTime(t2);
      card.hass = graphHass("on", "on", 22, ws);
      await card.updateComplete;

      const heatupStarts = callWS.mock.calls
        .map((c) => c[0])
        .filter((m) => m.type === "history/history_during_period")
        .map((m) => m.start_time);
      expect(heatupStarts).toContain(t1.toISOString());
      expect(heatupStarts).toContain(t2.toISOString());

      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens no cooldown when the card mounted mid-session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(card);

      // The first state the card ever sees is already heating — no off→heating
      // transition, so no trustworthy baseline. The current temp is hot.
      card.hass = graphHass("on", "on", 70);
      await card.updateComplete;
      card.hass = graphHass("on", "on", 75);
      await card.updateComplete;
      // Switched off while hot: without a real baseline, no cooldown is shown.
      card.hass = graphHass("off", "off", 75);
      await card.updateComplete;
      vi.advanceTimersByTime(5 * 60_000 + 1);
      card.hass = graphHass("off", "off", 73);
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeFalsy();

      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reconstructs a cooldown after reload from recorder history", async () => {
    // Real timers (just a fixed reference now), so the fire-and-forget fetches
    // settle via real setTimeout rather than hanging under fake timers.
    const T = Date.now();
    const offAt = T - 3_600_000; // switched off 1h ago
    const callWS = vi.fn().mockImplementation((msg) => {
      const id = (msg.entity_ids as string[])[0];
      if (id === "switch.power") {
        return Promise.resolve({
          "switch.power": [
            { s: "on", lu: (T - 7_200_000) / 1000 }, // on 2h ago
            { s: "off", lu: offAt / 1000 }, // off 1h ago
          ],
        });
      }
      if (id === "sensor.cur") {
        return Promise.resolve({
          "sensor.cur": [
            { s: "40", lu: (T - 3_000_000) / 1000 },
            { s: "30", lu: (T - 1_500_000) / 1000 },
          ],
        });
      }
      return Promise.resolve({});
    });

    const card = new SaunaCard();
    // Target 18°, current 24° (off but still warm) — a fresh mount with no
    // in-memory anchor, exactly the post-reload case.
    card.setConfig({ type: "custom:sauna-card", cooldown_target_temp: 18 });
    document.body.appendChild(card);
    card.hass = graphHass("off", "off", 24, { callWS });
    await card.updateComplete;
    // Let the chained switch-history + temp-history fetches settle.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await card.updateComplete;

    expect(callWS).toHaveBeenCalled();
    expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeTruthy();

    document.body.removeChild(card);
  });

  it("renders a two-tone session arc with cooldown_include_heatup", async () => {
    const T = Date.now();
    const onAt = T - 7_200_000; // session started 2h ago
    const offAt = T - 3_600_000; // switched off 1h ago
    const callWS = vi.fn().mockImplementation((msg) => {
      const id = (msg.entity_ids as string[])[0];
      if (id === "switch.power") {
        return Promise.resolve({
          "switch.power": [
            { s: "on", lu: onAt / 1000 },
            { s: "off", lu: offAt / 1000 },
          ],
        });
      }
      if (id === "sensor.cur") {
        // A full arc: rising to a 90° peak, then falling.
        return Promise.resolve({
          "sensor.cur": [
            { s: "30", lu: (T - 7_000_000) / 1000 },
            { s: "60", lu: (T - 5_500_000) / 1000 },
            { s: "90", lu: (T - 3_700_000) / 1000 }, // peak
            { s: "50", lu: (T - 1_800_000) / 1000 },
            { s: "30", lu: (T - 600_000) / 1000 },
          ],
        });
      }
      return Promise.resolve({});
    });

    const card = new SaunaCard();
    // cooldown_include_heatup is on by default, so the whole-session arc shows
    // without setting it.
    card.setConfig({
      type: "custom:sauna-card",
      cooldown_target_temp: 18,
    });
    document.body.appendChild(card);
    card.hass = graphHass("off", "off", 24, { callWS });
    await card.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await card.updateComplete;

    const sr = card.shadowRoot;
    // Two polylines: a rising (heat-coloured, no .cooldown) and a falling
    // (.cooldown) segment split at the peak.
    expect(sr?.querySelectorAll(".graph-line").length).toBe(2);
    expect(sr?.querySelector(".graph-line.cooldown")).toBeTruthy();
    expect(
      Array.from(sr?.querySelectorAll(".graph-line") ?? []).some(
        (el) => !el.classList.contains("cooldown"),
      ),
    ).toBe(true);
    // A clock-time axis (start / middle / end) under the curve.
    expect(sr?.querySelectorAll(".graph-axis span").length).toBe(3);

    document.body.removeChild(card);
  });

  it("stays single-tone when the session has no rising part", async () => {
    // include_heatup is on, but the recorder history only has the falling part
    // (peak at the very start) → no split, just the cooldown curve.
    const T = Date.now();
    const callWS = vi.fn().mockImplementation((msg) => {
      const id = (msg.entity_ids as string[])[0];
      if (id === "switch.power") {
        return Promise.resolve({
          "switch.power": [
            { s: "on", lu: (T - 7_200_000) / 1000 },
            { s: "off", lu: (T - 3_600_000) / 1000 },
          ],
        });
      }
      if (id === "sensor.cur") {
        return Promise.resolve({
          "sensor.cur": [
            { s: "90", lu: (T - 3_500_000) / 1000 }, // peak first, then falls
            { s: "60", lu: (T - 1_800_000) / 1000 },
            { s: "30", lu: (T - 600_000) / 1000 },
          ],
        });
      }
      return Promise.resolve({});
    });

    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      cooldown_target_temp: 18,
      cooldown_include_heatup: true,
    });
    document.body.appendChild(card);
    card.hass = graphHass("off", "off", 24, { callWS });
    await card.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await card.updateComplete;

    const sr = card.shadowRoot;
    const lines = sr?.querySelectorAll(".graph-line") ?? [];
    expect(lines.length).toBe(1);
    expect(lines[0].classList.contains("cooldown")).toBe(true);

    document.body.removeChild(card);
  });

  it("reconstructs a cooldown without an explicit target (25 fallback)", async () => {
    const T = Date.now();
    const offAt = T - 3_600_000;
    const callWS = vi.fn().mockImplementation((msg) => {
      const id = (msg.entity_ids as string[])[0];
      if (id === "switch.power") {
        return Promise.resolve({
          "switch.power": [
            { s: "on", lu: (T - 7_200_000) / 1000 },
            { s: "off", lu: offAt / 1000 },
          ],
        });
      }
      if (id === "sensor.cur") {
        return Promise.resolve({
          "sensor.cur": [
            { s: "50", lu: (T - 3_000_000) / 1000 },
            { s: "35", lu: (T - 1_500_000) / 1000 },
          ],
        });
      }
      return Promise.resolve({});
    });
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" }); // no cooldown_target_temp → 25
    document.body.appendChild(card);
    // Off but 30° (above the 25 fallback) — the post-reload case.
    card.hass = graphHass("off", "off", 30, { callWS });
    await card.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await card.updateComplete;
    expect(callWS).toHaveBeenCalled();
    expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeTruthy();
    document.body.removeChild(card);
  });

  it("skips reconstruction when already at or below the fallback target", async () => {
    const callWS = vi.fn().mockResolvedValue({});
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    document.body.appendChild(card);
    // 24° is below the 25 fallback → nothing to cool toward, no query fires.
    card.hass = graphHass("off", "off", 24, { callWS });
    await card.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await card.updateComplete;
    expect(callWS).not.toHaveBeenCalled();
    expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeFalsy();
    document.body.removeChild(card);
  });

  it("does not fetch the temperature history for a disabled graph", async () => {
    const callWS = vi.fn().mockResolvedValue({ "sensor.cur": [] });
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card", show_heatup_graph: false });
    document.body.appendChild(card);
    card.hass = graphHass("on", "on", 60, { callWS });
    await card.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    // The header badge still shows the ready time, so its start lookup runs;
    // no temperature rows are fetched for the hidden graph.
    expect(
      callWS.mock.calls.filter(
        (c) =>
          (c[0] as { entity_ids?: string[] }).entity_ids?.[0] === "sensor.cur",
      ),
    ).toHaveLength(0);
    document.body.removeChild(card);
  });

  it("renders nothing without hass and a card when no device is found", () => {
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    expect(card.render()).toBe(nothing);
    card.hass = { states: {}, entities: {}, devices: {} } as Hass;
    const out = card.render();
    expect(out).not.toBe(nothing);
    expect(out).toBeTruthy();
  });
});

// A minimal Harvia device with a power switch, door sensor and thermostat, so
// the card can derive doorOpen / power-on state.
function harviaHass(opts: { power: "on" | "off"; door: "on" | "off" }): Hass {
  return {
    states: {
      "switch.p": { entity_id: "switch.p", state: opts.power, attributes: {} },
      "binary_sensor.d": {
        entity_id: "binary_sensor.d",
        state: opts.door,
        attributes: {},
      },
      "climate.t": {
        entity_id: "climate.t",
        state: opts.power === "on" ? "heat" : "off",
        attributes: {},
      },
    },
    entities: {
      "switch.p": {
        entity_id: "switch.p",
        platform: "harvia_sauna",
        translation_key: "power",
        device_id: "d1",
      },
      "binary_sensor.d": {
        entity_id: "binary_sensor.d",
        platform: "harvia_sauna",
        translation_key: "door",
        device_id: "d1",
      },
      "climate.t": {
        entity_id: "climate.t",
        platform: "harvia_sauna",
        translation_key: "thermostat",
        device_id: "d1",
      },
    },
    devices: { d1: { id: "d1", name: "Bastu" } },
  } as unknown as Hass;
}

describe("sauna-card start-failure feedback", () => {
  type StartPriv = {
    _state(): unknown;
    _setActive(s: unknown, active: boolean): void;
    _startNotice(): { key: string; kind: string } | null;
    _startFailed?: string;
  };

  it("shows nothing for an idle sauna with the door open (no start attempt)", () => {
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    card.hass = harviaHass({ power: "off", door: "on" });
    expect((card as unknown as StartPriv)._startNotice()).toBeNull();
  });

  it("flags 'can't start — door open' immediately on a start attempt with the door open", () => {
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    card.hass = harviaHass({ power: "off", door: "on" });
    const priv = card as unknown as StartPriv;
    priv._setActive(priv._state(), true);
    expect(priv._startFailed).toBe("warn.cannot_start_door");
    expect(priv._startNotice()).toEqual({
      key: "warn.cannot_start_door",
      kind: "warn",
    });
  });

  it("falls back to a generic failure after the grace period when the cause is unknown", () => {
    vi.useFakeTimers();
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      // Door closed → no immediate reason; the timer decides.
      card.hass = harviaHass({ power: "off", door: "off" });
      const priv = card as unknown as StartPriv;
      priv._setActive(priv._state(), true);
      expect(priv._startFailed).toBeUndefined();
      vi.advanceTimersByTime(5000);
      expect(priv._startFailed).toBe("warn.start_failed");
      expect(priv._startNotice()).toEqual({
        key: "warn.start_failed",
        kind: "error",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the notice when the sauna actually starts before the grace period", () => {
    vi.useFakeTimers();
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      card.hass = harviaHass({ power: "off", door: "on" });
      const priv = card as unknown as StartPriv;
      priv._setActive(priv._state(), true);
      expect(priv._startFailed).toBe("warn.cannot_start_door");
      // The device confirms the start: power is now on at fire time.
      card.hass = harviaHass({ power: "on", door: "off" });
      vi.advanceTimersByTime(5000);
      expect(priv._startFailed).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a stop action cancels a pending start-failure detection", () => {
    vi.useFakeTimers();
    try {
      const card = new SaunaCard();
      card.setConfig({ type: "custom:sauna-card" });
      card.hass = harviaHass({ power: "off", door: "on" });
      const priv = card as unknown as StartPriv;
      priv._setActive(priv._state(), true);
      priv._setActive(priv._state(), false);
      expect(priv._startFailed).toBeUndefined();
      vi.advanceTimersByTime(5000);
      expect(priv._startFailed).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders the 'can't start' notice in the dashboard progress slot on a start attempt", async () => {
    vi.useFakeTimers();
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    card.hass = harviaHass({ power: "off", door: "on" });
    document.body.appendChild(card);
    try {
      const priv = card as unknown as StartPriv;
      priv._setActive(priv._state(), true);
      await card.updateComplete;
      const eta = card.shadowRoot?.querySelector(".eta");
      expect(eta?.classList.contains("warn")).toBe(true);
      expect(eta?.getAttribute("role")).toBe("alert");
      expect(eta?.textContent ?? "").toContain("Can't start");
    } finally {
      card.remove();
      vi.useRealTimers();
    }
  });
});

describe("sauna-card ready ETA", () => {
  type EtaPriv = {
    _tempSamples: Array<{ t: number; temp: number }>;
    _trendCtx?: string;
    _localEta(s: unknown): number | undefined;
    _eta(s: unknown): number | undefined;
    _trackTemp(s: unknown): void;
  };
  const heating = (currentTemp: number, targetTemp: number) => ({
    deviceId: "d1",
    status: "heating",
    currentTemp,
    targetTemp,
  });

  it("derives a countdown from observed temperature samples", () => {
    const card = new SaunaCard() as unknown as EtaPriv;
    // 20° → 30° over 5 min = 2 °C/min; 50° left to 80° → 25 min.
    card._tempSamples = [
      { t: 0, temp: 20 },
      { t: 300000, temp: 30 },
    ];
    expect(card._localEta(heating(30, 80))).toBe(25);
  });

  it("uses the recent slope, not the whole buffer (avoids optimistic bias)", () => {
    const card = new SaunaCard() as unknown as EtaPriv;
    // A fast early sample (10 min ago) is outside the 8-min rate window; the
    // recent slope is 50→60 over 7 min ≈ 1.43°/min → 20° left → ~15 min.
    // (Whole-buffer averaging would read 4°/min → a too-optimistic 5 min.)
    card._tempSamples = [
      { t: 0, temp: 20 },
      { t: 180000, temp: 50 },
      { t: 600000, temp: 60 },
    ];
    expect(card._localEta(heating(60, 80))).toBe(15);
  });

  it("withholds an estimate without a meaningful rising span", () => {
    const card = new SaunaCard() as unknown as EtaPriv;
    // Single sample → unknown.
    card._tempSamples = [{ t: 0, temp: 20 }];
    expect(card._localEta(heating(20, 80))).toBeUndefined();
    // Flat (no rise) → unknown.
    card._tempSamples = [
      { t: 0, temp: 30 },
      { t: 300000, temp: 30 },
    ];
    expect(card._localEta(heating(30, 80))).toBeUndefined();
    // Already at target → unknown.
    card._tempSamples = [
      { t: 0, temp: 70 },
      { t: 300000, temp: 80 },
    ];
    expect(card._localEta(heating(80, 80))).toBeUndefined();
  });

  it("prefers the integration's trend-based ETA when present", () => {
    const card = new SaunaCard() as unknown as EtaPriv;
    card._tempSamples = [
      { t: 0, temp: 20 },
      { t: 300000, temp: 30 },
    ];
    // s.readyEtaMinutes (from the temp_trend sensor) wins over the local 25.
    expect(card._eta({ ...heating(30, 80), readyEtaMinutes: 8 })).toBe(8);
  });

  it("accumulates samples while heating and resets when heating stops", () => {
    const card = new SaunaCard() as unknown as EtaPriv;
    card._trackTemp(heating(20, 80));
    card._trackTemp(heating(21, 80));
    expect(card._tempSamples.length).toBe(2);
    card._trackTemp({ deviceId: "d1", status: "off", currentTemp: 21 });
    expect(card._tempSamples.length).toBe(0);
  });

  it("resets samples when the target temperature changes", () => {
    const card = new SaunaCard() as unknown as EtaPriv;
    card._trackTemp(heating(20, 80));
    expect(card._tempSamples.length).toBe(1);
    card._trackTemp(heating(21, 90));
    expect(card._tempSamples.length).toBe(1);
  });
});

// ---- tap → more-info ----

// A device whose readouts cover the breadth of clickable surfaces: a climate
// thermostat (status badge, static target), current-temp sensor (hero number),
// plus humidity/power sensors and a light switch (tiles + a control chip).
const MI_ENTITIES = {
  "climate.thermostat": {
    entity_id: "climate.thermostat",
    platform: "harvia_sauna",
    translation_key: "thermostat",
    device_id: "d1",
  },
  "switch.power": {
    entity_id: "switch.power",
    platform: "harvia_sauna",
    translation_key: "power",
    device_id: "d1",
  },
  "switch.light": {
    entity_id: "switch.light",
    platform: "harvia_sauna",
    translation_key: "light",
    device_id: "d1",
  },
  "sensor.cur": {
    entity_id: "sensor.cur",
    platform: "harvia_sauna",
    translation_key: "current_temperature",
    device_id: "d1",
  },
  "sensor.hum": {
    entity_id: "sensor.hum",
    platform: "harvia_sauna",
    translation_key: "humidity",
    device_id: "d1",
  },
  "sensor.pwr": {
    entity_id: "sensor.pwr",
    platform: "harvia_sauna",
    translation_key: "power",
    device_id: "d1",
  },
};

function miHass(): Hass {
  return {
    states: {
      "climate.thermostat": {
        entity_id: "climate.thermostat",
        state: "heat",
        attributes: { temperature: 90, current_temperature: 60 },
      },
      "switch.power": {
        entity_id: "switch.power",
        state: "on",
        attributes: {},
      },
      "switch.light": {
        entity_id: "switch.light",
        state: "off",
        attributes: {},
      },
      "sensor.cur": { entity_id: "sensor.cur", state: "60", attributes: {} },
      "sensor.hum": { entity_id: "sensor.hum", state: "30", attributes: {} },
      "sensor.pwr": { entity_id: "sensor.pwr", state: "2000", attributes: {} },
    },
    entities: MI_ENTITIES,
    devices: { d1: { id: "d1", name: "Bastu" } },
  } as unknown as Hass;
}

async function miCard(
  config: Record<string, unknown> = {},
): Promise<{ card: SaunaCard; events: string[] }> {
  const card = new SaunaCard();
  card.setConfig({ type: "custom:sauna-card", ...config });
  document.body.appendChild(card);
  card.hass = miHass();
  await card.updateComplete;
  const events: string[] = [];
  card.addEventListener("hass-more-info", (e) =>
    events.push((e as CustomEvent).detail.entityId),
  );
  return { card, events };
}

describe("sauna-card tap → more-info", () => {
  it("opens more-info for the underlying entity when a tile is tapped", async () => {
    const { card, events } = await miCard({
      dashboard_tiles: ["humidity", "power"],
    });
    const tiles = card.shadowRoot!.querySelectorAll<HTMLElement>(".tile.mi");
    expect(tiles.length).toBe(2);
    tiles[0].click(); // humidity → sensor.hum
    tiles[1].click(); // power → sensor.pwr
    expect(events).toEqual(["sensor.hum", "sensor.pwr"]);
    document.body.removeChild(card);
  });

  it("opens more-info via keyboard (Enter)", async () => {
    const { card, events } = await miCard({ dashboard_tiles: ["humidity"] });
    const tile = card.shadowRoot!.querySelector<HTMLElement>(".tile.mi")!;
    tile.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(events).toEqual(["sensor.hum"]);
    document.body.removeChild(card);
  });

  it("makes the status badge and hero number clickable", async () => {
    const { card, events } = await miCard({ controls: "none" });
    const badge = card.shadowRoot!.querySelector<HTMLElement>(".badge.mi")!;
    const cur = card.shadowRoot!.querySelector<HTMLElement>(".cur.mi")!;
    expect(badge).toBeTruthy();
    expect(cur).toBeTruthy();
    badge.click();
    cur.click();
    expect(events).toEqual(["climate.thermostat", "sensor.cur"]);
    document.body.removeChild(card);
  });

  it("disables the affordance entirely when tap_more_info is false", async () => {
    const { card, events } = await miCard({
      dashboard_tiles: ["humidity"],
      tap_more_info: false,
    });
    expect(card.shadowRoot!.querySelectorAll(".mi").length).toBe(0);
    const tile = card.shadowRoot!.querySelector<HTMLElement>(".tile")!;
    tile.click();
    expect(events).toEqual([]);
    document.body.removeChild(card);
  });

  it("leaves interactive controls unchanged (a chip never opens more-info)", async () => {
    const { card, events } = await miCard();
    const calls: unknown[][] = [];
    (
      card.hass as unknown as { callService: (...a: unknown[]) => unknown }
    ).callService = (...a: unknown[]) => {
      calls.push(a);
      return Promise.resolve();
    };
    const chip = card.shadowRoot!.querySelector<HTMLElement>(".chip")!;
    expect(chip.classList.contains("mi")).toBe(false);
    chip.click();
    expect(events).toEqual([]); // no more-info from a control
    expect(calls.length).toBe(1); // it toggled the switch instead
    document.body.removeChild(card);
  });
});

describe("remote_off_action", () => {
  function manualHass(climate: string, remote: string): Hass {
    return {
      states: {
        "climate.diy": {
          entity_id: "climate.diy",
          state: climate,
          attributes: { current_temperature: 40, temperature: 90 },
        },
        "switch.light": {
          entity_id: "switch.light",
          state: "off",
          attributes: {},
        },
        "binary_sensor.remote": {
          entity_id: "binary_sensor.remote",
          state: remote,
          attributes: {},
        },
      },
      entities: {},
      devices: {},
    } as unknown as Hass;
  }
  const base = {
    type: "custom:sauna-card",
    integration: "manual",
    entity_map: {
      thermostat: "climate.diy",
      light: "switch.light",
      remoteAllowed: "binary_sensor.remote",
    },
  };

  async function mount(
    config: Record<string, unknown>,
    hass: Hass,
  ): Promise<SaunaCard> {
    const card = new SaunaCard();
    card.setConfig(config as never);
    document.body.appendChild(card);
    card.hass = hass;
    await card.updateComplete;
    return card;
  }
  const cta = (c: SaunaCard) =>
    c.shadowRoot!.querySelector(".cta button") as HTMLButtonElement | null;
  const badgeIcon = (c: SaunaCard) =>
    c.shadowRoot!.querySelector(".badge ha-icon")?.getAttribute("icon");

  it("disable_start: start disabled and the status pill shows a lock", async () => {
    const c = await mount(
      { ...base, remote_off_action: "disable_start" },
      manualHass("off", "off"),
    );
    expect(cta(c)!.disabled).toBe(true);
    expect(badgeIcon(c)).toBe("mdi:lock");
    // The light chip still works under disable_start.
    expect(
      (c.shadowRoot!.querySelector(".chip") as HTMLButtonElement).disabled,
    ).toBe(false);
    document.body.removeChild(c);
  });

  it("does nothing while remote control is on", async () => {
    const c = await mount(
      { ...base, remote_off_action: "disable_start" },
      manualHass("off", "on"),
    );
    expect(cta(c)!.disabled).toBe(false);
    expect(badgeIcon(c)).not.toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("defaults to disable_start when nothing is configured", async () => {
    const c = await mount(base, manualHass("off", "off"));
    expect(cta(c)!.disabled).toBe(true);
    expect(badgeIcon(c)).toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("'none' opts out entirely", async () => {
    const c = await mount(
      { ...base, remote_off_action: "none" },
      manualHass("off", "off"),
    );
    expect(cta(c)!.disabled).toBe(false);
    expect(badgeIcon(c)).not.toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("lock: every control is disabled", async () => {
    const c = await mount(
      { ...base, remote_off_action: "lock" },
      manualHass("off", "off"),
    );
    expect(cta(c)!.disabled).toBe(true);
    expect(
      (c.shadowRoot!.querySelector(".step") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (c.shadowRoot!.querySelector(".chip") as HTMLButtonElement).disabled,
    ).toBe(true);
    document.body.removeChild(c);
  });

  it("hide_controls: the controls are removed (display-only)", async () => {
    const c = await mount(
      { ...base, remote_off_action: "hide_controls" },
      manualHass("off", "off"),
    );
    expect(cta(c)).toBeNull();
    expect(c.shadowRoot!.querySelector(".stepper")).toBeNull();
    expect(c.shadowRoot!.querySelector(".chips")).toBeNull();
    // Still locked-looking via the status pill.
    expect(badgeIcon(c)).toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("compact: switches to the compact layout with start disabled", async () => {
    const c = await mount(
      { ...base, layout: "status-dashboard", remote_off_action: "compact" },
      manualHass("off", "off"),
    );
    expect(c.shadowRoot!.querySelector(".compact")).toBeTruthy();
    expect(c.shadowRoot!.querySelector(".hero")).toBeNull();
    expect(cta(c)!.disabled).toBe(true);
    document.body.removeChild(c);
  });

  it("compact_locked: compact layout with every control disabled", async () => {
    const c = await mount(
      { ...base, remote_off_action: "compact_locked" },
      manualHass("off", "off"),
    );
    expect(c.shadowRoot!.querySelector(".compact")).toBeTruthy();
    expect(cta(c)!.disabled).toBe(true);
    expect(
      (c.shadowRoot!.querySelector(".step") as HTMLButtonElement).disabled,
    ).toBe(true);
    document.body.removeChild(c);
  });

  // ---- the two safety invariants the whole feature rests on ----

  it("does not fire without a mapped remote-allowed entity (default action)", async () => {
    const c = await mount(
      // remote_off_action defaults to disable_start, but no remoteAllowed mapped
      {
        ...base,
        entity_map: { thermostat: "climate.diy", light: "switch.light" },
      },
      manualHass("off", "off"),
    );
    expect(cta(c)!.disabled).toBe(false);
    expect(badgeIcon(c)).not.toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("never blocks a running sauna (stopping stays allowed)", async () => {
    const c = await mount(
      { ...base, remote_off_action: "lock" },
      manualHass("heat", "off"),
    );
    // Sauna on + remote off → not blocked: the stop button is live and nothing locks.
    expect(cta(c)!.disabled).toBe(false);
    expect(badgeIcon(c)).not.toBe("mdi:lock");
    expect(
      (c.shadowRoot!.querySelector(".step") as HTMLButtonElement).disabled,
    ).toBe(false);
    document.body.removeChild(c);
  });
});

describe("door open blocks start (reuses the remote-off treatment)", () => {
  // climate + door, with remote start explicitly allowed, so the door is the
  // only thing that can block — proving door-open drives the same machinery.
  function doorHass(climate: string, door: string): Hass {
    return {
      states: {
        "climate.diy": {
          entity_id: "climate.diy",
          state: climate,
          attributes: { current_temperature: 40, temperature: 90 },
        },
        "binary_sensor.door": {
          entity_id: "binary_sensor.door",
          state: door,
          attributes: {},
        },
        "binary_sensor.remote": {
          entity_id: "binary_sensor.remote",
          state: "on",
          attributes: {},
        },
      },
      entities: {},
      devices: {},
    } as unknown as Hass;
  }
  const base = {
    type: "custom:sauna-card",
    integration: "manual",
    entity_map: {
      thermostat: "climate.diy",
      door: "binary_sensor.door",
      remoteAllowed: "binary_sensor.remote",
    },
  };
  async function mount(
    config: Record<string, unknown>,
    hass: Hass,
  ): Promise<SaunaCard> {
    const card = new SaunaCard();
    card.setConfig(config as never);
    document.body.appendChild(card);
    card.hass = hass;
    await card.updateComplete;
    return card;
  }
  const cta = (c: SaunaCard) =>
    c.shadowRoot!.querySelector(".cta button") as HTMLButtonElement | null;
  const badgeIcon = (c: SaunaCard) =>
    c.shadowRoot!.querySelector(".badge ha-icon")?.getAttribute("icon");

  it("door open + off: start disabled with the lock pill (default action)", async () => {
    const c = await mount(base, doorHass("off", "on"));
    expect(cta(c)!.disabled).toBe(true);
    expect(cta(c)!.title).toBe("Can't start: the door is open");
    expect(badgeIcon(c)).toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("door closed + off: start enabled, no lock", async () => {
    const c = await mount(base, doorHass("off", "off"));
    expect(cta(c)!.disabled).toBe(false);
    expect(badgeIcon(c)).not.toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("door open but running: stopping is never blocked", async () => {
    const c = await mount(base, doorHass("heat", "on"));
    expect(cta(c)!.disabled).toBe(false);
    expect(badgeIcon(c)).not.toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("'none' opts out: door open doesn't block", async () => {
    const c = await mount(
      { ...base, remote_off_action: "none" },
      doorHass("off", "on"),
    );
    expect(cta(c)!.disabled).toBe(false);
    expect(badgeIcon(c)).not.toBe("mdi:lock");
    document.body.removeChild(c);
  });

  it("disables the power chip (a start) but not the aux chips", async () => {
    const hass = {
      states: {
        "climate.diy": {
          entity_id: "climate.diy",
          state: "off",
          attributes: { current_temperature: 40, temperature: 90 },
        },
        "binary_sensor.door": {
          entity_id: "binary_sensor.door",
          state: "on",
          attributes: {},
        },
        "switch.power": {
          entity_id: "switch.power",
          state: "off",
          attributes: {},
        },
        "switch.light": {
          entity_id: "switch.light",
          state: "off",
          attributes: {},
        },
      },
      entities: {},
      devices: {},
    } as unknown as Hass;
    const c = await mount(
      {
        type: "custom:sauna-card",
        integration: "manual",
        entity_map: {
          thermostat: "climate.diy",
          door: "binary_sensor.door",
          power: "switch.power",
          light: "switch.light",
        },
      },
      hass,
    );
    const chips = Array.from(
      c.shadowRoot!.querySelectorAll(".chips:not(.presets) .chip"),
    ) as HTMLButtonElement[];
    const byLabel = (t: string) =>
      chips.find((b) => b.textContent!.trim().includes(t));
    expect(byLabel("Power")!.disabled).toBe(true);
    expect(byLabel("Light")!.disabled).toBe(false);
    document.body.removeChild(c);
  });
});

describe("app-started session (Harvia app: switch.power off, heater running)", () => {
  // The defining trait of an app-started session: the power switch stays off,
  // yet heat_on + real power draw report a running heater. Every on/off-facing
  // control must read the derived truth, not the raw switch.
  function appSessionHass(): {
    hass: Hass;
    calls: Array<[string, string, Record<string, unknown>]>;
  } {
    const calls: Array<[string, string, Record<string, unknown>]> = [];
    const reg: Array<[string, string, string]> = [
      ["switch.p", "power", "off"],
      ["binary_sensor.h", "heat_on", "on"],
      ["sensor.e", "power", "6800"],
      ["climate.t", "thermostat", "off"],
    ];
    const states: Record<string, unknown> = {};
    const entities: Record<string, unknown> = {};
    for (const [id, tk, st] of reg) {
      states[id] = { entity_id: id, state: st, attributes: {} };
      entities[id] = {
        entity_id: id,
        platform: "harvia_sauna",
        translation_key: tk,
        device_id: "d1",
      };
    }
    const hass = {
      states,
      entities,
      devices: { d1: { id: "d1", name: "Bastu" } },
      callService: (
        domain: string,
        service: string,
        data: Record<string, unknown>,
      ) => {
        calls.push([domain, service, data]);
        return Promise.resolve();
      },
    } as unknown as Hass;
    return { hass, calls };
  }

  async function mount(hass: Hass): Promise<SaunaCard> {
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    document.body.appendChild(card);
    card.hass = hass;
    await card.updateComplete;
    return card;
  }

  const powerChip = (c: SaunaCard) =>
    Array.from(
      c.shadowRoot!.querySelectorAll(".chips:not(.presets) .chip"),
    ).find((b) =>
      b.textContent!.trim().includes("Power"),
    ) as HTMLButtonElement | null;

  it("derives the session as on (powerOn) despite switch.power being off", async () => {
    const { hass } = appSessionHass();
    const c = await mount(hass);
    const priv = c as unknown as { _state(): { powerOn?: boolean } };
    expect(priv._state().powerOn).toBe(true);
    document.body.removeChild(c);
  });

  it("the CTA offers to turn off, not to start", async () => {
    const { hass } = appSessionHass();
    const c = await mount(hass);
    const cta = c.shadowRoot!.querySelector(".cta button") as HTMLButtonElement;
    expect(cta.textContent!.trim()).toBe("Turn off");
    document.body.removeChild(c);
  });

  it("marks the power chip as on", async () => {
    const { hass } = appSessionHass();
    const c = await mount(hass);
    const chip = powerChip(c)!;
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(chip.classList.contains("on")).toBe(true);
    document.body.removeChild(c);
  });

  it("stops the session via set_session (not a raw switch toggle) when the power chip is tapped", async () => {
    const { hass, calls } = appSessionHass();
    const c = await mount(hass);
    powerChip(c)!.click();
    const setSession = calls.find(([, service]) => service === "set_session");
    expect(setSession).toBeTruthy();
    expect(setSession![0]).toBe("harvia_sauna");
    expect(setSession![2].active).toBe(false);
    // It must NOT fall back to a raw homeassistant.toggle of switch.power.
    expect(calls.some(([, service]) => service === "toggle")).toBe(false);
    document.body.removeChild(c);
  });
});

describe("app-started hold phase (PID gaps must not blip the card to off)", () => {
  // Steady-state hold of an app-started session: switch.power off, climate off,
  // ready latch off. The heater PID-cycles, so between pulses heat_on and the
  // power-draw sensor also fall to off/0 — every raw on/off signal goes quiet
  // while the sauna sits at target. The hold-phase latch bridges those gaps.
  const TARGET = 90;
  const reg: Array<[string, string]> = [
    ["switch.p", "power"],
    ["binary_sensor.h", "heat_on"],
    ["sensor.e", "power"],
    ["sensor.cur", "current_temperature"],
    ["sensor.tgt", "target_temperature"],
  ];
  const entities: Record<string, unknown> = {};
  for (const [id, tk] of reg) {
    entities[id] = {
      entity_id: id,
      platform: "harvia_sauna",
      translation_key: tk,
      device_id: "d1",
    };
  }
  // heat: a PID pulse (on, drawing) vs a gap (off, 0W). cur: current temp.
  const mk = (heat: boolean, cur: number): Hass =>
    ({
      states: {
        "switch.p": { entity_id: "switch.p", state: "off", attributes: {} },
        "binary_sensor.h": {
          entity_id: "binary_sensor.h",
          state: heat ? "on" : "off",
          attributes: {},
        },
        "sensor.e": {
          entity_id: "sensor.e",
          state: heat ? "6800" : "0",
          attributes: {},
        },
        "sensor.cur": {
          entity_id: "sensor.cur",
          state: String(cur),
          attributes: {},
        },
        "sensor.tgt": {
          entity_id: "sensor.tgt",
          state: String(TARGET),
          attributes: {},
        },
      },
      entities,
      devices: { d1: { id: "d1", name: "Bastu" } },
      callService: () => Promise.resolve(),
    }) as unknown as Hass;

  async function mountHolding(): Promise<SaunaCard> {
    // First beat: a pulse at target arms the latch.
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card" });
    document.body.appendChild(card);
    card.hass = mk(true, TARGET);
    await card.updateComplete;
    return card;
  }

  const powerOn = (c: SaunaCard) =>
    (c as unknown as { _state(): { powerOn?: boolean } })._state().powerOn;
  const status = (c: SaunaCard) =>
    (c as unknown as { _state(): { status?: string } })._state().status;
  const prevStatus = (c: SaunaCard) =>
    (c as unknown as { _prevStatus?: string })._prevStatus;

  it("stays on through a quiet PID gap while holding at target", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = await mountHolding();
      expect(powerOn(c)).toBe(true);

      // A minute later: heat_on off, 0 W, still at target — a PID gap.
      vi.advanceTimersByTime(60_000);
      c.hass = mk(false, TARGET);
      await c.updateComplete;
      expect(powerOn(c)).toBe(true);
      expect(status(c)).toBe("ready");
      const cta = c.shadowRoot!.querySelector(
        ".cta button",
      ) as HTMLButtonElement;
      expect(cta.textContent!.trim()).toBe("Turn off");

      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns to off once the gap outlasts the grace window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = await mountHolding();
      // Quiet for longer than the 10-min grace, still warm.
      vi.advanceTimersByTime(11 * 60_000);
      c.hass = mk(false, TARGET);
      await c.updateComplete;
      expect(powerOn(c)).toBe(false);
      expect(status(c)).toBe("off");
      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns to off immediately on a real cool-down within the grace window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = await mountHolding();
      // A minute later but the temperature has fallen well below target.
      vi.advanceTimersByTime(60_000);
      c.hass = mk(false, TARGET - 8);
      await c.updateComplete;
      expect(powerOn(c)).toBe(false);
      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  it("advances the graph to off when the grace expires on a quiet hold", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = await mountHolding(); // pulse arms the latch
      vi.advanceTimersByTime(60_000);
      c.hass = mk(false, TARGET); // gap: latch holds, status "ready"
      await c.updateComplete;
      expect(prevStatus(c)).toBe("ready");

      // Go quiet: no further hass updates. The wake timer fires at the grace and
      // must advance the graph past the held → off edge, not just the power flag.
      vi.advanceTimersByTime(10 * 60_000);
      await c.updateComplete;
      expect(powerOn(c)).toBe(false);
      expect(prevStatus(c)).toBe("off");

      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  // The start cost is only looked up while the sauna is off, so a latch
  // release without a hass update must re-sync the cost readouts too.
  const withStartCost = (h: Hass): Hass => {
    (h as unknown as { states: Record<string, unknown> }).states[
      "sensor.start"
    ] = {
      entity_id: "sensor.start",
      state: "25",
      attributes: { unit_of_measurement: "SEK" },
    };
    return h;
  };
  const norm = (el: Element | null): string =>
    (el?.textContent ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const ctaOf = (c: SaunaCard): Element | null =>
    c.shadowRoot!.querySelector(".cta button");

  async function mountHoldingWithCost(): Promise<SaunaCard> {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      cost_entities: { start: "sensor.start" },
      dashboard_tiles: [],
    });
    document.body.appendChild(card);
    card.hass = withStartCost(mk(true, TARGET));
    await card.updateComplete;
    return card;
  }

  it("shows the start cost at once when the latch expires on its own", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = await mountHoldingWithCost();
      expect(norm(ctaOf(c))).toContain("Turn off");
      vi.advanceTimersByTime(60_000);
      c.hass = withStartCost(mk(false, TARGET)); // quiet gap
      await c.updateComplete;
      expect(norm(ctaOf(c))).toContain("Turn off");
      // The grace expires with no further hass update.
      vi.advanceTimersByTime(10 * 60_000);
      await c.updateComplete;
      expect(norm(ctaOf(c))).toContain("Start session");
      expect(norm(ctaOf(c))).toContain("(SEK 25)");
      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the start cost at once when the session is stopped explicitly", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = await mountHoldingWithCost();
      vi.advanceTimersByTime(60_000);
      c.hass = withStartCost(mk(false, TARGET)); // quiet gap: latch still holds
      await c.updateComplete;
      expect(norm(ctaOf(c))).toContain("Turn off");
      const key = sessionKey(
        (c as unknown as { _rawState(): SaunaState })._rawState(),
      );
      window.dispatchEvent(
        new CustomEvent(SESSION_STOPPED_EVENT, { detail: { key } }),
      );
      await c.updateComplete;
      expect(norm(ctaOf(c))).toContain("(SEK 25)");
      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the latch and re-renders at once when the user taps Turn off mid-gap", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = await mountHolding(); // pulse arms the latch
      vi.advanceTimersByTime(60_000);
      c.hass = mk(false, TARGET); // gap: latch bridges → on, CTA "Turn off"
      await c.updateComplete;
      const cta = c.shadowRoot!.querySelector(
        ".cta button",
      ) as HTMLButtonElement;
      expect(cta.textContent!.trim()).toBe("Turn off");
      expect(powerOn(c)).toBe(true);

      // Tap Turn off. The raw states are already off/quiet, so the stop produces
      // NO further hass update — the release (deferred until the stop call
      // settles) must still reflect. Flush the microtasks then the render.
      cta.click();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      await c.updateComplete;
      expect(powerOn(c)).toBe(false);
      expect(status(c)).toBe("off");
      const cta2 = c.shadowRoot!.querySelector(
        ".cta button",
      ) as HTMLButtonElement;
      expect(cta2.textContent!.trim()).not.toBe("Turn off");

      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a second card for the same device when one card stops", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const a = await mountHolding(); // card A armed
      const b = new SaunaCard();
      b.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(b);
      b.hass = mk(true, TARGET); // arm card B for the same device
      await b.updateComplete;

      vi.advanceTimersByTime(60_000);
      a.hass = mk(false, TARGET); // both into a holding gap → on
      b.hass = mk(false, TARGET);
      await a.updateComplete;
      await b.updateComplete;
      expect(powerOn(a)).toBe(true);
      expect(powerOn(b)).toBe(true);

      // Stop from card A. Card B sees no relevant hass change but must release
      // via the dispatched stop event.
      (a.shadowRoot!.querySelector(".cta button") as HTMLButtonElement).click();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      await a.updateComplete;
      await b.updateComplete;
      expect(powerOn(a)).toBe(false);
      expect(powerOn(b)).toBe(false);

      document.body.removeChild(a);
      document.body.removeChild(b);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the latch on when the stop service call fails", async () => {
    // callService rejects → the stop did not take; the heater may still be
    // running, so the latch must stay armed rather than show a false off.
    const rejectingHass = (heat: boolean): Hass =>
      ({
        ...(mk(heat, TARGET) as unknown as Record<string, unknown>),
        callService: () => Promise.reject(new Error("backend down")),
      }) as unknown as Hass;

    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = new SaunaCard();
      c.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(c);
      c.hass = rejectingHass(true); // pulse arms the latch
      await c.updateComplete;
      vi.advanceTimersByTime(60_000);
      c.hass = rejectingHass(false); // gap: latch bridges → on
      await c.updateComplete;
      expect(powerOn(c)).toBe(true);

      const cta = c.shadowRoot!.querySelector(
        ".cta button",
      ) as HTMLButtonElement;
      cta.click(); // stop attempt — rejects
      for (let i = 0; i < 5; i++) await Promise.resolve();
      await c.updateComplete;
      // Stop failed → still shown as running.
      expect(powerOn(c)).toBe(true);

      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not latch a switch-controlled session: an explicit off reads off at once", async () => {
    // switch.power on (card/switch-started), at target. Turning it off while
    // still warm must read off immediately — the latch only scopes to the
    // app-started case (switch off throughout).
    const swMk = (power: string, cur: number): Hass =>
      ({
        states: {
          "switch.p": { entity_id: "switch.p", state: power, attributes: {} },
          "binary_sensor.h": {
            entity_id: "binary_sensor.h",
            state: "off",
            attributes: {},
          },
          "sensor.e": { entity_id: "sensor.e", state: "0", attributes: {} },
          "sensor.cur": {
            entity_id: "sensor.cur",
            state: String(cur),
            attributes: {},
          },
          "sensor.tgt": {
            entity_id: "sensor.tgt",
            state: String(TARGET),
            attributes: {},
          },
        },
        entities,
        devices: { d1: { id: "d1", name: "Bastu" } },
      }) as unknown as Hass;

    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = new SaunaCard();
      c.setConfig({ type: "custom:sauna-card" });
      document.body.appendChild(c);
      c.hass = swMk("on", TARGET); // running on the switch, at target
      await c.updateComplete;
      expect(powerOn(c)).toBe(true);

      vi.advanceTimersByTime(60_000);
      c.hass = swMk("off", TARGET); // explicit off, still warm
      await c.updateComplete;
      expect(powerOn(c)).toBe(false);
      expect(status(c)).toBe("off");
      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets the latch when the config points at a different device", async () => {
    // Two devices: d1 app-started and holding (arms the latch), d2 off but still
    // warm. Re-pointing device_id to d2 must not apply d1's armed latch to d2.
    const twoDeviceHass = (): Hass => {
      const reg2: Array<[string, string, string]> = [
        ["switch.p1", "power", "d1"],
        ["binary_sensor.h1", "heat_on", "d1"],
        ["sensor.e1", "power", "d1"],
        ["sensor.cur1", "current_temperature", "d1"],
        ["sensor.tgt1", "target_temperature", "d1"],
        ["switch.p2", "power", "d2"],
        ["binary_sensor.h2", "heat_on", "d2"],
        ["sensor.e2", "power", "d2"],
        ["sensor.cur2", "current_temperature", "d2"],
        ["sensor.tgt2", "target_temperature", "d2"],
      ];
      const ent: Record<string, unknown> = {};
      for (const [id, tk, dev] of reg2) {
        ent[id] = {
          entity_id: id,
          platform: "harvia_sauna",
          translation_key: tk,
          device_id: dev,
        };
      }
      const st: Record<string, [string]> = {
        // d1: app-started pulse at target (running, switch off)
        "switch.p1": ["off"],
        "binary_sensor.h1": ["on"],
        "sensor.e1": ["6800"],
        "sensor.cur1": [String(TARGET)],
        "sensor.tgt1": [String(TARGET)],
        // d2: off, but still warm
        "switch.p2": ["off"],
        "binary_sensor.h2": ["off"],
        "sensor.e2": ["0"],
        "sensor.cur2": [String(TARGET)],
        "sensor.tgt2": [String(TARGET)],
      };
      const states: Record<string, unknown> = {};
      for (const [id, [state]] of Object.entries(st)) {
        states[id] = { entity_id: id, state, attributes: {} };
      }
      return {
        states,
        entities: ent,
        devices: {
          d1: { id: "d1", name: "Bastu 1" },
          d2: { id: "d2", name: "Bastu 2" },
        },
        callService: () => Promise.resolve(),
      } as unknown as Hass;
    };

    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const c = new SaunaCard();
      c.setConfig({ type: "custom:sauna-card", device_id: "d1" });
      document.body.appendChild(c);
      c.hass = twoDeviceHass();
      await c.updateComplete;
      expect(powerOn(c)).toBe(true); // d1 latched

      // Re-point to d2 (off) without any new hass update.
      vi.advanceTimersByTime(60_000);
      c.setConfig({ type: "custom:sauna-card", device_id: "d2" });
      await c.updateComplete;
      expect(powerOn(c)).toBe(false); // d1's latch must not carry to d2
      document.body.removeChild(c);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("smart preheat confirmation", () => {
  async function setup() {
    const callService = vi.fn().mockResolvedValue(undefined);
    const hass = graphHass("off", "off", 25, { callService });
    hass.entities = {
      ...hass.entities,
      "datetime.next_session": {
        entity_id: "datetime.next_session",
        platform: "harvia_sauna",
        translation_key: "next_session",
        device_id: "d1",
      },
    };
    hass.states["datetime.next_session"] = {
      entity_id: "datetime.next_session",
      state: "unknown",
      attributes: {},
    };
    const card = new SaunaCard();
    card.setConfig({
      device_id: "d1",
      show_preheat: true,
      show_version: false,
    });
    card.hass = hass;
    document.body.appendChild(card);
    await card.updateComplete;
    const input = card.shadowRoot!.querySelector<HTMLInputElement>(
      '.preheat input[type="datetime-local"]',
    );
    expect(input).not.toBeNull();
    const form = input!.closest("form")!;
    const button = form.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    )!;
    return { card, input: input!, form, button, callService };
  }

  it("does not schedule on edits and submits the selected local time only after confirmation", async () => {
    const { card, input, button, callService } = await setup();
    try {
      expect(callService).not.toHaveBeenCalled();
      expect(button.disabled).toBe(true);
      input.value = "2099-06-15T18:30";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await card.updateComplete;
      expect(callService).not.toHaveBeenCalled();
      expect(button.disabled).toBe(false);

      input.value = "2099-06-15T19:45";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await card.updateComplete;
      card.requestUpdate();
      await card.updateComplete;
      expect(input.value).toBe("2099-06-15T19:45");
      expect(callService).not.toHaveBeenCalled();

      button.click();
      expect(callService).toHaveBeenCalledTimes(1);
      expect(callService).toHaveBeenCalledWith("harvia_sauna", "ready_at", {
        device_id: "d1",
        ready_at: new Date("2099-06-15T19:45").toISOString(),
      });
      await card.updateComplete;
      // Requested, not confirmed: the form stays, disabled, and says so.
      const submit = (): HTMLButtonElement =>
        card.shadowRoot!.querySelector('.preheat form button[type="submit"]')!;
      expect(submit().disabled).toBe(true);
      expect(submit().textContent).toContain("Scheduling…");
      expect(
        card.shadowRoot!.querySelector(".preheat button.cancel"),
      ).toBeNull();
      // The integration now reports the schedule.
      card.hass!.states["datetime.next_session"].state = "2099-06-15 19:45:00";
      card.hass = { ...card.hass! };
      await card.updateComplete;
      const cancel = (): HTMLButtonElement =>
        card.shadowRoot!.querySelector(".preheat button.cancel")!;
      await vi.waitFor(() => expect(cancel().disabled).toBe(false));
    } finally {
      card.remove();
    }
  });

  it("does not acknowledge a schedule request with another time", async () => {
    const { card, input, form } = await setup();
    try {
      input.value = "2099-06-15T18:30";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await card.updateComplete;
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await card.updateComplete;
      // The request waits in the form, not as a confirmed schedule.
      expect(
        card.shadowRoot!.querySelector('.preheat form button[type="submit"]')!
          .textContent,
      ).toContain("Scheduling…");
      const cancel = (): HTMLButtonElement =>
        card.shadowRoot!.querySelector(".preheat button.cancel")!;
      // Another future schedule is not the requested one: the wait goes on.
      card.hass!.states["datetime.next_session"].state = "2099-06-16 10:00:00";
      card.hass = { ...card.hass! };
      await card.updateComplete;
      await new Promise((r) => setTimeout(r, 0));
      expect(cancel().disabled).toBe(true);
    } finally {
      card.remove();
    }
  });

  it("does not clobber the draft when a segment is cleared mid-edit", async () => {
    const { card, input, button } = await setup();
    try {
      // A complete selection seeds the draft.
      input.value = "2099-06-15T18:30";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await card.updateComplete;
      expect(button.disabled).toBe(false);
      // A cleared segment makes jsdom report an empty value; the input
      // event must not clobber the draft with it.
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await card.updateComplete;
      // The draft is preserved: the schedule button stays enabled.
      expect(button.disabled).toBe(false);
      // A re-render must not write the (unchanged) draft over the field.
      card.requestUpdate();
      await card.updateComplete;
      expect(input.value).toBe("");
    } finally {
      card.remove();
    }
  });

  it("rejects empty and past selections without dispatching a service", async () => {
    const { card, input, form, callService } = await setup();
    try {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      expect(callService).not.toHaveBeenCalled();
      input.value = "2000-01-01T12:00";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await card.updateComplete;
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      expect(callService).not.toHaveBeenCalled();
      expect(input.validity.customError).toBe(true);
      input.value = "2099-06-15T18:30";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      expect(input.validity.customError).toBe(false);
    } finally {
      card.remove();
    }
  });

  it("blocks duplicate submissions while the schedule request is pending", async () => {
    const { card, input, form, callService } = await setup();
    let resolve!: () => void;
    callService.mockReturnValue(
      new Promise<void>((done) => {
        resolve = done;
      }),
    );
    try {
      input.value = "2099-06-15T18:30";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await card.updateComplete;
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      expect(callService).toHaveBeenCalledTimes(1);
      await card.updateComplete;
      // While it waits the form is still there, disabled and labelled as
      // pending, so a second click has nothing to submit.
      expect(
        card.shadowRoot!.querySelector('.preheat input[type="datetime-local"]'),
      ).not.toBeNull();
      expect(
        card.shadowRoot!.querySelector<HTMLInputElement>(
          '.preheat input[type="datetime-local"]',
        )!.disabled,
      ).toBe(true);
      expect(
        card.shadowRoot!.querySelector<HTMLButtonElement>(
          '.preheat form button[type="submit"]',
        )!.textContent,
      ).toContain("Scheduling…");
      resolve();
      await card.updateComplete;
      // The service answered; the schedule is not confirmed yet, and the form
      // still says it is waiting.
      expect(
        card.shadowRoot!.querySelector<HTMLButtonElement>(
          '.preheat form button[type="submit"]',
        )!.textContent,
      ).toContain("Scheduling…");
      card.hass!.states["datetime.next_session"].state = "2099-06-15 18:30:00";
      card.hass = { ...card.hass! };
      await card.updateComplete;
      const cancel = (): HTMLButtonElement =>
        card.shadowRoot!.querySelector(".preheat button.cancel")!;
      await vi.waitFor(() => expect(cancel().disabled).toBe(false));
    } finally {
      resolve();
      card.remove();
    }
  });
});

describe("target temperature of a planned preheat", () => {
  /** The rows of the preheat box, with `target_temp` as the integration sends
   * it (always °C) and a thermostat target that differs from it. */
  async function rows(
    attributes: Record<string, unknown>,
    unit = "°C",
  ): Promise<string[]> {
    const hass = graphHass("off", "off", 25);
    hass.locale = { language: "en" };
    hass.config = { ...hass.config, unit_system: { temperature: unit } };
    hass.entities = { ...hass.entities };
    for (const [id, key, state, attrs] of [
      ["datetime.next", "next_session", "2099-06-15 19:45:00", {}],
      ["sensor.start", "planned_start", "2099-06-15T16:45:00Z", attributes],
    ] as const) {
      hass.states[id] = { entity_id: id, state, attributes: attrs };
      hass.entities[id] = {
        entity_id: id,
        platform: "harvia_sauna",
        translation_key: key,
        device_id: "d1",
      };
    }
    const card = new SaunaCard();
    card.setConfig({ device_id: "d1", show_preheat: true });
    card.hass = hass;
    document.body.appendChild(card);
    await card.updateComplete;
    const text = [
      ...card.shadowRoot!.querySelectorAll(".preheat-info > span"),
    ].map((el) => el.textContent!.replace(/\s+/g, " ").trim());
    card.remove();
    return text.filter((t) => t.startsWith("Target temperature"));
  }

  it.each([
    ["in °C", { target_temp: 72 }, "°C", ["Target temperature: 72°"]],
    ["in °F", { target_temp: 72 }, "°F", ["Target temperature: 162°"]],
    ["left out when null", { target_temp: null }, "°C", []],
    ["left out by an older integration", {}, "°C", []],
  ])("%s", async (_name, attributes, unit, expected) => {
    expect(await rows(attributes, unit)).toEqual(expected);
  });
});

// The matrix: each action a preheat request can take x each outcome it can
// meet, checking the visible text, the buttons' disabled state and the error
// row. A wait is only ever acknowledged with the result the action asked for.
describe("smart preheat request outcomes", () => {
  const REQUESTED_STATE = "2099-06-15 19:45:00";
  const OTHER_STATE = "2099-06-16 10:00:00";
  const UNCONFIRMED = "No confirmation from the sauna yet";

  let card: SaunaCard | undefined;
  let callService: ReturnType<typeof vi.fn>;
  let errors: { mockRestore: () => void };

  beforeEach(() => {
    vi.useFakeTimers();
    // A rejected service call is logged; keep the test output clean.
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    card?.remove();
    card = undefined;
    errors.mockRestore();
    vi.useRealTimers();
  });

  async function setup(scheduled: boolean): Promise<void> {
    callService = vi.fn().mockResolvedValue(undefined);
    const hass = graphHass("off", "off", 25, { callService });
    hass.locale = { language: "en" };
    hass.entities = {
      ...hass.entities,
      "datetime.next_session": {
        entity_id: "datetime.next_session",
        platform: "harvia_sauna",
        translation_key: "next_session",
        device_id: "d1",
      },
    };
    hass.states["datetime.next_session"] = {
      entity_id: "datetime.next_session",
      state: scheduled ? REQUESTED_STATE : "unknown",
      attributes: {},
    };
    card = new SaunaCard();
    card.setConfig({
      device_id: "d1",
      show_preheat: true,
      show_version: false,
    });
    card.hass = hass;
    document.body.appendChild(card);
    await card.updateComplete;
  }

  const $ = <E extends Element>(selector: string): E | null =>
    card!.shadowRoot!.querySelector<E>(selector);
  const input = () =>
    $<HTMLInputElement>('.preheat input[type="datetime-local"]');
  const submit = () =>
    $<HTMLButtonElement>('.preheat form button[type="submit"]');
  const cancel = () => $<HTMLButtonElement>(".preheat button.cancel");
  const warn = () =>
    $<HTMLElement>(".preheat .warn")?.textContent?.trim() ?? null;
  const readyBy = () =>
    $<HTMLElement>(".preheat .preheat-info span")
      ?.textContent?.replace(/\s+/g, " ")
      .trim() ?? null;

  /** Let the service answer and the renders it causes finish. */
  async function flush(): Promise<void> {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await card!.updateComplete;
    await card!.updateComplete;
  }

  async function startSchedule(): Promise<void> {
    const field = input()!;
    field.value = "2099-06-15T19:45";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    await card!.updateComplete;
    field
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  }

  async function startCancel(): Promise<void> {
    cancel()!.click();
    await flush();
  }

  async function report(state: string): Promise<void> {
    card!.hass!.states["datetime.next_session"].state = state;
    card!.hass = { ...card!.hass! };
    await card!.updateComplete;
    await card!.updateComplete;
  }

  async function refresh(): Promise<void> {
    card!.hass = { ...card!.hass! };
    await card!.updateComplete;
    await card!.updateComplete;
  }

  interface Case {
    scheduled: boolean;
    start: () => Promise<void>;
    /** The wait is visible, and nothing is shown as already confirmed. */
    pending: () => void;
    /** The bounded wait ran out: its warning, and the controls usable again. */
    timedOut: () => void;
    /** An unrelated state change leaves the warning alone. */
    unrelated: () => Promise<void>;
    /** The entity confirms the same request. */
    confirm: () => Promise<void>;
    /** The confirmation cleared the wait and its warning. */
    confirmed: () => void | Promise<void>;
    rejected: () => void;
  }

  const CASES: Record<"schedule" | "cancel", Case> = {
    schedule: {
      scheduled: false,
      start: startSchedule,
      pending: () => {
        expect(input()!.disabled).toBe(true);
        expect(submit()!.disabled).toBe(true);
        expect(submit()!.textContent).toContain("Scheduling…");
        expect(cancel()).toBeNull();
        expect(readyBy()).toBeNull();
        expect(warn()).toBeNull();
      },
      timedOut: () => {
        expect(input()!.disabled).toBe(false);
        expect(submit()!.disabled).toBe(false);
        expect(submit()!.textContent).toContain("Schedule");
        expect(warn()).toBe(UNCONFIRMED);
      },
      unrelated: async () => {
        await refresh();
        expect(warn()).toBe(UNCONFIRMED);
        await report(OTHER_STATE);
        expect(warn()).toBe(UNCONFIRMED);
      },
      confirm: () => report(REQUESTED_STATE),
      confirmed: async () => {
        expect(cancel()).not.toBeNull();
        expect(cancel()!.disabled).toBe(false);
        expect(readyBy()).toContain("Ready by");
        expect(warn()).toBeNull();
        // The late confirmation ends the draft like an in-time one: once the
        // schedule is gone again, the form comes back empty.
        await report("unknown");
        expect(input()!.value).toBe("");
      },
      rejected: () => {
        expect(input()!.disabled).toBe(false);
        expect(submit()!.disabled).toBe(false);
        expect(submit()!.textContent).toContain("Schedule");
        expect(warn()).toBe("Could not schedule the preheat");
      },
    },
    cancel: {
      scheduled: true,
      start: startCancel,
      pending: () => {
        expect(cancel()).not.toBeNull();
        expect(cancel()!.disabled).toBe(true);
        expect(cancel()!.textContent).toContain("Cancelling…");
        expect(warn()).toBeNull();
      },
      timedOut: () => {
        expect(cancel()!.disabled).toBe(false);
        expect(cancel()!.textContent).toContain("Cancel");
        expect(warn()).toBe(UNCONFIRMED);
      },
      unrelated: async () => {
        await refresh();
        expect(warn()).toBe(UNCONFIRMED);
        await report(OTHER_STATE);
        expect(warn()).toBe(UNCONFIRMED);
      },
      confirm: () => report("unknown"),
      confirmed: () => {
        expect(cancel()).toBeNull();
        expect(input()).not.toBeNull();
        expect(warn()).toBeNull();
      },
      rejected: () => {
        expect(cancel()!.disabled).toBe(false);
        expect(cancel()!.textContent).toContain("Cancel");
        expect(readyBy()).not.toBeNull();
        expect(warn()).toBe("Could not cancel the preheat");
      },
    },
  };

  for (const action of ["schedule", "cancel"] as const) {
    describe(action, () => {
      let c: Case;

      beforeEach(async () => {
        c = CASES[action];
        await setup(c.scheduled);
      });

      it("rejected service call", async () => {
        callService.mockRejectedValue(new Error("denied"));
        await c.start();
        c.rejected();
      });

      it("no confirmation by the timeout", async () => {
        await c.start();
        c.pending();
        vi.advanceTimersByTime(30_000);
        await card!.updateComplete;
        await card!.updateComplete;
        c.timedOut();
      });

      it("late confirmation after the timeout", async () => {
        await c.start();
        vi.advanceTimersByTime(30_000);
        await card!.updateComplete;
        await card!.updateComplete;
        c.timedOut();
        await c.unrelated();
        await c.confirm();
        await c.confirmed();
      });

      it("late answer after setConfig", async () => {
        let resolveCall!: () => void;
        callService.mockReturnValue(
          new Promise<void>((resolve) => {
            resolveCall = resolve;
          }),
        );
        if (action === "schedule") {
          const field = input()!;
          field.value = "2099-06-15T19:45";
          field.dispatchEvent(new Event("input", { bubbles: true }));
          await card!.updateComplete;
          field
            .closest("form")!
            .dispatchEvent(
              new Event("submit", { bubbles: true, cancelable: true }),
            );
        } else {
          cancel()!.click();
        }
        await card!.updateComplete;
        card!.setConfig({
          device_id: "d1",
          show_preheat: true,
          show_version: false,
        });
        await card!.updateComplete;
        resolveCall();
        await flush();
        // The late answer changed nothing: no pending label and no error.
        expect(warn()).toBeNull();
        expect(cancel()?.textContent ?? "").not.toContain("Cancelling…");
        expect(submit()?.textContent ?? "").not.toContain("Scheduling…");
        // Its timer is gone too: the warning never arrives later.
        vi.advanceTimersByTime(30_000);
        await card!.updateComplete;
        expect(warn()).toBeNull();
      });
    });
  }

  // A detached card must end its wait: its timer would otherwise fire on a
  // card nobody is watching, and a re-attached card would stay in "waiting"
  // because no hass change arrives to settle it.
  it("ends the wait when the card is detached, so a re-attached card is not stuck", async () => {
    await setup(false);
    await startSchedule();
    expect(submit()!.textContent).toContain("Scheduling…");
    card!.remove();
    await card!.updateComplete;
    document.body.appendChild(card!);
    await card!.updateComplete;
    // Not stuck: the form is back, usable, and no longer labelled pending.
    expect(input()).not.toBeNull();
    expect(input()!.disabled).toBe(false);
    expect(submit()!.textContent).toContain("Schedule");
    expect(submit()!.textContent).not.toContain("Scheduling…");
    // The old wait's timer is gone: no warning arrives later.
    vi.advanceTimersByTime(30_000);
    await card!.updateComplete;
    expect(warn()).toBeNull();
  });

  it("warns only after the 30 s wait, not before", async () => {
    await setup(false);
    await startSchedule();
    vi.advanceTimersByTime(29_000);
    await card!.updateComplete;
    expect(warn()).toBeNull();
    expect(submit()!.textContent).toContain("Scheduling…");
    vi.advanceTimersByTime(1000);
    await card!.updateComplete;
    expect(warn()).toBe(UNCONFIRMED);
  });

  it("refreshes the next-session entity after a successful schedule, in order", async () => {
    await setup(false);
    await startSchedule();
    expect(callService.mock.calls).toEqual([
      [
        "harvia_sauna",
        "ready_at",
        {
          device_id: "d1",
          ready_at: new Date("2099-06-15T19:45").toISOString(),
        },
      ],
      [
        "homeassistant",
        "update_entity",
        { entity_id: "datetime.next_session" },
      ],
    ]);
  });

  it("refreshes the next-session entity after a successful cancel, in order", async () => {
    await setup(true);
    await startCancel();
    expect(callService.mock.calls).toEqual([
      ["harvia_sauna", "cancel_preheat", { device_id: "d1" }],
      [
        "homeassistant",
        "update_entity",
        { entity_id: "datetime.next_session" },
      ],
    ]);
  });

  it("keeps waiting without an error when the refresh fails", async () => {
    await setup(false);
    callService
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("refresh denied"));
    await startSchedule();
    expect(callService).toHaveBeenCalledTimes(2);
    expect(warn()).toBeNull();
    expect(submit()!.textContent).toContain("Scheduling…");
    // The wait is still bounded: the timeout still warns.
    vi.advanceTimersByTime(30_000);
    await card!.updateComplete;
    expect(warn()).toBe(UNCONFIRMED);
  });

  it("does not refresh after a rejected service call", async () => {
    await setup(false);
    callService.mockRejectedValue(new Error("denied"));
    await startSchedule();
    expect(callService).toHaveBeenCalledTimes(1);
    expect(warn()).toBe("Could not schedule the preheat");
  });

  it("does not refresh when another request or config took over", async () => {
    await setup(false);
    let resolveCall!: () => void;
    callService.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveCall = resolve;
      }),
    );
    await startSchedule();
    card!.setConfig({
      device_id: "d1",
      show_preheat: true,
      show_version: false,
    });
    await card!.updateComplete;
    resolveCall();
    await flush();
    expect(callService).toHaveBeenCalledTimes(1);
  });
});

// The matrix: action (Schedule, Cancel) x mode (waiting, after the timeout) x
// what the next-session entity reports (a schedule, unknown, unavailable,
// missing). Only the result the action asked for, and only from a readable
// entity, is ever acknowledged: "no schedule" and "cannot tell" differ.
describe("smart preheat x entity reading", () => {
  const SCHEDULED = "2099-06-15 19:45:00";
  // The same instant as the input writes it.
  const REQUESTED = "2099-06-15T19:45";
  // A readable time that has already passed: nothing is planned then.
  const PAST = "2000-01-01 12:00:00";
  const UNCONFIRMED = "No confirmation from the sauna yet";
  const READINGS = [
    "schedule",
    "unknown",
    "unavailable",
    "missing",
    "past",
  ] as const;
  type Reading = (typeof READINGS)[number];
  type Action = "schedule" | "cancel";

  // What each action accepts as its confirmation.
  const ACKED: Record<Action, Record<Reading, boolean>> = {
    schedule: {
      schedule: true,
      unknown: false,
      unavailable: false,
      missing: false,
      past: false,
    },
    cancel: {
      schedule: false,
      unknown: true,
      unavailable: false,
      missing: false,
      past: true,
    },
  };

  let card: SaunaCard | undefined;
  let callService: ReturnType<typeof vi.fn>;
  let errors: { mockRestore: () => void };

  beforeEach(() => {
    vi.useFakeTimers();
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    card?.remove();
    card = undefined;
    errors.mockRestore();
    vi.useRealTimers();
  });

  async function setup(scheduled: boolean): Promise<void> {
    callService = vi.fn().mockResolvedValue(undefined);
    const hass = graphHass("off", "off", 25, { callService });
    hass.locale = { language: "en" };
    hass.entities = {
      ...hass.entities,
      "datetime.next_session": {
        entity_id: "datetime.next_session",
        platform: "harvia_sauna",
        translation_key: "next_session",
        device_id: "d1",
      },
    };
    hass.states["datetime.next_session"] = {
      entity_id: "datetime.next_session",
      state: scheduled ? SCHEDULED : "unknown",
      attributes: {},
    };
    card = new SaunaCard();
    card.setConfig({
      device_id: "d1",
      show_preheat: true,
      show_version: false,
    });
    card.hass = hass;
    document.body.appendChild(card);
    await card.updateComplete;
  }

  const $ = <E extends Element>(selector: string): E | null =>
    card!.shadowRoot!.querySelector<E>(selector);
  const input = () =>
    $<HTMLInputElement>('.preheat input[type="datetime-local"]');
  const submit = () =>
    $<HTMLButtonElement>('.preheat form button[type="submit"]');
  const cancel = () => $<HTMLButtonElement>(".preheat button.cancel");
  const head = () =>
    $<HTMLElement>(".preheat-head")?.textContent?.replace(/\s+/g, " ").trim() ??
    "";
  const warn = () =>
    $<HTMLElement>(".preheat .warn")?.textContent?.trim() ?? null;

  async function flush(): Promise<void> {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await card!.updateComplete;
    await card!.updateComplete;
  }

  async function start(action: Action): Promise<void> {
    if (action === "schedule") {
      const field = input()!;
      field.value = REQUESTED;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await card!.updateComplete;
      field
        .closest("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    } else {
      cancel()!.click();
    }
    await flush();
  }

  /** Make the next-session entity report one of the readings. */
  async function read(reading: Reading): Promise<void> {
    const states = card!.hass!.states;
    if (reading === "missing") {
      delete states["datetime.next_session"];
    } else {
      const entity = states["datetime.next_session"] ?? {
        entity_id: "datetime.next_session",
        attributes: {},
      };
      entity.state =
        reading === "schedule"
          ? SCHEDULED
          : reading === "past"
            ? PAST
            : reading;
      states["datetime.next_session"] = entity;
    }
    card!.hass = { ...card!.hass! };
    await card!.updateComplete;
    await card!.updateComplete;
  }

  function expectPending(action: Action): void {
    if (action === "schedule") {
      expect(submit()).not.toBeNull();
      expect(submit()!.textContent).toContain("Scheduling…");
      expect(submit()!.disabled).toBe(true);
      expect(input()!.disabled).toBe(true);
    } else {
      expect(cancel()).not.toBeNull();
      expect(cancel()!.textContent).toContain("Cancelling…");
      expect(cancel()!.disabled).toBe(true);
    }
    expect(warn()).toBeNull();
  }

  function expectAcknowledged(action: Action): void {
    expect(warn()).toBeNull();
    if (action === "schedule") {
      // The entity reported the requested time: the schedule is shown.
      expect(submit()).toBeNull();
      expect(cancel()).not.toBeNull();
      expect(cancel()!.disabled).toBe(false);
    } else {
      // The entity is readable with no schedule: the form is back.
      expect(cancel()).toBeNull();
      expect(input()).not.toBeNull();
    }
  }

  for (const action of ["schedule", "cancel"] as const) {
    for (const mode of ["waiting", "after the timeout"] as const) {
      for (const reading of READINGS) {
        it(`${action} x ${mode} x ${reading}`, async () => {
          await setup(action === "cancel");
          await start(action);
          expectPending(action);
          if (mode === "after the timeout") {
            vi.advanceTimersByTime(30_000);
            await card!.updateComplete;
            await card!.updateComplete;
            expect(warn()).toBe(UNCONFIRMED);
          }
          await read(reading);
          if (ACKED[action][reading]) {
            expectAcknowledged(action);
          } else if (mode === "waiting") {
            expectPending(action);
          } else {
            expect(warn()).toBe(UNCONFIRMED);
          }
        });
      }
    }
  }

  it("acknowledges a cancel when the entity comes back without a schedule", async () => {
    await setup(true);
    await start("cancel");
    expectPending("cancel");
    // Contact is lost: that says nothing about the cancel.
    await read("unavailable");
    expectPending("cancel");
    vi.advanceTimersByTime(30_000);
    await card!.updateComplete;
    await card!.updateComplete;
    expect(warn()).toBe(UNCONFIRMED);
    // Still gone: the warning stays.
    await read("missing");
    expect(warn()).toBe(UNCONFIRMED);
    // The entity returns with no schedule: now the cancel is confirmed.
    await read("unknown");
    expect(warn()).toBeNull();
    expect(cancel()).toBeNull();
    expect(input()).not.toBeNull();
  });

  it("does not offer Schedule while the next-session entity cannot be read", async () => {
    await setup(false);
    // Readable but empty: the form is usable.
    expect(input()!.disabled).toBe(false);
    expect(head()).not.toContain("Unavailable");
    // Type a time first, so the submit would be enabled if it were offered.
    const field = input()!;
    field.value = REQUESTED;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await card!.updateComplete;
    expect(submit()!.disabled).toBe(false);
    // Unavailable: the form is disabled and says so, and a submit dispatched
    // anyway does not reach the service.
    card!.hass!.states["datetime.next_session"].state = "unavailable";
    card!.hass = { ...card!.hass! };
    await card!.updateComplete;
    expect(input()!.disabled).toBe(true);
    expect(submit()!.disabled).toBe(true);
    expect(head()).toContain("Unavailable");
    input()!
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(callService).not.toHaveBeenCalled();
    // Missing entity: the same.
    delete card!.hass!.states["datetime.next_session"];
    card!.hass = { ...card!.hass! };
    await card!.updateComplete;
    expect(submit()!.disabled).toBe(true);
    // Readable again with no schedule: the form comes back.
    card!.hass!.states["datetime.next_session"] = {
      entity_id: "datetime.next_session",
      state: "unknown",
      attributes: {},
    };
    card!.hass = { ...card!.hass! };
    await card!.updateComplete;
    expect(input()!.disabled).toBe(false);
    expect(submit()!.disabled).toBe(false);
    // A readable time that has passed is no schedule either: still offered.
    card!.hass!.states["datetime.next_session"].state = PAST;
    card!.hass = { ...card!.hass! };
    await card!.updateComplete;
    expect(input()!.disabled).toBe(false);
    expect(submit()!.disabled).toBe(false);
  });
});

describe("show_main", () => {
  // Every part the main area owns; none may render when it is hidden.
  const MAIN_SELECTORS = [
    ".hero",
    ".dial",
    ".graph",
    ".progress",
    ".stepper",
    ".chips",
    ".presets",
    ".preheat",
    ".cta",
    ".warn",
  ] as const;

  // A fully mapped sauna so every control-bearing part can render: thermostat
  // (with presets and temperatures), power and aux switches, remote-allowed and
  // door sensors, and a smart-preheat schedule entity.
  function fullHass(
    opts: {
      climate?: string;
      cur?: number;
      remote?: string;
      door?: string;
    } = {},
  ): Hass {
    const climate = opts.climate ?? "off";
    const cur = opts.cur ?? 25;
    return {
      states: {
        "climate.diy": {
          entity_id: "climate.diy",
          state: climate,
          attributes: {
            current_temperature: cur,
            temperature: 90,
            preset_modes: ["eco"],
            hvac_action: climate === "heat" ? "heating" : "idle",
          },
        },
        "switch.power": {
          entity_id: "switch.power",
          state: climate === "off" ? "off" : "on",
          attributes: {},
        },
        "switch.light": {
          entity_id: "switch.light",
          state: "off",
          attributes: {},
        },
        "binary_sensor.remote": {
          entity_id: "binary_sensor.remote",
          state: opts.remote ?? "on",
          attributes: {},
        },
        "binary_sensor.door": {
          entity_id: "binary_sensor.door",
          state: opts.door ?? "off",
          attributes: {},
        },
        "datetime.next_session": {
          entity_id: "datetime.next_session",
          state: "2099-12-19T18:00:00+00:00",
          attributes: {},
        },
      },
      entities: {},
      devices: {},
    } as unknown as Hass;
  }

  const ENTITY_MAP = {
    thermostat: "climate.diy",
    power: "switch.power",
    light: "switch.light",
    remoteAllowed: "binary_sensor.remote",
    door: "binary_sensor.door",
    nextSession: "datetime.next_session",
  };

  async function mount(
    layout: "status-dashboard" | "thermostat-hero" | "compact" | undefined,
    showMain: boolean,
    hass: Hass,
    extra: Record<string, unknown> = {},
  ): Promise<SaunaCard> {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: ENTITY_MAP,
      show_preheat: true,
      layout,
      show_main: showMain,
      ...extra,
    } as never);
    document.body.appendChild(card);
    card.hass = hass;
    await card.updateComplete;
    return card;
  }

  // Drive a mounted card through a whole session and into a cooldown window
  // with two samples, so the falling curve is drawable.
  async function driveCooling(card: SaunaCard): Promise<void> {
    card.hass = fullHass({ climate: "off", cur: 25 });
    await card.updateComplete;
    card.hass = fullHass({ climate: "heat", cur: 25 });
    await card.updateComplete;
    card.hass = fullHass({ climate: "heat", cur: 40 });
    await card.updateComplete;
    card.hass = fullHass({ climate: "off", cur: 70 });
    await card.updateComplete;
    vi.advanceTimersByTime(5 * 60_000 + 1);
    card.hass = fullHass({ climate: "off", cur: 65 });
    await card.updateComplete;
  }

  const q = (c: SaunaCard, sel: string): Element | null =>
    c.shadowRoot!.querySelector(sel);

  // ---- the full matrix: layout × show_main × sauna state ----

  const LAYOUTS = ["status-dashboard", "thermostat-hero", "compact"] as const;
  const STATES = ["off", "heating", "cooling", "remote-blocked"] as const;

  for (const layout of LAYOUTS) {
    for (const state of STATES) {
      for (const showMain of [false, true]) {
        it(`matrix: ${layout} × ${state} × show_main ${showMain ? "on" : "off"}`, async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date(1_700_000_000_000));
          try {
            const hass =
              state === "heating"
                ? fullHass({ climate: "heat", cur: 60 })
                : state === "remote-blocked"
                  ? fullHass({ climate: "off", cur: 25, remote: "off" })
                  : fullHass({ climate: "off", cur: 25 });
            const extra = {
              remote_off_action: "compact",
              dashboard_tiles: ["current_temp"],
              hero_items: ["current_temp"],
            };
            const card = await mount(layout, showMain, hass, extra);
            if (state === "cooling") await driveCooling(card);

            if (layout === "compact") {
              // show_main has no effect in compact: the rendering is identical.
              const other = await mount(layout, !showMain, hass, extra);
              if (state === "cooling") await driveCooling(other);
              expect(card.shadowRoot!.innerHTML).toBe(
                other.shadowRoot!.innerHTML,
              );
              other.remove();
            } else if (!showMain) {
              for (const sel of MAIN_SELECTORS) expect(q(card, sel)).toBeNull();
              // Header and tiles remain.
              expect(q(card, ".head .title")).toBeTruthy();
              expect(q(card, ".badge")).toBeTruthy();
              expect(q(card, ".tiles")).toBeTruthy();
              // No layout switch either: there are no controls to lock.
              expect(q(card, ".compact")).toBeNull();
            } else if (state === "remote-blocked") {
              // Existing behaviour: a compact action reshapes the card.
              expect(q(card, ".compact")).toBeTruthy();
            } else if (state === "cooling") {
              expect(q(card, ".graph.cooldown")).toBeTruthy();
            } else {
              expect(
                q(card, layout === "thermostat-hero" ? ".dial" : ".hero"),
              ).toBeTruthy();
              expect(q(card, ".cta")).toBeTruthy();
            }
            card.remove();
          } finally {
            vi.useRealTimers();
          }
        });
      }
    }
  }

  // ---- each hidden part, proven present when the main area is on ----

  it("hides the dashboard hero and progress bar, and shows them when on", async () => {
    const off = await mount("status-dashboard", false, fullHass());
    expect(q(off, ".hero")).toBeNull();
    expect(q(off, ".progress")).toBeNull();
    off.remove();

    const on = await mount("status-dashboard", true, fullHass());
    expect(q(on, ".hero")).toBeTruthy();
    expect(q(on, ".progress")).toBeTruthy();
    on.remove();
  });

  it("hides the hero dial and its temperature stepper, and shows them when on", async () => {
    const off = await mount("thermostat-hero", false, fullHass());
    expect(q(off, ".dial")).toBeNull();
    expect(q(off, ".stepper")).toBeNull();
    off.remove();

    const on = await mount("thermostat-hero", true, fullHass());
    expect(q(on, ".dial")).toBeTruthy();
    expect(q(on, ".stepper")).toBeTruthy();
    on.remove();
  });

  it("hides the heatup graph, and shows it when on", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const card = await mount(
        "status-dashboard",
        false,
        fullHass({ climate: "heat", cur: 60 }),
      );
      vi.advanceTimersByTime(60_000);
      card.hass = fullHass({ climate: "heat", cur: 66 });
      await card.updateComplete;
      expect(q(card, ".graph")).toBeNull();
      card.remove();

      const shown = await mount(
        "status-dashboard",
        true,
        fullHass({ climate: "heat", cur: 60 }),
      );
      vi.advanceTimersByTime(60_000);
      shown.hass = fullHass({ climate: "heat", cur: 66 });
      await shown.updateComplete;
      expect(q(shown, ".graph")).toBeTruthy();
      shown.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the control chips, presets, preheat and CTA, and shows them when on", async () => {
    const off = await mount("status-dashboard", false, fullHass());
    for (const sel of [".chips", ".presets", ".preheat", ".cta"]) {
      expect(q(off, sel)).toBeNull();
    }
    off.remove();

    const on = await mount("status-dashboard", true, fullHass());
    for (const sel of [".chips", ".presets", ".preheat", ".cta", ".stepper"]) {
      expect(q(on, sel)).toBeTruthy();
    }
    on.remove();
  });

  it("hides the door warning, and shows it when on", async () => {
    const off = await mount(
      "status-dashboard",
      false,
      fullHass({ climate: "heat", door: "on" }),
    );
    expect(q(off, ".warn")).toBeNull();
    off.remove();

    const on = await mount(
      "status-dashboard",
      true,
      fullHass({ climate: "heat", door: "on" }),
    );
    expect(q(on, ".warn")).toBeTruthy();
    on.remove();
  });

  it("hides a start notice, and shows it when on", async () => {
    // A start attempt with the door open raises the caution notice; "none" keeps
    // the start button usable so the attempt actually happens. The attempt needs
    // the main area, so trigger it first and then toggle show_main on one card.
    const base = {
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: ENTITY_MAP,
      show_preheat: true,
      layout: "thermostat-hero",
      remote_off_action: "none",
    };
    const card = new SaunaCard();
    card.setConfig({ ...base, show_main: true } as never);
    document.body.appendChild(card);
    card.hass = fullHass({ door: "on" });
    await card.updateComplete;
    (
      card.shadowRoot!.querySelector(".cta button") as HTMLButtonElement
    ).click();
    await card.updateComplete;
    expect(q(card, ".warn")).toBeTruthy();

    card.setConfig({ ...base, show_main: false } as never);
    await card.updateComplete;
    expect(q(card, ".warn")).toBeNull();

    card.setConfig({ ...base, show_main: true } as never);
    await card.updateComplete;
    expect(q(card, ".warn")).toBeTruthy();
    card.remove();
  });

  // ---- layout guard ----

  for (const action of ["compact", "compact_locked"]) {
    it(`keeps the configured layout when remote start is blocked (${action})`, async () => {
      const card = await mount(
        "status-dashboard",
        false,
        fullHass({ remote: "off" }),
        { remote_off_action: action },
      );
      expect(q(card, ".compact")).toBeNull();
      expect(q(card, ".hero")).toBeNull();
      // The status pill still signals the block with a lock.
      expect(q(card, ".badge ha-icon")?.getAttribute("icon")).toBe("mdi:lock");
      card.remove();
    });
  }

  it("still switches to compact on a blocked remote start when the main area is on", async () => {
    const card = await mount(
      "status-dashboard",
      true,
      fullHass({ remote: "off" }),
      { remote_off_action: "compact" },
    );
    expect(q(card, ".compact")).toBeTruthy();
    card.remove();
  });

  // ---- sizing, empty tiles and data fetching ----

  it("sizes a main-less card by its tile count, three per row", () => {
    const card = new SaunaCard();
    const rowsFor = (n: number): number => 2 + Math.ceil(n / 3);
    const cases = [undefined, 0, 1, 3, 4, 6, 9] as const;
    for (const layout of ["status-dashboard", "thermostat-hero"] as const) {
      for (const n of cases) {
        const hero = layout === "thermostat-hero";
        // Omitted: the dashboard falls back to its default list, the hero to [].
        const expected = rowsFor(
          n ?? (hero ? 0 : DEFAULT_DASHBOARD_TILES.length),
        );
        const tiles =
          n === undefined
            ? {}
            : hero
              ? { hero_items: Array.from({ length: n }, () => "status") }
              : { dashboard_tiles: Array.from({ length: n }, () => "status") };
        card.setConfig({
          type: "custom:sauna-card",
          layout,
          show_main: false,
          ...tiles,
        });
        expect(card.getCardSize(), `${layout} ${n ?? "omitted"}`).toBe(
          expected,
        );
      }
    }
  });

  it("leaves the card size unchanged when show_main is on or in compact", () => {
    const card = new SaunaCard();
    for (const layout of ["status-dashboard", "thermostat-hero"] as const) {
      card.setConfig({ type: "custom:sauna-card", layout });
      expect(card.getCardSize()).toBe(5);
    }
    // Compact is unaffected by show_main.
    card.setConfig({ type: "custom:sauna-card", layout: "compact" });
    expect(card.getCardSize()).toBe(3);
    card.setConfig({
      type: "custom:sauna-card",
      layout: "compact",
      show_main: false,
    });
    expect(card.getCardSize()).toBe(3);
  });

  it("always lets the section view size the card to its content", () => {
    const card = new SaunaCard();
    for (const layout of [
      "status-dashboard",
      "thermostat-hero",
      "compact",
    ] as const) {
      for (const showMain of [false, true]) {
        for (const controls of ["none", "power+temp"] as const) {
          card.setConfig({
            type: "custom:sauna-card",
            layout,
            show_main: showMain,
            controls,
          });
          expect(
            card.getGridOptions(),
            `${layout} show_main=${showMain} controls=${controls}`,
          ).toEqual({ rows: "auto", columns: 12, min_columns: 6 });
        }
      }
    }
  });

  it("shows the header alone when no tiles are selected, without error", async () => {
    const dash = await mount("status-dashboard", false, fullHass(), {
      dashboard_tiles: [],
    });
    expect(q(dash, ".head")).toBeTruthy();
    expect(q(dash, ".tiles")).toBeNull();
    dash.remove();
    // thermostat-hero's tile list is empty by default.
    const hero = await mount("thermostat-hero", false, fullHass());
    expect(q(hero, ".head")).toBeTruthy();
    expect(q(hero, ".tiles")).toBeNull();
    hero.remove();
  });

  it("accepts a boolean show_main and rejects other types", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", show_main: false }),
    ).not.toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", show_main: "no" }),
    ).toThrow();
  });

  it("does not fetch the temperature history while the main area is hidden", async () => {
    const callWS = vi.fn().mockResolvedValue({ "sensor.cur": [] });
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card", show_main: false });
    document.body.appendChild(card);
    card.hass = graphHass("on", "on", 60, { callWS });
    await card.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(
      callWS.mock.calls.filter(
        (c) =>
          (c[0] as { entity_ids?: string[] }).entity_ids?.[0] === "sensor.cur",
      ),
    ).toHaveLength(0);
    card.remove();
  });

  it("does not reconstruct a cooldown from the recorder while the main area is hidden", async () => {
    // Warm and off after a reload: the reconstruction path would fetch if the
    // graph were visible.
    const callWS = vi.fn().mockResolvedValue({});
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card", show_main: false });
    document.body.appendChild(card);
    card.hass = graphHass("off", "off", 30, { callWS });
    await card.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(callWS).not.toHaveBeenCalled();
    card.remove();
  });

  // ---- show_status: the header badge, independent of show_main ----

  for (const layout of LAYOUTS) {
    for (const showMain of [false, true]) {
      for (const showStatus of [undefined, true, false] as const) {
        const statusName =
          showStatus === undefined ? "omitted" : showStatus ? "on" : "off";
        it(`show_status matrix: ${layout} × show_main ${showMain ? "on" : "off"} × show_status ${statusName}`, async () => {
          const extra: Record<string, unknown> = {
            dashboard_tiles: ["current_temp"],
            hero_items: ["current_temp"],
          };
          if (showStatus !== undefined) extra.show_status = showStatus;
          const card = await mount(layout, showMain, fullHass(), extra);
          if (layout === "compact") {
            // Compact has no header badge (status is a slot): no effect here.
            expect(q(card, ".head")).toBeNull();
            expect(q(card, ".badge")).toBeNull();
          } else {
            expect(q(card, ".head .title")).toBeTruthy();
            if (showStatus === false) expect(q(card, ".badge")).toBeNull();
            else expect(q(card, ".badge")).toBeTruthy();
          }
          card.remove();
        });
      }
    }
  }

  it("keeps the status tile when the header badge is hidden", async () => {
    const dash = await mount("status-dashboard", true, fullHass(), {
      show_status: false,
      dashboard_tiles: ["status"],
    });
    expect(q(dash, ".badge")).toBeNull();
    expect(q(dash, ".tiles")?.textContent).toContain("Status");
    dash.remove();

    const hero = await mount("thermostat-hero", true, fullHass(), {
      show_status: false,
      hero_items: ["status"],
    });
    expect(q(hero, ".badge")).toBeNull();
    expect(q(hero, ".tiles")?.textContent).toContain("Status");
    hero.remove();
  });

  it("keeps the remote-off behaviour when the header badge is hidden", async () => {
    // A compact action still reshapes the card.
    const compact = await mount(
      "status-dashboard",
      true,
      fullHass({ remote: "off" }),
      { show_status: false, remote_off_action: "compact" },
    );
    expect(q(compact, ".compact")).toBeTruthy();
    compact.remove();

    // disable_start still disables the start button.
    const blocked = await mount(
      "status-dashboard",
      true,
      fullHass({ remote: "off" }),
      { show_status: false, remote_off_action: "disable_start" },
    );
    expect(q(blocked, ".badge")).toBeNull();
    expect(
      (q(blocked, ".cta button") as HTMLButtonElement | null)?.disabled,
    ).toBe(true);
    blocked.remove();

    // The door warning still shows.
    const door = await mount(
      "status-dashboard",
      true,
      fullHass({ climate: "heat", door: "on" }),
      { show_status: false },
    );
    expect(q(door, ".warn")).toBeTruthy();
    door.remove();
  });

  it("accepts a boolean show_status and rejects other types", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", show_status: false }),
    ).not.toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", show_status: "no" }),
    ).toThrow();
  });

  // ---- history fetch race: a graph hidden mid-fetch must fetch again ----

  function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  const RECORDER_MAP = { ...ENTITY_MAP, currentTemperature: "sensor.cur" };

  /** A hass with the thermostat in `climate`, recorder access, and the current
   * temperature in the sensor the history fetch reads. */
  function recorderHass(
    cur: number,
    callWS: ReturnType<typeof vi.fn>,
    climate: "heat" | "off" = "heat",
  ): Hass {
    const h = fullHass({ climate, cur }) as Hass;
    h.states["sensor.cur"] = {
      entity_id: "sensor.cur",
      state: String(cur),
      attributes: {},
    };
    h.callWS = callWS as unknown as Hass["callWS"];
    return h;
  }

  // Temperature history only: the session-start lookup is its own call.
  const historyCalls = (callWS: ReturnType<typeof vi.fn>): number =>
    callWS.mock.calls.filter(
      (c) =>
        (c[0] as { type?: string }).type === "history/history_during_period" &&
        (c[0] as { entity_ids?: string[] }).entity_ids?.[0] === "sensor.cur",
    ).length;

  /** Change one config key on the mounted card, keeping the rest. */
  async function reconfigure(
    card: SaunaCard,
    patch: Record<string, unknown>,
  ): Promise<void> {
    const cfg = (card as unknown as { _config: Record<string, unknown> })
      ._config;
    card.setConfig({ ...cfg, ...patch } as never);
    await card.updateComplete;
  }

  /** Number of points in the drawn temperature curve (both tones count). */
  const curvePoints = (card: SaunaCard): number =>
    [...card.shadowRoot!.querySelectorAll(".graph polyline")].reduce(
      (n, el) =>
        n + (el.getAttribute("points") ?? "").split(" ").filter(Boolean).length,
      0,
    );

  const flushFetch = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 0));
    await Promise.resolve();
  };

  for (const flag of ["show_main", "show_heatup_graph"] as const) {
    it(`keeps a hidden graph's history reply without refetching (${flag})`, async () => {
      const first =
        deferred<Record<string, Array<{ s: string; lu: number }>>>();
      // Rows inside the 2 h heat-up window: the axis starts at the last
      // continuous warm-up, so older rows would fall outside the drawn curve.
      const base = Math.round(Date.now() / 1000) - 600;
      // The start lookup answers at once; the temperature history is deferred.
      const callWS = vi
        .fn()
        .mockImplementation((msg: { entity_ids?: string[] }) =>
          msg.entity_ids?.[0] === "switch.power"
            ? Promise.resolve({
                "switch.power": [
                  { s: "off", lu: base - 600 },
                  { s: "on", lu: base },
                ],
              })
            : first.promise,
        );
      const card = await mount(
        "status-dashboard",
        true,
        recorderHass(60, callWS),
        { entity_map: RECORDER_MAP },
      );
      await flushFetch();
      expect(historyCalls(callWS)).toBe(1);
      const before = curvePoints(card);

      // The graph is turned off while the recorder answer is in flight. The
      // reply still belongs to the same pass, so it is merged anyway.
      await reconfigure(card, { [flag]: false });
      first.resolve({ "sensor.cur": [{ s: "40", lu: base }] });
      await flushFetch();
      await card.updateComplete;

      // Turning it back on shows the merged answer and does not fetch again.
      await reconfigure(card, { [flag]: true });
      expect(historyCalls(callWS)).toBe(1);
      card.hass = recorderHass(62, callWS);
      await card.updateComplete;
      expect(historyCalls(callWS)).toBe(1);
      expect(curvePoints(card)).toBeGreaterThan(before);
      card.remove();
    });
  }

  it("keeps a hidden cooldown graph's history reply without refetching", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const first =
        deferred<Record<string, Array<{ s: string; lu: number }>>>();
      const callWS = vi
        .fn()
        .mockResolvedValue({ "sensor.cur": [{ s: "50", lu: 1_699_999_700 }] });
      const card = new SaunaCard();
      card.setConfig({
        type: "custom:sauna-card",
        integration: "manual",
        entity_map: RECORDER_MAP,
      } as never);
      document.body.appendChild(card);
      card.hass = recorderHass(25, callWS, "off");
      await card.updateComplete;
      card.hass = recorderHass(25, callWS, "heat");
      await card.updateComplete;
      card.hass = recorderHass(40, callWS, "heat");
      await card.updateComplete;
      // The cooldown fetch is the deferred one; the earlier heatup fetch resolved.
      vi.advanceTimersByTime(10 * 60_000);
      callWS.mockReturnValueOnce(first.promise);
      card.hass = recorderHass(70, callWS, "off");
      await card.updateComplete;
      expect(historyCalls(callWS)).toBe(2);

      // A second sparse sample, then the graph is turned off mid-fetch.
      vi.advanceTimersByTime(5 * 60_000 + 1);
      card.hass = recorderHass(65, callWS, "off");
      await card.updateComplete;
      await reconfigure(card, { show_cooldown_graph: false });
      first.resolve({ "sensor.cur": [{ s: "60", lu: 1_700_000_300 }] });
      await vi.advanceTimersByTimeAsync(0);
      await card.updateComplete;

      // The reply belongs to the same anchor: turning the graph back on shows
      // it without another fetch.
      await reconfigure(card, { show_cooldown_graph: true });
      expect(historyCalls(callWS)).toBe(2);
      card.hass = recorderHass(63, callWS, "off");
      await card.updateComplete;
      expect(historyCalls(callWS)).toBe(2);
      expect(curvePoints(card)).toBeGreaterThan(0);
      card.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("session start lookup gating", () => {
  const startCalls = (callWS: ReturnType<typeof vi.fn>): number =>
    callWS.mock.calls.filter(
      (c) =>
        (c[0] as { entity_ids?: string[] }).entity_ids?.[0] ===
        "binary_sensor.heat",
    ).length;

  const LAYOUTS = ["status-dashboard", "thermostat-hero", "compact"] as const;

  for (const layout of LAYOUTS) {
    for (const showMain of [true, false]) {
      for (const showGraph of [true, false]) {
        for (const showStatus of [true, false]) {
          for (const etaTile of [true, false]) {
            // What the ready time is shown on, per layout:
            // - dashboard: the graph and the "ready at" line under the bar
            //   (both in the main area), the header badge, an eta tile.
            // - hero: the graph (main area), the header badge, an eta tile.
            // - compact: no main area and no header badge; only an eta slot.
            const expected =
              layout === "compact"
                ? etaTile
                : layout === "status-dashboard"
                  ? showMain || showStatus || etaTile
                  : (showMain && showGraph) || showStatus || etaTile;
            it(`${layout} × show_main ${showMain ? "on" : "off"} × graph ${
              showGraph ? "on" : "off"
            } × show_status ${showStatus ? "on" : "off"} × eta ${
              etaTile ? "chosen" : "not chosen"
            } → lookup ${expected ? "yes" : "no"}`, async () => {
              const callWS = vi.fn().mockResolvedValue({ "sensor.cur": [] });
              const card = new SaunaCard();
              card.setConfig({
                type: "custom:sauna-card",
                layout,
                show_main: showMain,
                show_heatup_graph: showGraph,
                show_status: showStatus,
                dashboard_tiles: etaTile ? ["eta"] : ["humidity"],
                hero_items: etaTile ? ["eta"] : ["humidity"],
                compact_slots: etaTile
                  ? { left: "status", mid: "name", right: "eta" }
                  : { left: "status", mid: "name", right: "current_temp" },
              });
              document.body.appendChild(card);
              card.hass = graphHass("on", "on", 60, { callWS });
              await card.updateComplete;
              await new Promise((r) => setTimeout(r, 0));
              expect(startCalls(callWS)).toBe(expected ? 1 : 0);
              card.remove();
            });
          }
        }
      }
    }
  }

  it("looks the start up for a remaining tile without a countdown", async () => {
    const callWS = vi.fn().mockResolvedValue({ "sensor.cur": [] });
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      show_main: false,
      show_status: false,
      dashboard_tiles: ["remaining"],
    });
    document.body.appendChild(card);
    card.hass = graphHass("on", "on", 60, { callWS });
    await card.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(startCalls(callWS)).toBe(1);
    card.remove();
  });
});
