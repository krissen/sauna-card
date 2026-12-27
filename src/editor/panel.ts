// Foldable editor panels, shared by the card and badge editors. They use Home
// Assistant's own ha-expansion-panel, outlined, with a leading icon and a
// heading, the way HA's card editors group their options.

import { css, html, nothing, type TemplateResult } from "lit";

export interface PanelOptions {
  /** Panel title, already translated. */
  title: string;
  /** Leading mdi icon; nested panels omit it. */
  icon?: string;
  /** Whether the panel is unfolded. The editor holds this state, so a panel
   * stays as the user left it across re-renders. */
  expanded: boolean;
  onToggle: (expanded: boolean) => void;
  content: unknown;
}

export function renderPanel(o: PanelOptions): TemplateResult {
  return html`<ha-expansion-panel
    outlined
    .expanded=${o.expanded}
    @expanded-changed=${(e: CustomEvent) => {
      // Ignore a nested panel's event bubbling through this one.
      if (e.target !== e.currentTarget) return;
      e.stopPropagation();
      o.onToggle((e.detail as { expanded: boolean }).expanded);
    }}
  >
    ${o.icon
      ? html`<ha-icon slot="leading-icon" .icon=${o.icon}></ha-icon>`
      : nothing}
    <h3 slot="header">${o.title}</h3>
    <div class="content">${o.content}</div>
  </ha-expansion-panel>`;
}

/** The fields of `schema` named in `names`, in the order of `names`. */
export function pickFields<T extends { name: string }>(
  schema: readonly T[],
  names: readonly string[],
): T[] {
  return names.flatMap((n) => schema.filter((s) => s.name === n));
}

/**
 * ha-expansion-panel is HA's own element, but HA loads it on demand. When it is
 * not defined yet, a hidden ha-form with an expandable schema makes HA load it;
 * the panels already rendered upgrade in place once it is defined.
 */
export function panelLoader(): TemplateResult | typeof nothing {
  if (customElements.get("ha-expansion-panel")) return nothing;
  return html`<ha-form
    style="display: none"
    .schema=${[{ type: "expandable", name: "_load", schema: [] }]}
    .data=${{}}
  ></ha-form>`;
}

/** Spacing and headings for the editors and their panels, after HA's own
 * card editors (24px between fields, 12px panel padding). */
export const panelStyles = css`
  :host {
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  ha-expansion-panel {
    display: block;
    --expansion-panel-content-padding: 0;
    border-radius: var(--ha-border-radius-md, 12px);
    --ha-card-border-radius: var(--ha-border-radius-md, 12px);
  }
  ha-expansion-panel > [slot="header"] {
    margin: 0;
    font-size: inherit;
    font-weight: inherit;
  }
  ha-expansion-panel > ha-icon[slot="leading-icon"] {
    color: var(--secondary-text-color);
  }
  ha-expansion-panel .content {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  .hint {
    font-size: 0.8rem;
    color: var(--secondary-text-color);
  }
`;
