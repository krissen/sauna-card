// The editors' panel layout (#75): every form field is rendered once, in its
// group; a moved field still reads, edits and saves under its own key; opening
// the editor saves nothing; an unfolded panel stays unfolded; the device sits
// right under the source; panels that do not apply are left out.

import { afterEach, describe, expect, it } from "vitest";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import { SaunaBadgeEditor } from "../src/sauna-badge-editor";
import type { Hass } from "../src/types";

type Field = { name: string; selector: Record<string, unknown> };
type Form = HTMLElement & { schema: Field[]; data: Record<string, unknown> };
type Editor = HTMLElement & {
  setConfig(c: Record<string, unknown>): void;
  hass?: Hass;
  updateComplete: Promise<boolean>;
};

const HASS = { states: {}, locale: { language: "en" } } as unknown as Hass;
const made: HTMLElement[] = [];
afterEach(() => {
  for (const el of made.splice(0)) el.remove();
});

async function mount(
  Ctor: new () => Editor,
  config: Record<string, unknown>,
): Promise<{ editor: Editor; emitted: Record<string, unknown>[] }> {
  const editor = new Ctor();
  editor.setConfig(config);
  editor.hass = HASS;
  const emitted: Record<string, unknown>[] = [];
  editor.addEventListener("config-changed", (e) =>
    emitted.push((e as CustomEvent).detail.config),
  );
  document.body.appendChild(editor);
  made.push(editor);
  await editor.updateComplete;
  return { editor, emitted };
}

// Forms the editor itself renders (not the advanced toggles, the tile add
// forms or the panel loader, whose fields are not in the editor schema).
const forms = (editor: Editor): Form[] => {
  const names = new Set(schemaNames(editor));
  return [...editor.shadowRoot!.querySelectorAll("ha-form")].filter((f) =>
    ((f as Form).schema ?? []).some((s) => names.has(s.name)),
  ) as Form[];
};
const schemaNames = (editor: Editor): string[] =>
  (editor as unknown as { _schema(): Field[] })._schema().map((s) => s.name);
const formOf = (editor: Editor, field: string): Form =>
  forms(editor).find((f) => f.schema.some((s) => s.name === field))!;
const panels = (editor: Editor): HTMLElement[] =>
  [...editor.shadowRoot!.children].filter(
    (el) => el.tagName === "HA-EXPANSION-PANEL",
  ) as HTMLElement[];
const panelTitles = (editor: Editor): string[] =>
  panels(editor).map((p) => p.querySelector("h3")!.textContent!.trim());
const panelOf = (editor: Editor, title: string): HTMLElement =>
  panels(editor).find((p) => p.querySelector("h3")!.textContent === title)!;

/** A value for the field that differs from the shown one. */
function otherValue(f: Field, shown: unknown): unknown {
  const sel = f.selector;
  if ("boolean" in sel) return !shown;
  if ("number" in sel) return shown === 3 ? 4 : 3;
  if ("text" in sel) return "Edited";
  if ("device" in sel) return "dev-2";
  const opts = (
    sel.select as { options: { value: string }[]; multiple?: boolean }
  ).options;
  const multiple = (sel.select as { multiple?: boolean }).multiple;
  if (multiple) return [opts[opts.length - 1].value];
  return opts.find((o) => o.value !== shown && o.value !== "")!.value;
}

// Configs that between them show every field of each editor.
const CARD_CONFIGS: Record<string, unknown>[] = [
  {
    type: "custom:sauna-card",
    table: true,
    dashboard_tiles: ["humidity", "average_length"],
  },
  { type: "custom:sauna-card", layout: "compact" },
  { type: "custom:sauna-card", layout: "thermostat-hero", show_main: false },
  { type: "custom:sauna-card", integration: "manual" },
];
const BADGE_CONFIGS: Record<string, unknown>[] = [
  {
    type: "custom:sauna-badge",
    content: "row",
    items: ["average_length"],
    show_label: true,
  },
  { type: "custom:sauna-badge", integration: "manual", content: "single" },
];

const EDITORS = [
  ["card", SaunaCardEditor, CARD_CONFIGS],
  ["badge", SaunaBadgeEditor, BADGE_CONFIGS],
] as const;

for (const [kind, Ctor, configs] of EDITORS) {
  describe(`${kind} editor panels`, () => {
    for (const config of configs) {
      const tag = JSON.stringify(config);

      it(`renders every schema field exactly once: ${tag}`, async () => {
        const { editor } = await mount(Ctor as never, config);
        const rendered = forms(editor).flatMap((f) =>
          f.schema.map((s) => s.name),
        );
        expect([...rendered].sort()).toEqual([...schemaNames(editor)].sort());
      });

      it(`saves nothing when opened: ${tag}`, async () => {
        const { emitted } = await mount(Ctor as never, config);
        expect(emitted).toEqual([]);
      });

      it(`round-trips every field under its own key: ${tag}`, async () => {
        const { editor, emitted } = await mount(Ctor as never, config);
        for (const name of schemaNames(editor)) {
          // A source switch rewrites other keys by design; covered elsewhere.
          if (name === "integration") continue;
          editor.setConfig(config);
          await editor.updateComplete;
          const form = formOf(editor, name);
          const field = form.schema.find((s) => s.name === name)!;
          const value = otherValue(field, form.data[name]);
          form.dispatchEvent(
            new CustomEvent("value-changed", {
              detail: { value: { ...form.data, [name]: value } },
            }),
          );
          // Saved under its own key, or left out when the value is the
          // default (absent === default); either way it reads back as set.
          const saved = emitted.at(-1)!;
          if (name in saved) expect(saved[name], name).toEqual(value);
          editor.setConfig(saved);
          await editor.updateComplete;
          expect(formOf(editor, name).data[name], name).toEqual(value);
        }
      });

      it(`keeps the device or entity map right under the source: ${tag}`, async () => {
        const { editor } = await mount(Ctor as never, config);
        const first = editor.shadowRoot!.querySelector("ha-form") as Form;
        const names = first.schema.map((s) => s.name);
        if (config.integration === "manual") {
          expect(names).toEqual(["name", "integration"]);
          const next = first.nextElementSibling!;
          expect(next.tagName).toBe("HA-EXPANSION-PANEL");
          expect(next.querySelector("h3")!.textContent).toBe("Entity mapping");
          expect((next as unknown as { expanded: boolean }).expanded).toBe(
            true,
          );
        } else {
          expect(names).toEqual(["name", "integration", "device_id"]);
        }
      });
    }

    it("keeps an unfolded panel unfolded across config and hass updates", async () => {
      const { editor } = await mount(Ctor as never, configs[0]);
      const costs = panelOf(editor, "Costs") as HTMLElement & {
        expanded: boolean;
      };
      expect(costs.expanded).toBe(false);
      // The panel reports the user's click; the editor's state drives it.
      costs.dispatchEvent(
        new CustomEvent("expanded-changed", { detail: { expanded: true } }),
      );
      await editor.updateComplete;
      // An edit, a new config from the dashboard and a hass update.
      formOf(editor, "cost_currency").dispatchEvent(
        new CustomEvent("value-changed", {
          detail: {
            value: {
              ...formOf(editor, "cost_currency").data,
              cost_currency: "kr",
            },
          },
        }),
      );
      await editor.updateComplete;
      editor.setConfig({ ...configs[0], name: "Other" });
      editor.hass = { ...HASS } as Hass;
      await editor.updateComplete;
      expect(
        (panelOf(editor, "Costs") as unknown as { expanded: boolean }).expanded,
      ).toBe(true);
      // Nested sections keep their own state, separately from their parent.
      const nested = panelOf(editor, "Costs").querySelector(
        "ha-expansion-panel",
      ) as HTMLElement & { expanded: boolean };
      expect(nested.expanded).toBe(false);
    });
  });
}

describe("card editor panels by layout", () => {
  it("opens with only the content panel unfolded", async () => {
    const { editor } = await mount(SaunaCardEditor as never, CARD_CONFIGS[0]);
    expect(panelTitles(editor)).toEqual([
      "Content",
      "Controls",
      "Graphs",
      "Statistics",
      "Costs",
      "Own sensors",
      "Language and region",
      "Advanced",
    ]);
    expect(
      panels(editor).map(
        (p) => (p as unknown as { expanded: boolean }).expanded,
      ),
    ).toEqual([true, ...Array(7).fill(false)]);
  });

  it("leaves out the graphs panel while the main area is hidden", async () => {
    const { editor } = await mount(SaunaCardEditor as never, CARD_CONFIGS[2]);
    expect(panelTitles(editor)).not.toContain("Graphs");
    // Controls keeps the remote-off choice, which applies without the main area.
    expect(formOf(editor, "remote_off_action")).toBeTruthy();
    expect(formOf(editor, "controls")).toBeUndefined();
  });

  it("offers no tile icons, status badge or main-area switch in compact", async () => {
    const { editor } = await mount(SaunaCardEditor as never, CARD_CONFIGS[1]);
    for (const name of ["show_tile_icons", "show_status", "show_main"]) {
      expect(formOf(editor, name), name).toBeUndefined();
    }
    expect(panelOf(editor, "Content").querySelector(".slotrow")).toBeTruthy();
  });
});

/** The editor's whole layout, top to bottom: form fields by key, panels and
 * sections by title, the reset button and the version line. */
function layoutOf(root: ParentNode): string[] {
  const out: string[] = [];
  for (const el of [...root.children] as HTMLElement[]) {
    if (el.tagName === "STYLE" || el.style?.display === "none") continue;
    if (el.tagName === "HA-FORM") {
      out.push(...(el as Form).schema.map((s) => s.name));
    } else if (el.tagName === "HA-EXPANSION-PANEL") {
      out.push(`panel: ${el.querySelector("h3")!.textContent!.trim()}`);
      const body = el.querySelector(":scope > .content");
      out.push(...layoutOf(body!).map((l) => `  ${l}`));
    } else if (el.classList.contains("foot")) {
      out.push("reset all");
    } else if (el.classList.contains("version-info")) {
      out.push("version");
    } else if (
      el.classList.contains("hint") ||
      el.classList.contains("maprows")
    ) {
      continue;
    } else {
      const title = el.querySelector(".title");
      out.push(`section: ${title?.textContent?.trim() ?? el.className}`);
    }
  }
  return out;
}

// The whole layout of each editor, locked: a new option must be placed here on
// purpose, and a field cannot drift into another panel unnoticed.
const CARD_LAYOUT = [
  "name",
  "integration",
  "device_id",
  "layout",
  "panel: Content",
  "  section: Dashboard tiles",
  "  show_tile_icons",
  "  show_title",
  "  show_status",
  "  show_main",
  "  reset all",
  "panel: Controls",
  "  controls",
  "  buttons",
  "  show_presets",
  "  show_preheat",
  "  remote_off_action",
  "panel: Graphs",
  "  show_heatup_graph",
  "  show_heatup_forecast",
  "  show_cooldown_graph",
  "  cooldown_target_temp",
  "  cooldown_include_heatup",
  "panel: Statistics",
  "  table",
  "  table_period",
  "  table_length",
  "  table_columns",
  "  average_period",
  "  include_heat_up",
  "panel: Costs",
  "  cost_currency",
  "  show_cost_currency",
  "  cost_decimals",
  "  show_start_cost",
  "  panel: Cost sensors",
  "panel: Own sensors",
  "  panel: Session counters",
  "  panel: Energy sensors",
  "  panel: Sauna time sensors",
  "panel: Language and region",
  "  language",
  "  locale",
  "panel: Advanced",
  "  tap_more_info",
  "  show_version",
  "  debug",
  "  version",
];

const without = (layout: string[], drop: string[]): string[] =>
  layout.filter((l) => !drop.includes(l.trim()));

describe("editor layout, locked", () => {
  it("card: status dashboard with the table and an average tile", async () => {
    const { editor } = await mount(SaunaCardEditor as never, CARD_CONFIGS[0]);
    expect(layoutOf(editor.shadowRoot!)).toEqual(CARD_LAYOUT);
  });

  it("card: compact (slots, no tile icons, status or main-area switch)", async () => {
    const { editor } = await mount(SaunaCardEditor as never, CARD_CONFIGS[1]);
    const expected = without(CARD_LAYOUT, [
      "show_tile_icons",
      "show_title",
      "show_status",
      "show_main",
      "table",
      "table_period",
      "table_length",
      "table_columns",
      "average_period",
    ]).map((l) =>
      l === "  section: Dashboard tiles" ? "  section: Compact slots" : l,
    );
    expect(layoutOf(editor.shadowRoot!)).toEqual(expected);
  });

  it("card: manual source, entity map right under the source", async () => {
    const { editor } = await mount(SaunaCardEditor as never, CARD_CONFIGS[3]);
    const expected = without(CARD_LAYOUT, [
      "table_period",
      "table_length",
      "table_columns",
      "average_period",
    ]);
    expected.splice(2, 1, "panel: Entity mapping");
    expect(layoutOf(editor.shadowRoot!)).toEqual(expected);
  });

  const BADGE_LAYOUT = [
    "name",
    "integration",
    "device_id",
    "content",
    "section: Values",
    "average_period",
    "include_heat_up",
    "panel: Appearance",
    "  visual",
    "  show_label",
    "  label_position",
    "  scale",
    "  cooldown_target_temp",
    "panel: Costs",
    "  cost_currency",
    "  show_cost_currency",
    "  cost_decimals",
    "  panel: Cost sensors",
    "panel: Own sensors",
    "  panel: Session counters",
    "  panel: Energy sensors",
    "  panel: Sauna time sensors",
    "panel: Language and region",
    "  language",
    "  locale",
    "panel: Advanced",
    "  show_version",
    "  debug",
    "  version",
  ];

  it("badge: a row of values with labels", async () => {
    const { editor } = await mount(SaunaBadgeEditor as never, BADGE_CONFIGS[0]);
    expect(layoutOf(editor.shadowRoot!)).toEqual(BADGE_LAYOUT);
  });

  it("badge: manual source, one value", async () => {
    const { editor } = await mount(SaunaBadgeEditor as never, BADGE_CONFIGS[1]);
    const expected = without(BADGE_LAYOUT, [
      "average_period",
      "label_position",
    ]).map((l) => (l === "section: Values" ? "section: Value" : l));
    expected.splice(2, 1, "panel: Entity mapping");
    expect(layoutOf(editor.shadowRoot!)).toEqual(expected);
  });
});

// Shown defaults (#75): no field shows blank where the card has a default, and
// no edit writes a default into the config.
const EMPTY = {
  card: { type: "custom:sauna-card", table: true, show_label: true },
  badge: { type: "custom:sauna-badge", content: "row", show_label: true },
} as const;

for (const [kind, Ctor] of [
  ["card", SaunaCardEditor],
  ["badge", SaunaBadgeEditor],
] as const) {
  describe(`${kind} editor defaults`, () => {
    it("shows no select blank", async () => {
      const { editor } = await mount(Ctor as never, EMPTY[kind]);
      for (const form of forms(editor)) {
        for (const f of form.schema) {
          const sel = f.selector.select as
            | { options: { value: string }[]; multiple?: boolean }
            | undefined;
          if (!sel || sel.multiple) continue;
          expect(
            sel.options.map((o) => o.value),
            f.name,
          ).toContain(form.data[f.name]);
          // Home Assistant's select shows "" as nothing chosen.
          expect(form.data[f.name], f.name).not.toBe("");
        }
      }
    });

    it("shows every switch and number at its effective value", async () => {
      const { editor } = await mount(Ctor as never, EMPTY[kind]);
      for (const form of forms(editor)) {
        for (const f of form.schema) {
          if ("boolean" in f.selector) {
            expect(typeof form.data[f.name], f.name).toBe("boolean");
          }
        }
      }
      // Numbers with a default: the rest (cooldown_target_temp) mean "auto".
      expect(formOf(editor, "cost_decimals").data.cost_decimals).toBe(0);
    });

    for (const config of [
      EMPTY[kind],
      ...(kind === "card" ? CARD_CONFIGS : BADGE_CONFIGS),
    ]) {
      it(`saves nothing when a form sends back what it shows: ${JSON.stringify(config)}`, async () => {
        const { editor, emitted } = await mount(Ctor as never, config);
        for (const form of forms(editor)) {
          form.dispatchEvent(
            new CustomEvent("value-changed", {
              detail: { value: { ...form.data } },
            }),
          );
          expect(emitted.at(-1)).toEqual(config);
        }
      });
    }

    it("does not store an explicit choice of a default", async () => {
      // Every select, switch and number set away from its default ...
      const { editor, emitted } = await mount(Ctor as never, EMPTY[kind]);
      const defaults = new Map<string, unknown>();
      for (const form of forms(editor)) {
        for (const f of form.schema) {
          if (f.name === "integration" || f.name === "name") continue;
          // Only fields the config leaves out show their default.
          if (f.name in EMPTY[kind]) continue;
          if (form.data[f.name] !== undefined) {
            defaults.set(f.name, form.data[f.name]);
          }
        }
      }
      for (const [name, shown] of defaults) {
        if (name === "table_length" || name === "buttons") continue;
        editor.setConfig(EMPTY[kind]);
        await editor.updateComplete;
        const form = formOf(editor, name);
        const field = form.schema.find((s) => s.name === name)!;
        const set = { ...EMPTY[kind], [name]: otherValue(field, shown) };
        editor.setConfig(set);
        await editor.updateComplete;
        // ... and then back to the default: the key goes away again.
        const back = formOf(editor, name);
        if (!back) continue; // the change hid the field (show_label off)
        back.dispatchEvent(
          new CustomEvent("value-changed", {
            detail: { value: { ...back.data, [name]: shown } },
          }),
        );
        expect(name in emitted.at(-1)!, name).toBe(false);
      }
      expect(defaults.size).toBeGreaterThan(5);
    });
  });
}

it("keeps an explicit Harvia source but never writes the shown one", async () => {
  for (const Ctor of [SaunaCardEditor, SaunaBadgeEditor]) {
    const type =
      Ctor === SaunaCardEditor ? "custom:sauna-card" : "custom:sauna-badge";
    const explicit = await mount(Ctor as never, {
      type,
      integration: "harvia_sauna",
    });
    const f1 = formOf(explicit.editor, "name");
    f1.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value: { ...f1.data, name: "X" } },
      }),
    );
    expect(explicit.emitted.at(-1)!.integration).toBe("harvia_sauna");
    const auto = await mount(Ctor as never, { type });
    const f2 = formOf(auto.editor, "name");
    f2.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value: { ...f2.data, name: "X" } },
      }),
    );
    expect("integration" in auto.emitted.at(-1)!).toBe(false);
  }
});

it("badge editor shows the default values the badge shows", async () => {
  const row = await mount(SaunaBadgeEditor as never, {
    type: "custom:sauna-badge",
    content: "row",
  });
  const names = [
    ...row.editor.shadowRoot!.querySelectorAll(".tiles-row .row .name"),
  ].map((n) => n.textContent!.trim());
  expect(names).toEqual(["Status", "Temperature", "Humidity"]);
  const single = await mount(SaunaBadgeEditor as never, {
    type: "custom:sauna-badge",
    content: "single",
  });
  expect(
    [
      ...single.editor.shadowRoot!.querySelectorAll(".tiles-single .row .name"),
    ].map((n) => n.textContent!.trim()),
  ).toEqual(["Temperature"]);
});
