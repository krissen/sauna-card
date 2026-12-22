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

// What the rendered card and badge show for the user's time format and time
// zone, in the ready time, the graph axis, the last session's start and the
// average's date.

const T = new Date(2026, 5, 17, 12).getTime(); // Wednesday noon, local
const BROWSER = Intl.DateTimeFormat().resolvedOptions().timeZone;
const SERVER = BROWSER === "UTC" ? "Pacific/Auckland" : "UTC";

const READY = "sensor.ready";
const READY_AT = Date.parse("2026-06-17T20:05:00Z");

const REG: Record<string, [string, string]> = {
  "climate.thermostat": ["harvia_sauna", "thermostat"],
  "switch.power": ["harvia_sauna", "power"],
  "sensor.cur": ["harvia_sauna", "current_temperature"],
  "sensor.tgt": ["harvia_sauna", "target_temperature"],
  "sensor.records": ["harvia_sauna", "records"],
  "sensor.energy": ["harvia_sauna", "energy"],
  "sensor.last_duration": ["harvia_sauna", "last_session_duration"],
  [READY]: ["harvia_sauna", "ready_at"],
};
const COUNT = "sensor.records";
const POWER = "switch.power";
const COST = "sensor.cost_total";

interface Locale {
  name: string;
  language: string;
  time_format?: string;
  time_zone?: string;
}

const LOCALES: Locale[] = [
  { name: "sv, 12 hour", language: "sv", time_format: "12" },
  { name: "en, 24 hour", language: "en", time_format: "24" },
  {
    name: "en, 24 hour, server zone",
    language: "en",
    time_format: "24",
    time_zone: "server",
  },
  {
    name: "en, 12 hour, local zone",
    language: "en",
    time_format: "12",
    time_zone: "local",
  },
];

/** The card's language for a case: the HA language. */
const lang = (l: Locale): string => l.language;

/** HA's rules, written out. */
function amPm(l: Locale): boolean {
  if (l.time_format === "12") return true;
  if (l.time_format === "24") return false;
  return !!new Intl.DateTimeFormat(l.language, {
    hour: "numeric",
  }).resolvedOptions().hour12;
}
function zone(l: Locale): string {
  if (l.time_zone === "local" && BROWSER) return BROWSER;
  return SERVER;
}
function clock(l: Locale, t: number): string {
  return new Intl.DateTimeFormat(lang(l), {
    hour: amPm(l) ? "numeric" : "2-digit",
    minute: "2-digit",
    hourCycle: amPm(l) ? "h12" : "h23",
    timeZone: zone(l),
  }).format(t);
}
function date(l: Locale, t: number): string {
  const sameYear =
    new Intl.DateTimeFormat("en", {
      timeZone: zone(l),
      year: "numeric",
    }).format(t) ===
    new Intl.DateTimeFormat("en", {
      timeZone: zone(l),
      year: "numeric",
    }).format(Date.now());
  return new Intl.DateTimeFormat(lang(l), {
    timeZone: zone(l),
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(t);
}

function makeHass(l: Locale, callWS?: Hass["callWS"]): Hass {
  const base: Record<string, string> = {
    "climate.thermostat": "heat",
    [POWER]: "on",
    "sensor.cur": "60",
    "sensor.tgt": "90",
    [COUNT]: "10",
    "sensor.energy": "500",
    "sensor.last_duration": "30",
    [READY]: new Date(READY_AT).toISOString(),
    [COST]: "100",
  };
  const states: Record<string, HassEntityState> = {};
  for (const [id, state] of Object.entries(base)) {
    states[id] = { entity_id: id, state, attributes: {} };
  }
  states[POWER].last_changed = new Date(T - 7200_000).toISOString();
  states["climate.thermostat"].attributes = { hvac_action: "heating" };
  const entities: Record<string, HassRegistryEntry> = {};
  for (const [id, [platform, translation_key]] of Object.entries(REG)) {
    entities[id] = {
      entity_id: id,
      platform,
      translation_key,
      device_id: "d1",
    };
  }
  return {
    states,
    entities,
    devices: { d1: { id: "d1", name: "Bastu" } },
    locale: {
      language: l.language,
      time_format: l.time_format,
      time_zone: l.time_zone,
    },
    config: { time_zone: SERVER },
    callWS,
  } as unknown as Hass;
}

/** Statistics: first rows at an old date, changes by id. */
function statsWS(): Hass["callWS"] {
  return vi.fn((msg: { type: string; statistic_ids?: string[] }) => {
    if (msg.type === "recorder/statistics_during_period") {
      const id = msg.statistic_ids![0];
      return Promise.resolve({
        [id]: [{ start: T - 90 * 24 * 3600_000, change: 1 }],
      });
    }
    if (msg.type === "recorder/statistic_during_period") {
      return Promise.resolve({ change: 1 });
    }
    return Promise.resolve({});
  }) as unknown as Hass["callWS"];
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
  }
}

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

async function mountCard(
  l: Locale,
  config: Partial<SaunaCardConfig>,
): Promise<SaunaCard> {
  const card = new SaunaCard();
  card.setConfig({ type: "custom:sauna-card", ...config });
  document.body.appendChild(card);
  mounted.push(card);
  card.hass = makeHass(l, statsWS());
  await settle(card);
  return card;
}

async function mountBadge(
  l: Locale,
  config: Partial<SaunaBadgeConfig>,
): Promise<SaunaBadge> {
  const badge = new SaunaBadge();
  badge.setConfig({ type: "custom:sauna-badge", ...config });
  document.body.appendChild(badge);
  mounted.push(badge);
  badge.hass = makeHass(l, statsWS());
  await settle(badge);
  return badge;
}

describe("the rendered times follow the user's settings", () => {
  for (const l of LOCALES) {
    it(`${l.name}: ready time in the tile and the badge`, async () => {
      vi.useFakeTimers({ now: T, toFake: ["Date"] });
      try {
        const card = await mountCard(l, { dashboard_tiles: ["ready_at"] });
        // Labels are localized, so the one configured tile is read by position.
        expect(
          norm(card.shadowRoot?.querySelector(".tile .v")?.textContent),
        ).toBe(clock(l, READY_AT));
        const badge = await mountBadge(l, {
          content: "single",
          single_item: "ready_at",
        });
        expect(norm(badge.shadowRoot?.querySelector(".val")?.textContent)).toBe(
          clock(l, READY_AT),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it(`${l.name}: graph axis`, async () => {
      vi.useFakeTimers({ now: T, toFake: ["Date"] });
      try {
        const card = new SaunaCard();
        card.setConfig({
          type: "custom:sauna-card",
        } as Partial<SaunaCardConfig>);
        document.body.appendChild(card);
        mounted.push(card);
        const hass = makeHass(l, statsWS());
        card.hass = hass;
        await settle(card);
        // A later sample gives the heat-up graph something to draw.
        vi.setSystemTime(T + 5 * 60_000);
        card.hass = makeHass(l, statsWS());
        await settle(card);
        const labels = [
          ...card.shadowRoot!.querySelectorAll(".graph-axis span"),
        ].map((el) => norm(el.textContent));
        expect(labels.length).toBeGreaterThan(0);
        // Every axis label is written in the user's format: a 12-hour label
        // carries a day marker, a 24-hour one does not.
        for (const label of labels) {
          const hasMarker = /[AP]\.?M\.?|em|fm/i.test(label);
          expect(hasMarker, `${label} (${l.name})`).toBe(amPm(l));
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it(`${l.name}: last session start and the average's date`, async () => {
      vi.useFakeTimers({ now: T, toFake: ["Date"] });
      try {
        const card = await mountCard(l, {
          dashboard_tiles: ["last_session_start", "average_energy"],
          cost_entities: { total: COST },
        });
        const tiles = [...card.shadowRoot!.querySelectorAll(".tile")];
        // Configured order: last session start, then the average.
        const start = norm(tiles[0]?.querySelector(".v")?.textContent);
        // Approximate here, and written with the user's clock.
        expect(start).toMatch(/^~/);
        expect(start).toContain(":");
        // The average's note carries a date in the user's language and zone.
        const note = norm(tiles[1]?.querySelector(".note, .sr")?.textContent);
        const since = { sv: "sedan", en: "since", fi: "alkaen", de: "seit" }[
          l.language
        ];
        expect(note).toBe(
          `${since} ${date(l, T - 90 * 24 * 3600_000 + 3600_000)}`,
        );
      } finally {
        vi.useRealTimers();
      }
    });
  }
});

describe("a planned preheat says which day it is", () => {
  const HOUR = 3600_000;
  /** The naive form Home Assistant's own time zone (SERVER) gives. */
  const naive = (t: number): string =>
    new Intl.DateTimeFormat("sv", {
      timeZone: SERVER,
      dateStyle: "short",
      timeStyle: "medium",
    }).format(t);

  for (const l of LOCALES) {
    const withDate = (t: number): string =>
      norm(`${date(l, t)} ${clock(l, t)}`);
    const today = (t: number): string => norm(clock(l, t));
    for (const [name, start, ready, startText, readyText] of [
      ["today", T + HOUR, T + 3 * HOUR, today, today],
      ["over midnight", T + HOUR, T + 26 * HOUR, today, withDate],
      ["tomorrow", T + 24 * HOUR, T + 26 * HOUR, withDate, withDate],
    ] as const) {
      it(`${l.name}: ${name}`, async () => {
        vi.useFakeTimers({ now: T, toFake: ["Date"] });
        const hass = makeHass(l, statsWS());
        for (const [id, key, state] of [
          ["datetime.next", "next_session", naive(ready)],
          ["sensor.start", "planned_start", new Date(start).toISOString()],
        ]) {
          hass.states[id] = { entity_id: id, state, attributes: {} };
          hass.entities![id] = {
            entity_id: id,
            platform: "harvia_sauna",
            translation_key: key,
            device_id: "d1",
          };
        }
        const card = new SaunaCard();
        card.setConfig({
          type: "custom:sauna-card",
          show_preheat: true,
          dashboard_tiles: ["planned_start"],
        } as Partial<SaunaCardConfig>);
        const badge = new SaunaBadge();
        badge.setConfig({
          type: "custom:sauna-badge",
          content: "single",
          single_item: "planned_start",
        } as Partial<SaunaBadgeConfig>);
        for (const el of [card, badge]) {
          document.body.appendChild(el);
          mounted.push(el);
          el.hass = hass;
          await settle(el);
        }
        const [readyBy, starts] = [
          ...card.shadowRoot!.querySelectorAll(".preheat-info > span"),
        ].map((el) => norm(el.textContent).replace(/^[^:]*: /, ""));
        expect(readyBy).toBe(readyText(ready));
        expect(starts).toBe(startText(start));
        expect(
          norm(card.shadowRoot!.querySelector(".tile .v")?.textContent),
        ).toBe(startText(start));
        expect(norm(badge.shadowRoot!.querySelector(".val")?.textContent)).toBe(
          startText(start),
        );
      });
    }
  }
});

describe("a locale chosen on the card", () => {
  const ITEMS = [
    "ready_at",
    "energy",
    "cost_total",
    "last_session_start",
    "average_energy",
    "average_cost",
  ];
  const values: Record<string, string> = {
    "sensor.energy": "1234.5",
    [COST]: "9876.54",
  };
  /** The card's and the badge's text under these HA settings and options. */
  async function shown(
    locale: Record<string, string>,
    options: Record<string, string>,
  ): Promise<{ card: string; badge: string }> {
    const elements = [new SaunaCard(), new SaunaBadge()] as const;
    elements[0].setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: ITEMS,
      table: true,
      cost_entities: { total: COST },
      cost_decimals: 2,
      ...options,
    });
    elements[1].setConfig({
      type: "custom:sauna-badge",
      content: "row",
      items: ITEMS,
      cost_entities: { total: COST },
      cost_decimals: 2,
      ...options,
    });
    const out: string[] = [];
    for (const el of elements) {
      const hass = makeHass(LOCALES[0], statsWS());
      hass.locale = { ...locale };
      hass.config = { ...hass.config, currency: "EUR" };
      for (const [id, v] of Object.entries(values)) hass.states[id].state = v;
      document.body.appendChild(el);
      mounted.push(el);
      el.hass = hass;
      await settle(el);
      const root = document.createElement("div");
      root.innerHTML = el.shadowRoot!.innerHTML;
      root.querySelectorAll("style").forEach((style) => style.remove());
      out.push(norm(root.textContent));
    }
    return { card: out[0], badge: out[1] };
  }
  // Settings that all disagree with the locales below.
  const OTHER = {
    language: "en-US",
    time_format: "12",
    number_format: "quote_decimal",
  };

  it("reads like Home Assistant set to that locale, everywhere", async () => {
    vi.useFakeTimers({ now: T, toFake: ["Date"] });
    const british = await shown(
      { language: "en-GB", time_format: "language", number_format: "language" },
      {},
    );
    expect(await shown(OTHER, { locale: "en-GB" })).toEqual(british);
    expect(await shown(OTHER, {})).not.toEqual(british);
  });

  it("leaves the texts in the card's language", async () => {
    vi.useFakeTimers({ now: T, toFake: ["Date"] });
    const out = await shown(OTHER, { language: "en", locale: "de-DE" });
    for (const text of [out.card, out.badge]) {
      expect(text).toMatch(/\d{2}:\d{2}/);
      expect(text).not.toMatch(/\d [AP]M/);
      expect(text).toContain("1.234,5");
      expect(text).toContain("9.876,54 €");
    }
    expect(out.card).toContain("Ready");
  });

  it("falls back to Home Assistant when the tag is not usable", async () => {
    vi.useFakeTimers({ now: T, toFake: ["Date"] });
    const plain = await shown(OTHER, {});
    for (const locale of ["", "auto", "en_GB", "xx-YY", "!"]) {
      expect(await shown(OTHER, { locale }), locale).toEqual(plain);
    }
  });
});
