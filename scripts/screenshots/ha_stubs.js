/* global document, customElements, HTMLElement, CustomEvent */
// Stand-ins for the Home Assistant elements the editors use, so an editor can
// be rendered and photographed on a standalone page with no Home Assistant
// instance. They mimic layout and spacing (ha-form's 24px field gap, filled
// fields, outlined expansion panels), not behaviour: values are shown, not
// edited. Only the expansion panel toggles, so folded and unfolded states can
// both be shot.

const css = (s) => {
  const st = document.createElement("style");
  st.textContent = s;
  return st;
};

const FIELD_CSS = `
  :host { display: block; }
  .root > *:not(:last-child) { margin-bottom: 24px; }
  .filled { background: var(--input-fill-color); border-radius: 4px 4px 0 0;
    border-bottom: 1px solid var(--secondary-text-color); padding: 8px 12px 6px;
    min-height: 40px; box-sizing: border-box; display: flex; flex-direction: column;
    justify-content: center; }
  .filled .lbl { font-size: 12px; color: var(--secondary-text-color); }
  .filled .val { font-size: 16px; color: var(--primary-text-color); min-height: 20px; }
  .filled.select .val::after { content: " \\25be"; float: right; color: var(--secondary-text-color); }
  .bool { display: flex; align-items: center; justify-content: space-between; min-height: 40px; }
  .sw { width: 36px; height: 14px; border-radius: 7px; background: var(--divider-color); position: relative; }
  .sw::after { content: ""; position: absolute; top: -3px; left: -2px; width: 20px; height: 20px;
    border-radius: 50%; background: var(--card-background-color); box-shadow: 0 1px 3px rgba(0,0,0,.4); }
  .sw.on { background: color-mix(in srgb, var(--primary-color) 50%, transparent); }
  .sw.on::after { left: 18px; background: var(--primary-color); }
  .multi .lbl { font-size: 14px; margin-bottom: 4px; }
  .opt { display: flex; align-items: center; gap: 12px; min-height: 36px; }
  .box { width: 16px; height: 16px; border: 2px solid var(--secondary-text-color); border-radius: 2px; box-sizing: border-box; }
  .box.on { background: var(--primary-color); border-color: var(--primary-color); }
  .slider .track { height: 4px; border-radius: 2px; background: var(--primary-color); margin: 14px 0 6px; }
`;

const label = (form, item) =>
  (form._computeLabel && form._computeLabel(item, form._data)) || item.name;

function field(form, item) {
  const d = form._data || {};
  const v = d[item.name];
  const sel = item.selector || {};
  const div = document.createElement("div");
  const lbl = label(form, item);
  if (sel.boolean) {
    div.className = "bool";
    div.innerHTML = `<span></span><span class="sw ${v ? "on" : ""}"></span>`;
    div.firstChild.textContent = lbl;
    return div;
  }
  if (sel.select && sel.select.multiple) {
    div.className = "multi";
    div.innerHTML = `<div class="lbl"></div>`;
    div.firstChild.textContent = lbl;
    for (const o of sel.select.options || []) {
      const row = document.createElement("div");
      row.className = "opt";
      const on = Array.isArray(v) && v.includes(o.value);
      row.innerHTML = `<span class="box ${on ? "on" : ""}"></span><span></span>`;
      row.lastChild.textContent = o.label ?? o.value;
      div.appendChild(row);
    }
    return div;
  }
  if (sel.number && sel.number.mode === "slider") {
    div.className = "slider";
    div.innerHTML = `<div></div><div class="track"></div>`;
    div.firstChild.textContent = `${lbl}: ${v ?? ""}`;
    return div;
  }
  let shown = v ?? "";
  if (sel.select) {
    const o = (sel.select.options || []).find((x) => x.value === v);
    shown = o ? (o.label ?? o.value) : shown;
  }
  if (sel.number && v !== undefined && sel.number.unit_of_measurement) {
    shown = `${v} ${sel.number.unit_of_measurement}`;
  }
  div.className = `filled ${sel.select ? "select" : ""}`;
  div.innerHTML = `<span class="lbl"></span><span class="val"></span>`;
  div.firstChild.textContent = lbl;
  div.lastChild.textContent = String(shown);
  return div;
}

customElements.define(
  "ha-form",
  class extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
    }
    set schema(v) {
      this._schema = v;
      this._r();
    }
    get schema() {
      return this._schema;
    }
    set data(v) {
      this._data = v;
      this._r();
    }
    get data() {
      return this._data;
    }
    set computeLabel(f) {
      this._computeLabel = f;
      this._r();
    }
    set hass(h) {
      this._hass = h;
    }
    connectedCallback() {
      this._r();
    }
    _r() {
      if (!this.isConnected || !this._schema) return;
      const root = document.createElement("div");
      root.className = "root";
      for (const item of this._schema) root.appendChild(field(this, item));
      this.shadowRoot.replaceChildren(css(FIELD_CSS), root);
    }
  },
);

customElements.define(
  "ha-entity-picker",
  class extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
    }
    set value(v) {
      this._value = v;
      this._r();
    }
    get value() {
      return this._value;
    }
    set hass(h) {
      this._hass = h;
    }
    connectedCallback() {
      this._r();
    }
    _r() {
      if (!this.isConnected) return;
      const div = document.createElement("div");
      div.className = "filled select";
      div.innerHTML = `<span class="val"></span>`;
      div.firstChild.textContent = this._value || "Entity";
      if (!this._value)
        div.firstChild.style.color = "var(--secondary-text-color)";
      this.shadowRoot.replaceChildren(css(FIELD_CSS), div);
    }
  },
);

customElements.define(
  "ha-expansion-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._expanded = false;
    }
    set expanded(v) {
      this._expanded = Boolean(v);
      this._r();
    }
    get expanded() {
      return this._expanded;
    }
    connectedCallback() {
      this._r();
    }
    _toggle() {
      this.expanded = !this._expanded;
      this.dispatchEvent(
        new CustomEvent("expanded-changed", {
          detail: { expanded: this._expanded },
          bubbles: true,
          composed: true,
        }),
      );
    }
    _r() {
      if (!this.isConnected) return;
      this.toggleAttribute("expanded", this._expanded);
      this.shadowRoot.innerHTML = `<style>
        :host { display: block; }
        :host([outlined]) { border: 1px solid var(--outline-color); border-radius: 12px; }
        #summary { display: flex; align-items: center; min-height: 48px; padding: 0 8px;
          cursor: pointer; font-weight: 500; }
        #summary ::slotted([slot=header]) { flex: 1; }
        .chev { margin-inline-start: 8px; color: var(--secondary-text-color);
          transform: rotate(${this._expanded ? 180 : 0}deg); }
        ::slotted([slot=leading-icon]) { margin-inline-end: 8px; }
      </style>
      <div id="summary" role="button" aria-expanded="${this._expanded}">
        <slot name="leading-icon"></slot><slot name="header"></slot>
        <span class="chev">\u25be</span>
      </div>
      <div class="container">${this._expanded ? "<slot></slot>" : ""}</div>`;
      this.shadowRoot.getElementById("summary").onclick = () => this._toggle();
    }
  },
);

customElements.define(
  "ha-icon",
  class extends HTMLElement {
    static get observedAttributes() {
      return ["icon"];
    }
    attributeChangedCallback() {
      this._r();
    }
    connectedCallback() {
      this._r();
    }
    set icon(v) {
      this.setAttribute("icon", v);
    }
    _r() {
      const m = {
        "mdi:drag": "\u283f",
        "mdi:chevron-up": "\u25b2",
        "mdi:chevron-down": "\u25bc",
        "mdi:close": "\u2715",
        "mdi:restore": "\u21ba",
      };
      this.textContent = m[this.getAttribute("icon") || ""] || "\u2022";
    }
  },
);
