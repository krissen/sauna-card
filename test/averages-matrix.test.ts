import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type {
  AverageKey,
  AveragePeriod,
  Hass,
  HassEntityState,
  HassRegistryEntry,
  HassWsMessage,
  SaunaBadgeConfig,
  SaunaCardConfig,
} from "../src/types";

// The average matrix: every period choice, every series beginning, every
// figure, in the card and the badge. Each cell is synced five times a minute
// apart and must keep one value, one window, two questions and the right
// "since" note.

const HOUR = 3600_000;
const DAY = 86_400_000;
/** A fixed now: Wednesday 2026-06-17 12:00 local. */
const T = new Date(2026, 5, 17, 12).getTime();

const COUNT = "sensor.records";
const SUM: Record<AverageKey, string> = {
  length: "sensor.bathing",
  energy: "sensor.energy",
  cost: "sensor.cost_total",
};
const ITEM: Record<AverageKey, string> = {
  length: "average_length",
  energy: "average_energy",
  cost: "average_cost",
};
const LABEL: Record<AverageKey, string> = {
  length: "Average session length",
  energy: "Average session energy",
  cost: "Average session cost",
};
/** Statistics answers: four sessions, two hours, 8 kWh, 40 in cost. */
const COUNT_CHANGE = 4;
const SUM_CHANGE: Record<AverageKey, number> = {
  length: 2,
  energy: 8,
  cost: 40,
};

const PERIODS: AveragePeriod[] = [
  "total",
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
];
const BEGINS = ["both-older", "count-later", "sum-later"] as const;
type Begin = (typeof BEGINS)[number];
const FIGURES: AverageKey[] = ["length", "energy", "cost"];
const COMPONENTS = ["card", "badge"] as const;
type Component = (typeof COMPONENTS)[number];

/** The period's own start, from its definition (independent of the code). */
function periodStartOf(choice: AveragePeriod): number | undefined {
  if (choice === "total") return undefined;
  const d = new Date(T);
  if (choice === "week") {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
    return day.getTime();
  }
  if (choice === "month")
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  if (choice === "year") return new Date(d.getFullYear(), 0, 1).getTime();
  return T - { "7d": 7, "30d": 30, "365d": 365 }[choice] * DAY;
}

/** The first statistics moment of a series for one beginning case. The hour
 * safety of the lookup is included: a found row starts an hour earlier. */
function firstOf(
  begin: Begin,
  series: "count" | "sum",
  choice: AveragePeriod,
): number {
  const start = periodStartOf(choice) ?? T - 200 * DAY;
  if (begin === "both-older") return start - 10 * DAY + HOUR;
  if (begin === "count-later") {
    return (series === "count" ? start + 1 * DAY : start - 10 * DAY) + HOUR;
  }
  return (series === "sum" ? start + 2 * DAY : start - 10 * DAY) + HOUR;
}

/** The expected common window start (0 = the period's start). */
function expectedFrom(begin: Begin, choice: AveragePeriod): number {
  const start = periodStartOf(choice) ?? 0;
  return Math.max(
    start,
    firstOf(begin, "count", choice),
    firstOf(begin, "sum", choice),
  );
}

function makeHass(callWS?: Hass["callWS"]): Hass {
  const reg: Record<string, [string, string]> = {
    "climate.thermostat": ["harvia_sauna", "thermostat"],
    "switch.power": ["harvia_sauna", "power"],
    "sensor.cur": ["harvia_sauna", "current_temperature"],
    "sensor.tgt": ["harvia_sauna", "target_temperature"],
    [COUNT]: ["harvia_sauna", "records"],
    [SUM.length]: ["harvia_sauna", "total_bathing_hours"],
    [SUM.energy]: ["harvia_sauna", "energy"],
  };
  const values: Record<string, string> = {
    "climate.thermostat": "off",
    "switch.power": "off",
    "sensor.cur": "60",
    "sensor.tgt": "90",
    [COUNT]: "10",
    [SUM.length]: "20",
    [SUM.energy]: "500",
    [SUM.cost]: "100",
  };
  const states: Record<string, HassEntityState> = {};
  for (const [id, value] of Object.entries(values)) {
    states[id] = {
      entity_id: id,
      state: value,
      attributes: { unit_of_measurement: id === SUM.length ? "h" : undefined },
    };
  }
  const entities: Record<string, HassRegistryEntry> = {};
  for (const [id, [platform, translation_key]] of Object.entries(reg)) {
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
    locale: { language: "en" },
    config: { time_zone: "UTC" },
    callWS,
  } as unknown as Hass;
}

/** Answers the first-statistic rows and the period changes, keeping messages. */
function statsWS(
  begin: Begin,
  choice: AveragePeriod,
): {
  callWS: Hass["callWS"];
  calls: HassWsMessage[];
} {
  const calls: HassWsMessage[] = [];
  const mock = vi.fn((msg: HassWsMessage) => {
    calls.push(msg);
    if (msg.type === "recorder/statistics_during_period") {
      const id = (msg.statistic_ids as string[])[0];
      const series: "count" | "sum" = id === COUNT ? "count" : "sum";
      return Promise.resolve({
        [id]: [{ start: firstOf(begin, series, choice) - HOUR }],
      });
    }
    if (msg.type === "recorder/statistic_during_period") {
      const id = msg.statistic_id as string;
      return Promise.resolve({
        change:
          id === COUNT
            ? COUNT_CHANGE
            : SUM_CHANGE[
                id === SUM.length
                  ? "length"
                  : id === SUM.energy
                    ? "energy"
                    : "cost"
              ],
      });
    }
    return Promise.resolve({});
  });
  return { callWS: mock as unknown as Hass["callWS"], calls };
}

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
  }
}

/** The text an average shows, per component. */
function expectedText(figure: AverageKey, component: Component): string {
  if (figure === "length") return "30 min";
  if (figure === "energy") return component === "card" ? "2.0 kWh" : "2.0kWh";
  return "10";
}

/** The "since" note for a window start, formatted as the card does. */
function expectedNote(choice: AveragePeriod, begin: Begin): string | undefined {
  const from = expectedFrom(begin, choice);
  if (from <= (periodStartOf(choice) ?? 0)) return undefined;
  const date = new Intl.DateTimeFormat("en", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    ...(new Intl.DateTimeFormat("en", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(from) ===
    new Intl.DateTimeFormat("en", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(T)
      ? {}
      : { month: "short", day: "numeric" }),
  }).format(from);
  return `since ${date}`;
}

describe("average matrix", () => {
  for (const choice of PERIODS) {
    for (const begin of BEGINS) {
      for (const figure of FIGURES) {
        for (const component of COMPONENTS) {
          it(`${choice} x ${begin} x ${figure} x ${component}`, async () => {
            // Lock Date itself, not only Date.now: the tracker compares the
            // answer's period with the clock, and a mismatched answer is dropped.
            vi.useFakeTimers({ now: T, toFake: ["Date"] });
            const ws = statsWS(begin, choice);
            const hass = makeHass(ws.callWS);
            const config = {
              average_period: choice,
              cost_entities: { total: SUM.cost },
            };

            let el: SaunaCard | SaunaBadge;
            if (component === "card") {
              const card = new SaunaCard();
              card.setConfig({
                type: "custom:sauna-card",
                dashboard_tiles: [ITEM[figure]],
                ...config,
              } as Partial<SaunaCardConfig>);
              el = card;
            } else {
              const badge = new SaunaBadge();
              badge.setConfig({
                type: "custom:sauna-badge",
                content: "single",
                single_item: ITEM[figure],
                ...config,
              } as Partial<SaunaBadgeConfig>);
              el = badge;
            }
            document.body.appendChild(el);
            mounted.push(el);
            el.hass = hass;
            await settle(el);

            // Five syncs, a minute apart.
            for (let i = 1; i <= 5; i++) {
              vi.setSystemTime(T + i * 60_000);
              el.hass = makeHass(ws.callWS);
              await settle(el);
            }

            // The value.
            const text =
              component === "card"
                ? norm(cardTiles(el as SaunaCard)[LABEL[figure]] ?? "")
                : norm(
                    (el as SaunaBadge).shadowRoot?.querySelector(".val")
                      ?.textContent,
                  );
            expect(text).toBe(expectedText(figure, component));

            // The since note: visible for a chosen period, only for screen
            // readers (and as a tooltip) for the whole history.
            const noteSel = component === "card" ? ".tile .note" : ".seg .note";
            const srSel = component === "card" ? ".tile .sr" : ".seg .sr";
            const root = (el as SaunaCard).shadowRoot;
            const note = norm(root?.querySelector(noteSel)?.textContent);
            const sr = norm(root?.querySelector(srSel)?.textContent);
            const want = expectedNote(choice, begin) ?? "";
            if (choice === "total") {
              expect(note).toBe("");
              expect(sr).toBe(want);
            } else {
              expect(note).toBe(want);
            }

            // Exactly one count and one sum question, over one window.
            const changes = ws.calls.filter(
              (m) => m.type === "recorder/statistic_during_period",
            );
            expect(changes).toHaveLength(2);
            const window = (m: HassWsMessage): unknown =>
              m.fixed_period ?? m.calendar ?? m.rolling_window;
            expect(window(changes[0])).toEqual(window(changes[1]));
            // And the window is the common one.
            const fixed = changes[0].fixed_period as
              | { start_time: string }
              | undefined;
            if (fixed) {
              expect(Date.parse(fixed.start_time)).toBe(
                expectedFrom(begin, choice),
              );
            } else {
              expect(periodStartOf(choice)).toBeDefined();
            }
          });
        }
      }
    }
  }
});

const cardTiles = (card: SaunaCard): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const tile of card.shadowRoot!.querySelectorAll(".tile")) {
    out[norm(tile.querySelector(".k")?.textContent)] = norm(
      tile.querySelector(".v")?.textContent,
    );
  }
  return out;
};
