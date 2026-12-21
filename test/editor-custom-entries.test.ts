import { describe, it, expect, afterEach } from "vitest";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import { SaunaBadgeEditor } from "../src/sauna-badge-editor";
import { DEFAULT_ITEMS } from "../src/sauna-badge";
import type { Hass, SaunaBadgeConfig, SaunaCardConfig } from "../src/types";
import {
  addFormRoot,
  fillAddForm,
  submitAddForm,
  type AnyEditor,
} from "./editor-add-form";

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

const KINDS = ["card", "badge"] as const;

async function mount(kind: "card" | "badge"): Promise<AnyEditor> {
  let editor: AnyEditor;
  if (kind === "card") {
    const e = new SaunaCardEditor();
    e.setConfig({ type: "custom:sauna-card", dashboard_tiles: [] });
    editor = e;
  } else {
    const e = new SaunaBadgeEditor();
    e.setConfig({ type: "custom:sauna-badge", content: "row", items: [] });
    editor = e;
  }
  editor.hass = { states: {}, locale: { language: "en" } } as unknown as Hass;
  document.body.appendChild(editor);
  mounted.push(editor);
  await editor.updateComplete;
  return editor;
}

/** Everything the editor emits from now on. */
function collect(editor: AnyEditor): unknown[] {
  const out: unknown[] = [];
  editor.addEventListener("config-changed", (e) =>
    out.push((e as CustomEvent).detail.config),
  );
  return out;
}

// An empty badge row shows (and so keeps) the badge's default values; the
// entries under test follow them.
const START = { card: [], badge: DEFAULT_ITEMS } as const;

const listOf = (kind: "card" | "badge", cfg: unknown): unknown[] => {
  const list =
    kind === "card"
      ? ((cfg as SaunaCardConfig).dashboard_tiles ?? [])
      : ((cfg as SaunaBadgeConfig).items ?? []);
  expect(list.slice(0, START[kind].length)).toEqual(START[kind]);
  return list.slice(START[kind].length);
};

const pickerOf = (editor: AnyEditor): { value?: string } =>
  addFormRoot(editor).querySelector(
    ".add-custom ha-entity-picker",
  ) as HTMLElement & { value?: string };

const iconData = (editor: AnyEditor): { icon: string } =>
  (
    addFormRoot(editor).querySelector("ha-form.icon-field") as unknown as {
      data: { icon: string };
    }
  ).data;

describe.each(KINDS)("custom entries in the %s editor", (kind) => {
  it("does not carry the icon over to the next sensor", async () => {
    const editor = await mount(kind);
    const emitted = collect(editor);
    fillAddForm(editor, { entity: "sensor.a", icon: "mdi:flash" });
    submitAddForm(editor);
    await editor.updateComplete;
    expect(listOf(kind, emitted.at(-1))).toEqual([
      { entity: "sensor.a", icon: "mdi:flash" },
    ]);
    fillAddForm(editor, { entity: "sensor.b" });
    submitAddForm(editor);
    expect(listOf(kind, emitted.at(-1))).toEqual([
      { entity: "sensor.a", icon: "mdi:flash" },
      { entity: "sensor.b" },
    ]);
  });

  it("keeps what is shown equal to what is saved across a hass update", async () => {
    const editor = await mount(kind);
    const emitted = collect(editor);
    fillAddForm(editor, { entity: "sensor.a", name: "N", icon: "mdi:flash" });
    // A hass update while the form is filled in re-renders the editor.
    editor.hass = { states: {}, locale: { language: "en" } } as unknown as Hass;
    await editor.updateComplete;
    expect(pickerOf(editor).value).toBe("sensor.a");
    expect(
      (
        addFormRoot(editor).querySelector(
          '.add-custom input[type="text"]',
        ) as HTMLInputElement
      ).value,
    ).toBe("N");
    expect(iconData(editor).icon).toBe("mdi:flash");
    submitAddForm(editor);
    expect(listOf(kind, emitted.at(-1))).toEqual([
      { entity: "sensor.a", name: "N", icon: "mdi:flash" },
    ]);
  });

  it("starts a fresh draft after a cancel", async () => {
    const editor = await mount(kind);
    const emitted = collect(editor);
    fillAddForm(editor, { entity: "sensor.a", name: "N", icon: "mdi:flash" });
    await (
      editor.shadowRoot!.querySelector("sauna-tile-add-form") as
        | (HTMLElement & { updateComplete: Promise<unknown> })
        | null
    )?.updateComplete;
    const cancel = addFormRoot(editor).querySelector(
      '[aria-label="Cancel"]',
    ) as HTMLElement | null;
    expect(cancel).toBeTruthy();
    cancel!.click();
    await editor.updateComplete;
    // The add form is its own element: wait for its update too.
    await (
      editor.shadowRoot!.querySelector("sauna-tile-add-form") as HTMLElement & {
        updateComplete: Promise<unknown>;
      }
    ).updateComplete;
    expect(pickerOf(editor).value).toBe("");
    expect(iconData(editor).icon).toBe("");
    submitAddForm(editor);
    expect(emitted.at(-1)).toBeUndefined();
  });
});

describe("null entries in the editors", () => {
  it("the card editor opens with nulls and keeps the other lists", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: [null, "status"],
      hero_items: [null],
      compact_slots: { left: null },
    } as unknown as SaunaCardConfig);
    editor.hass = { states: {}, locale: { language: "en" } } as unknown as Hass;
    document.body.appendChild(editor);
    mounted.push(editor);
    await editor.updateComplete;
    const emitted = collect(editor);
    const api = editor as unknown as {
      _activeSpec: unknown;
      _add(spec: unknown, key: string): void;
    };
    api._add(api._activeSpec, "power");
    const cfg = emitted.at(-1) as SaunaCardConfig;
    expect(cfg.dashboard_tiles).toEqual(["status", "power"]);
    expect(cfg.hero_items).toEqual([null]);
    expect(cfg.compact_slots).toEqual({ left: null });
  });

  it("the badge editor opens with nulls and keeps single_item", async () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({
      type: "custom:sauna-badge",
      content: "row",
      items: [null, "status"],
      single_item: null,
    } as unknown as SaunaBadgeConfig);
    editor.hass = { states: {}, locale: { language: "en" } } as unknown as Hass;
    document.body.appendChild(editor);
    mounted.push(editor);
    await editor.updateComplete;
    const emitted = collect(editor);
    const select = editor.shadowRoot!.querySelector(
      ".tiles-row select.add",
    ) as HTMLSelectElement;
    select.value = "power";
    select.dispatchEvent(new Event("change"));
    const cfg = emitted.at(-1) as SaunaBadgeConfig;
    expect(cfg.items).toEqual(["status", "power"]);
    expect(cfg.single_item).toBeNull();
  });
});

describe("average period field", () => {
  const custom = { entity: "sensor.price" };
  const names = (editor: unknown): string[] =>
    (editor as { _schema(): Array<{ name: string }> })
      ._schema()
      .map((f) => f.name);
  for (const [entries, shown] of [
    [[custom], false],
    [[custom, "average_energy"], true],
  ] as const) {
    it(`card and badge ${shown ? "show" : "hide"} it for ${JSON.stringify(entries)}`, () => {
      const card = new SaunaCardEditor();
      card.setConfig({
        type: "custom:sauna-card",
        dashboard_tiles: [...entries],
      });
      const badge = new SaunaBadgeEditor();
      badge.setConfig({
        type: "custom:sauna-badge",
        content: "row",
        items: [...entries],
      });
      for (const editor of [card, badge]) {
        editor.hass = { states: {} } as unknown as Hass;
        expect(names(editor).includes("average_period")).toBe(shown);
      }
    });
  }
});
