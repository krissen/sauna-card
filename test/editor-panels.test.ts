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
      "Advanced",
    ]);
    expect(
      panels(editor).map(
        (p) => (p as unknown as { expanded: boolean }).expanded,
      ),
    ).toEqual([true, false, false, false, false, false, false]);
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
