// A list with one place (the badge's single item, each compact slot) always
// offers the custom-sensor form, and a sensor added there replaces what the
// place shows, as a catalog choice does.

import { afterEach, describe, expect, it } from "vitest";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import { SaunaBadgeEditor } from "../src/sauna-badge-editor";
import type { Hass } from "../src/types";

const made: HTMLElement[] = [];
afterEach(() => {
  for (const el of made.splice(0)) el.remove();
});

type Editor = HTMLElement & {
  setConfig(c: Record<string, unknown>): void;
  hass?: Hass;
  updateComplete: Promise<boolean>;
};

async function mount(
  Ctor: new () => Editor,
  config: Record<string, unknown>,
): Promise<{ editor: Editor; emitted: Record<string, unknown>[] }> {
  const editor = new Ctor();
  editor.setConfig(config);
  editor.hass = {
    states: {},
    locale: { language: "en" },
  } as unknown as Hass;
  const emitted: Record<string, unknown>[] = [];
  editor.addEventListener("config-changed", (e) =>
    emitted.push((e as CustomEvent).detail.config),
  );
  document.body.appendChild(editor);
  made.push(editor);
  await editor.updateComplete;
  return { editor, emitted };
}

/** Add a sensor through one add form. */
async function addSensor(form: Element | null, entity: string): Promise<void> {
  expect(form, "the place offers the custom-sensor form").toBeTruthy();
  await (form as unknown as { updateComplete: Promise<unknown> })
    .updateComplete;
  const root = form!.shadowRoot!;
  const picker = root.querySelector(".add-custom ha-entity-picker")!;
  picker.dispatchEvent(
    new CustomEvent("value-changed", { detail: { value: entity } }),
  );
  root
    .querySelector(".add-custom")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
}

describe("badge with one value", () => {
  for (const [label, extra] of [
    ["showing the default value", {}],
    ["with its own value", { single_item: "humidity" }],
    ["with its own sensor", { single_item: { entity: "sensor.old" } }],
  ] as const) {
    it(`replaces the value with an added sensor, ${label}`, async () => {
      const { editor, emitted } = await mount(SaunaBadgeEditor as never, {
        type: "custom:sauna-badge",
        content: "single",
        ...extra,
      });
      await addSensor(
        editor.shadowRoot!.querySelector(".tiles-single sauna-tile-add-form"),
        "sensor.new",
      );
      expect(emitted.at(-1)!.single_item).toEqual({ entity: "sensor.new" });
    });
  }
});

describe("compact slots", () => {
  for (const [label, slots] of [
    ["showing the default value", undefined],
    ["with its own value", { left: "humidity" }],
    ["left empty", { left: "none" }],
  ] as const) {
    it(`replace the slot with an added sensor, ${label}`, async () => {
      const { editor, emitted } = await mount(SaunaCardEditor as never, {
        type: "custom:sauna-card",
        layout: "compact",
        ...(slots ? { compact_slots: slots } : {}),
      });
      const left = editor.shadowRoot!.querySelectorAll(".slotrow")[0];
      await addSensor(left.querySelector("sauna-tile-add-form"), "sensor.new");
      const saved = emitted.at(-1)!.compact_slots as Record<string, unknown>;
      expect(saved.left).toEqual({ entity: "sensor.new" });
    });
  }
});
