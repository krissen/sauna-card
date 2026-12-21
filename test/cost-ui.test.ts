import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  SaunaBadgeConfig,
  SaunaCardConfig,
} from "../src/types";

// A Harvia device plus cost sensors that are NOT in the entity registry and
// belong to no device (their script creates them): the card must read them by
// entity id alone.
const DEVICE = "d1";
const REG: Record<string, [string, string]> = {
  "climate.thermostat": ["harvia_sauna", "thermostat"],
  "switch.power": ["harvia_sauna", "power"],
  "sensor.cur": ["harvia_sauna", "current_temperature"],
  "sensor.tgt": ["harvia_sauna", "target_temperature"],
};

const TOTAL = "sensor.sauna_cost_total";
const START = "sensor.sauna_cost_start";
const MONTH = "sensor.sauna_cost_month";

interface SensorSpec {
  state: string;
  unit?: string;
}

function makeHass(
  opts: {
    callWS?: Hass["callWS"];
    sensors?: Record<string, SensorSpec>;
    power?: string;
    currency?: string;
    timeZone?: string;
  } = {},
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
  const states: Record<string, HassEntityState> = {};
  const base: Record<string, string> = {
    "climate.thermostat": opts.power === "on" ? "heat" : "off",
    "switch.power": opts.power ?? "off",
    "sensor.cur": "60",
    "sensor.tgt": "90",
  };
  for (const [id, state] of Object.entries(base)) {
    states[id] = { entity_id: id, state, attributes: {} };
  }
  for (const [id, spec] of Object.entries(opts.sensors ?? {})) {
    states[id] = {
      entity_id: id,
      state: spec.state,
      attributes: spec.unit ? { unit_of_measurement: spec.unit } : {},
    };
  }
  return {
    states,
    entities,
    devices: { [DEVICE]: { id: DEVICE, name: "Bastu" } },
    locale: { language: "sv" },
    config: {
      ...(opts.currency ? { currency: opts.currency } : {}),
      ...(opts.timeZone ? { time_zone: opts.timeZone } : {}),
    },
    callWS: opts.callWS,
  } as unknown as Hass;
}

/** A callWS whose answers the test resolves, in any order. Message types in
 * `auto` answer immediately (e.g. the card's graph history), so the pending
 * list holds only the calls under test. */
function deferredWS(auto: Record<string, unknown> = {}): {
  callWS: Hass["callWS"];
  resolve: (i: number, value: unknown) => void;
  reject: (i: number, err: unknown) => void;
  calls: () => number;
} {
  const pending: Array<{
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  }> = [];
  const mock = vi.fn((msg: { type: string }) =>
    msg.type in auto
      ? Promise.resolve(auto[msg.type])
      : new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
  );
  return {
    callWS: mock as unknown as Hass["callWS"],
    resolve: (i, value) => pending[i].resolve(value),
    reject: (i, err) => pending[i].reject(err),
    calls: () => pending.length,
  };
}

/** Let async work settle and the element re-render. */
async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.useRealTimers();
});

async function mountCard(
  config: Partial<SaunaCardConfig>,
  hass: Hass,
): Promise<SaunaCard> {
  const card = new SaunaCard();
  card.setConfig({ type: "custom:sauna-card", ...config });
  document.body.appendChild(card);
  mounted.push(card);
  card.hass = hass;
  await card.updateComplete;
  return card;
}

async function mountBadge(
  config: Partial<SaunaBadgeConfig>,
  hass: Hass,
): Promise<SaunaBadge> {
  const badge = new SaunaBadge();
  badge.setConfig({ type: "custom:sauna-badge", ...config });
  document.body.appendChild(badge);
  mounted.push(badge);
  badge.hass = hass;
  await badge.updateComplete;
  return badge;
}

/** Intl may use a non-breaking space before the unit; compare with plain ones. */
const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// The rendered content only (the shadow root also holds the style sheet).
const badgeText = (badge: SaunaBadge): string =>
  norm(badge.shadowRoot?.querySelector(".b")?.textContent);
const tileValues = (card: SaunaCard): string[] =>
  [...(card.shadowRoot?.querySelectorAll(".tile .v") ?? [])].map((el) =>
    norm(el.textContent),
  );

const costConfig = (
  extra: Partial<SaunaCardConfig> = {},
): Partial<SaunaCardConfig> => ({
  cost_entities: { start: START, total: TOTAL },
  dashboard_tiles: ["cost_start", "cost_month", "cost_total"],
  ...extra,
});

describe("cost items in the card", () => {
  it("rejects wrong-typed cost options", () => {
    const card = new SaunaCard();
    for (const bad of [
      { cost_entities: [] },
      { cost_entities: { month: 1 } },
      { show_start_cost: "yes" },
      { show_cost_currency: 1 },
      { cost_currency: 1 },
      { cost_decimals: 1.5 },
      { cost_decimals: -1 },
    ]) {
      expect(() =>
        card.setConfig({ type: "custom:sauna-card", ...bad }),
      ).toThrow();
    }
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        cost_entities: { month: MONTH },
        show_start_cost: false,
        show_cost_currency: false,
        cost_currency: "SEK",
        cost_decimals: 2,
      }),
    ).not.toThrow();
  });

  it("renders cost tiles and fills a period once statistics answer", async () => {
    const ws = deferredWS({ "history/history_during_period": {} });
    const card = await mountCard(
      costConfig(),
      makeHass({
        callWS: ws.callWS,
        sensors: {
          [TOTAL]: { state: "100", unit: "SEK" },
          [START]: { state: "25", unit: "SEK" },
        },
      }),
    );
    // The period tile waits for the statistics answer (never a made-up 0):
    // a user list shows it as a dash meanwhile.
    expect(tileValues(card)).toEqual(["25 kr", "—", "100 kr"]);
    expect(ws.calls()).toBe(1);
    ws.resolve(0, { change: 7 });
    await settle(card);
    expect(tileValues(card)).toEqual(["25 kr", "7 kr", "100 kr"]);
  });

  it("opens more-info for the sensor behind each cost tile", async () => {
    const ws = deferredWS({ "history/history_during_period": {} });
    const card = await mountCard(
      costConfig(),
      makeHass({
        callWS: ws.callWS,
        sensors: {
          [TOTAL]: { state: "100", unit: "SEK" },
          [START]: { state: "25", unit: "SEK" },
        },
      }),
    );
    ws.resolve(0, { change: 7 });
    await settle(card);
    const events: string[] = [];
    card.addEventListener("hass-more-info", (e) =>
      events.push((e as CustomEvent).detail.entityId),
    );
    const tiles = card.shadowRoot!.querySelectorAll<HTMLElement>(".tile.mi");
    expect(tiles.length).toBe(3);
    tiles[0].click(); // start → its own sensor
    tiles[1].click(); // month → the total, whose statistics it came from
    expect(events).toEqual([START, TOTAL]);
  });

  it("shows the start cost on the start button, and not while running", async () => {
    const ws = deferredWS({ "history/history_during_period": {} });
    const hass = makeHass({
      callWS: ws.callWS,
      sensors: { [START]: { state: "25", unit: "SEK" } },
    });
    const card = await mountCard(
      { cost_entities: { start: START }, dashboard_tiles: [] },
      hass,
    );
    const btn = card.shadowRoot!.querySelector(".cta button")!;
    expect(btn.classList.contains("with-cost")).toBe(true);
    expect(norm(btn.querySelector(".cost")?.textContent)).toBe("(25 kr)");
    expect(btn.textContent).toContain("Starta bastu");
    // label, a single spacing element, amount: the free width is split 5:2:5
    // (the middle gap is half of the sides' pair), not 1:1:1.
    const kids = [...btn.children] as HTMLElement[];
    expect(kids.map((el) => el.className)).toEqual(["", "cta-gap", "cost"]);
    expect(kids[1].getAttribute("aria-hidden")).toBe("true");
    // Running: the button stops the sauna, so no cost is shown on it.
    card.hass = makeHass({
      power: "on",
      sensors: { [START]: { state: "25", unit: "SEK" } },
    });
    await card.updateComplete;
    const btn2 = card.shadowRoot!.querySelector(".cta button")!;
    expect(btn2.textContent?.trim()).toBe("Stäng av");
    expect(btn2.querySelector(".cost")).toBeNull();
  });

  // The start cost is only looked up when something shows it: the button in
  // the main area, or a cost_start tile. Matrix {show_main off, on} x {tile
  // selected, not selected}.
  const startValue = (card: SaunaCard) =>
    (
      card as unknown as {
        _costs: { snapshot: { costs: Record<string, { text: string }> } };
      }
    )._costs.snapshot.costs.start;

  it("show_main off, cost_start not selected: no start cost is looked up", async () => {
    const card = await mountCard(
      {
        cost_entities: { start: START },
        dashboard_tiles: [],
        show_main: false,
      },
      makeHass({ sensors: { [START]: { state: "25", unit: "SEK" } } }),
    );
    expect(startValue(card)).toBeUndefined();
    expect(card.shadowRoot!.querySelector(".cost")).toBeNull();
  });

  it("show_main off, cost_start selected: the tile shows it", async () => {
    const card = await mountCard(
      {
        cost_entities: { start: START },
        dashboard_tiles: ["cost_start"],
        show_main: false,
      },
      makeHass({ sensors: { [START]: { state: "25", unit: "SEK" } } }),
    );
    expect(tileValues(card)).toEqual(["25 kr"]);
    expect(card.shadowRoot!.querySelector(".cta")).toBeNull();
  });

  it("show_main on, cost_start not selected: the button shows it", async () => {
    const card = await mountCard(
      { cost_entities: { start: START }, dashboard_tiles: [] },
      makeHass({ sensors: { [START]: { state: "25", unit: "SEK" } } }),
    );
    expect(norm(startValue(card)?.text)).toBe("25 kr");
    expect(norm(card.shadowRoot!.querySelector(".cost")?.textContent)).toBe(
      "(25 kr)",
    );
  });

  it("show_main on, cost_start selected: both show it", async () => {
    const card = await mountCard(
      { cost_entities: { start: START }, dashboard_tiles: ["cost_start"] },
      makeHass({ sensors: { [START]: { state: "25", unit: "SEK" } } }),
    );
    expect(tileValues(card)).toEqual(["25 kr"]);
    expect(norm(card.shadowRoot!.querySelector(".cost")?.textContent)).toBe(
      "(25 kr)",
    );
  });

  it("honours show_start_cost: false", async () => {
    const card = await mountCard(
      {
        cost_entities: { start: START },
        dashboard_tiles: [],
        show_start_cost: false,
      },
      makeHass({ sensors: { [START]: { state: "25", unit: "SEK" } } }),
    );
    const btn = card.shadowRoot!.querySelector(".cta button")!;
    expect(btn.querySelector(".cost")).toBeNull();
    expect(btn.querySelector(".cta-gap")).toBeNull();
    expect(btn.classList.contains("with-cost")).toBe(false);
    expect(btn.textContent?.trim()).toBe("Starta bastu");
  });

  it.each(["status-dashboard", "thermostat-hero", "compact"] as const)(
    "shows the start cost in the %s layout's button",
    async (layout) => {
      const card = await mountCard(
        {
          layout,
          cost_entities: { start: START },
          dashboard_tiles: [],
          hero_items: [],
        },
        makeHass({ sensors: { [START]: { state: "25", unit: "SEK" } } }),
      );
      const btn = card.shadowRoot!.querySelector(".cta button")!;
      expect(norm(btn.querySelector(".cost")?.textContent)).toBe("(25 kr)");
    },
  );

  it("hides the button cost when the start sensor is unavailable", async () => {
    const card = await mountCard(
      { cost_entities: { start: START }, dashboard_tiles: [] },
      makeHass({ sensors: { [START]: { state: "unavailable" } } }),
    );
    const btn = card.shadowRoot!.querySelector(".cta button")!;
    expect(btn.querySelector(".cost")).toBeNull();
  });

  it("formats the button cost with the cost options", async () => {
    const hass = makeHass({
      sensors: { [START]: { state: "25", unit: "SEK" } },
    });
    const card = await mountCard(
      {
        cost_entities: { start: START },
        dashboard_tiles: [],
        cost_decimals: 2,
      },
      hass,
    );
    let btn = card.shadowRoot!.querySelector(".cta button")!;
    expect(norm(btn.querySelector(".cost")?.textContent)).toBe("(25,00 kr)");
    card.setConfig({
      type: "custom:sauna-card",
      cost_entities: { start: START },
      dashboard_tiles: [],
      show_cost_currency: false,
    });
    await card.updateComplete;
    btn = card.shadowRoot!.querySelector(".cta button")!;
    expect(norm(btn.querySelector(".cost")?.textContent)).toBe("(25)");
    card.setConfig({
      type: "custom:sauna-card",
      cost_entities: { start: START },
      dashboard_tiles: [],
      cost_currency: "mynt",
    });
    await card.updateComplete;
    btn = card.shadowRoot!.querySelector(".cta button")!;
    expect(norm(btn.querySelector(".cost")?.textContent)).toBe("(25 mynt)");
  });

  it("reconnects: periods show and update again after disconnect/connect", async () => {
    const ws = deferredWS({ "history/history_during_period": {} });
    const hass = makeHass({
      callWS: ws.callWS,
      sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
    });
    const card = await mountCard(
      {
        cost_entities: { total: TOTAL },
        dashboard_tiles: ["cost_month"],
      },
      hass,
    );
    ws.resolve(0, { change: 7 });
    await settle(card);
    expect(tileValues(card)).toEqual(["7 kr"]);

    card.remove(); // disconnectedCallback disposes the cost controller
    document.body.appendChild(card); // connectedCallback revives it and updates
    await card.updateComplete;
    // No new hass, no new config: the readouts are still synced again, and the
    // old amount is not kept while the refetch is out.
    expect(ws.calls()).toBe(2);
    expect(tileValues(card)).toEqual(["—"]);
    ws.resolve(1, { change: 9 });
    await settle(card);
    expect(tileValues(card)).toEqual(["9 kr"]);
    expect(card.isUpdatePending).toBe(false); // no update loop
  });

  it("does not loop or refetch for repeated updates with the same values", async () => {
    const ws = deferredWS({ "history/history_during_period": {} });
    const card = await mountCard(
      { cost_entities: { total: TOTAL }, dashboard_tiles: ["cost_month"] },
      makeHass({
        callWS: ws.callWS,
        sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
      }),
    );
    ws.resolve(0, { change: 7 });
    await settle(card);
    for (let i = 0; i < 5; i++) {
      card.hass = makeHass({
        callWS: ws.callWS,
        sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
      });
      await card.updateComplete;
      expect(card.isUpdatePending).toBe(false);
    }
    expect(ws.calls()).toBe(1); // same values: no extra request
  });

  it("syncs an own period sensor again on reconnect (no request)", async () => {
    const card = await mountCard(
      { cost_entities: { month: MONTH }, dashboard_tiles: ["cost_month"] },
      makeHass({ sensors: { [MONTH]: { state: "12", unit: "SEK" } } }),
    );
    expect(tileValues(card)).toEqual(["12 kr"]);
    card.remove();
    document.body.appendChild(card);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["12 kr"]); // fresh sync, no fetch
  });

  it("syncs cost items when the configuration changes", async () => {
    const card = await mountCard(
      { cost_entities: { month: MONTH }, dashboard_tiles: ["humidity"] },
      makeHass({ sensors: { [MONTH]: { state: "12", unit: "SEK" } } }),
    );
    expect(tileValues(card)).toEqual(["—"]);
    card.setConfig({
      type: "custom:sauna-card",
      cost_entities: { month: MONTH },
      dashboard_tiles: ["cost_month"],
    });
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["12 kr"]);
  });

  it("removes a period's amount on an empty answer, and brings it back", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 17, 12));
    const ws = deferredWS({ "history/history_during_period": {} });
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      cost_entities: { total: TOTAL },
      dashboard_tiles: ["cost_month"],
    });
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass({
      callWS: ws.callWS,
      sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
    });
    await card.updateComplete;
    ws.resolve(0, { change: 7 });
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["7 kr"]);

    // The total moves; the new answer is successful but has no amount.
    card.hass = makeHass({
      callWS: ws.callWS,
      sensors: { [TOTAL]: { state: "120", unit: "SEK" } },
    });
    await card.updateComplete;
    await vi.advanceTimersByTimeAsync(10_000); // request throttle
    ws.resolve(1, { change: null });
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["—"]); // never the old amount

    card.hass = makeHass({
      callWS: ws.callWS,
      sensors: { [TOTAL]: { state: "130", unit: "SEK" } },
    });
    await card.updateComplete;
    await vi.advanceTimersByTimeAsync(10_000);
    ws.resolve(2, { change: 12 });
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["12 kr"]);
  });

  it("hides a period when the month shifts, even if the refetch fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 30, 23, 59, 30));
    const ws = deferredWS({ "history/history_during_period": {} });
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      cost_entities: { total: TOTAL },
      dashboard_tiles: ["cost_month"],
    });
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass({
      callWS: ws.callWS,
      sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
    });
    await card.updateComplete;
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["5 kr"]);

    // Cross the month boundary with no hass update: the periodic revalidation
    // notices it, drops the amount and redraws.
    vi.setSystemTime(new Date(2026, 6, 1, 0, 4, 30));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["—"]);

    ws.reject(1, new Error("boom"));
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["—"]); // never the old month's 5 kr
  });

  it("hides a period when the shift happens in Home Assistant's time zone", async () => {
    vi.useFakeTimers();
    // Sunday afternoon in Stockholm, but already Monday in Auckland.
    vi.setSystemTime(new Date("2026-06-21T11:30:00Z"));
    const ws = deferredWS({ "history/history_during_period": {} });
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      cost_entities: { total: TOTAL },
      dashboard_tiles: ["cost_week"],
    });
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass({
      callWS: ws.callWS,
      timeZone: "Pacific/Auckland",
      sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
    });
    await card.updateComplete;
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["5 kr"]);

    // 12:30Z: Monday 00:30 in Auckland, still Sunday in the browser's zone.
    vi.setSystemTime(new Date("2026-06-21T12:30:00Z"));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["—"]);
    ws.reject(1, new Error("boom"));
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(tileValues(card)).toEqual(["—"]);
  });
});

describe("cost items in the badge", () => {
  it("rejects wrong-typed cost options", () => {
    const badge = new SaunaBadge();
    for (const bad of [
      { cost_entities: [] },
      { cost_entities: { month: 1 } },
      { show_cost_currency: 1 },
      { cost_currency: 1 },
      { cost_decimals: 1.5 },
    ]) {
      expect(() =>
        badge.setConfig({ type: "custom:sauna-badge", ...bad }),
      ).toThrow();
    }
    expect(() =>
      badge.setConfig({
        type: "custom:sauna-badge",
        cost_entities: { month: MONTH },
        show_cost_currency: false,
        cost_currency: "SEK",
        cost_decimals: 2,
      }),
    ).not.toThrow();
  });

  it("shows a cost item in single content from statistics", async () => {
    const ws = deferredWS({ "history/history_during_period": {} });
    const badge = await mountBadge(
      {
        content: "single",
        single_item: "cost_month",
        cost_entities: { total: TOTAL },
      },
      makeHass({
        callWS: ws.callWS,
        sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
      }),
    );
    ws.resolve(0, { change: 7 });
    await settle(badge);
    expect(badgeText(badge)).toContain("7 kr");
  });

  it("shows cost items in row content and hides the ones without a source", async () => {
    const ws = deferredWS({ "history/history_during_period": {} });
    const badge = await mountBadge(
      {
        content: "row",
        items: ["cost_start", "cost_month"],
        cost_entities: { start: START, total: TOTAL },
      },
      makeHass({
        callWS: ws.callWS,
        sensors: {
          [TOTAL]: { state: "100", unit: "SEK" },
          [START]: { state: "25", unit: "SEK" },
        },
      }),
    );
    ws.resolve(0, { change: 7 });
    await settle(badge);
    const text = badgeText(badge);
    expect(text).toContain("25 kr");
    expect(text).toContain("7 kr");
  });

  it("shows a dash, not a zero, for an unavailable cost", async () => {
    const badge = await mountBadge(
      {
        content: "single",
        single_item: "cost_month",
        cost_entities: { month: MONTH },
      },
      makeHass({ sensors: { [MONTH]: { state: "unavailable" } } }),
    );
    expect(badgeText(badge)).toContain("—");
    expect(badgeText(badge)).not.toContain("0");
  });

  it("reconnects: periods show and update again after disconnect/connect", async () => {
    const ws = deferredWS({ "history/history_during_period": {} });
    const hass = makeHass({
      callWS: ws.callWS,
      sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
    });
    const badge = await mountBadge(
      {
        content: "single",
        single_item: "cost_month",
        cost_entities: { total: TOTAL },
      },
      hass,
    );
    ws.resolve(0, { change: 7 });
    await settle(badge);
    expect(badgeText(badge)).toContain("7 kr");

    badge.remove();
    document.body.appendChild(badge); // no new hass or config afterwards
    await badge.updateComplete;
    expect(ws.calls()).toBe(2);
    ws.resolve(1, { change: 9 });
    await settle(badge);
    expect(badgeText(badge)).toContain("9 kr");
    expect(badge.isUpdatePending).toBe(false);
  });

  it("syncs cost items when the configuration changes", async () => {
    const badge = await mountBadge(
      {
        content: "single",
        single_item: "status",
        cost_entities: { month: MONTH },
      },
      makeHass({ sensors: { [MONTH]: { state: "12", unit: "SEK" } } }),
    );
    expect(badgeText(badge)).not.toContain("12 kr");
    badge.setConfig({
      type: "custom:sauna-badge",
      content: "single",
      single_item: "cost_month",
      cost_entities: { month: MONTH },
    });
    await badge.updateComplete;
    expect(badgeText(badge)).toContain("12 kr");
  });

  it("reconnects with an own period sensor: shows it again, no request", async () => {
    const badge = await mountBadge(
      {
        content: "single",
        single_item: "cost_month",
        cost_entities: { month: MONTH },
      },
      makeHass({ sensors: { [MONTH]: { state: "12", unit: "SEK" } } }),
    );
    expect(badgeText(badge)).toContain("12 kr");
    badge.remove();
    document.body.appendChild(badge);
    await badge.updateComplete;
    expect(badgeText(badge)).toContain("12 kr");
    expect(badge.isUpdatePending).toBe(false);
  });

  it("does not loop or refetch for repeated updates with the same values", async () => {
    const ws = deferredWS();
    const badge = await mountBadge(
      {
        content: "single",
        single_item: "cost_month",
        cost_entities: { total: TOTAL },
      },
      makeHass({
        callWS: ws.callWS,
        sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
      }),
    );
    ws.resolve(0, { change: 7 });
    await settle(badge);
    for (let i = 0; i < 5; i++) {
      badge.hass = makeHass({
        callWS: ws.callWS,
        sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
      });
      await badge.updateComplete;
      expect(badge.isUpdatePending).toBe(false);
    }
    expect(ws.calls()).toBe(1);
  });

  it("hides a period when the week shifts, even if the refetch fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 21, 23, 59, 30)); // Sunday
    const ws = deferredWS();
    const badge = new SaunaBadge();
    badge.setConfig({
      type: "custom:sauna-badge",
      content: "single",
      single_item: "cost_week",
      cost_entities: { total: TOTAL },
    });
    document.body.appendChild(badge);
    mounted.push(badge);
    badge.hass = makeHass({
      callWS: ws.callWS,
      sensors: { [TOTAL]: { state: "100", unit: "SEK" } },
    });
    await badge.updateComplete;
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    await badge.updateComplete;
    expect(badgeText(badge)).toContain("5 kr");

    vi.setSystemTime(new Date(2026, 5, 22, 0, 4, 30)); // Monday
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await badge.updateComplete;
    expect(badgeText(badge)).not.toContain("5 kr");
    expect(badgeText(badge)).not.toContain("0");

    ws.reject(1, new Error("boom"));
    await vi.advanceTimersByTimeAsync(0);
    await badge.updateComplete;
    expect(badgeText(badge)).not.toContain("5 kr");
  });
});
