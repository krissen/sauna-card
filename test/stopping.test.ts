// A stop the heater has not confirmed yet: the switch is off, but heat_on still
// says running until the next telemetry frame.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SaunaBadge } from "../src/sauna-badge";
import { SaunaCard } from "../src/sauna-card";
import type { Hass, SaunaCardConfig } from "../src/types";

const KEYS: Record<string, string> = {
  "switch.power": "power",
  "binary_sensor.heat": "heat_on",
  "sensor.temp": "current_temperature",
  "sensor.target": "target_temperature",
  "sensor.eta": "time_to_ready",
};
const callService = vi.fn().mockResolvedValue(undefined);

function makeHass(power: "on" | "off", heat: "on" | "off"): Hass {
  const values: Record<string, string> = {
    "switch.power": power,
    "binary_sensor.heat": heat,
    "sensor.temp": "40",
    "sensor.target": "72",
    "sensor.eta": "55",
  };
  return {
    states: Object.fromEntries(
      Object.entries(values).map(([entity_id, state]) => [
        entity_id,
        { entity_id, state, attributes: {} },
      ]),
    ),
    entities: Object.fromEntries(
      Object.entries(KEYS).map(([entity_id, translation_key]) => [
        entity_id,
        {
          entity_id,
          platform: "harvia_sauna",
          translation_key,
          device_id: "d1",
        },
      ]),
    ),
    devices: {
      d1: { id: "d1", name: "Bastu", identifiers: [["harvia_sauna", "c1"]] },
    },
    locale: { language: "sv" },
    callService,
  } as unknown as Hass;
}

type El = SaunaCard | SaunaBadge;

async function show(el: El, hass: Hass): Promise<string> {
  el.hass = hass;
  await el.updateComplete;
  return (el.shadowRoot!.textContent ?? "").replace(/\s+/g, " ");
}

function mount(el: El, config: object): El {
  el.setConfig(config as SaunaCardConfig & { type: string });
  document.body.appendChild(el);
  return el;
}

describe("stopping", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    callService.mockClear();
  });
  afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  const SURFACES: [string, () => El][] = [
    ...["status-dashboard", "compact", "thermostat-hero"].map(
      (layout): [string, () => El] => [
        layout,
        () =>
          mount(new SaunaCard(), {
            type: "custom:sauna-card",
            layout,
            compact_slots: { left: "status" },
          }),
      ],
    ),
    [
      "badge",
      () =>
        mount(new SaunaBadge(), {
          type: "custom:sauna-badge",
          content: "row",
          items: ["status"],
        }),
    ],
  ];

  it.each(SURFACES)("%s: heating, stopping, then off", async (_n, make) => {
    const el = make();
    expect(await show(el, makeHass("on", "on"))).toContain("Värmer");
    const stopping = await show(el, makeHass("off", "on"));
    expect(stopping).toContain("Stänger av…");
    expect(stopping).not.toContain("Värmer");
    vi.setSystemTime(Date.now() + 44_000);
    const off = await show(el, makeHass("off", "off"));
    expect(off).not.toContain("Stänger av…");
    expect(off).not.toContain("Värmer");
  });

  it.each(SURFACES)("%s: says heating again after 6 min", async (_n, make) => {
    const el = make();
    await show(el, makeHass("on", "on"));
    await show(el, makeHass("off", "on"));
    // No hass update: the card's own timer has to do it.
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await el.updateComplete;
    expect(el.shadowRoot!.textContent).toContain("Värmer");
  });

  it("shows no ready time, and the button still turns the sauna off", async () => {
    const el = SURFACES[0][1]();
    expect(await show(el, makeHass("on", "on"))).toContain("min");
    await show(el, makeHass("off", "on"));
    const root = el.shadowRoot!;
    expect(root.querySelector(".badge")!.textContent).not.toContain("min");
    expect(root.querySelector(".eta")!.getAttribute("aria-hidden")).toBe(
      "true",
    );
    root.querySelector<HTMLButtonElement>(".cta button")!.click();
    expect(callService).toHaveBeenCalledTimes(1);
    expect(callService.mock.calls[0][2]).toMatchObject({ active: false });
  });
});
