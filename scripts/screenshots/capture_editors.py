#!/usr/bin/env python3
"""Photograph the card and badge visual editors, light and dark.

Renders each editor from docs/screenshots/fixtures/editors.json on a standalone
page with no Home Assistant instance: the built bundle and the page are served
from Playwright routes, every other request is cut off, and ha_stubs.js stands
in for the Home Assistant elements (ha-form, ha-expansion-panel,
ha-entity-picker, ha-icon). The stubs mimic layout and spacing, so a shot shows
the editor's whole structure; the fields look like, but are not, Home
Assistant's own.

Each editor is shot as it opens ("folded") and, with --states, also with every
foldable panel and section opened ("unfolded"), the whole editor height.

Usage:
    python scripts/screenshots/capture_editors.py
        # docs/screenshots/editor-card.png, editor-card-dark.png, ...
    python scripts/screenshots/capture_editors.py --out DIR --prefix efter_ --states
        # DIR/efter_editor-card-folded-light.png, ...-unfolded-dark.png, ...
"""
import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / "docs/screenshots/fixtures"
STUBS = Path(__file__).with_name("ha_stubs.js")
ORIGIN = "http://editor.invalid"
TAGS = {"editor-card": "sauna-card-editor", "editor-badge": "sauna-badge-editor"}

LIGHT = {
    "--primary-text-color": "#212121", "--secondary-text-color": "#727272",
    "--card-background-color": "#fff", "--secondary-background-color": "#e9e9e9",
    "--divider-color": "#cfcfcf", "--primary-color": "#03a9f4", "--error-color": "#db4437",
    "--outline-color": "#d9d9d9", "--input-fill-color": "#f5f5f5",
    "bg": "#fff",
}
DARK = {
    "--primary-text-color": "#e1e1e1", "--secondary-text-color": "#9b9b9b",
    "--card-background-color": "#1c1c1c", "--secondary-background-color": "#2b2b2b",
    "--divider-color": "#3f3f3f", "--primary-color": "#2196f3", "--error-color": "#e15b4c",
    "--outline-color": "#3f3f3f", "--input-fill-color": "#2a2a2a",
    "bg": "#1c1c1c",
}

# Opens every folded panel and <details>, repeating so nested ones (shown only
# once their parent is open) are opened too.
UNFOLD = """async (tag) => {
  const ed = document.querySelector(tag);
  for (let pass = 0; pass < 5; pass++) {
    let opened = 0;
    for (const d of ed.shadowRoot.querySelectorAll('details:not([open])')) {
      d.open = true; opened++;
    }
    for (const p of ed.shadowRoot.querySelectorAll('ha-expansion-panel')) {
      if (!p.expanded) { p.shadowRoot.getElementById('summary').click(); opened++; }
    }
    await ed.updateComplete;
    if (!opened) break;
  }
}"""


def page_html(tag, config, theme):
    vars_css = ";".join(f"{k}:{v}" for k, v in theme.items() if k.startswith("--"))
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"/>
<style>
 body{{background:{theme['bg']};margin:0;font-family:-apple-system,Roboto,sans-serif;{vars_css};color:var(--primary-text-color)}}
 #host{{width:488px;padding:16px}}
 ha-icon{{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;color:var(--secondary-text-color)}}
</style>
<script src="./ha_stubs.js"></script>
<script type="module" src="./sauna-card.js"></script></head><body>
<div id="host"></div>
<script>
 customElements.whenDefined('{tag}').then(()=>{{
   const ed=document.createElement('{tag}');
   ed.hass={{states:{{}},entities:{{}},devices:{{}},language:'en',locale:{{language:'en'}},config:{{unit_system:{{temperature:'°C'}}}}}};
   ed.setConfig({json.dumps(config)});
   document.getElementById('host').appendChild(ed);
 }});
</script></body></html>"""


def serve(body, content_type):
    """A route handler answering with fixed content."""
    return lambda route: route.fulfill(body=body, content_type=content_type)


def main():
    ap = argparse.ArgumentParser(description="Photograph the visual editors.")
    ap.add_argument("--out", type=Path, default=ROOT / "docs/screenshots")
    ap.add_argument("--prefix", default="", help="file name prefix, e.g. fore_")
    ap.add_argument("--bundle", type=Path, default=ROOT / "dist/sauna-card.js")
    ap.add_argument("--states", action="store_true",
                    help="shoot folded and unfolded, named <name>-<state>-<theme>.png")
    args = ap.parse_args()

    editors = json.loads((FIX / "editors.json").read_text())
    args.out.mkdir(parents=True, exist_ok=True)
    bundle = args.bundle.read_bytes()
    stubs = STUBS.read_bytes()
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        for name, config in editors.items():
            tag = TAGS.get(name)
            if not tag:
                continue  # only known editor names are screenshottable
            for dark in (False, True):
                theme = DARK if dark else LIGHT
                page = page_html(tag, config, theme).encode()
                ctx = b.new_context(viewport={"width": 520, "height": 400},
                                    device_scale_factor=2)
                # Routes registered later win: the three files are served, any
                # other request is aborted, so a shot never reaches an instance.
                ctx.route("**/*", lambda r: r.abort())
                ctx.route(f"{ORIGIN}/", serve(page, "text/html"))
                ctx.route(f"{ORIGIN}/ha_stubs.js", serve(stubs, "text/javascript"))
                ctx.route(f"{ORIGIN}/sauna-card.js", serve(bundle, "text/javascript"))
                pg = ctx.new_page()
                pg.goto(f"{ORIGIN}/", wait_until="load")
                pg.wait_for_function(
                    f"document.querySelector('{tag}')?.shadowRoot?.childElementCount > 0")
                pg.wait_for_timeout(300)
                theme_name = "dark" if dark else "light"
                for state in ("folded", "unfolded") if args.states else ("folded",):
                    if state == "unfolded":
                        pg.evaluate(UNFOLD, tag)
                        pg.wait_for_timeout(300)
                    if args.states:
                        fname = f"{args.prefix}{name}-{state}-{theme_name}.png"
                    else:
                        fname = f"{args.prefix}{name}{'-dark' if dark else ''}.png"
                    out = args.out / fname
                    pg.locator("#host").screenshot(path=str(out))
                    print("shot", out)
                ctx.close()
        b.close()


if __name__ == "__main__":
    main()
