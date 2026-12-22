import { describe, it, expect } from "vitest";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import { SaunaBadgeEditor } from "../src/sauna-badge-editor";
import { SaunaCard } from "../src/sauna-card";
import { t } from "../src/i18n";
import { COST_KEYS } from "../src/utils/costs";
import {
  ENERGY_MAP_ROWS,
  SESSION_MAP_ROWS,
  TIME_MAP_ROWS,
} from "../src/editor/cost-entities";
import type { Hass, SaunaCardConfig } from "../src/types";

describe("sauna-card-editor", () => {
  it("registers the editor element", () => {
    expect(customElements.get("sauna-card-editor")).toBe(SaunaCardEditor);
  });

  it("is returned by the card's getConfigElement", () => {
    const el = SaunaCard.getConfigElement();
    expect(el.tagName.toLowerCase()).toBe("sauna-card-editor");
  });

  it("stores the config via setConfig", () => {
    const editor = new SaunaCardEditor();
    const cfg: SaunaCardConfig = {
      type: "custom:sauna-card",
      layout: "compact",
    };
    editor.setConfig(cfg);
    // @ts-expect-error reading the private field for the test
    expect(editor._config).toEqual(cfg);
  });

  it("exposes both graph toggles as boolean form fields", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const schema = (
      editor as unknown as {
        _schema(): Array<{ name: string; selector: Record<string, unknown> }>;
      }
    )._schema();
    const heatup = schema.find((f) => f.name === "show_heatup_graph");
    const cooldown = schema.find((f) => f.name === "show_cooldown_graph");
    expect(heatup?.selector).toHaveProperty("boolean");
    expect(cooldown?.selector).toHaveProperty("boolean");
  });

  it("exposes tap_more_info as a boolean form field", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const schema = (
      editor as unknown as {
        _schema(): Array<{ name: string; selector: Record<string, unknown> }>;
      }
    )._schema();
    const tap = schema.find((f) => f.name === "tap_more_info");
    expect(tap?.selector).toHaveProperty("boolean");
  });

  it("merges ha-form changes over the config, preserving non-schema keys", () => {
    const editor = new SaunaCardEditor();
    // integration is not in the form schema and must survive an edit.
    editor.setConfig({
      type: "custom:sauna-card",
      integration: "harvia_sauna",
    });
    const received: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) => {
      received.push((e as CustomEvent).detail.config);
    });
    // ha-form emits only the keys it knows (no `integration`).
    (
      editor as unknown as { _valueChanged(e: CustomEvent): void }
    )._valueChanged(
      new CustomEvent("value-changed", {
        detail: {
          value: {
            type: "custom:sauna-card",
            layout: "thermostat-hero",
            name: "Bastu",
          },
        },
      }),
    );
    expect(received).toEqual([
      {
        type: "custom:sauna-card",
        integration: "harvia_sauna",
        layout: "thermostat-hero",
        name: "Bastu",
      },
    ]);
  });

  it("does not bake the default-on toggles into config on an unrelated edit", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const received: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      received.push((e as CustomEvent).detail.config),
    );
    // ha-form re-emits the full data, including the normalised default-on toggles.
    (
      editor as unknown as { _valueChanged(e: CustomEvent): void }
    )._valueChanged(
      new CustomEvent("value-changed", {
        detail: {
          value: {
            type: "custom:sauna-card",
            name: "Bastu",
            show_heatup_graph: true,
            show_cooldown_graph: true,
            cooldown_include_heatup: true,
            tap_more_info: true,
          },
        },
      }),
    );
    const cfg = received.at(-1)! as unknown as Record<string, unknown>;
    expect(cfg.name).toBe("Bastu");
    for (const k of [
      "show_heatup_graph",
      "show_cooldown_graph",
      "cooldown_include_heatup",
      "tap_more_info",
    ]) {
      expect(k in cfg).toBe(false);
    }
  });

  it("keeps a toggle set to a non-default value", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const received: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      received.push((e as CustomEvent).detail.config),
    );
    (
      editor as unknown as { _valueChanged(e: CustomEvent): void }
    )._valueChanged(
      new CustomEvent("value-changed", {
        detail: {
          value: { type: "custom:sauna-card", show_heatup_graph: false },
        },
      }),
    );
    expect(received.at(-1)!.show_heatup_graph).toBe(false);
  });

  it("exposes the cost options as form fields", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const schema = (
      editor as unknown as {
        _schema(): Array<{ name: string; selector: Record<string, unknown> }>;
      }
    )._schema();
    const sel = (n: string) => schema.find((f) => f.name === n)?.selector;
    expect(sel("show_start_cost")).toHaveProperty("boolean");
    expect(sel("cost_currency")).toHaveProperty("text");
    expect(sel("show_cost_currency")).toHaveProperty("boolean");
    expect(sel("cost_decimals")).toHaveProperty("number");
  });

  it("hides show_start_cost when the main area is off, but not in compact", () => {
    const names = (cfg: Partial<SaunaCardConfig>): string[] => {
      const editor = new SaunaCardEditor();
      editor.setConfig({ type: "custom:sauna-card", ...cfg });
      return (editor as unknown as { _schema(): Array<{ name: string }> })
        ._schema()
        .map((s) => s.name);
    };
    expect(names({})).toContain("show_start_cost");
    expect(names({ show_main: false })).not.toContain("show_start_cost");
    expect(names({ show_main: false, layout: "compact" })).toContain(
      "show_start_cost",
    );
  });

  it("renders a cost sensor picker for every cost figure", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    expect(
      editor.shadowRoot!.querySelectorAll(".costfold ha-entity-picker").length,
    ).toBe(8);
    document.body.removeChild(editor);
  });

  it("sets and clears the cost entity map", () => {
    const { editor, emitted } = makeEditor();
    const api = editor as unknown as {
      _setCostEntities(m: Record<string, string>): void;
    };
    api._setCostEntities({ month: "sensor.month" });
    expect(emitted.at(-1)!.cost_entities).toEqual({ month: "sensor.month" });
    api._setCostEntities({});
    expect("cost_entities" in emitted.at(-1)!).toBe(false);
  });

  it("names every entity picker (cost and manual mapping)", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: { thermostat: "climate.x" },
    });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const addRoot = editor.shadowRoot!.querySelector(
      "sauna-tile-add-form",
    )!.shadowRoot!;
    const pickers = [
      ...editor.shadowRoot!.querySelectorAll("ha-entity-picker"),
      ...addRoot.querySelectorAll("ha-entity-picker"),
    ];
    // One per cost, session, energy and time row, plus the one mapped manual
    // entity and the one in the tile add form, counted from the maps so a new family cannot be forgotten.
    expect(pickers.length).toBe(
      COST_KEYS.length +
        SESSION_MAP_ROWS.length +
        ENERGY_MAP_ROWS.length +
        TIME_MAP_ROWS.length +
        2,
    );
    const labels = pickers.map((p) => p.getAttribute("aria-label"));
    for (const label of labels) expect(label).toBeTruthy();
    // Every field has its own name.
    expect(new Set(labels).size).toBe(labels.length);
    expect(
      editor
        .shadowRoot!.querySelector(".costfold ha-entity-picker")!
        .getAttribute("aria-label"),
    ).toBe("Cost if started now");
    document.body.removeChild(editor);
  });

  it("keeps custom entries when reordering and removing", () => {
    const custom = { entity: "sensor.x", name: "X" };
    const { api, emitted } = makeEditor({
      dashboard_tiles: ["humidity", custom, "power"],
    });
    const spec = api._activeSpec!;
    expect(api._list(spec)).toEqual(["humidity", custom, "power"]);
    api._move(spec, 1, -1);
    expect(emitted.at(-1)!.dashboard_tiles).toEqual([
      custom,
      "humidity",
      "power",
    ]);
    api._remove(spec, 0);
    expect(emitted.at(-1)!.dashboard_tiles).toEqual(["humidity", "power"]);
  });

  it("adds a custom sensor through the add form, never an empty row", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", dashboard_tiles: [] });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const emitted: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      emitted.push((e as CustomEvent).detail.config),
    );
    const form = (
      editor.shadowRoot!.querySelector("sauna-tile-add-form") as HTMLElement
    ).shadowRoot!.querySelector(".add-custom") as HTMLFormElement;
    // A started row without an entity changes nothing.
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(emitted).toHaveLength(0);
    const picker = form.querySelector("ha-entity-picker") as HTMLElement & {
      value?: string;
    };
    picker.value = "sensor.x";
    picker.dispatchEvent(
      new CustomEvent("value-changed", { detail: { value: "sensor.x" } }),
    );
    form.querySelector("ha-form.icon-field")!.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value: { icon: "mdi:flash" } },
      }),
    );
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(emitted.at(-1)!.dashboard_tiles).toEqual([
      { entity: "sensor.x", icon: "mdi:flash" },
    ]);
    document.body.removeChild(editor);
  });

  it("never saves an empty entity when a row's picker is cleared", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: [{ entity: "sensor.x", name: "X" }],
    });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const emitted: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      emitted.push((e as CustomEvent).detail.config),
    );
    const picker = editor.shadowRoot!.querySelector(
      ".row.custom ha-entity-picker",
    ) as HTMLElement & { value?: string };
    picker.dispatchEvent(
      new CustomEvent("value-changed", { detail: { value: "" } }),
    );
    expect(emitted).toHaveLength(0);
    expect(picker.value).toBe("sensor.x");
    document.body.removeChild(editor);
  });

  it("uses Home Assistant's icon selector for the icon field", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: [{ entity: "sensor.x" }],
    });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const form = editor.shadowRoot!.querySelector(
      ".row.custom ha-form",
    ) as HTMLElement & { schema?: Array<{ name: string; selector?: unknown }> };
    expect(form).toBeTruthy();
    expect(form.schema).toEqual([{ name: "icon", selector: { icon: {} } }]);
    document.body.removeChild(editor);
  });

  it("does not bake the default month count into the config", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const emitted: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      emitted.push((e as CustomEvent).detail.config),
    );
    (
      editor as unknown as { _valueChanged(e: CustomEvent): void }
    )._valueChanged(
      new CustomEvent("value-changed", {
        detail: { value: { type: "custom:sauna-card", table_length: 5 } },
      }),
    );
    expect("table_length" in emitted.at(-1)!).toBe(false);
    (
      editor as unknown as { _valueChanged(e: CustomEvent): void }
    )._valueChanged(
      new CustomEvent("value-changed", {
        detail: { value: { type: "custom:sauna-card", table_length: 8 } },
      }),
    );
    expect(emitted.at(-1)!.table_length).toBe(8);
  });

  it("gives every field an accessible name", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: { thermostat: "climate.x" },
    });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const fields = [
      ...editor.shadowRoot!.querySelectorAll("ha-entity-picker, input, select"),
    ];
    for (const f of fields) {
      const named = f.hasAttribute("aria-label") || f.closest("label") !== null;
      expect(named, `${f.tagName} ${f.outerHTML.slice(0, 60)}`).toBe(true);
    }
    document.body.removeChild(editor);
  });
});

// Access the editor's private tile-list API for focused unit tests.
interface TileSpec {
  configKey: "dashboard_tiles" | "hero_items";
  defaults: readonly string[];
  titleKey: string;
}
interface TileApi {
  _activeSpec: TileSpec | undefined;
  _list(spec: TileSpec): string[];
  _move(spec: TileSpec, i: number, dir: -1 | 1): void;
  _remove(spec: TileSpec, i: number): void;
  _add(spec: TileSpec, key: string): void;
  _resetSection(spec: TileSpec): void;
  _resetAll(): void;
  _setSlot(pos: "left" | "mid" | "right", value: string): void;
  _resetCompact(): void;
}

function makeEditor(config: Partial<SaunaCardConfig> = {}): {
  editor: SaunaCardEditor;
  api: TileApi;
  emitted: SaunaCardConfig[];
} {
  const editor = new SaunaCardEditor();
  editor.setConfig({ type: "custom:sauna-card", ...config });
  const emitted: SaunaCardConfig[] = [];
  editor.addEventListener("config-changed", (e) =>
    emitted.push((e as CustomEvent).detail.config),
  );
  return { editor, api: editor as unknown as TileApi, emitted };
}

describe("sauna-card-editor tile list", () => {
  it("the active spec follows the selected layout", () => {
    expect(makeEditor().api._activeSpec?.configKey).toBe("dashboard_tiles");
    expect(
      makeEditor({ layout: "thermostat-hero" }).api._activeSpec?.configKey,
    ).toBe("hero_items");
    // Compact has no tile section yet.
    expect(makeEditor({ layout: "compact" }).api._activeSpec).toBeUndefined();
  });

  it("falls back to the dashboard defaults when unset", () => {
    const { api } = makeEditor();
    const spec = api._activeSpec!;
    expect(api._list(spec)).toEqual([
      "humidity",
      "power",
      "energy",
      "remaining",
      "door",
      "sessions_week",
      // Added for costs (issue #55); hidden until a cost sensor is chosen.
      "cost_month",
    ]);
  });

  it("adds, reorders and removes items", () => {
    const { api, emitted } = makeEditor({
      dashboard_tiles: ["humidity", "power"],
    });
    const spec = api._activeSpec!;
    api._add(spec, "status");
    expect(emitted.at(-1)!.dashboard_tiles).toEqual([
      "humidity",
      "power",
      "status",
    ]);
    // Each op reads back the editor's now-updated config.
    api._move(spec, 0, 1);
    expect(emitted.at(-1)!.dashboard_tiles).toEqual([
      "power",
      "humidity",
      "status",
    ]);
    api._remove(spec, 0);
    expect(emitted.at(-1)!.dashboard_tiles).toEqual(["humidity", "status"]);
  });

  it("ignores invalid added keys (prototype-safe)", () => {
    const { api, emitted } = makeEditor({ dashboard_tiles: ["power"] });
    api._add(api._activeSpec!, "toString");
    expect(emitted).toHaveLength(0);
  });

  it("section reset clears just that layout's key", () => {
    const { api, emitted } = makeEditor({
      dashboard_tiles: ["humidity"],
      hero_items: ["status"],
    });
    api._resetSection(api._activeSpec!);
    const cfg = emitted.at(-1)!;
    expect("dashboard_tiles" in cfg).toBe(false);
    expect(cfg.hero_items).toEqual(["status"]); // other layout untouched
  });

  it("reset-all strips every per-layout list", () => {
    const { api, emitted } = makeEditor({
      dashboard_tiles: ["humidity"],
      hero_items: ["status"],
      compact_slots: { left: "status" },
    });
    api._resetAll();
    const cfg = emitted.at(-1)!;
    expect("dashboard_tiles" in cfg).toBe(false);
    expect("hero_items" in cfg).toBe(false);
    expect("compact_slots" in cfg).toBe(false);
  });

  it("compact slots: set one, leave the rest at their defaults, reset all three", () => {
    const { api, emitted } = makeEditor({ layout: "compact" });
    // No tile spec for compact; slots are edited via _setSlot.
    expect(api._activeSpec).toBeUndefined();
    api._setSlot("right", "humidity");
    const cfg = emitted.at(-1)!;
    // Only the chosen slot is stored: the untouched ones keep their defaults,
    // and with them the default rule for having no value.
    expect(cfg.compact_slots).toEqual({ right: "humidity" });
    api._resetCompact();
    expect("compact_slots" in emitted.at(-1)!).toBe(false);
  });
});

describe("sauna-card-editor main-area options", () => {
  interface Field {
    name: string;
    selector: Record<string, unknown>;
  }
  const schema = (editor: SaunaCardEditor): Field[] =>
    (editor as unknown as { _schema(): Field[] })._schema();
  const names = (editor: SaunaCardEditor): string[] =>
    schema(editor).map((f) => f.name);

  it("exposes show_main as a boolean before the settings it governs", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const list = schema(editor);
    const i = list.findIndex((f) => f.name === "show_main");
    expect(i).toBeGreaterThan(-1);
    expect(list[i].selector).toHaveProperty("boolean");
    expect(i).toBeLessThan(list.findIndex((f) => f.name === "controls"));
    expect(i).toBeLessThan(
      list.findIndex((f) => f.name === "show_heatup_graph"),
    );
  });

  it("hides show_main in the compact layout (no effect there)", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", layout: "compact" });
    expect(names(editor)).not.toContain("show_main");
  });

  it("keeps the main-area settings in compact even with show_main off", () => {
    // show_main has no effect in compact, so it must not hide settings there.
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      layout: "compact",
      show_main: false,
    });
    const list = names(editor);
    expect(list).not.toContain("show_main");
    for (const key of ["controls", "show_presets", "show_preheat"]) {
      expect(list).toContain(key);
    }
  });

  it("hides the main-area settings when show_main is off", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", show_main: false });
    const list = names(editor);
    for (const key of [
      "controls",
      "show_presets",
      "show_preheat",
      "show_heatup_graph",
      "show_cooldown_graph",
      "cooldown_target_temp",
      "cooldown_include_heatup",
    ]) {
      expect(list).not.toContain(key);
    }
    // Still meaningful without the main area: tiles, the pill's remote cue,
    // more-info on the remaining readouts, and language.
    for (const key of ["remote_off_action", "tap_more_info", "language"]) {
      expect(list).toContain(key);
    }
  });

  it("shows the main-area settings by default and when show_main is on", () => {
    for (const cfg of [{}, { show_main: true }]) {
      const editor = new SaunaCardEditor();
      editor.setConfig({ type: "custom:sauna-card", ...cfg });
      const list = names(editor);
      for (const key of [
        "controls",
        "show_presets",
        "show_preheat",
        "show_heatup_graph",
        "show_cooldown_graph",
        "cooldown_target_temp",
        "cooldown_include_heatup",
      ]) {
        expect(list).toContain(key);
      }
    }
  });

  it("keeps show_main out of the config when left on, but saves it when off", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const received: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      received.push((e as CustomEvent).detail.config),
    );
    const change = (value: Record<string, unknown>): void =>
      (
        editor as unknown as { _valueChanged(e: CustomEvent): void }
      )._valueChanged(
        new CustomEvent("value-changed", {
          detail: { value: { type: "custom:sauna-card", ...value } },
        }),
      );
    change({ show_main: true });
    expect("show_main" in (received.at(-1)! as object)).toBe(false);
    change({ show_main: false });
    expect(received.at(-1)!.show_main).toBe(false);
  });

  it("is translated in all four locales", () => {
    for (const lang of ["en", "sv", "fi", "de"]) {
      const v = t("editor.show_main", lang);
      expect(v).not.toBe("editor.show_main");
      expect(v.length).toBeGreaterThan(0);
    }
  });
});

describe("sauna-card-editor show_status", () => {
  interface Field {
    name: string;
    selector: Record<string, unknown>;
  }
  const schema = (editor: SaunaCardEditor): Field[] =>
    (editor as unknown as { _schema(): Field[] })._schema();
  const names = (editor: SaunaCardEditor): string[] =>
    schema(editor).map((f) => f.name);

  it("sits directly after show_main", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const list = schema(editor);
    const i = list.findIndex((f) => f.name === "show_status");
    expect(i).toBeGreaterThan(0);
    expect(list[i - 1].name).toBe("show_main");
    expect(list[i].selector).toHaveProperty("boolean");
  });

  it("is hidden in the compact layout", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", layout: "compact" });
    expect(names(editor)).not.toContain("show_status");
  });

  it("stays when show_main is off (independent settings)", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", show_main: false });
    expect(names(editor)).toContain("show_status");
  });

  it("keeps show_status out of the config when left on, but saves it when off", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    const received: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      received.push((e as CustomEvent).detail.config),
    );
    const change = (value: Record<string, unknown>): void =>
      (
        editor as unknown as { _valueChanged(e: CustomEvent): void }
      )._valueChanged(
        new CustomEvent("value-changed", {
          detail: { value: { type: "custom:sauna-card", ...value } },
        }),
      );
    change({ show_status: true });
    expect("show_status" in (received.at(-1)! as object)).toBe(false);
    change({ show_status: false });
    expect(received.at(-1)!.show_status).toBe(false);
  });

  it("is translated in all four locales", () => {
    for (const lang of ["en", "sv", "fi", "de"]) {
      const v = t("editor.show_status", lang);
      expect(v).not.toBe("editor.show_status");
      expect(v.length).toBeGreaterThan(0);
    }
  });
});

describe("editor labels", () => {
  for (const lang of ["en", "sv", "fi", "de"]) {
    it(`translates every card editor field (${lang})`, () => {
      const editor = new SaunaCardEditor();
      editor.setConfig({ type: "custom:sauna-card", language: lang });
      editor.hass = {
        states: {},
        locale: { language: lang },
      } as unknown as Hass;
      const schema = (
        editor as unknown as {
          _schema(): Array<{ name: string }>;
          _computeLabel(f: { name: string }): string;
        }
      )._schema();
      expect(schema.length).toBeGreaterThan(0);
      for (const field of schema) {
        const label = (
          editor as unknown as {
            _computeLabel(f: { name: string }): string;
          }
        )._computeLabel({ name: field.name });
        expect(label, `${lang} ${field.name}`).not.toBe(field.name);
        expect(label, `${lang} ${field.name}`).not.toMatch(/^editor\./);
      }
    });
  }
});

describe("sauna-card-editor tile icons toggle", () => {
  it("emits show_tile_icons and drops it again when off", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const emitted: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      emitted.push((e as CustomEvent).detail.config),
    );
    // The switch is an ha-form boolean in the content panel.
    const form = [...editor.shadowRoot!.querySelectorAll("ha-form")].find((f) =>
      (f as unknown as { schema: { name: string }[] }).schema.some(
        (s) => s.name === "show_tile_icons",
      ),
    ) as unknown as HTMLElement & { data: Record<string, unknown> };
    expect(form).toBeTruthy();
    expect(form.data.show_tile_icons).toBe(false);
    const toggle = (on: boolean): boolean =>
      form.dispatchEvent(
        new CustomEvent("value-changed", {
          detail: { value: { ...form.data, show_tile_icons: on } },
        }),
      );
    toggle(true);
    expect(emitted.at(-1)!.show_tile_icons).toBe(true);
    toggle(false);
    expect("show_tile_icons" in emitted.at(-1)!).toBe(false);
    document.body.removeChild(editor);
  });
});

describe("saved legacy items in the card editor", () => {
  const LABEL = "Sessions in total";
  const CASES = [
    ["records"],
    ["sessions_total"],
    ["records", "sessions_total"],
  ] as const;

  for (const saved of CASES) {
    it(`compact slots offer and keep ${saved.join("+")}`, async () => {
      const { editor, api, emitted } = makeEditor({
        layout: "compact",
        compact_slots: {
          left: saved[0],
          mid: "name",
          right: saved[1] ?? "status",
        },
      });
      editor.hass = {
        states: {},
        locale: { language: "en" },
      } as unknown as Hass;
      document.body.appendChild(editor);
      await editor.updateComplete;
      const names = [
        ...editor.shadowRoot!.querySelectorAll(".slotrow .row .name"),
      ].map((el) => el.textContent?.trim());
      expect(names.filter((n) => n === LABEL)).toHaveLength(saved.length);
      // Change another slot: the saved one stays.
      api._setSlot("mid", "status");
      expect(emitted.at(-1)!.compact_slots!.left).toBe(saved[0]);
      // Remove it: the other stays.
      api._setSlot("left", "none");
      expect(emitted.at(-1)!.compact_slots!.left).toBe("none");
      expect(emitted.at(-1)!.compact_slots!.right).toBe(saved[1] ?? "status");
      document.body.removeChild(editor);
    });
  }

  for (const layout of ["status-dashboard", "thermostat-hero"] as const)
    for (const saved of CASES) {
      it(`${layout} list keeps and removes ${saved.join("+")} one by one`, () => {
        const key =
          layout === "status-dashboard" ? "dashboard_tiles" : "hero_items";
        const { api, emitted } = makeEditor({ layout, [key]: [...saved] });
        const spec = api._activeSpec!;
        expect(api._list(spec)).toEqual(saved);
        api._add(spec, "status");
        expect(emitted.at(-1)![key]).toEqual([...saved, "status"]);
        api._remove(spec, 0);
        expect(emitted.at(-1)![key]).toEqual([...saved.slice(1), "status"]);
      });
    }

  it("renders a saved records with the total's label", async () => {
    const { editor } = makeEditor({ dashboard_tiles: ["records"] });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const names = [...editor.shadowRoot!.querySelectorAll(".row .name")].map(
      (el) => el.textContent?.trim(),
    );
    expect(names).toEqual([LABEL]);
    document.body.removeChild(editor);
  });
});

describe("sauna-card-editor month table options", () => {
  it("offers the month table options only when relevant", () => {
    const names = (cfg: Partial<SaunaCardConfig>): string[] => {
      const editor = new SaunaCardEditor();
      editor.setConfig({ type: "custom:sauna-card", ...cfg });
      return (editor as unknown as { _schema(): Array<{ name: string }> })
        ._schema()
        .map((s) => s.name);
    };
    expect(names({})).toContain("table");
    expect(names({})).not.toContain("table_length");
    expect(names({ table: true })).toEqual(
      expect.arrayContaining(["table_length", "table_columns"]),
    );
    expect(names({ layout: "compact", table: true })).not.toContain("table");
  });

  it("shows the default columns and does not bake them in", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", table: true });
    const data = (editor as unknown as { render(): unknown }).render();
    expect(data).toBeTruthy();
    const emitted: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      emitted.push((e as CustomEvent).detail.config),
    );
    const change = (value: Record<string, unknown>) =>
      (
        editor as unknown as { _valueChanged(e: CustomEvent): void }
      )._valueChanged(new CustomEvent("value-changed", { detail: { value } }));
    change({
      type: "custom:sauna-card",
      table_columns: ["sessions", "energy", "cost"],
    });
    expect("table_columns" in emitted.at(-1)!).toBe(false);
    change({
      type: "custom:sauna-card",
      table_columns: ["cost", "sessions", "energy"],
    });
    expect(emitted.at(-1)!.table_columns).toEqual([
      "cost",
      "sessions",
      "energy",
    ]);
  });
});

describe("the header", () => {
  for (const layout of ["status-dashboard", "thermostat-hero"] as const) {
    for (const show_title of [undefined, true, false]) {
      for (const show_status of [undefined, true, false]) {
        it(`${layout}: title ${show_title}, status ${show_status}`, async () => {
          const card = new SaunaCard();
          card.setConfig({
            type: "custom:sauna-card",
            name: "Bastun",
            layout,
            show_title,
            show_status,
          });
          card.hass = {
            states: {
              "climate.t": {
                entity_id: "climate.t",
                state: "off",
                attributes: {},
              },
            },
            entities: {
              "climate.t": {
                entity_id: "climate.t",
                platform: "harvia_sauna",
                translation_key: "thermostat",
                device_id: "d1",
              },
            },
            locale: { language: "en" },
          } as unknown as Hass;
          document.body.appendChild(card);
          await card.updateComplete;
          const $ = (q: string): Element | null =>
            card.shadowRoot!.querySelector(q);
          expect($("ha-card")).not.toBeNull();
          expect($(".head .title")?.textContent).toBe(
            show_title === false ? undefined : "Bastun",
          );
          expect($(".head .badge") !== null).toBe(show_status !== false);
          expect($(".head") !== null).toBe(
            show_title !== false || show_status !== false,
          );
          card.remove();
        });
      }
    }
  }

  it("rejects a show_title that is not a boolean", () => {
    expect(() =>
      new SaunaCard().setConfig({
        type: "custom:sauna-card",
        show_title: "no",
      }),
    ).toThrow("show_title");
  });
});

describe("language and region fields", () => {
  for (const [name, Editor] of [
    ["card", SaunaCardEditor],
    ["badge", SaunaBadgeEditor],
  ] as const) {
    it(`${name}: stores a chosen locale and drops automatic and empty`, () => {
      const editor = new Editor();
      editor.setConfig({ type: `custom:sauna-${name}`, locale: "sv-AX" });
      const inner = editor as unknown as {
        _schema(): { name: string; selector: { select: never } }[];
        _valueChanged(e: CustomEvent): void;
      };
      const select = inner._schema().find((f) => f.name === "locale")!.selector
        .select as { custom_value: boolean; options: { value: string }[] };
      expect(select.custom_value).toBe(true);
      expect(select.options[0].value).toBe("auto");
      // A tag from YAML that is not in the list is still offered.
      expect(select.options.map((o) => o.value)).toContain("sv-AX");
      const received: Record<string, unknown>[] = [];
      editor.addEventListener("config-changed", (e) =>
        received.push((e as CustomEvent).detail.config),
      );
      for (const [value, stored] of [
        ["en-GB", "en-GB"],
        ["auto", undefined],
        ["fi-FI", "fi-FI"],
        ["", undefined],
      ]) {
        inner._valueChanged(
          new CustomEvent("value-changed", {
            detail: { value: { locale: value } },
          }),
        );
        expect(received.at(-1)!.locale).toBe(stored);
        expect("locale" in received.at(-1)!).toBe(stored !== undefined);
      }
    });
  }
});
