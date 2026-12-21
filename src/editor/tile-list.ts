// The editor list for tile entries, shared by the card and badge editors. A
// row is either a catalog item (a string key) or a custom sensor
// ({entity, name?, icon?}); rows can be reordered and removed, a custom row
// edits its entity, name and icon in place, and the add block appends a
// catalog key or a sensor. Old string-only configs round-trip unchanged.

import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type {
  CustomTile,
  EmptyFallback,
  EmptyMode,
  Hass,
  SaunaState,
  TileEntry,
} from "../types";
import {
  BADGE_ITEMS,
  BADGE_ITEM_KEYS,
  isBadgeItemKey,
  itemHasAlternative,
  type BadgeItemKey,
} from "../status";
import {
  isCatalogTile,
  isCustomTile,
  tileEntryEmpty,
  tileEntryKey,
  tileItemKey,
} from "../utils/tile-entries";
import { t } from "../i18n";

// Minimal state to evaluate catalog item icons in the editor (no live hass).
const ICON_STATE = {
  integration: "",
  deviceId: "",
  available: false,
  status: "idle",
  entities: {},
} as unknown as SaunaState;

/** Extra string values a list may hold besides catalog keys (e.g. a compact
 * slot's "name" and "none"). */
export interface TileListSpecial {
  value: string;
  label: string;
}

export interface TileListOptions {
  hass?: Hass;
  lang: string;
  entries: TileEntry[];
  /** Replaces the whole list (custom row edits, and the default fallback). */
  onChange: (next: TileEntry[]) => void;
  /** Add one string key; defaults to appending via onChange. */
  onAdd?: (key: string) => void;
  /** Move a row by one; defaults to a swap via onChange. */
  onMove?: (i: number, dir: -1 | 1) => void;
  /** Remove a row; defaults to filtering via onChange. */
  onRemove?: (i: number) => void;
  /** Extra selectable string values (shown in the add picker). */
  specials?: TileListSpecial[];
  /** Cap the list (1 for a single slot): no move buttons, no add when full. */
  max?: number;
  /** Keep the catalog select even when the list is full, replacing the entry
   * (a single slot can be switched without removing it first). */
  keepSelect?: boolean;
  /** Wrap the rows in ha-sortable and report drag moves. */
  onMoved?: (oldIndex: number, newIndex: number) => void;
  /** What a row without its own empty choice does, shown selected in each
   * row's selector. Omit to offer no choice (the badge ignores it). */
  defaultEmpty?: EmptyFallback;
}

const labelOf = (key: string, lang: string): string =>
  isBadgeItemKey(key) ? t(BADGE_ITEMS[key].labelKey, lang) : key;

/**
 * Render the rows and the add block for one list. All state lives in the
 * caller's config: every edit goes through onChange with the whole next list.
 */
export function renderTileList(o: TileListOptions): TemplateResult {
  const { hass, lang, entries, onChange } = o;
  const max = o.max ?? Infinity;
  const replace = (i: number, entry: TileEntry): void => {
    const next = [...entries];
    next[i] = entry;
    onChange(next);
  };
  const remove = (i: number): void =>
    o.onRemove ? o.onRemove(i) : onChange(entries.filter((_, j) => j !== i));
  const move = (i: number, dir: -1 | 1): void => {
    if (o.onMove) {
      o.onMove(i, dir);
      return;
    }
    const j = i + dir;
    if (j < 0 || j >= entries.length) return;
    const next = [...entries];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  const buttons = (i: number): TemplateResult =>
    max > 1
      ? html`<button
            type="button"
            class="iconbtn"
            ?disabled=${i === 0}
            aria-label=${t("editor.move_up", lang)}
            @click=${() => move(i, -1)}
          >
            <ha-icon icon="mdi:chevron-up"></ha-icon>
          </button>
          <button
            type="button"
            class="iconbtn"
            ?disabled=${i === entries.length - 1}
            aria-label=${t("editor.move_down", lang)}
            @click=${() => move(i, 1)}
          >
            <ha-icon icon="mdi:chevron-down"></ha-icon>
          </button>
          <button
            type="button"
            class="iconbtn del"
            aria-label=${t("editor.remove", lang)}
            @click=${() => remove(i)}
          >
            <ha-icon icon="mdi:close"></ha-icon>
          </button>`
      : html`<button
          type="button"
          class="iconbtn del"
          aria-label=${t("editor.remove", lang)}
          @click=${() => remove(i)}
        >
          <ha-icon icon="mdi:close"></ha-icon>
        </button>`;

  /** A row's catalog item, in any of its forms. */
  const itemOf = (entry: TileEntry): BadgeItemKey | undefined => {
    const key = tileItemKey(entry);
    return isBadgeItemKey(key) ? key : undefined;
  };

  /** A string row's label: a special value's own label, else the catalog
   * label, else the key itself. */
  const labelFor = (value: string): string =>
    o.specials?.find((s) => s.value === value)?.label ?? labelOf(value, lang);

  /** Whether a row has a no-value choice at all: a catalog item or a custom
   * sensor. A special value ("name", "none") or an unknown key has none. */
  const choosesEmpty = (entry: TileEntry): boolean =>
    isCustomTile(entry) || itemOf(entry) !== undefined;

  /** What a row does without its own choice: the list's default, except that
   * "alternative" is a dash for an item that has none. */
  const defaultEmptyFor = (item: BadgeItemKey | undefined): EmptyMode => {
    const hasAlt = item !== undefined && itemHasAlternative(item);
    if (o.defaultEmpty === "alternative") {
      return hasAlt ? "alternative" : "dash";
    }
    if (o.defaultEmpty === "alternative-or-hide") {
      return hasAlt ? "alternative" : "hide";
    }
    return "hide";
  };

  /** Store an empty choice: the row's default is stored as nothing, so a
   * catalog row stays (or becomes) a plain string. */
  const withEmpty = (
    entry: TileEntry,
    mode: EmptyMode,
    fallback: EmptyMode,
  ): TileEntry => {
    const empty = mode === fallback ? undefined : mode;
    if (isCatalogTile(entry)) {
      return empty === undefined ? entry.item : { ...entry, empty };
    }
    if (typeof entry === "string") {
      // Only a catalog item can carry the object form; a special value or an
      // unknown key stays the plain string it was.
      if (itemOf(entry) === undefined) return entry;
      return empty === undefined ? entry : { item: entry, empty };
    }
    const next = { ...entry };
    // A custom sensor has no alternative, so only dash/hide are storable.
    if (empty === undefined || empty === "alternative") delete next.empty;
    else next.empty = empty;
    return next;
  };

  /** The per-row choice of what an empty row does: another value where the
   * item has one, a dash, or hidden. */
  const emptySelect = (
    entry: TileEntry,
    i: number,
  ): TemplateResult | typeof nothing => {
    if (o.defaultEmpty === undefined || !choosesEmpty(entry)) return nothing;
    const item = itemOf(entry);
    const hasAlt = item !== undefined && itemHasAlternative(item);
    // What applies: an item without an alternative falls back to a dash, so
    // the selector shows that rather than an option it cannot offer.
    const fallback = defaultEmptyFor(item);
    const shown = tileEntryEmpty(entry) ?? fallback;
    return html`<select
      class="empty"
      .value=${shown}
      aria-label=${t("editor.empty_choice", lang)}
      @change=${(e: Event) => {
        const mode = (e.target as HTMLSelectElement).value as EmptyMode;
        replace(i, withEmpty(entry, mode, fallback));
      }}
    >
      ${hasAlt
        ? html`<option value="alternative">
            ${t("editor.empty_alternative", lang)}
          </option>`
        : nothing}
      <option value="dash">${t("editor.empty_dash", lang)}</option>
      <option value="hide">${t("editor.empty_hide", lang)}</option>
    </select>`;
  };

  const row = (entry: TileEntry, i: number): TemplateResult => {
    if (isCustomTile(entry)) {
      return html`<div class="row custom">
        ${o.onMoved
          ? html`<ha-icon class="handle" icon="mdi:drag"></ha-icon>`
          : nothing}
        <div class="custom-fields">
          <ha-entity-picker
            .hass=${hass}
            .value=${entry.entity}
            .allowCustomEntity=${true}
            allow-custom-entity
            aria-label=${t("editor.sensor_entity", lang)}
            @value-changed=${(e: CustomEvent) => {
              const value = (e.detail as { value?: string }).value ?? "";
              if (!value) {
                // Clearing is never saved (an entry without an entity is
                // invalid): put the configured entity back, so the field never
                // shows something else than the config says.
                (e.currentTarget as HTMLElement & { value?: string }).value =
                  entry.entity;
                return;
              }
              replace(i, { ...entry, entity: value });
            }}
          ></ha-entity-picker>
          <div class="custom-meta">
            <input
              type="text"
              .value=${entry.name ?? ""}
              placeholder=${t("editor.sensor_name", lang)}
              aria-label=${t("editor.sensor_name", lang)}
              @change=${(e: Event) =>
                replace(i, {
                  ...entry,
                  name: (e.target as HTMLInputElement).value || undefined,
                })}
            />
            ${renderIconField(hass, lang, entry.icon, (icon) =>
              replace(i, { ...entry, icon }),
            )}
          </div>
        </div>
        ${emptySelect(entry, i)} ${buttons(i)}
      </div>`;
    }
    const item = itemOf(entry);
    return html`<div class="row">
      ${o.onMoved
        ? html`<ha-icon class="handle" icon="mdi:drag"></ha-icon>`
        : nothing}
      ${item !== undefined
        ? html`<ha-icon
            class="ic"
            icon=${BADGE_ITEMS[item].icon(ICON_STATE)}
          ></ha-icon>`
        : nothing}
      <span class="name"
        >${typeof entry === "string"
          ? labelFor(entry)
          : item !== undefined
            ? labelOf(item, lang)
            : ""}</span
      >
      ${emptySelect(entry, i)} ${buttons(i)}
    </div>`;
  };

  // A catalog item already in the list, in any form, is not offered again.
  const used = new Set(entries.map((e) => tileItemKey(e)));
  const available = BADGE_ITEM_KEYS.filter((k) => !used.has(k));
  const addable = entries.length < max;
  const showSelect = addable || (o.keepSelect && max === 1);
  return html`<div class="rows">
      ${entries.map((entry, i) =>
        o.onMoved
          ? html`<div data-key=${tileEntryKey(entry, i)}>${row(entry, i)}</div>`
          : row(entry, i),
      )}
    </div>
    ${entries.length === 0
      ? html`<div class="empty">${t("editor.tiles_empty", lang)}</div>`
      : nothing}
    ${showSelect
      ? html`<select
          class="add"
          aria-label=${t("editor.tiles_add", lang)}
          @change=${(e: Event) => {
            const el = e.target as HTMLSelectElement;
            if (el.value) {
              if (o.onAdd) o.onAdd(el.value);
              else onChange(max === 1 ? [el.value] : [...entries, el.value]);
            }
            el.value = "";
          }}
        >
          <option value="">${t("editor.tiles_add", lang)}</option>
          ${available.map(
            (k) =>
              html`<option value=${k}>
                ${t(BADGE_ITEMS[k].labelKey, lang)}
              </option>`,
          )}
          ${(o.specials ?? []).map(
            (s) => html`<option value=${s.value}>${s.label}</option>`,
          )}
        </select>`
      : nothing}
    ${addable
      ? html`<sauna-tile-add-form
          .hass=${hass}
          .uiLang=${lang}
          .onAdd=${(entry: CustomTile) => onChange([...entries, entry])}
        ></sauna-tile-add-form>`
      : nothing}`;
}

/** Home Assistant's icon selector, through ha-form (which loads the selector
 * element itself, see ha-form.ts → ha-selector → ha-selector-icon, which
 * imports ha-icon-picker), so no extra element has to be guaranteed loaded. */
export function renderIconField(
  hass: Hass | undefined,
  lang: string,
  icon: string | undefined,
  onChange: (icon: string | undefined) => void,
): TemplateResult {
  return html`<ha-form
    class="icon-field"
    .hass=${hass}
    .data=${{ icon: icon ?? "" }}
    .schema=${[{ name: "icon", selector: { icon: {} } }]}
    .computeLabel=${() => t("editor.sensor_icon", lang)}
    @value-changed=${(e: CustomEvent) => {
      const v = (e.detail as { value?: { icon?: string } }).value?.icon;
      onChange(v || undefined);
    }}
  ></ha-form>`;
}

/** Styles the shared list needs; include them in the editor's styles. */
export const tileListStyles = css`
  .rows {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 8px;
    border: 1px solid var(--divider-color);
    background: var(--secondary-background-color);
  }
  .row .handle {
    cursor: grab;
    color: var(--secondary-text-color);
    --mdc-icon-size: 20px;
  }
  .row .ic {
    color: var(--secondary-text-color);
    --mdc-icon-size: 20px;
  }
  .row .name {
    flex: 1;
    font-size: 0.9rem;
  }
  .row .empty {
    font: inherit;
    font-size: 0.8rem;
    padding: 4px 6px;
    border-radius: 6px;
    border: 1px solid var(--divider-color);
    background: var(--card-background-color, #fff);
    color: var(--primary-text-color);
  }
  .row.custom {
    align-items: flex-start;
  }
  .custom-fields {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .custom-meta {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .custom-meta input,
  .add-custom input {
    flex: 1;
    min-width: 7em;
    padding: 7px 9px;
    border-radius: 8px;
    border: 1px solid var(--divider-color);
    background: var(--card-background-color, #fff);
    color: var(--primary-text-color);
    font: inherit;
    font-size: 0.85rem;
  }
  .iconbtn {
    width: 30px;
    height: 30px;
    border-radius: 6px;
    border: none;
    background: transparent;
    color: var(--secondary-text-color);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
  }
  .iconbtn ha-icon {
    --mdc-icon-size: 20px;
  }
  .iconbtn:hover {
    background: var(--card-background-color, #fff);
    color: var(--primary-text-color);
  }
  .iconbtn.del:hover {
    color: var(--error-color);
  }
  .iconbtn:disabled {
    opacity: 0.3;
    cursor: default;
  }
  .empty {
    font-size: 0.8rem;
    color: var(--secondary-text-color);
    padding: 6px 2px;
  }
  .add {
    margin-top: 8px;
    width: 100%;
    box-sizing: border-box;
    background: var(--secondary-background-color);
    border: 1px dashed var(--divider-color);
    border-radius: 8px;
    padding: 9px 11px;
    color: var(--secondary-text-color);
    font: inherit;
  }
  .add-custom {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    align-items: center;
    margin-top: 6px;
  }
  .add-custom ha-entity-picker {
    flex: 1;
    min-width: 12em;
  }
  .icon-field {
    flex: 1;
    min-width: 9em;
  }
  .add-btn {
    font: inherit;
    font-size: 0.8rem;
    padding: 7px 12px;
    border-radius: 8px;
    border: 1px solid var(--primary-color);
    background: transparent;
    color: var(--primary-color);
    cursor: pointer;
  }
`;

/**
 * The add block of a tile list. Its draft (entity, name, icon) lives in its own
 * state, so what is shown and what is saved are the same thing even when the
 * parent re-renders on a hass update; adding or cancelling starts a fresh,
 * empty draft.
 */
export class SaunaTileAddForm extends LitElement {
  static override styles = [tileListStyles];

  @property({ attribute: false }) hass?: Hass;
  @property() uiLang = "en";
  /** Receives the finished entry; the draft is cleared afterwards. */
  @property({ attribute: false }) onAdd?: (entry: CustomTile) => void;

  @state() private _draft: CustomTile = { entity: "" };

  private _patch(patch: Partial<CustomTile>): void {
    this._draft = { ...this._draft, ...patch };
  }

  private _clear(): void {
    this._draft = { entity: "" };
  }

  private _submit = (ev: Event): void => {
    ev.preventDefault();
    const entity = this._draft.entity;
    // A started row without an entity is simply not added: the card never
    // sees an entry it cannot render.
    if (!entity) return;
    const { name, icon } = this._draft;
    this.onAdd?.({
      entity,
      ...(name ? { name } : {}),
      ...(icon ? { icon } : {}),
    });
    this._clear();
  };

  override render(): TemplateResult {
    const lang = this.uiLang;
    return html`<form class="add-custom" @submit=${this._submit}>
      <ha-entity-picker
        .hass=${this.hass}
        .value=${this._draft.entity}
        .allowCustomEntity=${true}
        allow-custom-entity
        aria-label=${t("editor.sensor_entity", lang)}
        @value-changed=${(e: CustomEvent) =>
          this._patch({
            entity: (e.detail as { value?: string }).value ?? "",
          })}
      ></ha-entity-picker>
      <input
        type="text"
        .value=${this._draft.name ?? ""}
        placeholder=${t("editor.sensor_name", lang)}
        aria-label=${t("editor.sensor_name", lang)}
        @input=${(e: Event) =>
          this._patch({
            name: (e.target as HTMLInputElement).value || undefined,
          })}
      />
      ${renderIconField(this.hass, lang, this._draft.icon, (icon) =>
        this._patch({ icon }),
      )}
      <button type="submit" class="add-btn">
        ${t("editor.add_sensor", lang)}
      </button>
      <button
        type="button"
        class="iconbtn"
        aria-label=${t("editor.cancel", lang)}
        @click=${() => this._clear()}
      >
        <ha-icon icon="mdi:close"></ha-icon>
      </button>
    </form>`;
  }
}

if (!customElements.get("sauna-tile-add-form")) {
  customElements.define("sauna-tile-add-form", SaunaTileAddForm);
}
