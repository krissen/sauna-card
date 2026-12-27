import { describe, it, expect, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  SaunaCardConfig,
} from "../src/types";

// Every number format, for every card language, on the values the card shows.
// The expected strings are written out from HA's rule
// (numberFormatToLocale in the frontend's format_number.ts): the language's
// locale, or the fixed locale of comma_decimal (en-US), decimal_comma (de),
// space_comma (fr) and quote_decimal (de-CH), the runtime for system, and
// en-US without grouping for none.

const RUNTIME = new Intl.NumberFormat().resolvedOptions().locale;

const EXPECTED: Record<string, Record<string, string>> = {
  en: {
    energy05: "0.5",
    energy1234: "1,234.5",
    power: "6,800",
    trend: "1.4",
    cost: "25.5",
  },
  sv: {
    energy05: "0,5",
    energy1234: "1 234,5",
    power: "6 800",
    trend: "1,4",
    cost: "25,5",
  },
  de: {
    energy05: "0,5",
    energy1234: "1.234,5",
    power: "6.800",
    trend: "1,4",
    cost: "25,5",
  },
  fi: {
    energy05: "0,5",
    energy1234: "1 234,5",
    power: "6 800",
    trend: "1,4",
    cost: "25,5",
  },
  "en-US": {
    energy05: "0.5",
    energy1234: "1,234.5",
    power: "6,800",
    trend: "1.4",
    cost: "25.5",
  },
  "de-CH": {
    energy05: "0.5",
    energy1234: "1'234.5",
    power: "6'800",
    trend: "1.4",
    cost: "25.5",
  },
  fr: {
    energy05: "0,5",
    energy1234: "1 234,5",
    power: "6 800",
    trend: "1,4",
    cost: "25,5",
  },
};

const FORMATS = [
  "language",
  "system",
  "comma_decimal",
  "decimal_comma",
  "quote_decimal",
  "space_comma",
  "none",
  undefined,
] as const;
/** The card's language and Home Assistant's, including the two that differ:
 * "language" follows the card's. */
const PAIRS: Array<[card: string, ha: string]> = [
  ["sv", "sv"],
  ["fi", "fi"],
  ["de", "de"],
  ["en", "en"],
  ["fi", "en"],
  ["en", "fi"],
];

/** The locale the user's choice resolves to, by hand. */
function localeOf(format: string | undefined, lang: string): string {
  switch (format) {
    case "comma_decimal":
      return "en-US";
    case "decimal_comma":
      return "de";
    case "space_comma":
      return "fr";
    case "quote_decimal":
      return "de-CH";
    case "system":
      return RUNTIME;
    case "none":
      return "en-US";
    default:
      return lang;
  }
}

/** The expected text for one value: the table, except for the runtime locale
 * and for none (no grouping), which the rule defines directly. */
function expected(
  key: string,
  value: number,
  opts: Intl.NumberFormatOptions,
  format: string | undefined,
  lang: string,
): string {
  const locale = localeOf(format, lang);
  if (format === "none") {
    return new Intl.NumberFormat("en-US", {
      ...opts,
      useGrouping: false,
    }).format(value);
  }
  if (locale === RUNTIME) {
    return norm(new Intl.NumberFormat(undefined, opts).format(value));
  }
  return EXPECTED[locale][key];
}

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const REG: Record<string, [string, string]> = {
  "climate.thermostat": ["harvia_sauna", "thermostat"],
  "switch.power": ["harvia_sauna", "power"],
  "sensor.cur": ["harvia_sauna", "current_temperature"],
  "sensor.power": ["harvia_sauna", "power"],
  "sensor.energy": ["harvia_sauna", "energy"],
  "sensor.trend": ["harvia_sauna", "temp_trend"],
};

function makeHass(
  format: string | undefined,
  lang: string,
  energy: string,
): Hass {
  const values: Record<string, string> = {
    "climate.thermostat": "off",
    "switch.power": "off",
    "sensor.cur": "85",
    "sensor.power": "6800",
    "sensor.energy": energy,
    "sensor.trend": "1.4",
    "sensor.cost": "25.5",
  };
  const states: Record<string, HassEntityState> = {};
  for (const [id, state] of Object.entries(values)) {
    states[id] = { entity_id: id, state, attributes: {} };
  }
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
    locale: { language: lang, number_format: format },
    config: { time_zone: "UTC" },
  } as unknown as Hass;
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

describe("number format matrix", () => {
  for (const format of FORMATS) {
    for (const [lang, haLang] of PAIRS) {
      it(`${format ?? "missing"} x card ${lang}, HA ${haLang}`, async () => {
        const card = new SaunaCard();
        card.setConfig({
          type: "custom:sauna-card",
          dashboard_tiles: [
            "energy",
            "power",
            "current_temp",
            "temp_trend",
            "cost_total",
          ],
          cost_entities: { total: "sensor.cost" },
          cost_decimals: 1,
          show_cost_currency: false,
          language: lang,
        } as Partial<SaunaCardConfig>);
        document.body.appendChild(card);
        mounted.push(card);
        card.hass = makeHass(format, haLang, "0.5");
        await card.updateComplete;
        const values = (): string[] =>
          [...card.shadowRoot!.querySelectorAll(".tile .v")].map((el) =>
            norm(el.textContent),
          );
        expect(values(), "0.5").toEqual([
          `${expected(
            "energy05",
            0.5,
            { minimumFractionDigits: 1, maximumFractionDigits: 1 },
            format,
            lang,
          )} kWh`,
          `${expected("power", 6800, { maximumFractionDigits: 0 }, format, lang)} W`,
          "85°",
          `+${expected("trend", 1.4, { minimumFractionDigits: 1, maximumFractionDigits: 1 }, format, lang)} °/min`,
          expected(
            "cost",
            25.5,
            { minimumFractionDigits: 1, maximumFractionDigits: 1 },
            format,
            lang,
          ),
        ]);
        // The same tile with a larger value: grouping appears.
        card.hass = makeHass(format, haLang, "1234.5");
        await card.updateComplete;
        expect(values()[0], "1234.5").toBe(
          `${expected(
            "energy1234",
            1234.5,
            { minimumFractionDigits: 1, maximumFractionDigits: 1 },
            format,
            lang,
          )} kWh`,
        );
      });
    }
  }
});
