import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  HassWsMessage,
  SaunaBadgeConfig,
  SaunaCardConfig,
  SaunaState,
} from "../src/types";

// Own sensors for sessions, energy and time: for every source and every own
// configuration, which sensor is queried, which value shows, and which sensor a
// tile opens.

const DEVICE = "d1";
const INTEGRATION = {
  records: "sensor.records",
  today: "sensor.today",
  week: "sensor.week",
  lifetime: "sensor.lifetime",
  energy: "sensor.energy",
  bathing: "sensor.bathing",
};
const OWN = {
  sessionsTotal: "sensor.own_sessions_total",
  sessionsMonth: "sensor.own_sessions_month",
  energyTotal: "sensor.own_energy_total",
  energyMonth: "sensor.own_energy_month",
  timeTotal: "sensor.own_time_total",
  timeMonth: "sensor.own_time_month",
};

type Source = "xenio" | "fenix" | "manual";
type OwnCase =
  | "none"
  | "total"
  | "period"
  | "both"
  | "totalUnavailable"
  | "periodUnavailable";

interface FamilySpec {
  name: string;
  configKey: "session_entities" | "energy_entities" | "time_entities";
  monthItem: string;
  monthLabel: string;
  entityKeyOfMonth: string;
  totalItem: string;
  totalLabel: string;
  integrationStatSource: string;
  ownTotal: string;
  ownMonth: string;
  /** Statistics change for the month and the total, and how they render. */
  monthAnswer: number;
  totalAnswer: number;
  monthShown: string;
  ownMonthShown: string;
  ownTotalShown: string;
  /** What the total tile shows with no own sensors (the integration's chain). */
  integrationTotal: Record<Source, string>;
  /** Every period item with its own-sensor map key, in catalog order. */
  periodCases: Array<[item: string, ownKey: string]>;
}

/** A sensor that exists but has no value: the "chosen but unavailable" case. */
const UNAVAILABLE_SENSOR = "sensor.own_unavailable";

/** English label of a period item, built from the family and the figure. */
const SUFFIX: Record<string, string> = {
  today: "today",
  week: "this week",
  month: "this month",
  year: "this year",
  "7d": "last 7 days",
  "30d": "last 30 days",
  "365d": "last 365 days",
  total: "in total",
};
const FAMILY_LABEL: Record<string, string> = {
  sessions: "Sessions",
  energy: "Energy",
  time: "Sauna time",
};
const labelFor = (family: FamilySpec, ownKey: string): string =>
  `${FAMILY_LABEL[family.name]} ${SUFFIX[ownKey]}`;

const FAMILIES: FamilySpec[] = [
  {
    name: "sessions",
    configKey: "session_entities",
    monthItem: "sessions_month",
    monthLabel: "Sessions this month",
    entityKeyOfMonth: "sessionsMonth",
    totalItem: "sessions_total",
    totalLabel: "Sessions in total",
    integrationStatSource: INTEGRATION.records,
    ownTotal: OWN.sessionsTotal,
    ownMonth: OWN.sessionsMonth,
    monthAnswer: 5,
    totalAnswer: 150,
    monthShown: "5",
    ownMonthShown: "7",
    ownTotalShown: "99",
    // Xenio and manual read the statistics; Fenix prefers its lifetime counter.
    integrationTotal: { xenio: "150", fenix: "100", manual: "150" },
    periodCases: [
      ["sessions", "today"],
      ["sessions_week", "week"],
      ["sessions_month", "month"],
      ["sessions_year", "year"],
      ["sessions_7d", "7d"],
      ["sessions_30d", "30d"],
      ["sessions_365d", "365d"],
      ["sessions_total", "total"],
    ],
  },
  {
    name: "energy",
    configKey: "energy_entities",
    monthItem: "energy_month",
    monthLabel: "Energy this month",
    entityKeyOfMonth: "energyMonth",
    totalItem: "energy_total",
    totalLabel: "Energy in total",
    integrationStatSource: INTEGRATION.energy,
    ownTotal: OWN.energyTotal,
    ownMonth: OWN.energyMonth,
    monthAnswer: 2,
    totalAnswer: 7,
    monthShown: "2.0 kWh",
    ownMonthShown: "3.0 kWh",
    ownTotalShown: "200.0 kWh",
    integrationTotal: { xenio: "7.0 kWh", fenix: "7.0 kWh", manual: "7.0 kWh" },
    periodCases: [
      ["energy_week", "week"],
      ["energy_month", "month"],
      ["energy_year", "year"],
      ["energy_7d", "7d"],
      ["energy_30d", "30d"],
      ["energy_365d", "365d"],
      ["energy_total", "total"],
    ],
  },
  {
    name: "time",
    configKey: "time_entities",
    monthItem: "time_month",
    monthLabel: "Sauna time this month",
    entityKeyOfMonth: "timeMonth",
    totalItem: "time_total",
    totalLabel: "Sauna time in total",
    integrationStatSource: INTEGRATION.bathing,
    ownTotal: OWN.timeTotal,
    ownMonth: OWN.timeMonth,
    monthAnswer: 1.5,
    totalAnswer: 0,
    monthShown: "1 h 30 min",
    ownMonthShown: "45 min",
    ownTotalShown: "10 h",
    integrationTotal: {
      xenio: "12 h 30 min",
      fenix: "12 h 30 min",
      manual: "12 h 30 min",
    },
    periodCases: [
      ["time_today", "today"],
      ["time_week", "week"],
      ["time_month", "month"],
      ["time_year", "year"],
      ["time_7d", "7d"],
      ["time_30d", "30d"],
      ["time_365d", "365d"],
      ["time_total", "total"],
    ],
  },
];

function makeHass(
  source: Source,
  ownCase: OwnCase,
  callWS?: Hass["callWS"],
): Hass {
  const monthOff = ownCase === "periodUnavailable";
  const totalOff = ownCase === "totalUnavailable";
  const reg: Record<string, [string, string]> = {
    "climate.thermostat": ["harvia_sauna", "thermostat"],
    "switch.power": ["harvia_sauna", "power"],
    "sensor.cur": ["harvia_sauna", "current_temperature"],
    "sensor.tgt": ["harvia_sauna", "target_temperature"],
    [INTEGRATION.records]: ["harvia_sauna", "records"],
    [INTEGRATION.today]: ["harvia_sauna", "sessions_today"],
    [INTEGRATION.week]: ["harvia_sauna", "sessions_week"],
    [INTEGRATION.energy]: ["harvia_sauna", "energy"],
    [INTEGRATION.bathing]: ["harvia_sauna", "total_bathing_hours"],
  };
  if (source === "fenix")
    reg[INTEGRATION.lifetime] = ["harvia_sauna", "total_sessions"];
  const st = (state: string, attributes: Record<string, unknown> = {}) =>
    ({ state, attributes }) as HassEntityState;
  const states: Record<string, HassEntityState> = {
    "climate.thermostat": st("off"),
    "switch.power": st("off"),
    "sensor.cur": st("60"),
    "sensor.tgt": st("90"),
    [INTEGRATION.records]: st("42"),
    [INTEGRATION.today]: st("1"),
    [INTEGRATION.week]: st("3"),
    [INTEGRATION.lifetime]: st("100"),
    [INTEGRATION.energy]: st("1234.5", { unit_of_measurement: "kWh" }),
    [INTEGRATION.bathing]: st("12.5", { unit_of_measurement: "h" }),
    [OWN.sessionsTotal]: st(totalOff ? "unavailable" : "99"),
    [OWN.sessionsMonth]: st(monthOff ? "unavailable" : "7"),
    [OWN.energyTotal]: st(totalOff ? "unavailable" : "200", {
      unit_of_measurement: "kWh",
    }),
    [OWN.energyMonth]: st(monthOff ? "unavailable" : "3", {
      unit_of_measurement: "kWh",
    }),
    [OWN.timeTotal]: st(totalOff ? "unavailable" : "10", {
      unit_of_measurement: "h",
    }),
    [OWN.timeMonth]: st(monthOff ? "unavailable" : "45", {
      unit_of_measurement: "min",
    }),
    [UNAVAILABLE_SENSOR]: st("unavailable"),
  };
  for (const id of Object.keys(states)) {
    states[id] = { ...states[id], entity_id: id };
  }
  const entities: Record<string, HassRegistryEntry> = {};
  for (const [id, [platform, translation_key]] of Object.entries(reg)) {
    entities[id] = {
      entity_id: id,
      platform,
      translation_key,
      device_id: DEVICE,
    };
  }
  return {
    states,
    entities,
    devices: {
      [DEVICE]: {
        id: DEVICE,
        name: "Bastu",
        model:
          source === "fenix" ? "FX10" : source === "xenio" ? "CX30" : undefined,
      },
    },
    locale: { language: "en" },
    callWS,
  } as unknown as Hass;
}

function cardConfig(
  source: Source,
  cheap: Partial<SaunaCardConfig> = {},
): Partial<SaunaCardConfig> {
  if (source !== "manual") return cheap;
  return {
    integration: "manual",
    entity_map: {
      thermostat: "climate.thermostat",
      power: "switch.power",
      currentTemperature: "sensor.cur",
      targetTemperature: "sensor.tgt",
      records: INTEGRATION.records,
      sessionsToday: INTEGRATION.today,
      sessionsWeek: INTEGRATION.week,
      energy: INTEGRATION.energy,
      totalBathingHours: INTEGRATION.bathing,
    },
    ...cheap,
  };
}

/** Answer the month and total statistics, keeping every message. */
function statsWS(
  month: number,
  total: number,
): { callWS: Hass["callWS"]; calls: HassWsMessage[] } {
  const calls: HassWsMessage[] = [];
  const mock = vi.fn((msg: HassWsMessage) => {
    if (msg.type !== "recorder/statistic_during_period")
      return Promise.resolve({});
    calls.push(msg);
    const period = (msg.calendar as { period?: string } | undefined)?.period;
    return Promise.resolve({ change: period === "month" ? month : total });
  });
  return { callWS: mock as unknown as Hass["callWS"], calls };
}

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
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
  await settle(card);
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
  await settle(badge);
  return badge;
}

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const tile = (card: SaunaCard, label: string): HTMLElement | undefined =>
  [...card.shadowRoot!.querySelectorAll<HTMLElement>(".tile")].find(
    (el) => norm(el.querySelector(".k")?.textContent) === label,
  );

const tileText = (card: SaunaCard, label: string): string | undefined => {
  const el = tile(card, label);
  return el ? norm(el.querySelector(".v")?.textContent) : undefined;
};

/** What a tap on the tile opens, or undefined when it is not clickable. */
function tapTile(card: SaunaCard, label: string): string | undefined {
  const el = tile(card, label);
  if (!el || !el.classList.contains("mi")) return undefined;
  const events: string[] = [];
  const listener = (e: Event) =>
    events.push((e as CustomEvent<{ entityId: string }>).detail.entityId);
  card.addEventListener("hass-more-info", listener);
  el.click();
  card.removeEventListener("hass-more-info", listener);
  return events[0];
}

const ownConfigFor = (
  family: FamilySpec,
  ownCase: OwnCase,
): Record<string, string> | undefined => {
  const own: Record<string, string> = {};
  if (
    ownCase === "total" ||
    ownCase === "both" ||
    ownCase === "totalUnavailable"
  ) {
    own.total = family.ownTotal;
  }
  if (
    ownCase === "period" ||
    ownCase === "both" ||
    ownCase === "periodUnavailable"
  ) {
    own.month = family.ownMonth;
  }
  return Object.keys(own).length ? own : undefined;
};

/** The expected state of one family/own-case on the card. */
function expected(family: FamilySpec, source: Source, ownCase: OwnCase) {
  switch (ownCase) {
    case "none":
      return {
        month: family.monthShown,
        total: family.integrationTotal[source],
        monthStat: family.integrationStatSource,
        monthTap: family.integrationStatSource,
      };
    case "total":
      return {
        month: family.monthShown,
        total: family.ownTotalShown,
        monthStat: family.ownTotal,
        monthTap: family.ownTotal,
      };
    case "period":
      return {
        month: family.ownMonthShown,
        total: family.integrationTotal[source],
        monthStat: undefined,
        monthTap: family.ownMonth,
      };
    case "both":
      return {
        month: family.ownMonthShown,
        total: family.ownTotalShown,
        monthStat: undefined,
        monthTap: family.ownMonth,
      };
    case "totalUnavailable":
      // The own total is still queried (its statistics may answer), but the
      // total tile itself has no value.
      return {
        month: family.monthShown,
        total: undefined,
        monthStat: family.ownTotal,
        monthTap: family.ownTotal,
      };
    case "periodUnavailable":
      // An unavailable own period sensor hides that tile, with no request.
      return {
        month: undefined,
        total: family.integrationTotal[source],
        monthStat: undefined,
        monthTap: undefined,
      };
  }
}

for (const family of FAMILIES) {
  describe(`${family.name}: own sensors`, () => {
    for (const source of ["xenio", "fenix", "manual"] as const) {
      for (const ownCase of [
        "none",
        "total",
        "period",
        "both",
        "totalUnavailable",
        "periodUnavailable",
      ] as const) {
        it(`${source} x ${ownCase}`, async () => {
          const ws = statsWS(family.monthAnswer, family.totalAnswer);
          const own = ownConfigFor(family, ownCase);
          const card = await mountCard(
            {
              dashboard_tiles: [family.monthItem, family.totalItem],
              [family.configKey]: own,
              ...cardConfig(source),
            },
            makeHass(source, ownCase, ws.callWS),
          );
          const want = expected(family, source, ownCase);
          expect(tileText(card, family.monthLabel), "month tile").toBe(
            want.month,
          );
          expect(tileText(card, family.totalLabel), "total tile").toBe(
            want.total,
          );
          // The month figure is only queried when it comes from statistics.
          const monthCalls = ws.calls.filter(
            (c) =>
              (c.calendar as { period?: string } | undefined)?.period ===
              "month",
          );
          if (want.monthStat === undefined) {
            expect(monthCalls, "no month request").toHaveLength(0);
          } else {
            expect(monthCalls.length).toBeGreaterThan(0);
            for (const c of monthCalls) {
              expect(c.statistic_id, "month statistic").toBe(want.monthStat);
            }
          }
          expect(tapTile(card, family.monthLabel), "month tap").toBe(
            want.monthTap,
          );
        });
      }
    }

    it("reads every period from the own total", async () => {
      const ws = statsWS(family.monthAnswer, family.totalAnswer);
      const card = await mountCard(
        {
          dashboard_tiles: family.periodCases.map(([item]) => item),
          [family.configKey]: { total: family.ownTotal },
          ...cardConfig("manual"),
        },
        makeHass("manual", "total", ws.callWS),
      );
      expect(card).toBeTruthy();
      expect(ws.calls.length).toBeGreaterThan(0);
      for (const c of ws.calls) {
        expect(c.statistic_id).toBe(family.ownTotal);
      }
      // One request per statistics-backed figure; the total is read directly.
      expect(ws.calls).toHaveLength(family.periodCases.length - 1);
    });

    it("badge: resolves the value and the source for every own case", async () => {
      for (const ownCase of [
        "none",
        "total",
        "period",
        "both",
        "totalUnavailable",
        "periodUnavailable",
      ] as const) {
        const ws = statsWS(family.monthAnswer, family.totalAnswer);
        const own = ownConfigFor(family, ownCase);
        const badge = await mountBadge(
          {
            content: "single",
            single_item: family.monthItem,
            [family.configKey]: own,
            ...cardConfig("manual"),
          } as Partial<SaunaBadgeConfig>,
          makeHass("manual", ownCase, ws.callWS),
        );
        const want = expected(family, "manual", ownCase);
        const shown = norm(
          badge.shadowRoot?.querySelector(".val")?.textContent,
        );
        // The badge joins a value and its unit without a space; a hidden value
        // renders the empty dash.
        const wantBadge = want.month?.replace(/ kWh$/, "kWh");
        expect(shown, `badge ${ownCase}`).toBe(wantBadge ?? "—");
        const state = (
          badge as unknown as { _state(): SaunaState | null }
        )._state();
        expect(
          state?.entities[family.entityKeyOfMonth],
          `badge source ${ownCase}`,
        ).toBe(want.monthTap);
        badge.remove();
      }
    });

    // A chosen own sensor with no value hides its figure, in the card and the
    // badge, for every period. The integration's number must never appear
    // under the own sensor's name.
    it("a chosen but unavailable own sensor hides every period", async () => {
      for (const [item, ownKey] of family.periodCases) {
        const ws = statsWS(family.monthAnswer, family.totalAnswer);
        const card = await mountCard(
          {
            dashboard_tiles: [item],
            [family.configKey]: { [ownKey]: UNAVAILABLE_SENSOR },
            ...cardConfig("manual"),
          },
          makeHass("manual", "none", ws.callWS),
        );
        expect(
          tile(card, labelFor(family, ownKey)),
          `card ${item}`,
        ).toBeUndefined();
        card.remove();
      }
    });

    it("badge: a chosen but unavailable own sensor hides every period", async () => {
      for (const [item, ownKey] of family.periodCases) {
        const ws = statsWS(family.monthAnswer, family.totalAnswer);
        const badge = await mountBadge(
          {
            content: "single",
            single_item: item,
            [family.configKey]: { [ownKey]: UNAVAILABLE_SENSOR },
            ...cardConfig("manual"),
          } as Partial<SaunaBadgeConfig>,
          makeHass("manual", "none", ws.callWS),
        );
        expect(
          norm(badge.shadowRoot?.querySelector(".val")?.textContent),
          `badge ${item}`,
        ).toBe("—");
        badge.remove();
      }
    });
  });
}
