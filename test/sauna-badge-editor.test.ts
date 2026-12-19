import { describe, it, expect } from "vitest";
import { SaunaBadgeEditor } from "../src/sauna-badge-editor";
import { SaunaBadge } from "../src/sauna-badge";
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

  it("shows single_item only in single mode", () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({ type: "custom:sauna-badge", content: "single" });
    const names = schemaOf(editor).map((s) => s.name);
    expect(names).toContain("single_item");
    expect(names).not.toContain("items");
  });

  it("shows items (multiple) only in row mode", () => {
    const editor = new SaunaBadgeEditor();
    editor.setConfig({ type: "custom:sauna-badge", content: "row" });
    const items = schemaOf(editor).find((s) => s.name === "items");
    expect(items).toBeTruthy();
    const sel = items!.selector.select as { multiple?: boolean };
    expect(sel.multiple).toBe(true);
    expect(schemaOf(editor).map((s) => s.name)).not.toContain("single_item");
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
    expect(pickers.length).toBe(9); // 8 cost sensors + 1 mapped manual entity
    for (const p of pickers) {
      expect(p.getAttribute("aria-label")).toBeTruthy();
    }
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
  const LEGACY_LABEL = "Sessions in total";
  interface EditorApi {
    _itemOptions(): Array<{ value: string; label: string }>;
    _valueChanged(ev: CustomEvent): void;
    _config: SaunaBadgeConfig;
  }
  const apiOf = (e: SaunaBadgeEditor): EditorApi => e as unknown as EditorApi;
  const emit = (e: SaunaBadgeEditor, value: Partial<SaunaBadgeConfig>): void =>
    apiOf(e)._valueChanged(
      new CustomEvent("value-changed", { detail: { value } }),
    );

  for (const place of ["single_item", "items"] as const)
    for (const saved of [
      ["records"],
      ["sessions_total"],
      ["records", "sessions_total"],
    ] as const) {
      it(`${place} × ${saved.join("+")}`, () => {
        const editor = new SaunaBadgeEditor();
        editor.setConfig({
          type: "custom:sauna-badge",
          content: place === "single_item" ? "single" : "row",
          ...(place === "single_item"
            ? { single_item: saved[0] }
            : { items: [...saved] }),
        });
        // Open: every saved key is offered, with the shared total label.
        const offered = apiOf(editor)._itemOptions();
        for (const k of saved) {
          expect(offered).toContainEqual({ value: k, label: LEGACY_LABEL });
        }
        if (saved.length > 1) {
          // Both stay distinct options.
          expect(offered.filter((o) => o.value === "records")).toHaveLength(1);
          expect(
            offered.filter((o) => o.value === "sessions_total"),
          ).toHaveLength(1);
        }
        // Change something else: the saved item is not dropped.
        emit(editor, { scale: 2 });
        expect(
          place === "single_item"
            ? apiOf(editor)._config.single_item
            : apiOf(editor)._config.items,
        ).toEqual(place === "single_item" ? saved[0] : saved);
        // Remove one: the other stays.
        emit(
          editor,
          place === "single_item"
            ? { single_item: "" }
            : { items: saved.slice(1) },
        );
        if (place === "single_item") {
          // A single field clears to empty; nothing is left behind.
          expect(apiOf(editor)._config.single_item).toBeFalsy();
        } else {
          expect(apiOf(editor)._config.items).toEqual(saved.slice(1));
        }
      });
    }
});
