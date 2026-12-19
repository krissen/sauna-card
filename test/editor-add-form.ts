// Shared helpers for the editor tests of custom tile entries. The add block is
// its own element; the helpers reach it when it exists and fall back to the
// editor itself, so the same test also runs against older code.

import type { SaunaBadgeEditor } from "../src/sauna-badge-editor";
import type { SaunaCardEditor } from "../src/sauna-card-editor";

export type AnyEditor = SaunaCardEditor | SaunaBadgeEditor;

/** The add block's root node. */
export function addFormRoot(editor: AnyEditor): ParentNode {
  const child = editor.shadowRoot!.querySelector(
    "sauna-tile-add-form",
  ) as HTMLElement | null;
  return (child?.shadowRoot ?? editor.shadowRoot!) as unknown as ParentNode;
}

/** Fill the add block's fields (only the ones given). */
export function fillAddForm(
  editor: AnyEditor,
  v: { entity?: string; name?: string; icon?: string },
): void {
  const root = addFormRoot(editor);
  const picker = root.querySelector(".add-custom ha-entity-picker") as
    | (HTMLElement & { value?: string })
    | null;
  if (v.entity !== undefined && picker) {
    picker.value = v.entity;
    picker.dispatchEvent(
      new CustomEvent("value-changed", { detail: { value: v.entity } }),
    );
  }
  const name = root.querySelector(
    '.add-custom input[type="text"]',
  ) as HTMLInputElement | null;
  if (v.name !== undefined && name) {
    name.value = v.name;
    name.dispatchEvent(new Event("input"));
  }
  if (v.icon !== undefined) {
    root.querySelector("ha-form.icon-field")!.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value: { icon: v.icon } },
      }),
    );
  }
}

/** Submit the add block. */
export function submitAddForm(editor: AnyEditor): void {
  addFormRoot(editor)
    .querySelector(".add-custom")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
}
