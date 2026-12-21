import { describe, it, expect } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import type { Hass, SaunaCardConfig } from "../src/types";

const st = (id: string, state: string, attributes = {}) => ({
  entity_id: id,
  state,
  attributes,
});
const hass = {
  states: {
    "climate.diy": st("climate.diy", "off", {
      current_temperature: 40,
      temperature: 90,
    }),
    "switch.power": st("switch.power", "off"),
    "switch.light": st("switch.light", "off"),
    "switch.fan": st("switch.fan", "off"),
  },
  entities: {},
  devices: {},
} as unknown as Hass;

const base = {
  type: "custom:sauna-card",
  integration: "manual",
  entity_map: {
    thermostat: "climate.diy",
    power: "switch.power",
    light: "switch.light",
    fan: "switch.fan",
  },
};

async function render(cfg: Record<string, unknown>): Promise<string[]> {
  const c = new SaunaCard();
  c.setConfig({ ...base, ...cfg } as never);
  document.body.appendChild(c);
  c.hass = hass;
  await c.updateComplete;
  const root = c.shadowRoot!;
  const labels = Array.from(
    root.querySelectorAll(".chips:not(.presets) .chip"),
  ).map((b) => b.getAttribute("aria-label")!.split(":")[0]);
  const cta = root.querySelector(".cta button") !== null;
  const stepper = root.querySelector(".stepper") !== null;
  const emptyRow = Array.from(root.querySelectorAll(".chips")).some(
    (e) => !e.querySelector(".chip"),
  );
  document.body.removeChild(c);
  expect(emptyRow).toBe(false);
  return [...labels, cta ? "+cta" : "-cta", stepper ? "+step" : "-step"];
}

const HIDES: Array<[string[], string[]]> = [
  [[], ["Power", "Light", "Fan"]],
  [["power"], ["Light", "Fan"]],
  [["light"], ["Power", "Fan"]],
  [["power", "light"], ["Fan"]],
];

describe("hide_buttons", () => {
  for (const layout of ["status-dashboard", "thermostat-hero", "compact"]) {
    for (const [hide, chips] of HIDES) {
      it(`${layout} hiding [${hide}] keeps ${chips}`, async () => {
        const got = await render({ layout, hide_buttons: hide });
        const stepper = layout === "compact" ? "+step" : "+step";
        expect(got).toEqual([...chips, "+cta", stepper]);
      });
    }
  }

  it("leaves no empty row when the only chips are hidden", async () => {
    const got = await render({
      hide_buttons: ["power", "light"],
      entity_map: { ...base.entity_map, fan: undefined },
    });
    expect(got).toEqual(["+cta", "+step"]);
  });

  it("rejects invalid values", () => {
    const c = new SaunaCard();
    expect(() =>
      c.setConfig({ ...base, hide_buttons: ["fan"] } as never),
    ).toThrow(/hide_buttons/);
    expect(() =>
      c.setConfig({ ...base, hide_buttons: "power" } as never),
    ).toThrow(/hide_buttons/);
  });
});

describe("hide_buttons editor", () => {
  const mk = (cfg: Partial<SaunaCardConfig> = {}) => {
    const e = new SaunaCardEditor();
    e.setConfig({ type: "custom:sauna-card", ...cfg });
    const emitted: SaunaCardConfig[] = [];
    e.addEventListener("config-changed", (ev) =>
      emitted.push((ev as CustomEvent).detail.config),
    );
    const change = (value: Record<string, unknown>) =>
      (e as unknown as { _valueChanged(e: CustomEvent): void })._valueChanged(
        new CustomEvent("value-changed", { detail: { value } }),
      );
    return { e, emitted, change };
  };

  it("offers the field with power and light options", () => {
    const { e } = mk();
    const field = (
      e as unknown as {
        _schema(): Array<{
          name: string;
          selector: { select: { options: Array<{ value: string }> } };
        }>;
      }
    )
      ._schema()
      .find((s) => s.name === "hide_buttons");
    expect(field?.selector.select.options.map((o) => o.value)).toEqual([
      "power",
      "light",
    ]);
  });

  it("round-trips a choice and does not save an empty list", () => {
    const { emitted, change } = mk();
    change({ type: "custom:sauna-card", hide_buttons: ["light"] });
    expect(emitted.at(-1)!.hide_buttons).toEqual(["light"]);
    change({ type: "custom:sauna-card", hide_buttons: [] });
    expect("hide_buttons" in emitted.at(-1)!).toBe(false);
  });
});
