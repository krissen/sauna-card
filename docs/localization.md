# Localization

sauna-card ships with the same 19 languages as the Harvia integration: Chinese (simplified), Czech, Danish, Dutch, English, Estonian, Finnish, French, German, Hungarian, Italian, Japanese, Korean, Norwegian Bokmål, Polish, Portuguese (Brazil), Russian, Spanish and Swedish. It follows Home Assistant's language, and English is the source and the fallback.

## Language selection

For each card/badge the language is chosen as:

1. the `language` option, if set;
2. otherwise the Home Assistant locale;
3. otherwise English.

A tag is resolved by exact match first, then its 2-letter prefix (so `sv-SE` →
`sv`), then English. Set a per-card override in the editor or in YAML:

```yaml
type: custom:sauna-card
language: fi
```

## Date and number format

Dates, times and numbers follow your Home Assistant profile: its language, number format and time format. Set `locale` to write them another way on one card or badge, without changing its texts:

```yaml
type: custom:sauna-card
language: en
locale: en-GB
```

The locale then decides the date order, the month names, 12 or 24 hours, the decimal mark and the currency notation, also when your profile has a number or time format of its own. The time zone is still Home Assistant's, and a custom sensor tile is still formatted by Home Assistant. A tag the browser does not know is ignored. In the editor, both choices are under *Language and region*.

## Provided locales

`cs`, `da`, `de`, `en`, `es`, `et`, `fi`, `fr`, `hu`, `it`, `ja`, `ko`, `nb`, `nl`, `pl`, `pt-BR`, `ru`, `sv`, `zh-Hans`. The languages other than Swedish, Finnish, English and German were translated with the Harvia integration's own wording as the base and have not been read by native speakers yet; corrections are very welcome. Missing keys in any locale fall back to English, so a partial translation is fine, and it just back-fills from `en.json`.

## Adding a language

Want to contribute a translation? You can translate only some keys (the rest
back-fill from English), and it's one of the easiest ways to help. The full,
step-by-step guide for contributors is in the developer docs:
[Adding a language](dev/adding-a-language.md).
