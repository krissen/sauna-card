import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import { SaunaBadgeEditor } from "../src/sauna-badge-editor";
import type {
  Hass,
  HassRegistryEntry,
  HassWsMessage,
  SaunaBadgeConfig,
  SaunaCardConfig,
} from "../src/types";

// Average-session and last-session items through the real card and badge, with
// the average period chosen per card.

const DEVICE = "d1";
const ENTITIES: Record<string, [string, string]> = {
  "climate.thermostat": ["harvia_sauna", "thermostat"],
  "switch.power": ["harvia_sauna", "power"],
  "sensor.cur": ["harvia_sauna", "current_temperature"],
  "sensor.tgt": ["harvia_sauna", "target_temperature"],
  "sensor.records": ["harvia_sauna", "records"],
  "sensor.energy": ["harvia_sauna", "energy"],
  "sensor.bathing": ["harvia_sauna", "total_bathing_hours"],
  "sensor.last_duration": ["harvia_sauna", "last_session_duration"],
};
const COUNT = "sensor.records";
const ENERGY = "sensor.energy";
const BATHING = "sensor.bathing";
const COST = "sensor.cost_total";

function makeHass(callWS?: Hass["callWS"]): Hass {
  const states: Record<string, unknown> = {};
  const entities: Record<string, HassRegistryEntry> = {};
  const values: Record<string, string> = {
    "climate.thermostat": "off",
    "switch.power": "off",
    "sensor.cur": "60",
    "sensor.tgt": "90",
    [COUNT]: "10",
    [ENERGY]: "500",
    [BATHING]: "20",
    [COST]: "100",
    "sensor.last_duration": "30",
  };
  for (const [id, [platform, translation_key]] of Object.entries(ENTITIES)) {
    entities[id] = {
      entity_id: id,
      platform,
      translation_key,
      device_id: DEVICE,
    };
    states[id] = {
      entity_id: id,
      state: values[id],
      attributes: { unit_of_measurement: id === BATHING ? "h" : undefined },
    };
  }
  states[COST] = { entity_id: COST, state: "100", attributes: {} };
  // The last-session fallback reads when the duration sensor was written.
  (states["sensor.last_duration"] as Record<string, unknown>).last_updated =
    new Date(Date.now() - 3600_000).toISOString();
  return {
    states,
    entities,
    devices: { [DEVICE]: { id: DEVICE, name: "Bastu" } },
    locale: { language: "en" },
    callWS,
  } as unknown as Hass;
}

/** First statistic rows far back, and the period changes by statistic id. */
function statsWS(firsts = Date.now() - 90 * 24 * 3600_000): {
  callWS: Hass["callWS"];
  calls: HassWsMessage[];
} {
  const calls: HassWsMessage[] = [];
  const changes: Record<string, number> = {
    [COUNT]: 4,
    [ENERGY]: 8,
    [BATHING]: 2,
    [COST]: 40,
  };
  const mock = vi.fn((msg: HassWsMessage) => {
    calls.push(msg);
    if (msg.type === "recorder/statistics_during_period") {
      // One row: its start serves both the first-statistic lookup and the
      // last-increase fallback, which needs a positive change.
      const id = (msg.statistic_ids as string[])[0];
      return Promise.resolve({
        [id]: [{ start: firsts, change: 1 }],
      });
    }
    if (msg.type === "recorder/statistic_during_period") {
      return Promise.resolve({ change: changes[msg.statistic_id as string] });
    }
    return Promise.resolve({});
  });
  return { callWS: mock as unknown as Hass["callWS"], calls };
}

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
  }
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const tiles = (card: SaunaCard): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const tile of card.shadowRoot!.querySelectorAll(".tile")) {
    out[norm(tile.querySelector(".k")?.textContent)] = norm(
      tile.querySelector(".v")?.textContent,
    );
  }
  return out;
};

describe("average and last-session items", () => {
  it("shows the average length, energy and cost over the chosen period", async () => {
    const ws = statsWS();
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: ["average_length", "average_energy", "average_cost"],
      average_period: "month",
      cost_entities: { total: COST },
    } as Partial<SaunaCardConfig>);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass(ws.callWS);
    await settle(card);
    const shown = tiles(card);
    // length 2 h / 4 = 30 min, energy 8 / 4 = 2 kWh, cost 40 / 4 = 10
    expect(shown["Average session length"]).toBe("30 min");
    expect(shown["Average session energy"]).toBe("2.0 kWh");
    expect(shown["Average session cost"]).toBe("10");
    // Both series are older than the month, so the month itself is requested.
    const change = ws.calls.find(
      (m) =>
        m.type === "recorder/statistic_during_period" &&
        m.statistic_id === COUNT,
    )!;
    expect(change.calendar).toEqual({ period: "month" });
    expect(change.fixed_period).toBeUndefined();
  });

  it("says since when when the common window starts after the period", async () => {
    const ws = statsWS();
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: ["average_energy"],
    } as Partial<SaunaCardConfig>);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass(ws.callWS);
    await settle(card);
    // With no period chosen the window is set by the series: the date is
    // offered to screen readers and as a tooltip, not shown.
    expect(card.shadowRoot!.querySelector(".tile .note")).toBeNull();
    expect(
      norm(card.shadowRoot!.querySelector(".tile .sr")?.textContent),
    ).toMatch(/^since /);
  });

  it("shows an average in the badge", async () => {
    const ws = statsWS();
    const badge = new SaunaBadge();
    badge.setConfig({
      type: "custom:sauna-badge",
      content: "single",
      single_item: "average_energy",
    } as Partial<SaunaBadgeConfig>);
    document.body.appendChild(badge);
    mounted.push(badge);
    badge.hass = makeHass(ws.callWS);
    await settle(badge);
    expect(norm(badge.shadowRoot?.querySelector(".val")?.textContent)).toBe(
      "2.0kWh",
    );
  });

  it("shows the last session times from the last-session sensor", async () => {
    const ws = statsWS();
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: ["last_session_start", "last_session_end"],
    } as Partial<SaunaCardConfig>);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass(ws.callWS);
    await settle(card);
    const shown = tiles(card);
    expect(shown["Last session start"]).toMatch(/^~/);
    expect(shown["Last session end"]).toMatch(/^~/);
  });

  describe("the since note", () => {
    const T = new Date(2026, 5, 17, 12).getTime();
    const hour = 3600_000;
    const day = 24 * hour;
    const cases: Array<
      [string, "total" | "month" | undefined, number, "none" | "visible" | "sr"]
    > = [
      ["total", undefined, T - 90 * day, "sr"],
      ["period with full history", "month", T - 90 * day, "none"],
      ["period with short history", "month", T - 3 * hour, "visible"],
    ];
    for (const [name, period, firsts, kind] of cases) {
      for (const where of ["card", "badge"] as const) {
        it(`${where}: ${name}`, async () => {
          vi.useFakeTimers({ now: T, toFake: ["Date"] });
          try {
            const ws = statsWS(firsts);
            const config = {
              average_period: period,
              ...(where === "card"
                ? { dashboard_tiles: ["average_energy"] }
                : { content: "single", single_item: "average_energy" }),
            };
            let note: Element | null | undefined;
            let sr: Element | null | undefined;
            let title: string | null | undefined;
            if (where === "card") {
              const card = new SaunaCard();
              card.setConfig({
                type: "custom:sauna-card",
                ...config,
              } as Partial<SaunaCardConfig>);
              document.body.appendChild(card);
              mounted.push(card);
              card.hass = makeHass(ws.callWS);
              await settle(card);
              note = card.shadowRoot!.querySelector(".tile .note");
              sr = card.shadowRoot!.querySelector(".tile .sr");
              title = card
                .shadowRoot!.querySelector(".tile .v")
                ?.getAttribute("title");
            } else {
              const badge = new SaunaBadge();
              badge.setConfig({
                type: "custom:sauna-badge",
                ...config,
              } as Partial<SaunaBadgeConfig>);
              document.body.appendChild(badge);
              mounted.push(badge);
              badge.hass = makeHass(ws.callWS);
              await settle(badge);
              note = badge.shadowRoot!.querySelector(".seg .note");
              sr = badge.shadowRoot!.querySelector(".seg .sr");
              title = badge
                .shadowRoot!.querySelector(".seg")
                ?.getAttribute("title");
            }
            if (kind === "visible") {
              expect(norm(note?.textContent)).toMatch(/^since /);
              expect(sr).toBeNull();
            } else if (kind === "sr") {
              expect(note).toBeNull();
              expect(norm(sr?.textContent)).toMatch(/^since /);
              expect(title).toMatch(/^since /);
            } else {
              expect(note).toBeNull();
              expect(sr).toBeNull();
              expect(title).toBeNull();
            }
          } finally {
            vi.useRealTimers();
          }
        });
      }
    }
  });

  it("offers the average period in the editors only when an average is picked", () => {
    const cardEditor = new SaunaCardEditor();
    cardEditor.hass = makeHass();
    cardEditor.setConfig({ type: "custom:sauna-card" });
    const names = (e: SaunaCardEditor): string[] =>
      (
        e as unknown as {
          _schema(): Array<{ name: string }>;
        }
      )
        ._schema()
        .map((f) => f.name);
    expect(names(cardEditor)).not.toContain("average_period");
    cardEditor.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: ["average_energy"],
    });
    expect(names(cardEditor)).toContain("average_period");

    const badgeEditor = new SaunaBadgeEditor();
    badgeEditor.hass = makeHass();
    badgeEditor.setConfig({ type: "custom:sauna-badge" });
    const badgeNames = (): string[] =>
      (
        badgeEditor as unknown as {
          _schema(): Array<{ name: string }>;
        }
      )
        ._schema()
        .map((f) => f.name);
    expect(badgeNames()).not.toContain("average_period");
    badgeEditor.setConfig({
      type: "custom:sauna-badge",
      content: "single",
      single_item: "average_cost",
    });
    expect(badgeNames()).toContain("average_period");
  });
});
