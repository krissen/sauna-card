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

## Provided locales

`cs`, `da`, `de`, `en`, `es`, `et`, `fi`, `fr`, `hu`, `it`, `ja`, `ko`, `nb`, `nl`, `pl`, `pt-BR`, `ru`, `sv`, `zh-Hans`. The languages other than Swedish, Finnish, English and German were translated with the Harvia integration's own wording as the base and have not been read by native speakers yet; corrections are very welcome. Missing keys in any locale fall back to English, so a partial translation is fine, and it just back-fills from `en.json`.

## Adding a language

Want to contribute a translation? You can translate only some keys (the rest
back-fill from English), and it's one of the easiest ways to help. The full,
step-by-step guide for contributors is in the developer docs:
[Adding a language](dev/adding-a-language.md).
