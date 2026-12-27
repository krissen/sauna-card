import { describe, it, expect, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  SaunaBadgeConfig,
  SaunaCardConfig,
} from "../src/types";

const DEVICE = "d1";
const ENTITY = "sensor.custom";

const REG: Record<string, [string, string]> = {
  "climate.thermostat": ["harvia_sauna", "thermostat"],
  "switch.power": ["harvia_sauna", "power"],
  "sensor.cur": ["harvia_sauna", "current_temperature"],
  "sensor.tgt": ["harvia_sauna", "target_temperature"],
};

type StateKind =
  | "number"
  | "text"
  | "missing"
  | "unavailable"
  | "unknown"
  | "zero";

const CUSTOM_STATES: Record<Exclude<StateKind, "missing">, HassEntityState> = {
  number: {
    entity_id: ENTITY,
    state: "12.5",
    attributes: {
      unit_of_measurement: "kWh",
      friendly_name: "Custom name",
      icon: "mdi:thermometer",
    },
  },
  text: {
    entity_id: ENTITY,
    state: "Måndag",
    attributes: { friendly_name: "Custom name", icon: "mdi:thermometer" },
  },
  unavailable: {
    entity_id: ENTITY,
    state: "unavailable",
    attributes: { friendly_name: "Custom name" },
  },
  unknown: {
    entity_id: ENTITY,
    state: "unknown",
    attributes: { friendly_name: "Custom name" },
  },
  zero: {
    entity_id: ENTITY,
    state: "0",
    attributes: {
      unit_of_measurement: "kWh",
      friendly_name: "Custom name",
      icon: "mdi:thermometer",
    },
  },
};

function makeHass(stateKind: StateKind, withFormat: boolean): Hass {
  const entities: Record<string, HassRegistryEntry> = {};
  for (const [id, [platform, translation_key]] of Object.entries(REG)) {
    entities[id] = {
      entity_id: id,
      platform,
      translation_key,
      device_id: DEVICE,
    };
  }
  const states: Record<string, HassEntityState> = {
    "climate.thermostat": {
      entity_id: "climate.thermostat",
      state: "off",
      attributes: {},
    },
    "switch.power": { entity_id: "switch.power", state: "off", attributes: {} },
    "sensor.cur": { entity_id: "sensor.cur", state: "20", attributes: {} },
    "sensor.tgt": { entity_id: "sensor.tgt", state: "90", attributes: {} },
  };
  if (stateKind !== "missing") states[ENTITY] = CUSTOM_STATES[stateKind];
  const hass = {
    states,
    entities,
    devices: { [DEVICE]: { id: DEVICE, name: "Bastu" } },
    locale: { language: "en" },
  } as unknown as Hass;
  if (withFormat) {
    hass.formatEntityState = (st) => `F(${st.state})`;
  }
  return hass;
}

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

type Surface = "dashboard" | "hero" | "compact" | "badge-row" | "badge-single";

interface Rendered {
  /** Text of the tile/slot/badge area only. */
  text: string;
  /** Accessible names in it (a compact slot shows its name only this way). */
  aria: string[];
  /** Icon attributes of the ha-icon elements in it. */
  icons: string[];
  /** Number of rendered tiles (card layouts). */
  tiles: number;
}

async function renderSurface(
  surface: Surface,
  entry: unknown,
  hass: Hass,
): Promise<Rendered> {
  let el: SaunaCard | SaunaBadge;
  if (surface.startsWith("badge")) {
    const badge = new SaunaBadge();
    badge.setConfig({
      type: "custom:sauna-badge",
      ...(surface === "badge-single"
        ? { content: "single", single_item: entry, show_label: true }
        : { content: "row", items: [entry], show_label: true }),
    } as unknown as SaunaBadgeConfig);
    el = badge;
  } else {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      ...(surface === "dashboard"
        ? { dashboard_tiles: [entry] }
        : surface === "hero"
          ? { layout: "thermostat-hero", hero_items: [entry] }
          : { layout: "compact", compact_slots: { mid: entry } }),
    } as unknown as SaunaCardConfig);
    el = card;
  }
  document.body.appendChild(el);
  el.hass = hass;
  await el.updateComplete;
  const root = el.shadowRoot!;
  const area =
    root.querySelector(".tiles") ??
    root.querySelector(".cslot.mid") ??
    root.querySelector(".b");
  const out: Rendered = {
    text: norm(area?.textContent),
    aria: [...(area?.querySelectorAll("[aria-label]") ?? [])].map(
      (e) => e.getAttribute("aria-label") ?? "",
    ),
    icons: [...(area?.querySelectorAll("ha-icon") ?? [])].map(
      (i) => i.getAttribute("icon") ?? "",
    ),
    tiles: root.querySelectorAll(".tile").length,
  };
  document.body.removeChild(el);
  return out;
}

const ENTRIES: Array<[string, unknown]> = [
  ["string", "status"],
  [
    "object with name and icon",
    { entity: ENTITY, name: "My sensor", icon: "mdi:flash" },
  ],
  ["object without", { entity: ENTITY }],
];
const STATE_KINDS: StateKind[] = [
  "number",
  "text",
  "missing",
  "unavailable",
  "unknown",
  "zero",
];
const SURFACES: Surface[] = [
  "dashboard",
  "hero",
  "compact",
  "badge-row",
  "badge-single",
];
const FORMATS = [true, false];

const HIDDEN: StateKind[] = ["missing", "unavailable", "unknown"];

const CASES: Array<[string, unknown, StateKind, Surface, boolean]> = [];
for (const [label, entry] of ENTRIES) {
  for (const kind of STATE_KINDS) {
    for (const surface of SURFACES) {
      for (const format of FORMATS) {
        CASES.push([label, entry, kind, surface, format]);
      }
    }
  }
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

describe("custom sensor entries", () => {
  it.each(CASES)(
    "%s / %s / %s / formatEntityState %s",
    async (label, entry, kind, surface, withFormat) => {
      const hass = makeHass(kind, withFormat);
      const out = await renderSurface(surface, entry, hass);
      const isCustom = label !== "string";
      const visible = !isCustom || !HIDDEN.includes(kind);

      if (!isCustom) {
        // The catalog item is unaffected by the custom entity's state.
        expect(out.text).toContain("Off");
        return;
      }

      if (!visible) {
        if (surface === "badge-single") {
          // Single content has always shown a dash for a value without data.
          expect(out.text).toContain("—");
          expect(out.text).not.toContain("0");
        } else if (surface === "badge-row") {
          // Nothing in the row has a value: it falls back to status.
          expect(out.text).toContain("Off");
        } else {
          // A list the user wrote now shows a dash where it used to be empty.
          expect(out.text).toContain("Unavailable");
          if (surface !== "compact") expect(out.tiles).toBe(1);
        }
        return;
      }

      const name =
        label === "object with name and icon" ? "My sensor" : "Custom name";
      const icon =
        label === "object with name and icon" ? "mdi:flash" : "mdi:thermometer";
      const raw = kind === "number" ? "12.5" : kind === "text" ? "Måndag" : "0";
      const value = withFormat
        ? `F(${raw})`
        : kind === "number" || kind === "zero"
          ? `${raw} kWh`
          : raw;
      if (surface === "compact") {
        // The compact slot shows the name as its accessible name only.
        expect(out.aria.join(" ")).toContain(name);
      } else {
        expect(out.text).toContain(name);
      }
      expect(out.text).toContain(value);
      if (surface !== "dashboard" && surface !== "hero") {
        // Card tiles show the icon too, but only slots and the badge use the
        // shared icon renderer path asserted here.
        expect(out.icons).toContain(icon);
      }
    },
  );

  it("shows a real zero and text states, dashes the rest in a user list", async () => {
    for (const kind of ["zero", "text"] as StateKind[]) {
      const out = await renderSurface(
        "dashboard",
        { entity: ENTITY },
        makeHass(kind, false),
      );
      expect(out.tiles).toBe(1);
      expect(out.text).not.toContain("Unavailable");
    }
    for (const kind of HIDDEN) {
      const out = await renderSurface(
        "dashboard",
        { entity: ENTITY },
        makeHass(kind, false),
      );
      expect(out.tiles).toBe(1);
      expect(out.text).toContain("Unavailable");
    }
  });

  it("falls back to a neutral icon when there is none to show", async () => {
    const hass = makeHass("text", false);
    hass.states[ENTITY] = {
      entity_id: ENTITY,
      state: "Måndag",
      attributes: {},
    };
    const out = await renderSurface("badge-row", { entity: ENTITY }, hass);
    expect(out.icons).toContain("mdi:eye");
  });

  it("allows the same entity twice under different names and keeps the order", async () => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: [
        { entity: ENTITY, name: "First" },
        "status",
        { entity: ENTITY, name: "Second" },
      ],
    } as unknown as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass("number", false);
    await card.updateComplete;
    const names = [
      ...card.shadowRoot!.querySelectorAll(".tile.custom .k span"),
    ].map((e) => e.textContent);
    expect(names).toEqual(["First", "Second"]);
  });

  it("renders custom sensors on a statistics-only card", async () => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      show_main: false,
      dashboard_tiles: [{ entity: ENTITY }],
    } as unknown as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass("number", false);
    await card.updateComplete;
    expect(card.shadowRoot!.querySelectorAll(".tile").length).toBe(1);
  });
});

describe("custom entry configuration", () => {
  it("rejects an object without an entity with a clear error", () => {
    const card = new SaunaCard();
    for (const bad of [
      { dashboard_tiles: [{ name: "x" }] },
      { dashboard_tiles: [{ entity: "" }] },
      { hero_items: [{ entity: 1 }] },
      { compact_slots: { left: { entity: "" } } },
    ]) {
      expect(() =>
        card.setConfig({ type: "custom:sauna-card", ...bad }),
      ).toThrow(/entity/);
    }
    const badge = new SaunaBadge();
    for (const bad of [
      { items: [{ name: "x" }] },
      { single_item: { entity: "" } },
    ]) {
      expect(() =>
        badge.setConfig({ type: "custom:sauna-badge", ...bad }),
      ).toThrow(/entity/);
    }
  });

  it("accepts strings and objects with an entity", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        dashboard_tiles: ["status", { entity: "sensor.x" }],
        compact_slots: { left: { entity: "sensor.y", name: "Y" } },
      }),
    ).not.toThrow();
    const badge = new SaunaBadge();
    expect(() =>
      badge.setConfig({
        type: "custom:sauna-badge",
        items: ["status", { entity: "sensor.x" }],
        single_item: { entity: "sensor.z" },
      }),
    ).not.toThrow();
  });
});

describe("a card without a sauna", () => {
  it("shows the no-device message, not custom sensors, when no sauna is found", async () => {
    // Today a card needs a sauna (or a manual mapping) to render its body; a
    // custom-only card without one is not supported and says so.
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: [{ entity: ENTITY }],
    } as unknown as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = {
      states: { [ENTITY]: CUSTOM_STATES.number },
      entities: {},
      devices: {},
      locale: { language: "en" },
    } as unknown as Hass;
    await card.updateComplete;
    expect(card.shadowRoot!.querySelector(".empty")?.textContent).toContain(
      "No sauna device found",
    );
    expect(card.shadowRoot!.querySelectorAll(".tile").length).toBe(0);
  });
});

describe("long custom values", () => {
  it("marks them so they are clipped, not stretched", async () => {
    const hass = makeHass("text", false);
    hass.states[ENTITY] = {
      entity_id: ENTITY,
      state:
        "A very long state that would stretch the pill far beyond the screen",
      attributes: {},
    };
    const badge = new SaunaBadge();
    badge.setConfig({
      type: "custom:sauna-badge",
      content: "single",
      single_item: { entity: ENTITY },
    } as unknown as SaunaBadgeConfig);
    document.body.appendChild(badge);
    mounted.push(badge);
    badge.hass = hass;
    await badge.updateComplete;
    expect(badge.shadowRoot!.querySelector(".val.custom")).toBeTruthy();

    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      layout: "compact",
      compact_slots: { mid: { entity: ENTITY } },
    } as unknown as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = hass;
    await card.updateComplete;
    expect(card.shadowRoot!.querySelector(".cval.custom")).toBeTruthy();
  });
});

describe("null entries stay allowed", () => {
  it("accepts an empty compact slot and a null list row, rejects other types", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        dashboard_tiles: [null],
        hero_items: [null],
        compact_slots: { left: null },
      }),
    ).not.toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", dashboard_tiles: [1] }),
    ).toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", compact_slots: { left: 1 } }),
    ).toThrow();
    const badge = new SaunaBadge();
    expect(() =>
      badge.setConfig({ type: "custom:sauna-badge", items: [null] }),
    ).not.toThrow();
    expect(() =>
      badge.setConfig({ type: "custom:sauna-badge", items: [1] }),
    ).toThrow();
  });

  it("renders nothing for a null row", async () => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: [null, "status"],
    } as unknown as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass("number", false);
    await card.updateComplete;
    expect(card.shadowRoot!.querySelectorAll(".tile").length).toBe(1);
  });
});

describe("badge tap target", () => {
  const C1 = "sensor.c1";
  const C2 = "sensor.c2";
  const hassWithCustom = (): Hass => {
    const hass = makeHass("number", false);
    for (const id of [C1, C2]) {
      hass.states[id] = {
        entity_id: id,
        state: "1",
        attributes: { friendly_name: id },
      };
    }
    return hass;
  };

  async function mountTapBadge(items: unknown[]): Promise<SaunaBadge> {
    const badge = new SaunaBadge();
    badge.setConfig({
      type: "custom:sauna-badge",
      content: "row",
      items,
    } as unknown as SaunaBadgeConfig);
    document.body.appendChild(badge);
    mounted.push(badge);
    badge.hass = hassWithCustom();
    await badge.updateComplete;
    return badge;
  }

  const mixtures: Array<[string, unknown[], string]> = [
    ["only custom", [{ entity: C1 }, { entity: C2 }], C1],
    ["custom first", [{ entity: C1 }, "status"], "climate.thermostat"],
    ["custom last", ["status", { entity: C1 }], "climate.thermostat"],
    ["no custom", ["status", "current_temp"], "climate.thermostat"],
  ];

  it.each(mixtures)("%s opens %s on click", async (_label, items, expected) => {
    const badge = await mountTapBadge(items);
    const events: string[] = [];
    badge.addEventListener("hass-more-info", (e) =>
      events.push((e as CustomEvent).detail.entityId),
    );
    badge.shadowRoot!.querySelector<HTMLElement>(".b")!.click();
    expect(events).toEqual([expected]);
  });

  it.each(mixtures)("%s opens %s on Enter", async (_label, items, expected) => {
    const badge = await mountTapBadge(items);
    const events: string[] = [];
    badge.addEventListener("hass-more-info", (e) =>
      events.push((e as CustomEvent).detail.entityId),
    );
    badge
      .shadowRoot!.querySelector<HTMLElement>(".b")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    expect(events).toEqual([expected]);
  });

  it("uses the sensor's name as the badge title for a single custom sensor", async () => {
    const badge = new SaunaBadge();
    badge.setConfig({
      type: "custom:sauna-badge",
      content: "single",
      single_item: { entity: C1, name: "My sensor" },
    } as unknown as SaunaBadgeConfig);
    document.body.appendChild(badge);
    mounted.push(badge);
    badge.hass = hassWithCustom();
    await badge.updateComplete;
    const pill = badge.shadowRoot!.querySelector(".b")!;
    expect(pill.getAttribute("aria-label")).toBe("My sensor");
    expect(pill.getAttribute("title")).toBe("My sensor");
    // An explicit badge name always wins.
    badge.setConfig({
      type: "custom:sauna-badge",
      name: "Configured",
      content: "single",
      single_item: { entity: C1, name: "My sensor" },
    } as unknown as SaunaBadgeConfig);
    await badge.updateComplete;
    expect(
      badge.shadowRoot!.querySelector(".b")!.getAttribute("aria-label"),
    ).toBe("Configured");
  });
});

describe("tile icons", () => {
  const cases: Array<[string, unknown]> = [
    ["ordinary", "status"],
    ["custom with icon", { entity: ENTITY, icon: "mdi:flash" }],
    ["custom without icon", { entity: ENTITY }],
  ];

  for (const show of [true, false, undefined]) {
    for (const [label, entry] of cases) {
      for (const surface of ["dashboard_tiles", "hero_items"] as const) {
        it(`${String(show)} / ${label} / ${surface}`, async () => {
          const card = new SaunaCard();
          card.setConfig({
            type: "custom:sauna-card",
            ...(show === undefined ? {} : { show_tile_icons: show }),
            ...(surface === "dashboard_tiles"
              ? { dashboard_tiles: [entry] }
              : { layout: "thermostat-hero", hero_items: [entry] }),
          } as unknown as SaunaCardConfig);
          document.body.appendChild(card);
          mounted.push(card);
          card.hass = makeHass("number", false);
          await card.updateComplete;
          const tile = card.shadowRoot!.querySelector(".tile")!;
          const icons = [...tile.querySelectorAll("ha-icon")].map((i) =>
            i.getAttribute("icon"),
          );
          const expected =
            show === true
              ? label === "ordinary"
                ? ["mdi:power"] // status is off
                : label === "custom with icon"
                  ? ["mdi:flash"]
                  : ["mdi:thermometer"] // the entity's own icon attribute
              : label === "custom with icon"
                ? ["mdi:flash"]
                : [];
          expect(icons).toEqual(expected);
          // The key line and the value are there in every case, icon or not.
          expect(tile.querySelector(".k")?.textContent).toBeTruthy();
          expect(tile.querySelector(".v")?.textContent).toBeTruthy();
        });
      }
    }
  }

  it("leaves the compact layout with its icons", async () => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      layout: "compact",
      show_tile_icons: false,
      compact_slots: { mid: { entity: ENTITY } },
    } as unknown as SaunaCardConfig);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass("number", false);
    await card.updateComplete;
    expect(
      card.shadowRoot!.querySelector(
        '.cslot.mid ha-icon[icon="mdi:thermometer"]',
      ),
    ).toBeTruthy();
  });

  it("rejects a non-boolean show_tile_icons", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", show_tile_icons: "yes" }),
    ).toThrow();
  });
});
