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
    "switch.steam": st("switch.steam", "off"),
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
    steamer: "switch.steam",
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

const ALL = ["Power", "Light", "Fan", "Steamer"];
const KEYS = ["power", "light", "fan", "steamer"];
const LABEL: Record<string, string> = {
  power: "Power",
  light: "Light",
  fan: "Fan",
  steamer: "Steamer",
};
const LAYOUTS = ["status-dashboard", "thermostat-hero", "compact"];

describe("buttons", () => {
  for (const layout of LAYOUTS) {
    it(`${layout}: omitted shows all, [] shows none`, async () => {
      expect(await render({ layout })).toEqual([...ALL, "+cta", "+step"]);
      expect(await render({ layout, buttons: [] })).toEqual(["+cta", "+step"]);
    });
    it(`${layout}: a subset, in any list order`, async () => {
      const want = ["steamer", "power"];
      expect(await render({ layout, buttons: want })).toEqual([
        "Power",
        "Steamer",
        "+cta",
        "+step",
      ]);
    });
    for (const k of KEYS) {
      it(`${layout}: only ${k}`, async () => {
        expect(await render({ layout, buttons: [k] })).toEqual([
          LABEL[k],
          "+cta",
          "+step",
        ]);
      });
    }
  }

  it("rejects invalid values", () => {
    const c = new SaunaCard();
    for (const bad of [["door"], "power", [1]]) {
      expect(() => c.setConfig({ ...base, buttons: bad } as never)).toThrow(
        /buttons/,
      );
    }
  });
});

describe("buttons editor", () => {
  const e = new SaunaCardEditor();
  e.setConfig({ type: "custom:sauna-card" });
  const emitted: SaunaCardConfig[] = [];
  e.addEventListener("config-changed", (ev) =>
    emitted.push((ev as CustomEvent).detail.config),
  );
  const change = (buttons: string[]) =>
    (e as unknown as { _valueChanged(e: CustomEvent): void })._valueChanged(
      new CustomEvent("value-changed", {
        detail: { value: { type: "custom:sauna-card", buttons } },
      }),
    );
  // What the form shows after the emitted config is fed back in.
  const shown = () => {
    e.setConfig(emitted.at(-1)!);
    return (e as unknown as { _config: SaunaCardConfig })._config.buttons;
  };

  it("offers every control as an option", () => {
    const field = (
      e as unknown as {
        _schema(): Array<{
          name: string;
          selector: { select: { options: Array<{ value: string }> } };
        }>;
      }
    )
      ._schema()
      .find((s) => s.name === "buttons");
    expect(field?.selector.select.options.map((o) => o.value)).toEqual(KEYS);
  });

  it("round-trips all -> some -> none -> all", () => {
    change(KEYS);
    expect("buttons" in emitted.at(-1)!).toBe(false);
    change(["fan", "light"]);
    expect(shown()).toEqual(["fan", "light"]);
    change([]);
    expect(shown()).toEqual([]);
    change([...KEYS].reverse());
    expect("buttons" in emitted.at(-1)!).toBe(false);
  });
});
