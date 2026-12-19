import { describe, it, expect } from "vitest";
import { SaunaBadgeEditor } from "../src/sauna-badge-editor";
import { SaunaBadge } from "../src/sauna-badge";
import { COST_KEYS } from "../src/utils/costs";
import {
  ENERGY_MAP_ROWS,
  SESSION_MAP_ROWS,
  TIME_MAP_ROWS,
} from "../src/editor/cost-entities";
import type { Hass, SaunaBadgeConfig } from "../src/types";

type SchemaItem = { name: string; selector: Record<string, unknown> };

function schemaOf(editor: SaunaBadgeEditor): SchemaItem[] {
  return (editor as unknown as { _schema(): SchemaItem[] })._schema();
}

describe("sauna-badge-editor", () => {
  it("registers the editor element", () => {
    expect(customElements.get("sauna-badge-editor")).toBe(SaunaBadgeEditor);
  });

  it("is returned by the badge's getConfigElement", () => {
    const el = SaunaBadge.getConfigElement();
    expect(el.tagName.toLowerCase()).toBe("sauna-badge-editor");
  });

  it("back-fills the type via setConfig", () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({ content: "single" } as SaunaBadgeConfig);
    // @ts-expect-error reading the private field for the test
    expect(editor._config.type).toBe("custom:sauna-badge");
  });

  // The single item and the row items moved from ha-form selects to the
  // shared list editor (same config keys), so the mode check reads the
  // rendered sections instead of the schema.
  async function sections(content: "single" | "row"): Promise<string[]> {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({ type: "custom:sauna-badge", content });
    editor.hass = { states: {}, locale: { language: "en" } } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const found = [
      ...editor.shadowRoot!.querySelectorAll(".tiles-single, .tiles-row"),
    ].map((e) => e.className.split(" ").find((c) => c.startsWith("tiles-")));
    document.body.removeChild(editor);
    return found as string[];
  }

  it("shows the single item list only in single mode", async () => {
    expect(await sections("single")).toEqual(["tiles-single"]);
  });

  it("shows the items list only in row mode", async () => {
    expect(await sections("row")).toEqual(["tiles-row"]);
  });

  it("shows label_position only when show_label is set", () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({ type: "custom:sauna-badge" });
    expect(schemaOf(editor).map((s) => s.name)).not.toContain("label_position");
    editor.setConfig({ type: "custom:sauna-badge", show_label: true });
    expect(schemaOf(editor).map((s) => s.name)).toContain("label_position");
  });

  it("merges ha-form changes over config, preserving hidden keys", () => {
    const editor = new SaunaBadgeEditor();
    // integration is not in the form schema and must survive an edit.
    editor.setConfig({
      type: "custom:sauna-badge",
      integration: "harvia_sauna",
    });
    const received: SaunaBadgeConfig[] = [];
    editor.addEventListener("config-changed", (e) => {
      received.push((e as CustomEvent).detail.config);
    });
    (
      editor as unknown as { _valueChanged(e: CustomEvent): void }
    )._valueChanged(
      new CustomEvent("value-changed", {
        detail: { value: { type: "custom:sauna-badge", visual: "ring_value" } },
      }),
    );
    expect(received).toEqual([
      {
        type: "custom:sauna-badge",
        integration: "harvia_sauna",
        visual: "ring_value",
      },
    ]);
  });

  it("exposes the cost options as form fields", () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({ type: "custom:sauna-badge" });
    const names = schemaOf(editor).map((s) => s.name);
    for (const n of ["cost_currency", "show_cost_currency", "cost_decimals"]) {
      expect(names).toContain(n);
    }
  });

  it("sets and clears the cost entity map", () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({ type: "custom:sauna-badge" });
    const received: SaunaBadgeConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      received.push((e as CustomEvent).detail.config),
    );
    const api = editor as unknown as {
      _setCostEntities(m: Record<string, string>): void;
    };
    api._setCostEntities({ total: "sensor.total" });
    expect(received.at(-1)!.cost_entities).toEqual({ total: "sensor.total" });
    api._setCostEntities({});
    expect("cost_entities" in received.at(-1)!).toBe(false);
  });

  it("never saves an empty entity when a row's picker is cleared", async () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({
      type: "custom:sauna-badge",
      content: "row",
      items: [{ entity: "sensor.x" }],
    });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const emitted: SaunaBadgeConfig[] = [];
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

  it("names every entity picker (cost and manual mapping)", async () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({
      type: "custom:sauna-badge",
      integration: "manual",
      entity_map: { thermostat: "climate.x" },
    });
    editor.hass = {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    document.body.appendChild(editor);
    await editor.updateComplete;
    const pickers = [
      ...editor.shadowRoot!.querySelectorAll("ha-entity-picker"),
    ];
    // One per cost, session, energy and time row, plus the one mapped manual
    // entity, counted from the maps so a new family cannot be forgotten.
    expect(pickers.length).toBe(
      COST_KEYS.length +
        SESSION_MAP_ROWS.length +
        ENERGY_MAP_ROWS.length +
        TIME_MAP_ROWS.length +
        1,
    );
    const labels = pickers.map((p) => p.getAttribute("aria-label"));
    for (const label of labels) expect(label).toBeTruthy();
    // Every field has its own name.
    expect(new Set(labels).size).toBe(labels.length);
    document.body.removeChild(editor);
  });
});

describe("editor labels", () => {
  for (const lang of ["en", "sv", "fi", "de"]) {
    it(`translates every badge editor field (${lang})`, () => {
      const editor = new SaunaBadgeEditor();
      editor.setConfig({ type: "custom:sauna-badge", language: lang });
      editor.hass = {
        states: {},
        locale: { language: lang },
      } as unknown as Hass;
      const schema = schemaOf(editor);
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

describe("saved legacy items", () => {
  const LABEL = "Sessions in total";
  for (const [place, saved] of [
    ["single_item", ["records"]],
    ["single_item", ["sessions_total"]],
    ["items", ["records"]],
    ["items", ["sessions_total"]],
    ["items", ["records", "sessions_total"]],
  ] as Array<["single_item" | "items", string[]]>) {
    it(`${place} × ${saved.join("+")}`, async () => {
      const value = place === "single_item" ? saved[0] : saved;
      const editor = new SaunaBadgeEditor();
      editor.setConfig({
        type: "custom:sauna-badge",
        content: place === "single_item" ? "single" : "row",
        [place]: value,
      } as SaunaBadgeConfig);
      editor.hass = {
        states: {},
        locale: { language: "en" },
      } as unknown as Hass;
      const emitted: SaunaBadgeConfig[] = [];
      editor.addEventListener("config-changed", (e) =>
        emitted.push((e as CustomEvent).detail.config),
      );
      document.body.appendChild(editor);
      await editor.updateComplete;
      // Open: every saved key has its own labelled row, and nothing is saved.
      const rows = [...editor.shadowRoot!.querySelectorAll(".rows .row")];
      expect(
        rows.map((r) => r.querySelector(".name")?.textContent?.trim()),
      ).toEqual(saved.map(() => LABEL));
      expect(emitted).toEqual([]);
      // Change something else: the saved item is not dropped.
      (
        editor as unknown as { _valueChanged(ev: CustomEvent): void }
      )._valueChanged(
        new CustomEvent("value-changed", { detail: { value: { scale: 2 } } }),
      );
      expect(emitted.at(-1)![place]).toEqual(value);
      // Remove the first: the other stays.
      (rows[0].querySelector(".del") as HTMLButtonElement).click();
      const rest = saved.slice(1);
      expect(emitted.at(-1)![place]).toEqual(rest.length ? rest : undefined);
      document.body.removeChild(editor);
    });
  }
});
