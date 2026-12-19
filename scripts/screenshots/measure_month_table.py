#!/usr/bin/env python3
"""Measure the month table's layout in a real Chromium (no Home Assistant).

Takes the month-table CSS straight from src/sauna-card.ts and the labels from
src/locales/, builds a page per language and measures, for every number of
columns (3, 4, 5), every width (180 to 600 px) and normal or large numbers:

- the table's minimum width (its layout at a tiny container),
- which layout the card picks (table when it fits, else the month list),
- that neither layout is wider than its container,
- that the month list shows no empty cell and keeps the caption on one line.

Usage (needs Python Playwright and its Chromium, nothing from the repo):
    python scripts/screenshots/measure_month_table.py
Exit code 0 when every check passes, 1 otherwise.
"""

import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
LANGS = ["en", "sv", "fi", "de"]
WIDTHS = [180, 240, 300, 360, 400, 440, 480, 600]
COLUMN_SETS = {
    3: ["sessions", "cost", "cost_per_session"],
    4: ["sessions", "energy", "cost", "cost_per_session"],
    5: ["sessions", "energy", "cost", "cost_per_session", "sauna_time"],
}
NUMBERS = {
    "normal": {
        "sessions": "123",
        "energy": "54.6 kWh",
        "cost": "467 kr",
        "cost_per_session": "155 kr",
        "sauna_time": "4 h 30 min",
    },
    "large": {
        "sessions": "12 345",
        "energy": "1 234.5 kWh",
        "cost": "12 345 kr",
        "cost_per_session": "1 029 kr",
        "sauna_time": "123 h 45 min",
    },
}

HTML = """<!doctype html>
<html><head><meta charset="utf-8"><style>
body { font-family: Roboto, "Noto Sans", sans-serif; font-size: 14px; margin: 0; }
.card { padding: 16px; box-sizing: border-box; }
__CSS__
</style></head>
<body><div class="card"><div class="month-wrap" id="wrap"></div></div>
<script>
(() => {
const L = __L__;
const lang = __LANG__;
const tr = (k) => L[k] ?? k;
const monthFmt = new Intl.DateTimeFormat(lang, {month: "short", year: "numeric"});
const VALUES = __VALUES__;
const COLS = __COLS__;
const wrap = document.getElementById("wrap");
wrap.innerHTML = `<table class="month-table" role="table">
  <caption>${tr("month_table.caption")}</caption>
  <thead role="rowgroup"><tr role="row">
    <th scope="col" role="columnheader">${tr("month_table.month")}</th>
    ${COLS.map((c) => `<th scope="col" role="columnheader">${tr("month_table." + c)}</th>`).join("")}
  </tr></thead>
  <tbody role="rowgroup">
    ${[0, 1, 2].map((i) => `<tr role="row">
      <th scope="row" role="rowheader">${monthFmt.format(new Date(2026, 11 - i, 1))} <span class="partial">${tr("month_table.partial")}</span></th>
      ${COLS.map((c) => `<td role="cell" data-label="${tr("month_table." + c)}">${i === 2 && c === "energy" ? "" : `<span class="cellv">${VALUES[c]}</span>`}</td>`).join("")}
    </tr>`).join("")}
  </tbody>
</table>`;
const table = wrap.querySelector("table");
const caption = wrap.querySelector("caption");
window.setWidth = (w) => { wrap.style.width = w + "px"; };
window.setNarrow = (n) => wrap.classList.toggle("narrow", n);
window.minWidth = () => {
  setNarrow(false);
  setWidth(10);
  return table.scrollWidth;
};
window.check = (narrow) => {
  setNarrow(narrow);
  const cs = getComputedStyle(caption);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
  const empties = [...wrap.querySelectorAll("td")].filter((td) => !td.textContent.trim());
  return {
    scroll: table.scrollWidth,
    wrap: wrap.clientWidth,
    capLines: Math.round(caption.getBoundingClientRect().height / lh),
    visibleEmpty: empties.filter((td) => td.getClientRects().length > 0).length,
  };
};
})();
</script></body></html>
"""


def main() -> int:
    card = (ROOT / "src/sauna-card.ts").read_text()
    css = card[card.index("/* Month-by-month table */"):]
    css = css[: css.index("@media (prefers-reduced-motion")]
    labels = {
        lang: json.loads((ROOT / f"src/locales/{lang}.json").read_text())
        for lang in LANGS
    }

    failures = []
    fixed_breakpoint_failures = []
    min_widths = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page()
        for lang in LANGS:
            for cols in COLUMN_SETS:
                for numbers in NUMBERS:
                    html = (
                        HTML.replace("__CSS__", css)
                        .replace("__L__", json.dumps(labels[lang]))
                        .replace("__LANG__", json.dumps(lang))
                        .replace("__VALUES__", json.dumps(NUMBERS[numbers]))
                        .replace("__COLS__", json.dumps(COLUMN_SETS[cols]))
                    )
                    page.set_content(html)
                    page.wait_for_timeout(20)
                    min_w = page.evaluate("() => window.minWidth()")
                    min_widths[(lang, cols, numbers)] = min_w
                    for w in WIDTHS:
                        page.evaluate("(w) => window.setWidth(w)", w)
                        fits = w >= min_w
                        m = page.evaluate("(n) => window.check(n)", not fits)
                        cell = f"{lang}/{cols} kol/{numbers}/{w}"
                        if m["scroll"] > m["wrap"]:
                            failures.append(f"{cell}: {m['scroll']} > {m['wrap']}")
                        if not fits and (m["visibleEmpty"] or m["capLines"] > 1):
                            failures.append(f"{cell}: {m}")
                        # The old fixed 440 px breakpoint went to the list at 440
                        # (max-width: 440), whatever the table needed.
                        if w == 440 and cols == 5 and numbers == "normal":
                            fixed_breakpoint_failures.append(cell)
        browser.close()

    print(f"{len(LANGS) * len(COLUMN_SETS) * len(NUMBERS)} tabellvarianter, {len(WIDTHS)} bredder")
    print("minsta bredd för tabelläget (px):")
    for lang in LANGS:
        print(
            f"  {lang}: "
            + ", ".join(
                f"{c} kol {n}: {max(min_widths[(l2, c, n)] for l2 in LANGS)}"
                for c in COLUMN_SETS
                for n in NUMBERS
            )
        )
    ok_440 = all(min_widths[(l2, 5, "normal")] <= 440 for l2 in LANGS)
    ok_300 = all(min_widths[(l2, 3, "normal")] <= 300 for l2 in LANGS)
    print(f"krav 440 px / 5 kolumner / normala tal = tabell: {ok_440}")
    print(f"krav 300 px / 3 kolumner / normala tal = tabell: {ok_300}")
    if not (ok_440 and ok_300):
        failures.append("kravet på bredd/kolumner håller inte")
    print(f"misslyckanden: {len(failures)}")
    for f in failures:
        print(" ", f)
    print(
        "3954f94 (fast 440 px) hade visat blockläge vid 440 px i:",
        fixed_breakpoint_failures or "inget (kravet håller ändå)",
    )
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
