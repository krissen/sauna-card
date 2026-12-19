#!/usr/bin/env python3
"""Measure the month table's layout in a real Chromium (no Home Assistant).

Takes the month-table CSS straight from src/sauna-card.ts and the labels from
src/locales/, then, for every language, column set (default, 3, 4, 5), text
size (100 %, 115 %) and width (180 to 600 px in steps of 20):

- the table's minimum width (its layout at a tiny container),
- the layout the card picks (the table when it fits, else the month list),
- that neither layout is wider than its container,
- that no word is broken in the middle (a per-word Range has more than one
  client rect), and that the month list shows no empty cell.

Pass `--old <rev>` to run the same word check against the CSS of an older
revision, to show what it used to break.

Usage (needs Python Playwright and its Chromium, nothing from the repo):
    python scripts/screenshots/measure_month_table.py
    python scripts/screenshots/measure_month_table.py --old b51039d
Exit code 0 when every check passes, 1 otherwise.
"""

import argparse
import json
import pathlib
import subprocess
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
LANGS = ["en", "sv", "fi", "de"]
WIDTHS = list(range(180, 601, 20))
COLUMN_SETS = {
    "default": None,
    3: ["sessions", "cost", "cost_per_session"],
    4: ["sessions", "energy", "cost", "cost_per_session"],
    5: ["sessions", "energy", "cost", "cost_per_session", "sauna_time"],
}
TEXT_SIZES = {"100%": "14px", "115%": "16.1px"}
NUMBERS = {
    "sessions": "123",
    "energy": "54.6 kWh",
    "cost": "467 kr",
    "cost_per_session": "155 kr",
    "sauna_time": "4 h 30 min",
}

HTML = """<!doctype html>
<html><head><meta charset="utf-8"><style>
body { font-family: Roboto, "Noto Sans", sans-serif; margin: 0; }
.card { padding: 16px; box-sizing: border-box; font-size: __FS__; }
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
window.minWidth = () => { setNarrow(false); setWidth(10); return table.scrollWidth; };
window.measure = (narrow) => {
  setNarrow(narrow);
  const cs = getComputedStyle(caption);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
  const empties = [...wrap.querySelectorAll("td")].filter((td) => !td.textContent.trim());
  return {
    scroll: table.scrollWidth,
    wrap: wrap.clientWidth,
    capLines: Math.round(caption.getBoundingClientRect().height / lh),
    visibleEmpty: empties.filter((td) => td.getClientRects().length > 0).length,
    broken: brokenWords(),
  };
};
function brokenWords() {
  const walker = document.createTreeWalker(wrap, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const out = [];
  let node;
  while ((node = walker.nextNode())) {
    const text = node.textContent;
    const re = /\\S+/g;
    let m;
    while ((m = re.exec(text))) {
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      if (range.getClientRects().length > 1) out.push(m[0]);
    }
  }
  return out;
}
})();
</script></body></html>
"""


def css_at(rev: str | None) -> str:
    if rev is None:
        card = (ROOT / "src/sauna-card.ts").read_text()
    else:
        card = subprocess.run(
            ["git", "show", f"{rev}:src/sauna-card.ts"],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        ).stdout
    css = card[card.index("/* Month-by-month table */"):]
    return css[: css.index("@media (prefers-reduced-motion")]


def run(css: str, labels: dict, report: bool) -> list[str]:
    failures: list[str] = []
    min_widths: dict[tuple[str, str], int] = {}
    broken_words: set[str] = set()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page()
        for lang in LANGS:
            for fs_name, fs in TEXT_SIZES.items():
                for cols_name, cols in COLUMN_SETS.items():
                    shown = cols or ["sessions", "energy", "cost"]
                    html = (
                        HTML.replace("__FS__", fs)
                        .replace("__CSS__", css)
                        .replace("__L__", json.dumps(labels[lang]))
                        .replace("__LANG__", json.dumps(lang))
                        .replace("__VALUES__", json.dumps(NUMBERS))
                        .replace("__COLS__", json.dumps(shown))
                    )
                    page.set_content(html)
                    page.wait_for_timeout(10)
                    min_w = page.evaluate("() => window.minWidth()")
                    min_widths[(lang, str(cols_name))] = max(
                        min_widths.get((lang, str(cols_name)), 0), min_w
                    )
                    for w in WIDTHS:
                        page.evaluate("(w) => window.setWidth(w)", w)
                        fits = w >= min_w
                        m = page.evaluate("(n) => window.measure(n)", not fits)
                        cell = f"{lang}/{fs_name}/{cols_name} kol/{w}"
                        if m["scroll"] > m["wrap"]:
                            failures.append(f"{cell}: {m['scroll']} > {m['wrap']}")
                        if not fits and (m["visibleEmpty"] or m["capLines"] > 1):
                            failures.append(f"{cell}: tom cell eller rubrik {m}")
                        if m["broken"]:
                            broken_words.update(m["broken"])
                            failures.append(f"{cell}: brutet ord {m['broken']}")
        browser.close()
    if report:
        print("minsta bredd för tabelläget (px), 100 % text:")
        for lang in LANGS:
            print(
                f"  {lang}: "
                + ", ".join(
                    f"{name} kol: {min_widths[(lang, str(name))]}"
                    for name in COLUMN_SETS
                )
            )
        print(f"brutna ord: {sorted(broken_words) or 'inga'}")
    return failures


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--old", help="revision whose CSS to check for broken words")
    args = ap.parse_args()
    labels = {
        lang: json.loads((ROOT / f"src/locales/{lang}.json").read_text())
        for lang in LANGS
    }
    failures = run(css_at(None), labels, report=True)
    print(f"misslyckanden: {len(failures)}")
    for f in failures[:20]:
        print(" ", f)
    if args.old:
        old = run(css_at(args.old), labels, report=False)
        print(f"mot {args.old}: {len(old)} misslyckanden")
        for f in old[:8]:
            print(" ", f)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
