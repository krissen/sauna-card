// The language and region fields, the same in the card and the badge editor.

import { SUPPORTED_LOCALES, t } from "../i18n";

/** Region choices offered for `locale`. Any other tag can be typed. */
const REGIONS = [
  "cs-CZ",
  "da-DK",
  "de-AT",
  "de-CH",
  "de-DE",
  "en-AU",
  "en-CA",
  "en-GB",
  "en-IE",
  "en-NZ",
  "en-US",
  "es-ES",
  "es-MX",
  "et-EE",
  "fi-FI",
  "fr-BE",
  "fr-CA",
  "fr-CH",
  "fr-FR",
  "hu-HU",
  "it-CH",
  "it-IT",
  "ja-JP",
  "ko-KR",
  "nb-NO",
  "nl-BE",
  "nl-NL",
  "pl-PL",
  "pt-BR",
  "pt-PT",
  "ru-RU",
  "sv-FI",
  "sv-SE",
  "zh-CN",
] as const;

/** The name of a language or locale in the UI language, else its code. */
function displayName(
  code: string,
  uiLang: string,
  languageDisplay: "dialect" | "standard" = "dialect",
): string {
  try {
    return (
      new Intl.DisplayNames([uiLang], { type: "language", languageDisplay }).of(
        code,
      ) ?? code
    );
  } catch {
    return code;
  }
}

/** The `language` and `locale` form fields. A value set in YAML that is not
 * among the choices is kept as a choice. */
export function languageSchema(
  config: { language?: string; locale?: string },
  lang: string,
): { name: string; selector: Record<string, unknown> }[] {
  const auto = { value: "auto", label: t("editor.auto", lang) };
  const withCurrent = (
    codes: readonly string[],
    current: string | undefined,
  ): string[] =>
    current && !codes.includes(current) ? [...codes, current] : [...codes];
  return [
    {
      name: "language",
      selector: {
        select: {
          mode: "dropdown",
          options: [
            auto,
            ...withCurrent(SUPPORTED_LOCALES, config.language).map((l) => ({
              value: l,
              label: displayName(l, lang),
            })),
          ],
        },
      },
    },
    {
      name: "locale",
      selector: {
        select: {
          mode: "dropdown",
          custom_value: true,
          options: [
            auto,
            ...withCurrent(REGIONS, config.locale)
              .map((l) => ({
                value: l,
                label: displayName(l, lang, "standard"),
              }))
              .sort((a, b) => a.label.localeCompare(b.label, lang)),
          ],
        },
      },
    },
  ];
}
