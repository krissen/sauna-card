import { describe, it, expect } from "vitest";
import { formatClock, formatDate, timeDisplay } from "../src/utils/datetime";
import { formatNumber, numberDisplay } from "../src/utils/number-format";
import { formatCost } from "../src/utils/costs";
import { detectLang } from "../src/i18n";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type { Hass, HassEntityState, HassRegistryEntry } from "../src/types";

// The locale tag: Home Assistant's full tag when it speaks the card's
// language, else the card's. Expected values are written out by hand.

const T = Date.parse("2026-06-17T14:05:00Z");

/** Intl writes non-breaking spaces in some locales; the table uses plain ones. */
const norm = (s: string): string => s.replace(/[\u00a0\u202f]/g, " ");

const hassWith = (language?: string): Hass =>
  ({
    states: {},
    locale: language === undefined ? {} : { language, time_format: "language" },
    config: { time_zone: "UTC" },
  }) as unknown as Hass;

const HA_TAGS: Array<string | undefined> = [
  "en-GB",
  "en",
  "de-CH",
  "sv-FI",
  "sv",
  undefined,
  "xx_yy!",
];

/** The card language: the chosen one, or what the card detects. */
function cardLang(hass: Hass, chosen?: string): string {
  return chosen ?? detectLang(hass, undefined);
}

/** Hand-written: HA's tag when its base language is the card's, else the
 * card's language (also for a missing or invalid HA tag). */
const TAG: Record<string, Record<string, string>> = {
  // HA tag → card language → the tag used
  "en-GB": { en: "en-GB", sv: "sv", de: "de" },
  en: { en: "en", sv: "sv", de: "de" },
  "de-CH": { de: "de-CH", en: "en", sv: "sv" },
  "sv-FI": { sv: "sv-FI", en: "en", de: "de" },
  sv: { sv: "sv", en: "en", de: "de" },
  missing: { en: "en", sv: "sv", de: "de" },
  "xx_yy!": { en: "en", sv: "sv", de: "de" },
};

const CLOCK: Record<string, string> = {
  "en-GB": "14:05",
  en: "2:05 PM",
  "de-CH": "14:05",
  "sv-FI": "14.05", // Finland's Swedish writes a dot, unlike Sweden's
  sv: "14:05",
  de: "14:05",
};

const DATE: Record<string, string> = {
  "en-GB": "17 Jun",
  en: "Jun 17",
  "de-CH": "17. Juni",
  "sv-FI": "17 juni",
  sv: "17 juni",
  de: "17. Juni",
};

const MONTH: Record<string, string> = {
  "en-GB": "Jun 2026",
  en: "Jun 2026",
  "de-CH": "Juni 2026",
  "sv-FI": "juni 2026",
  sv: "juni 2026",
  de: "Juni 2026",
};

const PLAIN: Record<string, string> = {
  "en-GB": "1,234.5",
  en: "1,234.5",
  "de-CH": "1'234.5",
  "sv-FI": "1 234,5",
  sv: "1 234,5",
  de: "1.234,5",
};

const MONEY: Record<string, string> = {
  "en-GB": "SEK 1,234.50",
  en: "SEK 1,234.50",
  "de-CH": "SEK 1'234.50",
  "sv-FI": "1 234,50 kr",
  sv: "1 234,50 kr",
  de: "1.234,50 SEK",
};

describe("formatLocale", () => {
  for (const ha of HA_TAGS) {
    for (const chosen of [undefined, "sv", "en", "de"]) {
      it(`${ha ?? "missing"} x card ${chosen ?? "not chosen"}`, () => {
        const hass = hassWith(ha);
        const lang = cardLang(hass, chosen);
        const expected = TAG[ha ?? "missing"][lang];
        // The tag the display resolves, and that every formatter gets.
        expect(timeDisplay(hass, lang).lang).toBe(expected);
        expect(norm(formatClock(T, timeDisplay(hass, lang)))).toBe(
          CLOCK[expected],
        );
        expect(
          norm(formatDate(T, timeDisplay(hass, lang), { year: "never" })),
        ).toBe(DATE[expected]);
        expect(norm(formatNumber(1234.5, numberDisplay(hass, lang)))).toBe(
          PLAIN[expected],
        );
        expect(
          norm(
            formatCost(1234.5, {
              number: numberDisplay(hass, lang),
              currency: "SEK",
              decimals: 2,
            }).text,
          ),
        ).toBe(MONEY[expected]);
        // Intl's month name in the full tag, as the month table's heading.
        expect(
          new Intl.DateTimeFormat(expected, {
            month: "short",
            year: "numeric",
            timeZone: "UTC",
          }).format(T),
        ).toBe(MONTH[expected]);
      });
    }
  }
});

describe("a British instance shows 24 hour times", () => {
  const REG: Record<string, [string, string]> = {
    "climate.thermostat": ["harvia_sauna", "thermostat"],
    "sensor.ready": ["harvia_sauna", "ready_at"],
  };
  const makeHass = (): Hass => {
    const entities: Record<string, HassRegistryEntry> = {};
    const states: Record<string, HassEntityState> = {
      "climate.thermostat": {
        entity_id: "climate.thermostat",
        state: "off",
        attributes: {},
      },
      "sensor.ready": {
        entity_id: "sensor.ready",
        state: "2026-06-17T20:05:00Z",
        attributes: {},
      },
    };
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
      locale: { language: "en-GB", time_format: "language" },
      config: { time_zone: "UTC" },
    } as unknown as Hass;
  };

  it("in the card and the badge", async () => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: ["ready_at"],
    });
    document.body.appendChild(card);
    card.hass = makeHass();
    await card.updateComplete;
    expect(
      card.shadowRoot!.querySelector(".tile .v")?.textContent?.trim(),
    ).toBe("20:05");
    card.remove();

    const badge = new SaunaBadge();
    badge.setConfig({
      type: "custom:sauna-badge",
      content: "single",
      single_item: "ready_at",
    });
    document.body.appendChild(badge);
    badge.hass = makeHass();
    await badge.updateComplete;
    expect(badge.shadowRoot!.querySelector(".val")?.textContent?.trim()).toBe(
      "20:05",
    );
    badge.remove();
  });
});
