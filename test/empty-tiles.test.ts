// #77 / #76: a tile the user added never disappears silently. The matrix is
// row form x place x value x row type, plus the remaining tile's alternative.
import { describe, it, expect, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import { SaunaBadge } from "../src/sauna-badge";
import { BADGE_ITEMS } from "../src/status";
import { t } from "../src/i18n";
import type {
  EmptyMode,
  Hass,
  HassEntityState,
  HassRegistryEntry,
  HassWsMessage,
  SaunaBadgeConfig,
  SaunaCardConfig,
  TileEntry,
} from "../src/types";
import { tileItemKey } from "../src/utils/tile-entries";

const DEVICE = "d1";
const CUSTOM = "sensor.custom";

const REG: Record<string, [string, string]> = {
  "switch.power": ["harvia_sauna", "power"],
  "binary_sensor.heat": ["harvia_sauna", "heat_on"],
  "binary_sensor.ready": ["harvia_sauna", "ready"],
  "sensor.humidity": ["harvia_sauna", "humidity"],
  "sensor.remaining": ["harvia_sauna", "remaining_time"],
  "number.session_length": ["harvia_sauna", "on_time"],
  "sensor.records": ["harvia_sauna", "records"],
};

interface World {
  power?: string;
  heat?: string;
  ready?: string;
  humidity?: string;
  remaining?: string;
  sessionLength?: string;
  records?: string;
  custom?: string;
}

function makeHass(w: World = {}): Hass {
  const entities: Record<string, HassRegistryEntry> = {};
  for (const [id, [platform, translation_key]] of Object.entries(REG)) {
    entities[id] = {
      entity_id: id,
      platform,
      translation_key,
      device_id: DEVICE,
    };
  }
  const st = (
    entity_id: string,
    state: string,
    attributes: Record<string, unknown> = {},
  ): HassEntityState => ({ entity_id, state, attributes });
  const states: Record<string, HassEntityState> = {
    "switch.power": st("switch.power", w.power ?? "off"),
  };
  if (w.heat !== undefined)
    states["binary_sensor.heat"] = st("binary_sensor.heat", w.heat);
  if (w.ready !== undefined)
    states["binary_sensor.ready"] = st("binary_sensor.ready", w.ready);
  if (w.humidity !== undefined)
    states["sensor.humidity"] = st("sensor.humidity", w.humidity, {
      unit_of_measurement: "%",
    });
  if (w.remaining !== undefined)
    states["sensor.remaining"] = st("sensor.remaining", w.remaining);
  if (w.sessionLength !== undefined)
    states["number.session_length"] = st(
      "number.session_length",
      w.sessionLength,
    );
  if (w.records !== undefined)
    states["sensor.records"] = st("sensor.records", w.records);
  if (w.custom !== undefined)
    states[CUSTOM] = st(CUSTOM, w.custom, { friendly_name: "Custom" });
  return {
    states,
    entities,
    devices: { [DEVICE]: { id: DEVICE, name: "Bastu" } },
    locale: { language: "en" },
  } as unknown as Hass;
}

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

async function mount(
  config: Partial<SaunaCardConfig>,
  h: Hass,
): Promise<SaunaCard> {
  const card = new SaunaCard();
  card.setConfig({ type: "custom:sauna-card", ...config } as SaunaCardConfig);
  document.body.appendChild(card);
  mounted.push(card);
  card.hass = h;
  await card.updateComplete;
  return card;
}

type Place = "dashboard" | "hero" | "compact" | "default";

interface Out {
  text: string;
  aria: string;
  count: number;
}

function read(card: SaunaCard, place: Place): Out {
  if (place === "compact") {
    const area = card.shadowRoot!.querySelector(".cslot.mid");
    return {
      text: norm(area?.textContent),
      aria: norm(
        [...(area?.querySelectorAll("[aria-label]") ?? [])]
          .map((e) => e.getAttribute("aria-label"))
          .join(" "),
      ),
      count: area?.querySelectorAll(".citem").length ?? 0,
    };
  }
  const area = card.shadowRoot!.querySelector(".tiles");
  return {
    text: norm(area?.textContent),
    aria: norm(
      [...(area?.querySelectorAll("[aria-label]") ?? [])]
        .map((e) => e.getAttribute("aria-label"))
        .join(" "),
    ),
    count: area?.querySelectorAll(".tile").length ?? 0,
  };
}

// ---- the matrix: row form x place x value x row type ----

type Form = "string" | "object" | "dash" | "hide" | "alternative";
type Value = "exists" | "missing" | "zero";
type Kind = "catalog" | "alternative" | "custom";

const ITEM: Record<Kind, string> = {
  catalog: "humidity",
  alternative: "remaining",
  custom: CUSTOM,
};
const LABEL: Record<Kind, string> = {
  catalog: "Humidity",
  alternative: "Remaining time",
  custom: "Custom",
};

const worldFor = (kind: Kind, value: Value): World => {
  const raw = value === "exists" ? "45" : value === "zero" ? "0" : undefined;
  if (kind === "catalog") return { humidity: raw };
  if (kind === "alternative")
    return {
      // The alternative is the session length, only while the sauna is off.
      remaining: value === "exists" ? "25" : value === "zero" ? "0" : undefined,
      sessionLength: "40",
    };
  return {
    custom: value === "exists" ? "12.5" : value === "zero" ? "0" : undefined,
  };
};

function entryFor(form: Form, kind: Kind): unknown {
  const item = ITEM[kind];
  const empty =
    form === "dash"
      ? "dash"
      : form === "hide"
        ? "hide"
        : form === "alternative"
          ? "alternative"
          : undefined;
  if (kind === "custom") return { entity: item, ...(empty ? { empty } : {}) };
  return form === "string" ? item : { item, ...(empty ? { empty } : {}) };
}

function configFor(place: Place, entry: unknown): Partial<SaunaCardConfig> {
  switch (place) {
    case "dashboard":
      return { dashboard_tiles: [entry] as TileEntryList };
    case "hero":
      return {
        layout: "thermostat-hero",
        hero_items: [entry] as TileEntryList,
      };
    case "compact":
      return {
        layout: "compact",
        compact_slots: { mid: entry as TileEntryOne },
      };
    case "default":
      return {};
  }
}
// Local aliases so the cast stays readable above.
type TileEntryList = SaunaCardConfig["dashboard_tiles"];
type TileEntryOne = NonNullable<SaunaCardConfig["compact_slots"]>["mid"];

type Expected = "value" | "zero" | "dash" | "alt" | "hidden";

function expected(
  form: Form,
  place: Place,
  value: Value,
  kind: Kind,
): Expected {
  if (value === "exists") return "value";
  // A real zero is a value, except for the remaining time (no countdown).
  if (value === "zero" && kind !== "alternative") return "zero";
  const own =
    form === "dash"
      ? "dash"
      : form === "hide"
        ? "hide"
        : form === "alternative"
          ? "alternative"
          : undefined;
  const mode = own ?? "alternative";
  if (mode === "hide") return "hidden";
  // The alternative row type only has one while the sauna is off (it is here),
  // and it is the session length.
  if (kind === "alternative") return mode === "alternative" ? "alt" : "dash";
  // In the default list an item without an alternative is hidden, never dashed.
  return place === "default" ? "hidden" : "dash";
}

const PLACES: Place[] = ["dashboard", "hero", "compact", "default"];
const FORMS: Form[] = ["string", "object", "dash", "hide", "alternative"];
const VALUES: Value[] = ["exists", "missing", "zero"];
const KINDS: Kind[] = ["catalog", "alternative", "custom"];

describe("empty rows", () => {
  for (const place of PLACES) {
    for (const form of FORMS) {
      for (const value of VALUES) {
        for (const kind of KINDS) {
          // A custom row is always an object; the default list holds only strings.
          if (kind === "custom" && form === "string") continue;
          if (place === "default" && (form !== "string" || kind === "custom")) {
            continue;
          }
          if (kind === "custom" && form === "alternative") continue;
          // A plain catalog item has no alternative: that form is a config error
          // (covered by the validation tests), not a rendering case.
          if (kind === "catalog" && form === "alternative") continue;
          const want = expected(form, place, value, kind);
          it(`${place} / ${form} / ${value} / ${kind} -> ${want}`, async () => {
            const card = await mount(
              configFor(place, entryFor(form, kind)),
              makeHass(worldFor(kind, value)),
            );
            const out = read(card, place);
            if (want === "hidden") {
              expect(out.text).not.toContain(LABEL[kind]);
              if (place !== "default") expect(out.count).toBe(0);
              else expect(out.text).not.toContain("Unavailable");
              return;
            }
            if (want === "dash") {
              expect(out.text).toContain("Unavailable");
              expect(out.text).toContain("—");
              return;
            }
            if (want === "alt") {
              expect(out.text).toContain(
                place === "compact" ? "40min" : "40 min",
              );
              expect(out.text).not.toContain(LABEL.alternative);
              if (place === "compact") {
                expect(out.aria).toContain("Session length");
              } else {
                expect(out.text).toContain("Session length");
              }
              return;
            }
            const text =
              want === "zero"
                ? kind === "custom"
                  ? "0"
                  : "0 %"
                : kind === "catalog"
                  ? "45 %"
                  : kind === "alternative"
                    ? "25 min"
                    : "12.5";
            // The compact slot joins a value and its unit without a space.
            expect(out.text).toContain(
              place === "compact" ? text.replace(" ", "") : text,
            );
            expect(out.text).not.toContain("Unavailable");
          });
        }
      }
    }
  }
});

describe("remaining while the sauna is in another state", () => {
  const STATUSES: Array<[string, World]> = [
    ["off", { power: "off" }],
    ["heating", { power: "on", heat: "on" }],
    ["ready", { power: "on", ready: "on" }],
  ];
  for (const [status, world] of STATUSES) {
    for (const length of ["exists", "missing"] as const) {
      it(`${status} x session length ${length}`, async () => {
        const card = await mount(
          { dashboard_tiles: ["remaining"] },
          makeHass({
            ...world,
            sessionLength: length === "exists" ? "40" : undefined,
          }),
        );
        const out = read(card, "dashboard");
        if (status === "off" && length === "exists") {
          // While off, the session length is the value that makes sense.
          expect(out.text).toContain("Session length");
          expect(out.text).toContain("40 min");
          expect(out.text).not.toContain("Remaining time");
        } else {
          expect(out.text).toContain("Remaining time");
          expect(out.text).toContain("Unavailable");
          expect(out.text).not.toContain("40 min");
        }
      });
    }
  }
});

// The invariant matrix behind the rule: place (a list or one slot) x whether
// it was already saved x the selector choice x the row type. Every cell checks
// what is stored, what the card shows and what the selector shows after saving.
// A first save must never change an untouched row's outcome.
describe("the first save keeps each row's outcome", () => {
  const KINDS = ["hasAlt", "noAlt", "custom"] as const;
  type Kind = (typeof KINDS)[number];
  const CHOICES = ["alternative", "dash", "hide", "default"] as const;
  type Saved = "untouched" | "own";
  type Place = "list" | "slot";

  const ROW: Record<Kind, TileEntry> = {
    hasAlt: "remaining",
    noAlt: "humidity",
    custom: { entity: CUSTOM },
  };
  const LABEL: Record<Kind, string> = {
    hasAlt: "Remaining time",
    noAlt: "Humidity",
    // A custom row without a readable entity shows its entity id.
    custom: CUSTOM,
  };

  const world = (): Hass => makeHass({ sessionLength: "40" });

  async function open(
    place: Place,
    saved: Saved,
    kind: Kind,
  ): Promise<SaunaCardEditor> {
    const editor = new SaunaCardEditor();
    const entry = ROW[kind];
    editor.setConfig({
      type: "custom:sauna-card",
      ...(place === "list"
        ? saved === "own"
          ? { dashboard_tiles: [entry] }
          : {}
        : {
            layout: "compact",
            ...(saved === "own" ? { compact_slots: { right: entry } } : {}),
          }),
    } as SaunaCardConfig);
    editor.hass = world();
    document.body.appendChild(editor);
    mounted.push(editor);
    await editor.updateComplete;
    return editor;
  }

  function targetRow(
    editor: SaunaCardEditor,
    place: Place,
    kind: Kind,
  ): Element | undefined {
    if (place === "slot") {
      return (
        editor
          .shadowRoot!.querySelectorAll(".slotrow")[2]
          ?.querySelector(".row") ?? undefined
      );
    }
    if (kind === "custom") {
      return editor.shadowRoot!.querySelector(".row.custom") ?? undefined;
    }
    return [...editor.shadowRoot!.querySelectorAll(".row")].find(
      (r) => norm(r.querySelector(".name")?.textContent) === LABEL[kind],
    );
  }

  function displayOf(card: SaunaCard, place: Place, kind: Kind): string {
    if (place === "slot") {
      const slot = card.shadowRoot!.querySelector(".cslot.right");
      if (!slot?.querySelector(".citem")) return "hidden";
      if (norm(slot.textContent).includes("Unavailable")) return "dash";
      const aria = [...slot.querySelectorAll("[aria-label]")]
        .map((e) => e.getAttribute("aria-label"))
        .join(" ");
      return aria.includes("Session length") ? "alt" : "value";
    }
    const map = new Map(
      [...card.shadowRoot!.querySelectorAll(".tile")].map((tile) => [
        norm(tile.querySelector(".k")?.textContent),
        norm(tile.querySelector(".v")?.textContent),
      ]),
    );
    if (map.has(LABEL[kind])) {
      return map.get(LABEL[kind]) === "—" ? "dash" : "value";
    }
    if (kind === "hasAlt" && map.has("Session length")) return "alt";
    return "hidden";
  }

  const displayFor = (mode: EmptyMode, kind: Kind): string =>
    mode === "hide"
      ? "hidden"
      : mode === "dash"
        ? "dash"
        : kind === "hasAlt"
          ? "alt"
          : "dash";

  /** What the row does before anything is saved. */
  const ruleBefore = (saved: Saved, kind: Kind): EmptyMode =>
    saved === "own" || kind === "hasAlt" ? "alternative" : "hide";

  /** What the selector shows for a mode (alternative needs an alternative). */
  const shown = (mode: EmptyMode, kind: Kind): string =>
    mode === "hide" ? "hide" : kind === "hasAlt" ? "alternative" : "dash";

  for (const place of ["list", "slot"] as const) {
    for (const saved of ["untouched", "own"] as const) {
      for (const kind of KINDS) {
        // An untouched slot holds only its default row; an untouched list has
        // no custom row.
        if (place === "slot" && saved === "untouched" && kind !== "noAlt") {
          continue;
        }
        if (place === "list" && saved === "untouched" && kind === "custom") {
          continue;
        }
        for (const choice of CHOICES) {
          it(`${place} / ${saved} / ${kind} / ${choice}`, async () => {
            const editor = await open(place, saved, kind);
            const row = targetRow(editor, place, kind)!;
            const select =
              row.querySelector<HTMLSelectElement>("select.empty")!;
            const modeBefore = ruleBefore(saved, kind);
            const shownBefore = shown(modeBefore, kind);
            const picked = choice === "default" ? shownBefore : choice;
            if (![...select.options].some((o) => o.value === picked)) return;
            select.value = picked;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            await editor.updateComplete;

            const config = (editor as unknown as { _config: SaunaCardConfig })
              ._config;
            const stored =
              place === "slot"
                ? config.compact_slots!.right!
                : config.dashboard_tiles!.find((e) =>
                    kind === "custom"
                      ? typeof e === "object" && "entity" in e
                      : tileItemKey(e) === ROW[kind],
                  )!;

            // What the card shows: the chosen mode, or the old rule when the
            // choice is the one already in effect.
            const modeAfter =
              picked === shownBefore ? modeBefore : (picked as EmptyMode);
            const card = await mount(
              place === "list"
                ? { dashboard_tiles: config.dashboard_tiles }
                : { layout: "compact", compact_slots: config.compact_slots },
              world(),
            );
            expect(displayOf(card, place, kind), "display").toBe(
              displayFor(modeAfter, kind),
            );

            // What the selector shows after saving, and that the stored value
            // agrees with it.
            const storedEmpty =
              typeof stored === "string" ? undefined : stored.empty;
            const expectedShown =
              storedEmpty ?? (kind === "hasAlt" ? "alternative" : "dash");
            const again = targetRow(editor, place, kind)!;
            const shownAfter =
              again.querySelector<HTMLSelectElement>("select.empty")!.value;
            expect(shownAfter, "selector").toBe(expectedShown);
            // The selector can never show another mode than the card follows.
            const shownMode = shownAfter as EmptyMode;
            expect(
              shownMode === "hide"
                ? "hidden"
                : shownMode === "dash"
                  ? "dash"
                  : kind === "hasAlt"
                    ? "alt"
                    : "dash",
              "editor vs card",
            ).toBe(displayOf(card, place, kind));
          });
        }
      }
    }
  }
});

describe("empty rows in configuration", () => {
  it("rejects an alternative on a row that has none, in every list", () => {
    const card = new SaunaCard();
    for (const bad of [
      { dashboard_tiles: [{ item: "humidity", empty: "alternative" }] },
      { hero_items: [{ item: "humidity", empty: "alternative" }] },
      { dashboard_tiles: [{ entity: CUSTOM, empty: "alternative" }] },
      { hero_items: [{ entity: CUSTOM, empty: "alternative" }] },
      { compact_slots: { mid: { entity: CUSTOM, empty: "alternative" } } },
    ]) {
      expect(() =>
        card.setConfig({ type: "custom:sauna-card", ...bad }),
      ).toThrow(/alternative/);
    }
  });

  it("rejects an unknown empty choice", () => {
    const card = new SaunaCard();
    for (const empty of ["sometimes", "", 1]) {
      expect(() =>
        card.setConfig({
          type: "custom:sauna-card",
          dashboard_tiles: [{ item: "humidity", empty }],
        }),
      ).toThrow(/empty/);
    }
  });

  it("rejects an object with neither or both item and entity", () => {
    const card = new SaunaCard();
    for (const row of [
      { name: "x" },
      { empty: "dash" },
      { item: "humidity", entity: CUSTOM },
      { item: "", entity: CUSTOM },
    ]) {
      expect(() =>
        card.setConfig({ type: "custom:sauna-card", dashboard_tiles: [row] }),
      ).toThrow();
    }
  });

  it("accepts every valid form", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        dashboard_tiles: [
          "humidity",
          { item: "remaining", empty: "alternative" },
          { item: "door", empty: "dash" },
          { item: "power", empty: "hide" },
          { entity: CUSTOM, name: "Mine", empty: "dash" },
        ],
        compact_slots: { mid: { item: "status", empty: "hide" } },
      }),
    ).not.toThrow();
  });

  it("the badge tolerates the object form and ignores its empty choice", async () => {
    const badge = new SaunaBadge();
    expect(() =>
      badge.setConfig({
        type: "custom:sauna-badge",
        content: "row",
        items: [{ item: "status" }, { entity: CUSTOM, empty: "dash" }],
      } as unknown as SaunaBadgeConfig),
    ).not.toThrow();
    document.body.appendChild(badge);
    mounted.push(badge);
    badge.hass = makeHass({ custom: "12.5" });
    await badge.updateComplete;
    // The catalog row renders as it always has.
    expect(norm(badge.shadowRoot!.querySelector(".b")?.textContent)).toContain(
      "Off",
    );
  });
});

describe("statistics for an object row", () => {
  it("is still fetched for a row in object form", async () => {
    const calls: HassWsMessage[] = [];
    const h = makeHass({ records: "42" });
    h.callWS = ((msg: HassWsMessage) => {
      calls.push(msg);
      return Promise.resolve({});
    }) as Hass["callWS"];
    await mount({ dashboard_tiles: [{ item: "sessions_month" }] }, h);
    const recorder = calls.filter((c) =>
      String(c.type).startsWith("recorder/"),
    );
    expect(recorder.length).toBeGreaterThan(0);
    expect(recorder.some((c) => c.statistic_id === "sensor.records")).toBe(
      true,
    );
  });
});

describe("the editor's empty choice", () => {
  async function mountEditor(
    config: Partial<SaunaCardConfig>,
  ): Promise<{ editor: SaunaCardEditor; emitted: SaunaCardConfig[] }> {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      ...config,
    } as SaunaCardConfig);
    editor.hass = makeHass();
    const emitted: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      emitted.push((e as CustomEvent).detail.config),
    );
    document.body.appendChild(editor);
    mounted.push(editor);
    await editor.updateComplete;
    return { editor, emitted };
  }

  const emptySelect = (editor: SaunaCardEditor): HTMLSelectElement | null =>
    editor.shadowRoot!.querySelector<HTMLSelectElement>("select.empty");

  it("round-trips a row: dash saves the object, the default saves nothing", async () => {
    const { editor, emitted } = await mountEditor({
      dashboard_tiles: ["remaining"],
    });
    const select = emptySelect(editor)!;
    // A saved list dashes a row without a value by default (remaining has an
    // alternative, so that is the option shown).
    expect(select.value).toBe("alternative");
    select.value = "dash";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(emitted.at(-1)!.dashboard_tiles).toEqual([
      { item: "remaining", empty: "dash" },
    ]);
    await editor.updateComplete;
    const again = emptySelect(editor)!;
    again.value = "alternative";
    again.dispatchEvent(new Event("change", { bubbles: true }));
    // The default is stored as nothing: the row is a plain string again.
    expect(emitted.at(-1)!.dashboard_tiles).toEqual(["remaining"]);
  });

  it("shows the choice that applies: a dash where there is no alternative", async () => {
    const { editor } = await mountEditor({ dashboard_tiles: ["humidity"] });
    // The list's default is alternative, but humidity has none, so a dash is
    // what the row would show.
    expect(emptySelect(editor)!.value).toBe("dash");
  });

  it("keeps a special or unknown string row as a plain value", async () => {
    for (const value of ["name", "none", "not_a_key"] as const) {
      const { editor, emitted } = await mountEditor({
        layout: "compact",
        compact_slots: { mid: value },
      });
      const mid = editor.shadowRoot!.querySelectorAll(".slotrow")[1]!;
      if (value === "none") {
        // "none" is an empty slot: no row at all.
        expect(mid.querySelector(".row")).toBeNull();
        continue;
      }
      const row = mid.querySelector(".row")!;
      const label =
        value === "name" ? "Device name" : value === "not_a_key" ? value : "";
      expect(norm(row.querySelector(".name")?.textContent)).toBe(label);
      // No no-value selector: a non-catalog row has nothing to choose.
      expect(row.querySelector("select.empty")).toBeNull();
      // Saving replaces it with a catalog string, never an object.
      const add = mid.querySelector<HTMLSelectElement>("select.add")!;
      add.value = "humidity";
      add.dispatchEvent(new Event("change", { bubbles: true }));
      expect(emitted.at(-1)!.compact_slots).toEqual({ mid: "humidity" });
    }
  });

  it("rejects an object row naming a value that is not a catalog item", () => {
    const card = new SaunaCard();
    for (const item of ["name", "none", "not_a_key"]) {
      expect(() =>
        card.setConfig({
          type: "custom:sauna-card",
          dashboard_tiles: [{ item }],
        }),
      ).toThrow(/catalog/);
    }
    const badge = new SaunaBadge();
    expect(() =>
      badge.setConfig({
        type: "custom:sauna-badge",
        single_item: { item: "name" },
      } as unknown as SaunaBadgeConfig),
    ).toThrow(/catalog/);
  });

  it("does not save the default list just by opening the editor", async () => {
    const { editor, emitted } = await mountEditor({});
    expect(emitted).toEqual([]);
    expect(emptySelect(editor)!.value).toBe("hide");
  });

  /** Tile label -> shown value, for a card with this config. */
  async function tileMap(
    config: Partial<SaunaCardConfig>,
  ): Promise<Map<string, string>> {
    const card = await mount(config, makeHass({ sessionLength: "40" }));
    const map = new Map<string, string>();
    for (const tile of card.shadowRoot!.querySelectorAll(".tile")) {
      map.set(
        norm(tile.querySelector(".k")?.textContent),
        norm(tile.querySelector(".v")?.textContent),
      );
    }
    return map;
  }

  it("keeps every row's outcome when a default list is first edited", async () => {
    const before = await tileMap({});
    const addedLabel = t(BADGE_ITEMS["sessions_month"].labelKey, "en");
    for (const edit of ["move", "add", "remove"] as const) {
      const { editor, emitted } = await mountEditor({});
      const api = editor as unknown as {
        _activeSpec: unknown;
        _move(spec: unknown, i: number, dir: -1 | 1): void;
        _add(spec: unknown, key: string): void;
        _remove(spec: unknown, i: number): void;
      };
      if (edit === "move") api._move(api._activeSpec, 0, 1);
      else if (edit === "add") api._add(api._activeSpec, "sessions_month");
      else api._remove(api._activeSpec, 0);
      const saved = emitted.at(-1)!.dashboard_tiles!;
      const after = await tileMap({ dashboard_tiles: saved });
      // Every row that was there still does what it did.
      for (const [label, value] of before) {
        if (after.has(label)) {
          expect(after.get(label), `${edit}: ${label}`).toBe(value);
        }
      }
      // And nothing that was hidden comes back as a dash.
      for (const [label, value] of after) {
        if (before.has(label)) continue;
        if (edit === "add")
          expect(label, `add: ${label} = ${value}`).toBe(addedLabel);
        else
          expect(
            label,
            `${edit}: unexpected ${label} = ${value}`,
          ).toBeUndefined();
      }
      // A row the user added is never pinned to hide: it dashes instead.
      if (edit === "add") {
        expect(
          after.get(addedLabel),
          "an added row is not silently hidden",
        ).toBe("—");
      }
    }
  });
});
