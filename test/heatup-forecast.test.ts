import { describe, it, expect, vi } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { forecastReadyAt, SessionStartTracker } from "../src/utils/ready-time";
import { SaunaBadge } from "../src/sauna-badge";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  SaunaState,
} from "../src/types";
import rawFixture from "./fixtures/heatup-session.json";

// One real warm-up, recorded as (minute, °C) and (minute, time_to_ready).
interface SessionFixture {
  targetC: number;
  heatUpTimeMin: number;
  readyAtMin: number;
  temperatureC: Array<[number, number]>;
  timeToReadyMin: Array<[number, number | null]>;
}
const fx = rawFixture as unknown as SessionFixture;
const T0 = new Date(2026, 11, 19, 10, 0, 0).getTime();
const MIN = 60000;

/** The fixture's value at `minute` (the last entry at or before it). */
function sampleAt(
  series: Array<[number, number | null]>,
  minute: number,
): number | null {
  let v: number | null = null;
  for (const [m, x] of series) {
    if (m > minute) break;
    v = x;
  }
  return v;
}

const MAP = {
  power: "switch.power",
  heating: "binary_sensor.heat",
  currentTemperature: "sensor.cur",
  targetTemperature: "sensor.tgt",
  timeToReady: "sensor.eta",
  heatUpTime: "sensor.heat_up",
};

interface Opts {
  unit?: "°C" | "°F";
  target?: number;
  withoutHeatUp?: boolean;
  power?: "on" | "off";
  /** Heat_on override; defaults to on unless the power switch is off. */
  heat?: "on" | "off";
}

function hassAt(minute: number, opts: Opts = {}): Hass {
  const cur = sampleAt(fx.temperatureC, minute) ?? fx.temperatureC[0][1];
  const eta = sampleAt(fx.timeToReadyMin, minute);
  const states: Record<string, HassEntityState> = {
    "switch.power": {
      entity_id: "switch.power",
      state: opts.power ?? "on",
      attributes: {},
    },
    "binary_sensor.heat": {
      entity_id: "binary_sensor.heat",
      state: opts.heat ?? (opts.power === "off" ? "off" : "on"),
      attributes: {},
    },
    "sensor.cur": {
      entity_id: "sensor.cur",
      state: String(cur),
      attributes: { unit_of_measurement: "°C" },
    },
    "sensor.tgt": {
      entity_id: "sensor.tgt",
      state: String(opts.target ?? fx.targetC),
      attributes: { unit_of_measurement: "°C" },
    },
    "sensor.eta": {
      entity_id: "sensor.eta",
      state: eta === null ? "unknown" : String(eta),
      attributes: { unit_of_measurement: "min" },
    },
    "sensor.heat_up": {
      entity_id: "sensor.heat_up",
      state: String(fx.heatUpTimeMin),
      attributes: { unit_of_measurement: "min" },
    },
  };
  if (opts.withoutHeatUp) delete states["sensor.heat_up"];
  return {
    states,
    entities: {},
    devices: { d1: { id: "d1", name: "Bastu" } },
    config: { unit_system: { temperature: opts.unit ?? "°C" } },
  } as unknown as Hass;
}

const CONFIG = {
  type: "custom:sauna-card",
  integration: "manual",
  entity_map: MAP,
};

function mountCard(config: Record<string, unknown> = CONFIG): SaunaCard {
  const card = new SaunaCard();
  card.setConfig(config);
  document.body.appendChild(card);
  return card;
}

const clock = (ms: number): string =>
  new Date(ms).toLocaleTimeString("en", {
    hour: "2-digit",
    minute: "2-digit",
  });

/** A clock label (12- or 24-hour, as the locale renders it) → minutes after T0. */
function minutesOf(label: string): number {
  const m = label.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!m) return NaN;
  let h = Number(m[1]);
  if (m[3]) {
    h %= 12;
    if (m[3].toUpperCase() === "PM") h += 12;
  }
  const day = new Date(T0);
  day.setHours(h, Number(m[2]), 0, 0);
  let ms = day.getTime() - T0;
  if (ms < -12 * 60 * MIN) ms += 24 * 60 * MIN;
  return ms / MIN;
}

const axisLabels = (card: SaunaCard): string[] =>
  [...(card.shadowRoot?.querySelectorAll(".graph-axis span") ?? [])].map(
    (el) => el.textContent ?? "",
  );

/** Minutes until ready as the status badge text says. */
function badgeMinutes(card: SaunaCard): number | undefined {
  const text = card.shadowRoot?.querySelector(".badge")?.textContent ?? "";
  const m = text.match(/(\d+)\s*minute/);
  return m ? Number(m[1]) : undefined;
}

/** Minutes as the badge's item value shows them. */
function badgeItemMinutes(b: SaunaBadge): number | undefined {
  const text = b.shadowRoot?.querySelector(".val")?.textContent ?? "";
  const m = text.match(/(\d+)/);
  return m ? Number(m[1]) : undefined;
}

/** The ready time the graph's aria text announces, in minutes after T0. */
function ariaReadyMinutes(card: SaunaCard): number | undefined {
  const aria =
    card.shadowRoot
      ?.querySelector("figure.graph")
      ?.getAttribute("aria-label") ?? "";
  const m = aria.match(/ready at (\d{2}:\d{2})/);
  return m ? minutesOf(m[1]) : undefined;
}

describe("heat-up forecast through the whole fixture session", () => {
  it("never misses the ready time by more than 30 min", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      card.hass = hassAt(0);
      await card.updateComplete;

      for (let minute = 1; minute < fx.readyAtMin; minute++) {
        vi.advanceTimersByTime(MIN);
        card.hass = hassAt(minute);
        await card.updateComplete;

        const labels = axisLabels(card);
        if (labels.length === 0) continue; // no graph yet (first samples)
        // Axis starts at the session start and ends after now.
        expect(labels[0]).toBe(clock(T0));
        const end = minutesOf(labels[labels.length - 1]);
        expect(end).toBeGreaterThanOrEqual(minute);

        const ready = Math.max(ariaReadyMinutes(card) ?? -Infinity, end);
        expect(Math.abs(ready - fx.readyAtMin)).toBeLessThanOrEqual(30);

        // Text and graph agree: the rightmost clock time is exactly the time
        // the badge promises (now + its minutes).
        const text = badgeMinutes(card);
        if (text !== undefined) {
          expect(minutesOf(labels[labels.length - 1])).toBe(minute + text);
        }

        // The now label, when shown, sits under the now marker.
        const spans = [
          ...(card.shadowRoot?.querySelectorAll<HTMLElement>(
            ".graph-axis span",
          ) ?? []),
        ];
        for (const span of spans) expect(span.style.left).toBeTruthy();
        const nowSpan = spans.find(
          (span) =>
            span.classList.contains("mid") &&
            span.textContent === clock(T0 + minute * MIN),
        );
        if (nowSpan) {
          const markerX = Number(
            card.shadowRoot?.querySelector(".graph-now")?.getAttribute("x1"),
          );
          const labelFrac = parseFloat(nowSpan.style.left) / 100;
          const markerFrac = (markerX - 10) / 280;
          expect(Math.abs(labelFrac - markerFrac)).toBeLessThan(0.01);
        }
        // No two clock labels overlap on a 300 px wide axis.
        const boxes = spans.map((span) => {
          const w = (span.textContent ?? "").length * 6.5;
          const left = (parseFloat(span.style.left) / 100) * 300;
          const shift = span.classList.contains("mid")
            ? -w / 2
            : span.classList.contains("end")
              ? -w
              : 0;
          return [left + shift, left + shift + w];
        });
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            expect(boxes[i][1]).toBeLessThanOrEqual(boxes[j][0]);
          }
        }
      }
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

interface GraphPriv {
  _sessionStart: { start?: number };
}
const startOf = (card: SaunaCard): number | undefined =>
  (card as unknown as GraphPriv)._sessionStart.start;

interface Pending {
  msg: { entity_ids?: string[] };
  resolve: (v: unknown) => void;
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const START_ROWS = {
  "binary_sensor.heat": [
    { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
    { s: "on", lu: Math.round(T0 / 1000) },
  ],
};
function deferredHass(): { hass: Hass; pending: Pending[] } {
  const pending: Pending[] = [];
  const callWS = vi.fn(
    (msg: { entity_ids?: string[] }) =>
      new Promise((resolve) => pending.push({ msg, resolve })),
  );
  return { hass: { ...hassAt(40), callWS } as unknown as Hass, pending };
}
const resolveStart = (pending: Pending[]): void => {
  const i = pending.findIndex(
    (p) => p.msg.entity_ids?.[0] === "binary_sensor.heat",
  );
  if (i < 0) return;
  const [p] = pending.splice(i, 1);
  p.resolve(START_ROWS);
};

describe("session start lookup races", () => {
  it("applies the reply while the card still points at the same device and entity", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const { hass, pending } = deferredHass();
      const card = mountCard();
      card.hass = hass;
      await card.updateComplete;
      resolveStart(pending);
      await flush();
      expect(startOf(card)).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a late reply for the old device and clears the old start", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const { hass, pending } = deferredHass();
      const card = mountCard();
      card.hass = hass;
      await card.updateComplete;

      // Re-point to another device before the reply lands.
      card.setConfig({ ...CONFIG, device_id: "d2" });
      card.hass = { ...hass, states: { ...hass.states } } as Hass;
      await card.updateComplete;
      resolveStart(pending);
      await flush();
      expect(startOf(card)).toBeUndefined();

      // A start recovered for d1 is cleared by a later re-point.
      resolveStart(pending);
      await flush();
      expect(startOf(card)).toBe(T0);
      card.setConfig({ ...CONFIG, device_id: "d3" });
      card.hass = { ...hass, states: { ...hass.states } } as Hass;
      await card.updateComplete;
      expect(startOf(card)).toBeUndefined();
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears a recovered start when the entity_map changes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const { hass, pending } = deferredHass();
      const card = mountCard();
      card.hass = hass;
      await card.updateComplete;
      resolveStart(pending);
      await flush();
      expect(startOf(card)).toBe(T0);

      card.setConfig({
        ...CONFIG,
        entity_map: { ...MAP, heating: "binary_sensor.heat2" },
      });
      card.hass = { ...hass, states: { ...hass.states } } as Hass;
      await card.updateComplete;
      expect(startOf(card)).toBeUndefined();
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("clock labels", () => {
  const runTo = async (card: SaunaCard, minute: number): Promise<void> => {
    for (let m = 0; m <= minute; m++) {
      if (m > 0) vi.advanceTimersByTime(MIN);
      card.hass = hassAt(m);
      await card.updateComplete;
    }
  };

  it("labels the right edge with the ready time, not the rounded axis end", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 60);
      const text = badgeMinutes(card);
      expect(text).toBeDefined();
      expect(minutesOf(axisLabels(card)[axisLabels(card).length - 1])).toBe(
        60 + text!,
      );
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("one estimate everywhere", () => {
  const runTo = async (card: SaunaCard, minute: number): Promise<void> => {
    for (let m = 0; m <= minute; m++) {
      if (m > 0) vi.advanceTimersByTime(MIN);
      card.hass = hassAt(m);
      await card.updateComplete;
    }
  };
  const tileValue = (card: SaunaCard, label: string): string | undefined => {
    const tiles = [
      ...(card.shadowRoot?.querySelectorAll(".tile") ?? []),
    ] as HTMLElement[];
    return tiles
      .find((el) => el.querySelector(".k")?.textContent?.trim() === label)
      ?.querySelector(".v")
      ?.textContent?.trim();
  };

  it("shows the shared estimate in the ready-in and remaining tiles", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard({
        ...CONFIG,
        dashboard_tiles: ["eta", "remaining"],
      });
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 10);
      // The raw integration ETA at minute 10 is 280; the shared rule says 80.
      expect(tileValue(card, "Ready in")).toBe("80 min");
      expect(tileValue(card, "Remaining time")).toBe("80 min");
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a real session countdown ahead of the estimate", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard({
        ...CONFIG,
        entity_map: { ...MAP, remainingTime: "sensor.remaining" },
        dashboard_tiles: ["remaining"],
      });
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      for (let m = 1; m <= 10; m++) {
        vi.advanceTimersByTime(MIN);
        const h = hassAt(m);
        h.states["sensor.remaining"] = {
          entity_id: "sensor.remaining",
          state: "30",
          attributes: { unit_of_measurement: "min" },
        };
        card.hass = h;
        await card.updateComplete;
      }
      expect(tileValue(card, "Remaining time")).toBe("30 min");
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts the graph's clock time under the progress bar", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 10);
      const eta = card.shadowRoot?.querySelector(".eta")?.textContent ?? "";
      const right = axisLabels(card).at(-1);
      expect(eta).toContain("Ready at");
      expect(right).toBeDefined();
      expect(eta).toContain(right!);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the line empty while there is no estimate", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off", withoutHeatUp: true });
      await card.updateComplete;
      for (let m = 1; m <= 5; m++) {
        vi.advanceTimersByTime(MIN);
        card.hass = hassAt(m, { withoutHeatUp: true });
        await card.updateComplete;
      }
      const eta = card.shadowRoot?.querySelector(".eta")?.textContent ?? "";
      expect(eta.replace(/\u00a0/g, "").trim()).toBe("");
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("session start after a reload or an app start", () => {
  const mountMidSession = async (
    minute: number,
    power: "on" | "off",
  ): Promise<SaunaCard> => {
    // heat_on has been on since T0; the power switch may never have flipped
    // (app/panel start). Temperature rows are dense during the session.
    const callWS = vi
      .fn()
      .mockImplementation((msg: { entity_ids: string[] }) => {
        if (msg.entity_ids[0] === "binary_sensor.heat") {
          return Promise.resolve({
            "binary_sensor.heat": [
              { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
              { s: "on", lu: Math.round(T0 / 1000) },
            ],
          });
        }
        return Promise.resolve({ "sensor.cur": [] });
      });
    const card = mountCard();
    card.hass = {
      ...hassAt(minute, { power, heat: "on" }),
      callWS,
    } as unknown as Hass;
    await card.updateComplete;
    for (let i = 0; i < 10; i++) await Promise.resolve();
    // A second sample so the graph renders at all.
    vi.advanceTimersByTime(MIN);
    card.hass = {
      ...hassAt(minute + 1, { power, heat: "on" }),
      callWS,
    } as unknown as Hass;
    await card.updateComplete;
    return card;
  };

  it("finds the start from heat_on history when the card mounted mid-session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const card = await mountMidSession(40, "on");
      expect(axisLabels(card)[0]).toBe(clock(T0));
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds an app start even when the power switch never flipped", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const card = await mountMidSession(40, "off");
      expect(axisLabels(card)[0]).toBe(clock(T0));
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("forecast edge cases", () => {
  const runTo = async (card: SaunaCard, minute: number): Promise<void> => {
    for (let m = 0; m <= minute; m++) {
      if (m > 0) vi.advanceTimersByTime(MIN);
      card.hass = hassAt(m);
      await card.updateComplete;
    }
  };

  it("keeps the measured curve when the target changes mid-session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 30);
      const before =
        card.shadowRoot?.querySelectorAll(".graph polyline").length;
      expect(before).toBeGreaterThan(0);
      card.hass = hassAt(30, { target: 80 });
      await card.updateComplete;
      const line = card.shadowRoot?.querySelector(".graph polyline");
      expect(line?.getAttribute("points")?.split(" ").length).toBeGreaterThan(
        5,
      );
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never draws the forecast backwards when the ETA has passed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 20);
      // An unrealistically short ETA while still far from target.
      const h = hassAt(20);
      h.states["sensor.eta"] = {
        entity_id: "sensor.eta",
        state: "1",
        attributes: {},
      };
      card.hass = h;
      await card.updateComplete;
      const fc = card.shadowRoot?.querySelector(".graph-forecast");
      if (fc) {
        const x1 = Number(fc.getAttribute("x1"));
        const x2 = Number(fc.getAttribute("x2"));
        expect(x2).toBeGreaterThan(x1);
      }
      const labels = axisLabels(card);
      expect(minutesOf(labels[labels.length - 1])).toBeGreaterThanOrEqual(20);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("has no forecast while holding temperature", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 90 * MIN));
    try {
      const card = mountCard();
      card.hass = hassAt(90); // current 68, target 72 → still heating
      await card.updateComplete;
      card.hass = hassAt(96, { heat: "off" }); // 70 → ready band, heater off
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph")).toBeFalsy();
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws no forecast on the cooldown graph", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 30);
      card.hass = hassAt(30, { power: "off" });
      await card.updateComplete;
      vi.advanceTimersByTime(5 * MIN);
      card.hass = hassAt(35, { power: "off" });
      await card.updateComplete;
      expect(card.shadowRoot?.querySelector(".graph.cooldown")).toBeTruthy();
      expect(card.shadowRoot?.querySelector(".graph-forecast")).toBeFalsy();
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows temperatures in °F when Home Assistant does", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { unit: "°F", power: "off" });
      await card.updateComplete;
      for (let m = 1; m <= 30; m++) {
        vi.advanceTimersByTime(MIN);
        card.hass = hassAt(m, { unit: "°F" });
        await card.updateComplete;
      }
      const aria =
        card.shadowRoot
          ?.querySelector("figure.graph")
          ?.getAttribute("aria-label") ?? "";
      // 31 °C at minute 31 → 88 °F.
      const shown = Math.round(
        (sampleAt(fx.temperatureC, 31) ?? 15) * 1.8 + 32,
      );
      expect(aria).toContain(`${shown}°`);
      expect(aria).toContain("ready at");
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws no forecast when show_heatup_forecast is off", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard({ ...CONFIG, show_heatup_forecast: false });
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 30);
      expect(card.shadowRoot?.querySelector(".graph")).toBeTruthy();
      expect(card.shadowRoot?.querySelector(".graph-forecast")).toBeFalsy();
      const aria =
        card.shadowRoot
          ?.querySelector("figure.graph")
          ?.getAttribute("aria-label") ?? "";
      expect(aria).not.toContain("ready at");
      // No forecast: start and now, never an invented ready time.
      const labels = axisLabels(card);
      expect(minutesOf(labels[labels.length - 1])).toBe(30);
      expect(
        card.shadowRoot?.querySelector(".graph-axis span.mid"),
      ).toBeFalsy();
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits 20 min for an ETA when heat_up_time is missing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off", withoutHeatUp: true });
      await card.updateComplete;
      for (let m = 1; m <= 25; m++) {
        vi.advanceTimersByTime(MIN);
        card.hass = hassAt(m, { withoutHeatUp: true });
        await card.updateComplete;
        if (m < 20) {
          expect(card.shadowRoot?.querySelector(".graph-forecast")).toBeFalsy();
        }
      }
      expect(card.shadowRoot?.querySelector(".graph-forecast")).toBeTruthy();
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("badge follows the same estimate", () => {
  const BADGE_CONFIG = {
    type: "custom:sauna-badge",
    integration: "manual",
    entity_map: MAP,
    content: "row",
    items: ["eta"],
  };
  const badgeStartOf = (b: SaunaBadge): number | undefined =>
    (b as unknown as { _sessionStart: { start?: number } })._sessionStart.start;

  const heatRows = {
    "binary_sensor.heat": [
      { s: "off", lu: 0 },
      { s: "on", lu: Math.round(T0 / 1000) },
    ],
  };

  it("matches the card minute by minute with one lookup per session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      let startCalls = 0;
      const callWS = vi.fn(async (msg: { entity_ids?: string[] }) => {
        if (msg.entity_ids?.[0] === "binary_sensor.heat") {
          startCalls++;
          return heatRows;
        }
        return { "sensor.cur": [] };
      });
      const hassWith = (m: number): Hass => ({ ...hassAt(m), callWS }) as Hass;

      const card = mountCard();
      const badge = new SaunaBadge();
      badge.setConfig(BADGE_CONFIG);
      document.body.appendChild(badge);
      card.hass = hassAt(0, { power: "off" });
      badge.hass = hassWith(0);
      await card.updateComplete;
      await badge.updateComplete;
      for (let i = 0; i < 10; i++) await Promise.resolve();

      card.hass = hassAt(0);
      badge.hass = hassWith(0);
      await card.updateComplete;
      await badge.updateComplete;
      for (let i = 0; i < 10; i++) await Promise.resolve();

      for (let m = 1; m <= 60; m++) {
        vi.advanceTimersByTime(MIN);
        card.hass = hassAt(m);
        badge.hass = hassWith(m);
        await card.updateComplete;
        await badge.updateComplete;
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(badgeItemMinutes(badge!), `minute ${m}`).toBe(
          badgeMinutes(card),
        );
      }
      // One heat_on lookup for the whole session, not one per hass update.
      expect(startCalls).toBe(1);
      document.body.removeChild(card);
      document.body.removeChild(badge);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a late reply for the old device", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const pending: Array<{
        msg: { entity_ids?: string[] };
        resolve: (v: unknown) => void;
      }> = [];
      const callWS = vi.fn(
        (msg: { entity_ids?: string[] }) =>
          new Promise((resolve) => pending.push({ msg, resolve })),
      );
      const badge = new SaunaBadge();
      badge.setConfig(BADGE_CONFIG);
      document.body.appendChild(badge);
      badge.hass = { ...hassAt(40), callWS } as unknown as Hass;
      await badge.updateComplete;

      badge.setConfig({ ...BADGE_CONFIG, device_id: "d2" });
      badge.hass = { ...hassAt(41), callWS } as unknown as Hass;
      await badge.updateComplete;

      const i = pending.findIndex(
        (p) => p.msg.entity_ids?.[0] === "binary_sensor.heat",
      );
      pending[i].resolve(heatRows);
      for (let k = 0; k < 10; k++) await Promise.resolve();
      expect(badgeStartOf(badge)).toBeUndefined();
      document.body.removeChild(badge);
    } finally {
      vi.useRealTimers();
    }
  });

  it("works again after the badge is removed and re-attached", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      let calls = 0;
      const callWS = vi.fn(async (msg: { entity_ids?: string[] }) => {
        if (msg.entity_ids?.[0] === "binary_sensor.heat") {
          calls++;
          return heatRows;
        }
        return { "sensor.cur": [] };
      });
      const badge = new SaunaBadge();
      badge.setConfig(BADGE_CONFIG);
      document.body.appendChild(badge);
      badge.hass = { ...hassAt(40), callWS } as unknown as Hass;
      await badge.updateComplete;
      for (let k = 0; k < 10; k++) await Promise.resolve();
      expect(badgeStartOf(badge)).toBe(T0);
      expect(calls).toBe(1);

      document.body.removeChild(badge);
      expect(badgeStartOf(badge)).toBeUndefined();
      document.body.appendChild(badge);
      badge.hass = { ...hassAt(41), callWS } as unknown as Hass;
      await badge.updateComplete;
      for (let k = 0; k < 10; k++) await Promise.resolve();
      expect(badgeStartOf(badge)).toBe(T0);
      expect(calls).toBe(2);
      document.body.removeChild(badge);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("session boundaries in card and badge", () => {
  interface Scenario {
    name: string;
    sessions: Array<[number, number]>;
    unavailable?: Array<[number, number]>;
    rePointAt?: number;
    /** Start of the pass running at the end. */
    expectedStart: number;
    /** Distinct passes the run covers. */
    passes: number;
  }
  const SCENARIOS: Scenario[] = [
    { name: "one session", sessions: [[5, 30]], expectedStart: 5, passes: 1 },
    {
      name: "two sessions, long pause",
      sessions: [
        [5, 25],
        [60, 80],
      ],
      expectedStart: 60,
      passes: 2,
    },
    {
      name: "short pause stays one session",
      sessions: [
        [5, 25],
        [35, 55],
      ],
      expectedStart: 5,
      passes: 1,
    },
    {
      name: "unavailable in the middle",
      sessions: [[5, 35]],
      unavailable: [[15, 20]],
      expectedStart: 5,
      passes: 1,
    },
    {
      name: "device change between sessions",
      sessions: [
        [5, 25],
        [60, 80],
      ],
      rePointAt: 35,
      expectedStart: 60,
      passes: 2,
    },
  ];
  type HistoryMode = "current" | "earlier only" | "empty" | "error" | "late";
  const HISTORY_MODES: HistoryMode[] = [
    "current",
    "earlier only",
    "empty",
    "error",
    "late",
  ];
  type EntityType =
    | "binary_sensor heat_on"
    | "switch"
    | "climate heat"
    | "climate auto";
  const ENTITY_TYPES: EntityType[] = [
    "binary_sensor heat_on",
    "switch",
    "climate heat",
    "climate auto",
  ];
  const startEntityId = (type: EntityType): string =>
    type === "binary_sensor heat_on"
      ? "binary_sensor.heat"
      : type === "switch"
        ? "switch.power"
        : "climate.bastu";
  const onState = (type: EntityType): string =>
    type === "climate heat" ? "heat" : type === "climate auto" ? "auto" : "on";
  const entityMap = (type: EntityType): Record<string, string> => ({
    thermostat: "climate.bastu",
    currentTemperature: "sensor.cur",
    targetTemperature: "sensor.tgt",
    timeToReady: "sensor.eta",
    heatUpTime: "sensor.heat_up",
    ...(type === "binary_sensor heat_on"
      ? { heating: "binary_sensor.heat", power: "switch.power" }
      : type === "switch"
        ? { power: "switch.power" }
        : {}),
  });
  const configFor = (
    type: EntityType,
    kind: "card" | "badge",
  ): Record<string, unknown> =>
    kind === "card"
      ? {
          type: "custom:sauna-card",
          integration: "manual",
          entity_map: entityMap(type),
        }
      : {
          type: "custom:sauna-badge",
          integration: "manual",
          entity_map: entityMap(type),
          content: "row",
          items: ["eta"],
        };
  const startOfBadge = (b: SaunaBadge): number | undefined =>
    (b as unknown as { _sessionStart: { start?: number } })._sessionStart.start;

  const makeCallWS = (
    sc: Scenario,
    type: EntityType,
    mode: HistoryMode,
    late: Array<() => void>,
    log: number[] = [],
  ) => {
    const rowsFor = (entity: string, m: number) => {
      if (entity !== startEntityId(type)) return [];
      // A previous pass inside the lookback window, as the recorder would have.
      const rows: Array<{ s: string; lu: number }> = [
        { s: onState(type), lu: Math.round((T0 - 180 * MIN) / 1000) },
        { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
      ];
      for (const [a, b] of sc.sessions) {
        if (a > m) break;
        rows.push({ s: onState(type), lu: Math.round((T0 + a * MIN) / 1000) });
        if (b <= m)
          rows.push({ s: "off", lu: Math.round((T0 + b * MIN) / 1000) });
      }
      for (const [a] of sc.unavailable ?? []) {
        if (a <= m)
          rows.push({
            s: "unavailable",
            lu: Math.round((T0 + a * MIN) / 1000),
          });
      }
      return rows.sort((x, y) => x.lu - y.lu);
    };
    const earlier = [
      { s: onState(type), lu: Math.round((T0 - 180 * MIN) / 1000) },
      { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
    ];
    return vi.fn((msg: { entity_ids?: string[] }) => {
      const entity = msg.entity_ids?.[0] ?? "";
      const m = Math.floor((Date.now() - T0) / MIN);
      if (entity === startEntityId(type)) log.push(m);
      switch (mode) {
        case "current":
          return Promise.resolve({ [entity]: rowsFor(entity, m) });
        case "earlier only":
          return Promise.resolve({
            [entity]: entity === startEntityId(type) ? earlier : [],
          });
        case "empty":
          return Promise.resolve({ [entity]: [] });
        case "error":
          return Promise.reject(new Error("history unavailable"));
        case "late":
          return new Promise((resolve) =>
            late.push(() => {
              resolve({ [entity]: rowsFor(entity, m) });
            }),
          );
      }
    });
  };

  const hassAtM = (
    m: number,
    sc: Scenario,
    type: EntityType,
    callWS: ReturnType<typeof vi.fn>,
  ): Hass => {
    const inUnavailable = (sc.unavailable ?? []).some(
      ([a, b]) => m >= a && m < b,
    );
    const active =
      !inUnavailable && sc.sessions.some(([a, b]) => m >= a && m < b);
    const st = inUnavailable ? "unavailable" : active ? onState(type) : "off";
    return {
      states: {
        "climate.bastu": {
          entity_id: "climate.bastu",
          state: type.startsWith("climate")
            ? st
            : inUnavailable
              ? "unavailable"
              : active
                ? "heat"
                : "off",
          attributes: {
            hvac_action: active ? "heating" : "off",
            temperature: 90,
            current_temperature: 20 + m * 0.5,
          },
        },
        "switch.power": {
          entity_id: "switch.power",
          state: inUnavailable ? "unavailable" : active ? "on" : "off",
          attributes: {},
        },
        "binary_sensor.heat": {
          entity_id: "binary_sensor.heat",
          state:
            type === "binary_sensor heat_on"
              ? st
              : inUnavailable
                ? "unavailable"
                : active
                  ? "on"
                  : "off",
          attributes: {},
        },
        "sensor.cur": {
          entity_id: "sensor.cur",
          state: String(20 + m * 0.5),
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.tgt": {
          entity_id: "sensor.tgt",
          state: "90",
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.eta": {
          entity_id: "sensor.eta",
          state: active ? "40" : "unknown",
          attributes: { unit_of_measurement: "min" },
        },
        "sensor.heat_up": {
          entity_id: "sensor.heat_up",
          state: "90",
          attributes: { unit_of_measurement: "min" },
        },
      },
      entities: {},
      devices: {},
      config: { unit_system: { temperature: "°C" } },
      callWS,
    } as unknown as Hass;
  };

  /** Start-lookup calls made while the sauna was running (the cooldown
   * reconstruction also reads the switch history, but while off). */
  const heatCalls = (log: number[], sc: Scenario): number =>
    log.filter((m) => sc.sessions.some(([a, b]) => m >= a && m < b)).length;

  for (const mounted of ["before start", "mid-session"] as const) {
    for (const sc of SCENARIOS) {
      // All history states for the binary sensor; the other entity types run
      // the common "current" history (one call per pass is the invariant).
      for (const type of ENTITY_TYPES) {
        for (const mode of type === "binary_sensor heat_on"
          ? HISTORY_MODES
          : (["current"] as HistoryMode[])) {
          it(`${mounted} × ${sc.name} × ${type} × history ${mode}`, async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date(T0));
            try {
              const end = Math.max(...sc.sessions.map(([, b]) => b)) + 2;
              const mountAt = mounted === "before start" ? 0 : 15;
              const late: Array<() => void> = [];
              const cardLog: number[] = [];
              const badgeLog: number[] = [];
              const cardWS = makeCallWS(sc, type, mode, late, cardLog);
              const badgeWS = makeCallWS(sc, type, mode, late, badgeLog);

              vi.setSystemTime(new Date(T0 + mountAt * MIN));
              const card = mountCard(configFor(type, "card"));
              const badge = new SaunaBadge();
              badge.setConfig(configFor(type, "badge"));
              document.body.appendChild(badge);
              let device = "d1";
              for (let m = mountAt; m <= end; m++) {
                if (m > mountAt) vi.advanceTimersByTime(MIN);
                if (sc.rePointAt !== undefined && m === sc.rePointAt) {
                  device = "d2";
                  card.setConfig({
                    ...configFor(type, "card"),
                    device_id: device,
                  });
                  badge.setConfig({
                    ...configFor(type, "badge"),
                    device_id: device,
                  });
                }
                card.hass = hassAtM(m, sc, type, cardWS);
                badge.hass = hassAtM(m, sc, type, badgeWS);
                await card.updateComplete;
                await badge.updateComplete;
                for (let i = 0; i < 10; i++) await Promise.resolve();
                // Let a reply that arrived this tick render.
                await card.updateComplete;
                await badge.updateComplete;
                expect(startOf(card), `minute ${m}`).toBe(startOfBadge(badge));
                const cm = badgeMinutes(card);
                const bm = badgeItemMinutes(badge);
                if (cm !== undefined || bm !== undefined)
                  expect(bm, `minute ${m}`).toBe(cm);
              }
              if (mode === "late") {
                // The reply arrives only after the pass is over: a long off
                // first, then the deferred answers.
                vi.advanceTimersByTime(40 * MIN);
                const m = end + 40;
                card.hass = hassAtM(m, sc, type, cardWS);
                badge.hass = hassAtM(m, sc, type, badgeWS);
                await card.updateComplete;
                await badge.updateComplete;
                for (let i = 0; i < 10; i++) await Promise.resolve();
                for (const resolve of late) resolve();
                await flush();
                await card.updateComplete;
                await badge.updateComplete;
                expect(startOf(card), "late start").toBeUndefined();
                expect(startOfBadge(badge), "late badge start").toBeUndefined();
              } else {
                // Expected from the events, not from the code: a start is known
                // when the element watched the last pass begin (it was mounted
                // before it) or when the history describes the ongoing pass.
                const liveKnown = mountAt < sc.expectedStart;
                const expected =
                  mode === "current" || liveKnown
                    ? T0 + sc.expectedStart * MIN
                    : undefined;
                expect(startOf(card), "final start").toBe(expected);
                expect(startOfBadge(badge), "final badge start").toBe(expected);
              }
              // One history call per pass when the answer is usable. An
              // unusable one (empty or error) is retried, but no faster than
              // every five minutes, never on every update.
              const span = end - mountAt + (mode === "late" ? 40 : 0);
              const maxCalls =
                mode === "empty" || mode === "error" || mode === "earlier only"
                  ? sc.passes + Math.ceil(span / 5) + 1
                  : sc.passes;
              expect(heatCalls(cardLog, sc)).toBeLessThanOrEqual(maxCalls);
              expect(heatCalls(badgeLog, sc)).toBeLessThanOrEqual(maxCalls);
              document.body.removeChild(card);
              document.body.removeChild(badge);
            } finally {
              vi.useRealTimers();
            }
          });
        }
      }
    }
  }
});

describe("SessionStartTracker boundaries", () => {
  it("keeps asking after an answer that looks ended", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const onAt = T0 - 3 * 3600_000;
      const offAt = T0 - 2.5 * 3600_000;
      let rows = [
        { s: "on", lu: onAt / 1000 },
        { s: "off", lu: offAt / 1000 },
      ];
      const callWS = vi.fn(() => Promise.resolve({ "switch.power": rows }));
      const hass = { callWS } as unknown as Hass;
      const now = (): number => Date.now();
      const tracker = new SessionStartTracker(() => {});
      // Mounted mid-pass: no live start, only the history can give one.
      tracker.track("d1", "switch.power", true, now());
      tracker.maybeFetch(hass, now());
      await flush();
      // The old pass looks finished: not usable, so not final.
      expect(tracker.start).toBeUndefined();
      expect(callWS).toHaveBeenCalledTimes(1);
      // The recorder writes the new on row.
      const newOn = T0 - 60_000;
      rows = [...rows, { s: "on", lu: newOn / 1000 }];
      vi.advanceTimersByTime(5 * MIN);
      tracker.maybeFetch(hass, now());
      await flush();
      expect(callWS).toHaveBeenCalledTimes(2);
      expect(tracker.start).toBe(newOn);
    } finally {
      vi.useRealTimers();
    }
  });

  const T = 1_700_000_000_000;
  const ENTITY = "binary_sensor.heat";
  const tracker = (): SessionStartTracker => new SessionStartTracker(() => {});
  const hassWith = (callWS: ReturnType<typeof vi.fn>): Hass =>
    ({ states: {}, callWS }) as unknown as Hass;

  it("does not let an earlier session's history overwrite a live start", async () => {
    const callWS = vi.fn().mockResolvedValue({
      [ENTITY]: [
        { s: "on", lu: Math.round((T - 180 * MIN) / 1000) },
        { s: "off", lu: Math.round((T - 60 * MIN) / 1000) },
      ],
    });
    const tr = tracker();
    tr.track("d1", ENTITY, false, T);
    tr.track("d1", ENTITY, true, T + MIN);
    expect(tr.start).toBe(T + MIN);
    tr.maybeFetch(hassWith(callWS), T + MIN);
    await flush();
    expect(tr.start).toBe(T + MIN);
  });

  it("keeps the start unknown through a short pause after a mid-session mount", async () => {
    const callWS = vi.fn().mockResolvedValue({ [ENTITY]: [] });
    const tr = tracker();
    tr.track("d1", ENTITY, true, T);
    tr.maybeFetch(hassWith(callWS), T);
    await flush();
    tr.track("d1", ENTITY, false, T + 40 * MIN);
    tr.track("d1", ENTITY, true, T + 42 * MIN);
    expect(tr.start).toBeUndefined();
  });

  it("drops a reply that arrives after the session ended", async () => {
    let resolveWS: (v: unknown) => void = () => {};
    const callWS = vi.fn(() => new Promise((resolve) => (resolveWS = resolve)));
    const tr = tracker();
    tr.track("d1", ENTITY, true, T); // mounted mid-session
    tr.maybeFetch(hassWith(callWS), T);
    // A long off ends the session before the reply lands.
    tr.track("d1", ENTITY, false, T + MIN);
    tr.track("d1", ENTITY, false, T + 40 * MIN);
    resolveWS({
      [ENTITY]: [
        { s: "on", lu: Math.round((T - 180 * MIN) / 1000) },
        { s: "off", lu: Math.round((T - 60 * MIN) / 1000) },
      ],
    });
    await flush();
    expect(tr.start).toBeUndefined();
  });

  it("uses history that describes the ongoing session", async () => {
    const callWS = vi.fn().mockResolvedValue({
      [ENTITY]: [{ s: "on", lu: Math.round(T / 1000) }],
    });
    const tr = tracker();
    tr.track("d1", ENTITY, true, T + 10 * MIN);
    tr.maybeFetch(hassWith(callWS), T + 10 * MIN);
    await flush();
    expect(tr.start).toBe(T);
  });
});

describe("heat-up buffer follows the pass", () => {
  interface Cell {
    start: "from start" | "during fetch" | "after fetch" | "never";
    sparse: boolean;
    passMin: number;
    pause: "none" | "short" | "long";
  }
  const CELLS: Cell[] = [];
  for (const start of [
    "from start",
    "during fetch",
    "after fetch",
    "never",
  ] as const)
    for (const sparse of [false, true])
      for (const passMin of [30, 180])
        for (const pause of ["none", "short", "long"] as const)
          CELLS.push({ start, sparse, passMin, pause });

  const sec = (ms: number): number => Math.round(ms / 1000);

  async function runCell(c: Cell): Promise<void> {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const step = 5; // minutes per update
      const pauseAt = Math.floor(c.passMin / 2);
      const pauseLen = c.pause === "short" ? 6 : c.pause === "long" ? 40 : 0;
      const end = c.passMin + pauseLen + 5;
      const running = (m: number): boolean =>
        m >= 0 &&
        m < c.passMin + pauseLen &&
        !(pauseLen && m >= pauseAt && m < pauseAt + pauseLen);
      const startReply: Array<() => void> = [];
      const tempReply: Array<() => void> = [];
      let tempCalls = 0;
      const callWS = vi.fn((msg: { entity_ids?: string[] }) => {
        const entity = msg.entity_ids?.[0] ?? "";
        const nowMin = Math.floor((Date.now() - T0) / MIN);
        if (entity === "binary_sensor.heat") {
          const rows =
            c.start === "never"
              ? []
              : [
                  { s: "off", lu: sec(T0 - 60 * MIN) },
                  { s: "on", lu: sec(T0) },
                  ...(pauseLen && nowMin > pauseAt
                    ? [
                        { s: "off", lu: sec(T0 + pauseAt * MIN) },
                        ...(nowMin >= pauseAt + pauseLen
                          ? [
                              {
                                s: "on",
                                lu: sec(T0 + (pauseAt + pauseLen) * MIN),
                              },
                            ]
                          : []),
                      ]
                    : []),
                ];
          const reply = { "binary_sensor.heat": rows };
          if (c.start === "during fetch" || c.start === "after fetch") {
            return new Promise((resolve) =>
              startReply.push(() => resolve(reply)),
            );
          }
          return Promise.resolve(reply);
        }
        if (entity !== "sensor.cur") return Promise.resolve({ [entity]: [] });
        if (running(nowMin)) tempCalls++;
        const rows: Array<{ s: string; lu: number }> = [];
        const gap = c.sparse ? 5 : 1;
        for (let m = 0; m <= nowMin; m += gap)
          rows.push({ s: String(20 + m), lu: sec(T0 + m * MIN) });
        const reply = { [entity]: rows };
        if (c.start !== "from start" && c.start !== "never") {
          return new Promise((resolve) => tempReply.push(() => resolve(reply)));
        }
        return Promise.resolve(reply);
      });

      const hassFor = (m: number): Hass => {
        const on = running(m);
        return {
          states: {
            "switch.power": {
              entity_id: "switch.power",
              state: on ? "on" : "off",
              attributes: {},
            },
            "binary_sensor.heat": {
              entity_id: "binary_sensor.heat",
              state: on ? "on" : "off",
              attributes: {},
            },
            "sensor.cur": {
              entity_id: "sensor.cur",
              state: String(20 + m),
              attributes: { unit_of_measurement: "°C" },
            },
            "sensor.tgt": {
              entity_id: "sensor.tgt",
              state: "200",
              attributes: { unit_of_measurement: "°C" },
            },
          },
          entities: {},
          devices: {},
          config: { unit_system: { temperature: "°C" } },
          callWS,
        } as unknown as Hass;
      };

      let lastAxisStart: string | undefined;
      const card = mountCard({
        type: "custom:sauna-card",
        integration: "manual",
        entity_map: {
          power: "switch.power",
          heating: "binary_sensor.heat",
          currentTemperature: "sensor.cur",
          targetTemperature: "sensor.tgt",
        },
      });
      card.hass = hassFor(0);
      await card.updateComplete;
      for (let m = step; m <= end; m += step) {
        vi.advanceTimersByTime(step * MIN);
        card.hass = hassFor(m);
        await card.updateComplete;
        for (let i = 0; i < 10; i++) await Promise.resolve();
        await card.updateComplete;
        // Resolve a deferred start after the first hass update.
        if (c.start === "after fetch" && m === step) {
          startReply.shift()?.();
          await flush();
          await card.updateComplete;
        }
        if (c.start === "during fetch" && m === step) {
          // No hass reassignment from here on: the card itself must fetch.
          startReply.shift()?.();
          await flush();
          await card.updateComplete;
          expect(tempCalls, "fetch without a hass update").toBeGreaterThan(0);
        }
        tempReply.shift()?.();
        await flush();
        await card.updateComplete;
        if (running(m)) {
          const l = axisLabels(card);
          if (l.length) lastAxisStart = l[0];
        }
      }

      const start = c.pause === "long" ? T0 + (pauseAt + pauseLen) * MIN : T0;
      if (lastAxisStart !== undefined) {
        expect(lastAxisStart, JSON.stringify(c)).toBe(clock(start));
      }
      const samples = (
        card as unknown as {
          _heatup: { points: ReadonlyArray<{ t: number }> };
        }
      )._heatup.points;
      if (samples.length) expect(samples[0].t).toBeGreaterThanOrEqual(start);
      if (c.start === "never" && c.pause !== "long") {
        expect(tempCalls).toBe(0);
      } else {
        expect(tempCalls).toBeGreaterThan(0);
      }
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  }

  for (const c of CELLS) {
    it(`${c.start} × ${c.sparse ? "5-min" : "1-min"} sensor × ${c.passMin} min × ${c.pause} pause`, async () => {
      await runCell(c);
    });
  }
});

describe("ready_at follows the same forecast", () => {
  const CONFIG = {
    type: "custom:sauna-card",
    integration: "manual",
    entity_map: MAP,
    dashboard_tiles: ["ready_at"],
  };
  const runTo = async (card: SaunaCard, minute: number): Promise<void> => {
    for (let m = 0; m <= minute; m++) {
      if (m > 0) vi.advanceTimersByTime(MIN);
      card.hass = hassAt(m);
      await card.updateComplete;
    }
  };
  const readyAtTile = (card: SaunaCard): string | undefined => {
    const tiles = [...(card.shadowRoot?.querySelectorAll(".tile") ?? [])];
    return tiles
      .find((el) => el.querySelector(".k")?.textContent?.trim() === "Ready at")
      ?.querySelector(".v")
      ?.textContent?.trim();
  };
  const startCalls = (hass: Hass): number =>
    (
      hass.callWS as unknown as {
        mock: { calls: Array<[{ entity_ids?: string[] }]> };
      }
    ).mock.calls.filter((c) => c[0].entity_ids?.[0] === "binary_sensor.heat")
      .length;

  it("shows the graph's clock time in the ready_at tile", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard(CONFIG);
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 60);
      const right = axisLabels(card)[axisLabels(card).length - 1];
      // Same time; the tile uses the browser locale, the graph the card locale.
      expect(minutesOf(readyAtTile(card)!)).toBe(minutesOf(right));
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks the start up when only ready_at is shown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const callWS = vi.fn().mockResolvedValue({});
      const card = mountCard({
        ...CONFIG,
        show_main: false,
        show_status: false,
      });
      card.hass = { ...hassAt(10), callWS } as unknown as Hass;
      await card.updateComplete;
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(startCalls(card.hass!)).toBe(1);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves ready_at alone outside heating", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const hass = hassAt(0, { power: "off" });
      hass.states["sensor.ready"] = {
        entity_id: "sensor.ready",
        state: "2026-12-19T20:00:00",
        attributes: {},
      };
      const card = mountCard({
        ...CONFIG,
        entity_map: { ...MAP, readyAt: "sensor.ready" },
      });
      card.hass = hass;
      await card.updateComplete;
      expect(readyAtTile(card)).toBe(
        new Date("2026-12-19T20:00:00").toLocaleTimeString(undefined, {
          hour: "2-digit",
          minute: "2-digit",
        }),
      );
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does the same in the badge", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard(CONFIG);
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      await runTo(card, 60);
      // The badge mounts at the same moment, with the start in history.
      const callWS = vi.fn().mockResolvedValue({
        "binary_sensor.heat": [
          { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
          { s: "on", lu: Math.round(T0 / 1000) },
        ],
      });
      const badge = new SaunaBadge();
      badge.setConfig({
        type: "custom:sauna-badge",
        integration: "manual",
        entity_map: MAP,
        content: "row",
        items: ["ready_at"],
      });
      document.body.appendChild(badge);
      badge.hass = { ...hassAt(60), callWS } as unknown as Hass;
      await badge.updateComplete;
      for (let i = 0; i < 10; i++) await Promise.resolve();
      await badge.updateComplete;
      const text = badge.shadowRoot?.querySelector(".val")?.textContent ?? "";
      expect(minutesOf(text)).toBe(
        minutesOf(axisLabels(card)[axisLabels(card).length - 1]),
      );
      document.body.removeChild(badge);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});
describe("ready label sits at its time on the axis", () => {
  for (const left of [1, 3, 5, 12, 60]) {
    it(`${left} min left`, async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(T0));
      try {
        const card = mountCard();
        card.hass = hassAt(0, { power: "off" });
        await card.updateComplete;
        card.hass = hassAt(0);
        await card.updateComplete;
        for (let m = 1; m <= 40; m++) {
          vi.advanceTimersByTime(MIN);
          card.hass = hassAt(m);
          await card.updateComplete;
        }
        const now = T0 + 40 * MIN;
        const h = hassAt(40);
        h.states["sensor.eta"] = {
          entity_id: "sensor.eta",
          state: String(left),
          attributes: {},
        };
        card.hass = h;
        await card.updateComplete;

        const ready = now + left * MIN;
        const tMax = Math.max(
          now + 5 * MIN,
          Math.ceil(ready / (5 * MIN)) * 5 * MIN,
        );
        const w = clock(ready).length * 6.5;
        const expectedPx = Math.min(
          300 - w / 2,
          Math.max(w / 2, ((ready - T0) / (tMax - T0)) * 300),
        );
        const spans = [
          ...card.shadowRoot!.querySelectorAll<HTMLElement>(".graph-axis span"),
        ];
        const endSpan = spans.find((el) => el.textContent === clock(ready));
        expect(endSpan, "ready label").toBeTruthy();
        // The position is rendered with one decimal.
        expect(parseFloat(endSpan!.style.left)).toBeCloseTo(
          (expectedPx / 300) * 100,
          1,
        );
        // Inside the graph and clear of the start label.
        expect(expectedPx - w / 2).toBeGreaterThanOrEqual(0);
        expect(expectedPx + w / 2).toBeLessThanOrEqual(300);
        const startSpan = spans.find((el) => el.classList.contains("start"))!;
        expect(expectedPx - w / 2).toBeGreaterThanOrEqual(
          (startSpan.textContent ?? "").length * 6.5,
        );
        document.body.removeChild(card);
      } finally {
        vi.useRealTimers();
      }
    });
  }
});

describe("forecast fallbacks", () => {
  const NOW = T0;
  const START = NOW - 60 * MIN; // past the early window for heatUp 30
  const clockMs = (kind: "exists" | "missing" | "passed" | "unreadable") =>
    kind === "exists"
      ? NOW + 40 * MIN
      : kind === "missing"
        ? undefined
        : kind === "passed"
          ? NOW - 10 * MIN
          : NaN;

  for (const minutes of [undefined, 25] as const) {
    for (const clock of [
      "exists",
      "missing",
      "passed",
      "unreadable",
    ] as const) {
      for (const startKnown of [true, false]) {
        it(`minutes ${minutes ?? "missing"} × clock ${clock} × start ${
          startKnown ? "known" : "unknown"
        }`, () => {
          const c = clockMs(clock);
          const readyAtMs =
            c !== undefined && Number.isFinite(c) ? c : undefined;
          const got = forecastReadyAt({
            now: NOW,
            start: startKnown ? START : undefined,
            heatUpMin: 30,
            etaMin: minutes,
            readyAtMs,
          });
          // Reference: minutes first, else a valid future clock.
          const eta =
            minutes ??
            (readyAtMs !== undefined && readyAtMs > NOW
              ? (readyAtMs - NOW) / 60000
              : undefined);
          expect(got).toBe(eta === undefined ? undefined : NOW + eta * 60000);
        });
      }
    }
  }

  it("keeps the warm-up window ahead of a passed clock", () => {
    expect(
      forecastReadyAt({
        now: NOW,
        start: NOW - 2 * MIN,
        heatUpMin: 90,
        readyAtMs: NOW - 10 * MIN,
      }),
    ).toBe(NOW - 2 * MIN + 90 * MIN);
  });

  it("puts a clock-only ready time into the display state (card and badge)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    try {
      const s = {
        integration: "manual",
        deviceId: "d1",
        serviceDeviceId: "d1",
        available: true,
        status: "heating",
        currentTemp: 40,
        targetTemp: 72,
        heatUpMinutes: 90,
        readyAtIso: new Date(NOW + 40 * MIN).toISOString(),
        entities: {},
      } as unknown as SaunaState;
      const hass = {
        states: {},
        config: { unit_system: { temperature: "°C" } },
      } as unknown as Hass;
      const card = new SaunaCard() as unknown as {
        hass: Hass;
        _sessionStart: { _start?: number };
        _displayState(s: SaunaState): SaunaState;
      };
      card.hass = hass;
      card._sessionStart._start = NOW - 60 * MIN;
      expect(card._displayState(s).readyAtIso).toBe(s.readyAtIso);

      const badge = new SaunaBadge() as unknown as {
        hass: Hass;
        _sessionStart: { _start?: number; reset(): void };
        _displayState(s: SaunaState): SaunaState;
      };
      badge.hass = hass;
      badge._sessionStart._start = NOW - 60 * MIN;
      expect(badge._displayState(s).readyAtIso).toBe(s.readyAtIso);
      // Start unknown: a valid clock is still a reserve, not dropped.
      badge._sessionStart.reset();
      expect(badge._displayState(s).readyAtIso).toBe(s.readyAtIso);
      expect(badge._displayState(s).readyEtaMinutes).toBe(40);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("graph identity across detach, hide and re-point", () => {
  it("starts fresh when the card is re-attached in a later pass", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard();
      card.hass = hassAt(0, { power: "off" });
      await card.updateComplete;
      card.hass = hassAt(0);
      await card.updateComplete;
      expect(startOf(card)).toBe(T0);

      document.body.removeChild(card);
      vi.advanceTimersByTime(90 * MIN);
      document.body.appendChild(card);
      card.hass = hassAt(90);
      await card.updateComplete;
      // The old pass's start is gone; a first sighting mid-pass sets nothing.
      expect(startOf(card)).toBeUndefined();
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("carries the heat-up start on the cooldown anchor", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const callWS = vi.fn().mockResolvedValue({});
      const card = mountCard();
      card.hass = { ...hassAt(0, { power: "off" }), callWS } as unknown as Hass;
      await card.updateComplete;
      card.hass = { ...hassAt(0), callWS } as unknown as Hass;
      await card.updateComplete;
      // Switch off and stay off long enough for the tracker to forget.
      card.hass = {
        ...hassAt(40, { power: "off" }),
        callWS,
      } as unknown as Hass;
      await card.updateComplete;
      vi.advanceTimersByTime(40 * MIN);
      card.hass = {
        ...hassAt(80, { power: "off" }),
        callWS,
      } as unknown as Hass;
      await card.updateComplete;
      expect(startOf(card)).toBeUndefined();
      const anchor = (
        card as unknown as { _cooldownAnchor?: { heatupStart?: number } }
      )._cooldownAnchor;
      expect(anchor?.heatupStart).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("cooldown window: late start and include choice", () => {
  interface Row {
    s: string;
    lu: number;
  }
  interface WsCall {
    entity: string;
    startMs: number;
  }

  const PASS_MAP = {
    power: "switch.power",
    heating: "binary_sensor.heat",
    currentTemperature: "sensor.cur",
  };
  const PASS_CONFIG = {
    type: "custom:sauna-card",
    integration: "manual",
    entity_map: PASS_MAP,
  };

  /** A hass at `minute` of the fixture session, with a recorder that logs every
   * history call. The target sensor is dropped so the cooldown baseline is the
   * captured (room) temperature, and the cooldown stays open. */
  function passHass(
    minute: number,
    opts: { power?: "on" | "off"; cur?: number },
    ws: (entity: string, startMs: number) => Promise<Record<string, Row[]>>,
    calls: WsCall[],
  ): Hass {
    const callWS = vi.fn(
      (msg: { entity_ids?: string[]; start_time: string }) => {
        const entity = msg.entity_ids?.[0] ?? "";
        const startMs = Date.parse(msg.start_time);
        calls.push({ entity, startMs });
        return ws(entity, startMs);
      },
    );
    const h = hassAt(minute, { power: opts.power });
    delete h.states["sensor.tgt"];
    if (opts.cur !== undefined) {
      h.states["sensor.cur"] = {
        entity_id: "sensor.cur",
        state: String(opts.cur),
        attributes: { unit_of_measurement: "°C" },
      };
    }
    (h as { callWS?: unknown }).callWS = callWS;
    return h;
  }

  const cooldownPoints = (card: SaunaCard): ReadonlyArray<{ t: number }> =>
    (
      card as unknown as {
        _cooldown: { points: ReadonlyArray<{ t: number }> };
      }
    )._cooldown.points;
  const anchorOf = (
    card: SaunaCard,
  ): { startedAt: number; heatupStart?: number } | undefined =>
    (card as unknown as { _cooldownAnchor?: { startedAt: number } })
      ._cooldownAnchor;

  async function reconfigure(
    card: SaunaCard,
    patch: Record<string, unknown>,
  ): Promise<void> {
    const cfg = (card as unknown as { _config: Record<string, unknown> })
      ._config;
    card.setConfig({ ...cfg, ...patch } as never);
    await card.updateComplete;
  }

  /** The temperature history echoes a row at the requested start, so the
   * curve's first point reveals the window the card asked for. */
  const echoTemp = (
    entity: string,
    startMs: number,
  ): Promise<Record<string, Row[]>> =>
    entity === "sensor.cur"
      ? Promise.resolve({ "sensor.cur": [{ s: "40", lu: startMs / 1000 }] })
      : Promise.resolve({});

  const tempStarts = (calls: WsCall[]): number[] =>
    calls.filter((c) => c.entity === "sensor.cur").map((c) => c.startMs);

  it("fills the anchor when the start becomes known after the shutdown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const calls: WsCall[] = [];
      let startReply: ((rows: Record<string, Row[]>) => void) | undefined;
      const ws = (
        entity: string,
        startMs: number,
      ): Promise<Record<string, Row[]>> => {
        if (entity === "binary_sensor.heat") {
          return new Promise((r) => {
            startReply = r;
          });
        }
        return echoTemp(entity, startMs);
      };
      const card = mountCard(PASS_CONFIG);
      card.hass = passHass(40, { power: "off", cur: 25 }, ws, calls);
      await card.updateComplete;
      // The tracker loses the pass while the anchor baseline stays (a re-point
      // does exactly this).
      (
        card as unknown as { _sessionStart: { reset(): void } }
      )._sessionStart.reset();
      card.hass = passHass(40, { power: "on", cur: 40 }, ws, calls);
      await card.updateComplete;
      // The start lookup is in flight when the sauna is switched off.
      expect(startReply).toBeDefined();
      vi.advanceTimersByTime(30 * MIN);
      card.hass = passHass(70, { power: "off", cur: 70 }, ws, calls);
      await card.updateComplete;
      expect(anchorOf(card)?.heatupStart).toBeUndefined();
      expect(tempStarts(calls)).toEqual([anchorOf(card)!.startedAt]);

      startReply!({
        "binary_sensor.heat": [
          { s: "off", lu: (T0 - 60 * MIN) / 1000 },
          { s: "on", lu: T0 / 1000 },
        ],
      });
      await flush();
      await card.updateComplete;
      // The late start reaches the anchor, and the curve refetches from it.
      expect(anchorOf(card)?.heatupStart).toBe(T0);
      expect(tempStarts(calls)).toEqual([anchorOf(card)!.startedAt, T0]);
      expect(cooldownPoints(card)[0].t).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks the pass start up for a shown cooldown graph with the heat-up included", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const calls: WsCall[] = [];
      const ws = (
        entity: string,
        startMs: number,
      ): Promise<Record<string, Row[]>> =>
        entity === "switch.power"
          ? Promise.resolve({
              "switch.power": [
                { s: "on", lu: Math.round(T0 / 1000) },
                { s: "off", lu: Math.round((T0 + 30 * MIN) / 1000) },
              ],
            })
          : echoTemp(entity, startMs);
      const card = mountCard(PASS_CONFIG);
      card.hass = passHass(40, { power: "off", cur: 25 }, ws, calls);
      await card.updateComplete;
      (
        card as unknown as { _sessionStart: { reset(): void } }
      )._sessionStart.reset();
      card.hass = passHass(40, { power: "on", cur: 40 }, ws, calls);
      await card.updateComplete;
      vi.advanceTimersByTime(30 * MIN);
      card.hass = passHass(70, { power: "off", cur: 70 }, ws, calls);
      await card.updateComplete;
      // The cooldown graph is shown with include-heatup, the start is missing:
      // the recorder's last session must be asked for it, exactly once.
      expect(calls.filter((c) => c.entity === "switch.power")).toHaveLength(1);
      await flush();
      await card.updateComplete;
      expect(anchorOf(card)?.heatupStart).toBe(T0);
      expect(cooldownPoints(card)[0].t).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the heat-up part when include is turned off while shown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const calls: WsCall[] = [];
      const card = mountCard(PASS_CONFIG);
      card.hass = passHass(40, { power: "off", cur: 25 }, echoTemp, calls);
      await card.updateComplete;
      card.hass = passHass(40, { power: "on", cur: 40 }, echoTemp, calls);
      await card.updateComplete;
      vi.advanceTimersByTime(30 * MIN);
      card.hass = passHass(70, { power: "off", cur: 70 }, echoTemp, calls);
      await card.updateComplete;
      await flush();
      await card.updateComplete;
      const anchor = anchorOf(card)!;
      expect(anchor.heatupStart).toBe(T0);
      expect(cooldownPoints(card)[0].t).toBe(T0);
      const fetches = tempStarts(calls).length;

      await reconfigure(card, { cooldown_include_heatup: false });
      await flush();
      await card.updateComplete;
      // The heat-up points no longer belong to the window.
      expect(cooldownPoints(card)[0].t).toBeGreaterThanOrEqual(
        anchor.startedAt,
      );
      expect(tempStarts(calls).length).toBe(fetches + 1);
      expect(tempStarts(calls).at(-1)).toBe(anchor.startedAt);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
  // ---- the cell matrix: start knowledge x include x live/reconstructed ----
  interface Cell {
    start: "known" | "after" | "never";
    include: "on" | "off" | "to-off" | "to-on";
    kind: "live" | "reconstructed";
  }

  async function runCell(
    c: Cell,
  ): Promise<{ first?: number; fetches: number }> {
    vi.useFakeTimers();
    // The reconstructed shutoff lies 40 min back, so its clock is 80 min in.
    vi.setSystemTime(new Date(c.kind === "live" ? T0 : T0 + 80 * MIN));
    try {
      const calls: WsCall[] = [];
      let startReply: ((rows: Record<string, Row[]>) => void) | undefined;
      const ws = (
        entity: string,
        startMs: number,
      ): Promise<Record<string, Row[]>> => {
        if (entity === "binary_sensor.heat") {
          if (c.start === "known") {
            return Promise.resolve({
              "binary_sensor.heat": [
                { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
                { s: "on", lu: Math.round(T0 / 1000) },
              ],
            });
          }
          return new Promise((r) => {
            startReply = r;
          });
        }
        if (entity === "switch.power" && c.kind === "reconstructed") {
          return Promise.resolve({
            "switch.power": [
              { s: "on", lu: Math.round(T0 / 1000) },
              { s: "off", lu: Math.round((T0 + 40 * MIN) / 1000) },
            ],
          });
        }
        return echoTemp(entity, startMs);
      };
      const include = c.include === "on" || c.include === "to-off";
      const card = mountCard({
        ...PASS_CONFIG,
        cooldown_include_heatup: include,
      });
      if (c.kind === "live") {
        card.hass = passHass(40, { power: "off", cur: 25 }, ws, calls);
        await card.updateComplete;
        if (c.start !== "known") {
          (
            card as unknown as { _sessionStart: { reset(): void } }
          )._sessionStart.reset();
        }
        card.hass = passHass(40, { power: "on", cur: 40 }, ws, calls);
        await card.updateComplete;
        vi.advanceTimersByTime(30 * MIN);
        card.hass = passHass(70, { power: "off", cur: 70 }, ws, calls);
        await card.updateComplete;
      } else {
        card.hass = passHass(80, { power: "off", cur: 70 }, ws, calls);
        await card.updateComplete;
      }
      await flush();
      await card.updateComplete;
      if (c.start === "after" && startReply) {
        startReply({
          "binary_sensor.heat": [
            { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
            { s: "on", lu: Math.round(T0 / 1000) },
          ],
        });
        await flush();
        await card.updateComplete;
      }
      if (c.include === "to-off" || c.include === "to-on") {
        await reconfigure(card, {
          cooldown_include_heatup: c.include === "to-on",
        });
        await flush();
        await card.updateComplete;
      }
      const out = {
        first: cooldownPoints(card)[0]?.t,
        fetches: tempStarts(calls).length,
      };
      if (process.env.DBG_CELL)
        console.log(
          "DBGCELL",
          c,
          out,
          anchorOf(card),
          cooldownPoints(card),
          calls.map((x) => [x.entity, x.startMs]),
        );
      document.body.removeChild(card);
      return out;
    } finally {
      vi.useRealTimers();
    }
  }

  const expectedCell = (c: Cell): { first?: number; fetches: number } => {
    const shutoff = c.kind === "live" ? T0 + 30 * MIN : T0 + 40 * MIN;
    // The reconstructed anchor always carries the heat-up start from the
    // recorder, so the start rows collapse there.
    const start = c.kind === "reconstructed" ? "known" : c.start;
    switch (c.include) {
      case "on":
        // A late start refetches with the earlier from.
        return {
          first: start === "never" ? shutoff : T0,
          fetches: start === "after" ? 2 : 1,
        };
      case "off":
        return { first: shutoff, fetches: 1 };
      case "to-off":
        // The start arrives before the switch: it refetches, then the switch
        // to off refetches from the shutoff.
        return { first: shutoff, fetches: start === "after" ? 3 : 2 };
      case "to-on":
        // With the start still unknown the switch refetches from the shutoff.
        return { first: start === "never" ? shutoff : T0, fetches: 2 };
    }
  };

  for (const start of ["known", "after", "never"] as const)
    for (const include of ["on", "off", "to-off", "to-on"] as const)
      for (const kind of ["live", "reconstructed"] as const) {
        const c: Cell = { start, include, kind };
        it(`start ${start} × include ${include} × ${kind}`, async () => {
          expect(await runCell(c)).toEqual(expectedCell(c));
        });
      }
});

describe("the pass owns the heat-up curve through the card", () => {
  interface Row {
    s: string;
    lu: number;
  }
  interface WsCall {
    entity: string;
    startMs: number;
  }

  const startRows = (entity: string): Record<string, Row[]> => ({
    [entity]: [
      { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
      { s: "on", lu: Math.round(T0 / 1000) },
    ],
  });

  /** Hass at `minute` with a recorder that logs every history call. */
  function recHass(
    minute: number,
    calls: WsCall[],
    ws: (entity: string, startMs: number) => Promise<Record<string, Row[]>>,
    opts: Opts = {},
    extra: Record<string, HassEntityState> = {},
  ): Hass {
    const h = hassAt(minute, opts);
    Object.assign(h.states, extra);
    (h as { callWS?: unknown }).callWS = vi.fn(
      (msg: { entity_ids?: string[]; start_time: string }) => {
        const entity = msg.entity_ids?.[0] ?? "";
        const startMs = Date.parse(msg.start_time);
        calls.push({ entity, startMs });
        return ws(entity, startMs);
      },
    );
    return h;
  }

  const tempCalls = (calls: WsCall[]): WsCall[] =>
    calls.filter((c) => c.entity.startsWith("sensor.cur"));
  const startCalls = (
    calls: WsCall[],
    entity = "binary_sensor.heat",
  ): WsCall[] => calls.filter((c) => c.entity === entity);

  /** The recorder echoes one row at the window start, so the first drawn
   * point reveals the window the card asked for. */
  const echo = (
    entity: string,
    startMs: number,
  ): Promise<Record<string, Row[]>> =>
    entity.startsWith("binary_sensor")
      ? Promise.resolve(startRows(entity))
      : Promise.resolve({ [entity]: [{ s: "40", lu: startMs / 1000 }] });

  const settle = async (card: SaunaCard): Promise<void> => {
    await card.updateComplete;
    await flush();
    await card.updateComplete;
  };

  const axisStart = (card: SaunaCard): number | undefined => {
    const first = axisLabels(card)[0];
    return first === undefined ? undefined : T0 + minutesOf(first) * MIN;
  };

  it("detach and back in the same pass starts the curve afresh", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: WsCall[] = [];
      const card = mountCard();
      card.hass = recHass(40, calls, echo, { target: 200 });
      await settle(card);
      expect(startOf(card)).toBe(T0);
      expect(axisStart(card)).toBe(T0);
      expect(tempCalls(calls)).toHaveLength(1);

      document.body.removeChild(card);
      document.body.appendChild(card);
      card.hass = recHass(41, calls, echo, { target: 200 });
      await settle(card);
      // The same pass is looked up again and fetched again from its start.
      expect(startOf(card)).toBe(T0);
      expect(axisStart(card)).toBe(T0);
      expect(tempCalls(calls)).toHaveLength(2);
      expect(tempCalls(calls)[1].startMs).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("detach and back in a later pass drops the old curve", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: WsCall[] = [];
      // The recorder knows the old pass: it ended long before the new one.
      const ws = (
        entity: string,
        startMs: number,
      ): Promise<Record<string, Row[]>> =>
        entity === "binary_sensor.heat"
          ? Promise.resolve({
              [entity]: [
                { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
                { s: "on", lu: Math.round(T0 / 1000) },
                { s: "off", lu: Math.round((T0 + 90 * MIN) / 1000) },
              ],
            })
          : echo(entity, startMs);
      const card = mountCard();
      card.hass = recHass(40, calls, ws, { target: 200 });
      await settle(card);
      expect(axisStart(card)).toBe(T0);

      document.body.removeChild(card);
      vi.advanceTimersByTime(90 * MIN);
      document.body.appendChild(card);
      card.hass = recHass(130, calls, ws, { target: 200, power: "off" });
      await settle(card);
      card.hass = recHass(130, calls, ws, { target: 200 });
      await settle(card);
      // A new pass: the old points are gone and the curve starts at the new
      // session, seen live; the ended old session is not adopted.
      const start = T0 + 130 * MIN;
      expect(axisStart(card)).toBe(start);
      expect(tempCalls(calls).at(-1)?.startMs).toBe(start);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a running-entity change with the same start fetches again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: WsCall[] = [];
      const card = mountCard();
      card.hass = recHass(40, calls, echo, { target: 200 });
      await settle(card);
      expect(tempCalls(calls)).toHaveLength(1);
      expect(startOf(card)).toBe(T0);

      card.setConfig({
        ...CONFIG,
        entity_map: { ...MAP, heating: "binary_sensor.heat2" },
      });
      card.hass = recHass(
        41,
        calls,
        echo,
        { target: 200 },
        {
          "binary_sensor.heat2": {
            entity_id: "binary_sensor.heat2",
            state: "on",
            attributes: {},
          },
        },
      );
      await settle(card);
      // Same start time, other entity: a new window and a new fetch.
      expect(startCalls(calls, "binary_sensor.heat2")).toHaveLength(1);
      expect(tempCalls(calls)).toHaveLength(2);
      expect(tempCalls(calls)[1].startMs).toBe(T0);
      expect(axisStart(card)).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a temperature-sensor change fetches from the new entity", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: WsCall[] = [];
      const card = mountCard();
      card.hass = recHass(40, calls, echo, { target: 200 });
      await settle(card);
      expect(tempCalls(calls)).toHaveLength(1);

      card.setConfig({
        ...CONFIG,
        entity_map: { ...MAP, currentTemperature: "sensor.cur2" },
      });
      card.hass = recHass(
        41,
        calls,
        echo,
        { target: 200 },
        {
          "sensor.cur2": {
            entity_id: "sensor.cur2",
            state: "42",
            attributes: { unit_of_measurement: "°C" },
          },
        },
      );
      await settle(card);
      expect(tempCalls(calls)).toHaveLength(2);
      expect(tempCalls(calls)[1].entity).toBe("sensor.cur2");
      expect(tempCalls(calls)[1].startMs).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a graph hidden during the fetch keeps the reply without refetching", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: WsCall[] = [];
      let reply: (() => void) | undefined;
      const ws = (
        entity: string,
        startMs: number,
      ): Promise<Record<string, Row[]>> => {
        if (entity !== "sensor.cur") return echo(entity, startMs);
        return new Promise((r) => {
          reply = () => r({ "sensor.cur": [{ s: "41", lu: startMs / 1000 }] });
        });
      };
      const card = mountCard();
      card.hass = recHass(40, calls, ws, { target: 200 });
      await settle(card);
      expect(tempCalls(calls)).toHaveLength(1);

      card.setConfig({ ...CONFIG, show_heatup_graph: false });
      await card.updateComplete;
      reply!();
      await flush();
      await card.updateComplete;

      card.setConfig({ ...CONFIG, show_heatup_graph: true });
      await settle(card);
      expect(tempCalls(calls)).toHaveLength(1);
      expect(axisStart(card)).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a graph hidden 40 minutes keeps the whole pass when shown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: WsCall[] = [];
      const card = mountCard({ ...CONFIG, show_heatup_graph: false });
      card.hass = recHass(40, calls, echo, { target: 200 });
      await settle(card);
      expect(tempCalls(calls)).toHaveLength(0);

      vi.advanceTimersByTime(40 * MIN);
      card.setConfig({ ...CONFIG, show_heatup_graph: true });
      card.hass = recHass(80, calls, echo, { target: 200 });
      await settle(card);
      // The fetch covers the pass from its start, not just from now.
      expect(tempCalls(calls)).toHaveLength(1);
      expect(tempCalls(calls)[0].startMs).toBe(T0);
      expect(axisStart(card)).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a short pause keeps the curve and fetches nothing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: WsCall[] = [];
      const card = mountCard({ ...CONFIG, show_cooldown_graph: false });
      card.hass = recHass(40, calls, echo, { target: 200 });
      await settle(card);
      const points = (
        card as unknown as { _heatup: { points: ReadonlyArray<unknown> } }
      )._heatup.points.length;
      expect(tempCalls(calls)).toHaveLength(1);

      card.hass = recHass(40, calls, echo, { target: 200, power: "off" });
      await settle(card);
      vi.advanceTimersByTime(6 * MIN);
      card.hass = recHass(46, calls, echo, { target: 200 });
      await settle(card);
      const after = (
        card as unknown as { _heatup: { points: ReadonlyArray<unknown> } }
      )._heatup.points;
      expect(after.length).toBeGreaterThan(points);
      expect(axisStart(card)).toBe(T0);
      expect(tempCalls(calls)).toHaveLength(1);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed fetch is not retried on every update", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: WsCall[] = [];
      const ws = (
        entity: string,
        startMs: number,
      ): Promise<Record<string, Row[]>> =>
        entity === "sensor.cur"
          ? Promise.reject(new Error("boom"))
          : echo(entity, startMs);
      const card = mountCard();
      card.hass = recHass(40, calls, ws, { target: 200 });
      await settle(card);
      expect(tempCalls(calls)).toHaveLength(1);
      card.hass = recHass(41, calls, ws, { target: 200 });
      await settle(card);
      card.hass = recHass(42, calls, ws, { target: 200 });
      await settle(card);
      expect(tempCalls(calls)).toHaveLength(1);
      // The card's own points still feed the curve.
      expect(axisStart(card)).toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("B matrix through card and badge", () => {
  const NOW = T0 + 120 * MIN;
  type Clock = "future" | "missing" | "passed" | "unreadable";
  const CLOCKS: Clock[] = ["future", "missing", "passed", "unreadable"];
  const clockMs = (c: Clock): number | undefined =>
    c === "future"
      ? NOW + 40 * MIN
      : c === "passed"
        ? NOW - 10 * MIN
        : undefined;
  const clockIso = (c: Clock): string | undefined =>
    c === "missing"
      ? undefined
      : c === "unreadable"
        ? "not-a-date"
        : new Date(clockMs(c)!).toISOString();
  /** The shared rule: minutes first, then a valid future clock. */
  const at = (minutes: number | undefined, c: Clock): number | undefined => {
    const eta = minutes ?? (c === "future" ? 40 : undefined);
    return eta === undefined ? undefined : NOW + eta * MIN;
  };

  for (const minutes of [80, undefined])
    for (const c of CLOCKS)
      for (const start of [NOW - 60 * MIN, undefined])
        for (const el of ["card", "badge"] as const)
          it(`${minutes === undefined ? "minutes missing" : "minutes 80"} × clock ${c} × start ${start === undefined ? "unknown" : "known"} × ${el}`, () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date(NOW));
            try {
              const s = {
                integration: "manual",
                deviceId: "d1",
                serviceDeviceId: "d1",
                available: true,
                status: "heating",
                currentTemp: 40,
                targetTemp: 72,
                heatUpMinutes: 90,
                readyEtaMinutes: minutes,
                readyAtIso: clockIso(c),
                entities: {},
              } as unknown as SaunaState;
              const hass = {
                states: {},
                config: { unit_system: { temperature: "°C" } },
              } as unknown as Hass;
              const widget = el === "card" ? new SaunaCard() : new SaunaBadge();
              const priv = widget as unknown as {
                hass: Hass;
                _sessionStart: { _start?: number };
                _displayState(x: SaunaState): SaunaState;
              };
              priv.hass = hass;
              priv._sessionStart._start = start;
              const ds = priv._displayState(s);
              const expected = at(minutes, c);
              expect(ds.readyAtIso).toBe(
                expected === undefined
                  ? undefined
                  : new Date(expected).toISOString(),
              );
              expect(ds.readyEtaMinutes).toBe(
                expected === undefined
                  ? undefined
                  : Math.max(1, Math.round((expected - NOW) / MIN)),
              );
            } finally {
              vi.useRealTimers();
            }
          });
});

describe("one start lookup per anchor", () => {
  it("ends a finished pass once, not on every update", async () => {
    const fetches: number[] = [];
    const hass = {
      callWS: vi.fn((msg: { start_time: string }) => {
        fetches.push(Date.parse(msg.start_time));
        return Promise.resolve({});
      }),
    } as unknown as Hass;
    let t = T0;
    const tracker = new SessionStartTracker(() => {});
    tracker.track("d1", "switch.power", true, t);
    tracker.track("d1", "switch.power", false, t);
    t += 60 * MIN;
    for (let i = 0; i < 20; i++) {
      tracker.track("d1", "switch.power", false, t);
      tracker.maybeFetch(hass, t);
    }
    // One ended pass, one lookup, still on the full 24 h lookback.
    expect(fetches).toHaveLength(1);
    expect(fetches[0]).toBe(t - 24 * 3600_000);
  });

  interface Row {
    s: string;
    lu: number;
  }
  interface WsCall {
    entity: string;
    startMs: number;
  }

  function passHass(
    minute: number,
    power: "on" | "off",
    cur: number,
    calls: WsCall[],
    ws: (entity: string, startMs: number) => Promise<Record<string, Row[]>>,
  ): Hass {
    const h = hassAt(minute, { power });
    delete h.states["sensor.tgt"];
    h.states["sensor.cur"] = {
      entity_id: "sensor.cur",
      state: String(cur),
      attributes: { unit_of_measurement: "°C" },
    };
    (h as { callWS?: unknown }).callWS = vi.fn(
      (msg: { entity_ids?: string[]; start_time: string }) => {
        const entity = msg.entity_ids?.[0] ?? "";
        const startMs = Date.parse(msg.start_time);
        calls.push({ entity, startMs });
        return ws(entity, startMs);
      },
    );
    return h;
  }

  const CONFIG = {
    type: "custom:sauna-card",
    integration: "manual",
    entity_map: {
      power: "switch.power",
      heating: "binary_sensor.heat",
      currentTemperature: "sensor.cur",
    },
  };

  for (const later of [10, 120])
    for (const answer of ["reply", "empty", "error"] as const)
      for (const known of [true, false])
        it(`${later} min after the shutoff × ${answer} × start ${known ? "known" : "unknown"} × 200 updates`, async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date(T0));
          try {
            const calls: WsCall[] = [];
            const ws = (
              entity: string,
              startMs: number,
            ): Promise<Record<string, Row[]>> => {
              if (entity === "switch.power") {
                if (answer === "error")
                  return Promise.reject(new Error("boom"));
                if (answer === "empty") return Promise.resolve({});
                return Promise.resolve({
                  "switch.power": [
                    { s: "on", lu: Math.round(T0 / 1000) },
                    { s: "off", lu: Math.round((T0 + 30 * MIN) / 1000) },
                  ],
                });
              }
              return entity.startsWith("binary_sensor")
                ? Promise.resolve({})
                : Promise.resolve({
                    [entity]: [{ s: "40", lu: startMs / 1000 }],
                  });
            };
            const card = mountCard(CONFIG);
            card.hass = passHass(40, "off", 25, calls, ws);
            await card.updateComplete;
            if (!known) {
              (
                card as unknown as { _sessionStart: { reset(): void } }
              )._sessionStart.reset();
            }
            card.hass = passHass(40, "on", 40, calls, ws);
            await card.updateComplete;
            vi.advanceTimersByTime(30 * MIN);
            const before = calls.length;
            card.hass = passHass(70, "off", 70, calls, ws);
            await card.updateComplete;
            await flush();
            await card.updateComplete;

            // 200 updates, all at the same moment.
            vi.setSystemTime(new Date(T0 + (30 + later) * MIN));
            for (let i = 0; i < 200; i++) {
              card.hass = passHass(70, "off", 70, calls, ws);
              await card.updateComplete;
            }
            await flush();
            const during = calls.slice(before);
            // One lookup at the shutoff; a failed one is retried once after
            // the clock jump, never per update.
            expect(
              during.filter((c) => c.entity === "switch.power"),
            ).toHaveLength(known ? 0 : answer === "error" ? 2 : 1);
            expect(
              during.filter((c) => c.entity === "binary_sensor.heat"),
            ).toHaveLength(0);
            const points = (
              card as unknown as {
                _cooldown: { points: ReadonlyArray<{ t: number }> };
              }
            )._cooldown.points;
            expect(points[0].t).toBe(
              known || answer === "reply" ? T0 : T0 + 30 * MIN,
            );
            document.body.removeChild(card);
          } finally {
            vi.useRealTimers();
          }
        });

  it("retries a failed lookup sparsely, not on every update", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const calls: WsCall[] = [];
      const ws = (entity: string): Promise<Record<string, Row[]>> =>
        entity === "switch.power"
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({});
      const card = mountCard(CONFIG);
      card.hass = passHass(40, "off", 25, calls, ws);
      await card.updateComplete;
      (
        card as unknown as { _sessionStart: { reset(): void } }
      )._sessionStart.reset();
      card.hass = passHass(40, "on", 40, calls, ws);
      await card.updateComplete;
      vi.advanceTimersByTime(30 * MIN);
      card.hass = passHass(70, "off", 70, calls, ws);
      await card.updateComplete;
      await flush();
      const count = (): number =>
        calls.filter((c) => c.entity === "switch.power").length;
      expect(count()).toBe(1);
      // Inside the retry gap nothing happens; after it, one more.
      vi.advanceTimersByTime(5 * MIN);
      for (let i = 0; i < 20; i++) {
        card.hass = passHass(70, "off", 70, calls, ws);
        await card.updateComplete;
      }
      await flush();
      expect(count()).toBe(1);
      vi.advanceTimersByTime(10 * MIN);
      card.hass = passHass(70, "off", 70, calls, ws);
      await card.updateComplete;
      await flush();
      expect(count()).toBe(2);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the learned heat-up estimate", () => {
  const NOW = T0 + 120 * MIN;
  type When = "off" | "minute 2" | "minute 40" | "at target";
  type Sensor = "exists" | "missing" | "unavailable" | "0";
  const SENSOR: Record<Sensor, number | undefined> = {
    exists: 25,
    missing: undefined,
    unavailable: undefined,
    "0": 0,
  };

  const stateFor = (when: When, sensor: Sensor): SaunaState =>
    ({
      integration: "manual",
      deviceId: "d1",
      serviceDeviceId: "d1",
      available: true,
      status:
        when === "off" ? "off" : when === "at target" ? "ready" : "heating",
      currentTemp: when === "at target" ? 75 : 40,
      targetTemp: 72,
      heatUpMinutes: 90,
      readyEtaMinutes: 50,
      readyAtIso: new Date(NOW + 50 * MIN).toISOString(),
      estimatedHeatUpMinutes: SENSOR[sensor],
      entities: {},
    }) as unknown as SaunaState;

  const startFor = (when: When): number | undefined =>
    when === "minute 2"
      ? NOW - 2 * MIN
      : when === "minute 40" || when === "at target"
        ? NOW - 40 * MIN
        : undefined;

  /** The shared rule: the learned value wins while heating; otherwise the old
   * rule (quarter horizon, then the ETA); off and ready keep the raw state. */
  const expectedAt = (when: When, sensor: Sensor): number | undefined => {
    if (when === "off" || when === "at target") return undefined;
    const learned = SENSOR[sensor];
    if (learned !== undefined) return NOW + learned * MIN;
    return when === "minute 2" ? NOW - 2 * MIN + 90 * MIN : NOW + 50 * MIN;
  };

  for (const when of ["off", "minute 2", "minute 40", "at target"] as const)
    for (const sensor of ["exists", "missing", "unavailable", "0"] as const)
      for (const el of ["card", "badge"] as const)
        it(`${when} × sensor ${sensor} × ${el}`, () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date(NOW));
          try {
            const widget = el === "card" ? new SaunaCard() : new SaunaBadge();
            const priv = widget as unknown as {
              hass: Hass;
              _sessionStart: { _start?: number };
              _displayState(x: SaunaState): SaunaState;
            };
            priv.hass = {
              states: {},
              config: { unit_system: { temperature: "°C" } },
            } as unknown as Hass;
            priv._sessionStart._start = startFor(when);
            const ds = priv._displayState(stateFor(when, sensor));
            const at = expectedAt(when, sensor);
            if (at === undefined) {
              // Not applied: the raw integration values pass through.
              expect(ds.readyAtIso).toBe(
                new Date(NOW + 50 * MIN).toISOString(),
              );
              expect(ds.readyEtaMinutes).toBe(50);
            } else {
              expect(ds.readyAtIso).toBe(new Date(at).toISOString());
              expect(ds.readyEtaMinutes).toBe(
                Math.max(1, Math.round((at - NOW) / MIN)),
              );
            }
          } finally {
            vi.useRealTimers();
          }
        });

  /** The clock on the card's ready-at line (exact, not the rounded axis). */
  const etaMinutes = (card: SaunaCard): number | undefined => {
    const text = card.shadowRoot?.querySelector(".eta")?.textContent ?? "";
    const m = text.match(/(\d{1,2}:\d{2})/);
    return m ? minutesOf(m[1]) : undefined;
  };

  for (const sensor of ["exists", "missing", "unavailable", "0"] as const)
    it(`reads the mapped sensor: ${sensor}`, async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(T0));
      try {
        const card = mountCard({
          ...CONFIG,
          entity_map: { ...MAP, estimatedHeatUpTime: "sensor.est" },
        });
        card.hass = hassAt(0, { power: "off" });
        await card.updateComplete;
        for (const m of [1, 2]) {
          vi.advanceTimersByTime(MIN);
          const h = hassAt(m);
          h.states["sensor.est"] = {
            entity_id: "sensor.est",
            state: sensor === "exists" ? "25" : sensor === "0" ? "0" : sensor,
            attributes: { unit_of_measurement: "min" },
          };
          card.hass = h;
          await card.updateComplete;
        }
        // The session started at minute 1 (the first on edge), now is minute 2.
        const at = sensor === "exists" ? 2 + 25 : sensor === "0" ? 2 : 1 + 90;
        expect(etaMinutes(card)).toBe(at);
        // The graph uses the same value (its axis is rounded to 5 minutes).
        const axisEnd = minutesOf(axisLabels(card).at(-1)!);
        expect(Math.abs(axisEnd - at)).toBeLessThanOrEqual(5);
        document.body.removeChild(card);
      } finally {
        vi.useRealTimers();
      }
    });
});

describe("device and connection state", () => {
  const settle = async (el: {
    updateComplete: Promise<unknown>;
  }): Promise<void> => {
    await el.updateComplete;
    await flush();
    await el.updateComplete;
  };
  const heatupPoints = (
    card: SaunaCard,
  ): ReadonlyArray<{ t: number; temp: number }> =>
    (
      card as unknown as {
        _heatup: { points: ReadonlyArray<{ t: number; temp: number }> };
      }
    )._heatup.points;
  const anchor = (card: SaunaCard): { startedAt: number } | undefined =>
    (card as unknown as { _cooldownAnchor?: { startedAt: number } })
      ._cooldownAnchor;

  /** Hass at `minute` whose recorder answers with the pass start at T0. */
  function recHass(
    minute: number,
    calls: Array<{ entity: string }>,
    opts: Opts = {},
  ): Hass {
    const h = hassAt(minute, { target: 200, ...opts });
    (h as { callWS?: unknown }).callWS = vi.fn(
      (msg: { entity_ids?: string[] }) => {
        const entity = msg.entity_ids?.[0] ?? "";
        calls.push({ entity });
        if (entity.startsWith("binary_sensor")) {
          return Promise.resolve({
            [entity]: [
              { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
              { s: "on", lu: Math.round(T0 / 1000) },
            ],
          });
        }
        return Promise.resolve({
          [entity]: [{ s: "40", lu: Math.round(T0 / 1000) }],
        });
      },
    );
    return h;
  }

  it("card: a detach and re-attach with the same hass restarts the graph", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: Array<{ entity: string }> = [];
      const card = mountCard();
      card.hass = recHass(40, calls);
      await settle(card);
      expect(startOf(card)).toBe(T0);
      expect(axisLabels(card)[0]).toBe(clock(T0));

      document.body.removeChild(card);
      document.body.appendChild(card);
      // The same hass object: no property change, only the reconnection.
      await settle(card);
      expect(startOf(card)).toBe(T0);
      expect(axisLabels(card)[0]).toBe(clock(T0));
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("badge: a detach and re-attach with the same hass restarts the start lookup", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 40 * MIN));
    try {
      const calls: Array<{ entity: string }> = [];
      const badge = new SaunaBadge();
      badge.setConfig({
        type: "custom:sauna-badge",
        integration: "manual",
        entity_map: MAP,
        content: "single",
        single_item: "eta",
      });
      document.body.appendChild(badge);
      badge.hass = recHass(40, calls);
      await settle(badge);
      const startOfBadge = (): number | undefined =>
        (badge as unknown as { _sessionStart: { start?: number } })
          ._sessionStart.start;
      expect(startOfBadge()).toBe(T0);
      document.body.removeChild(badge);
      document.body.appendChild(badge);
      await settle(badge);
      expect(startOfBadge()).toBe(T0);
      document.body.removeChild(badge);
    } finally {
      vi.useRealTimers();
    }
  });

  it("card: re-pointing drops the old device's cooldown window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const calls: Array<{ entity: string }> = [];
      const card = mountCard({ ...CONFIG, cooldown_target_temp: 25 });
      card.hass = recHass(0, calls, { power: "off" });
      await settle(card);
      card.hass = recHass(0, calls);
      await settle(card);
      vi.advanceTimersByTime(30 * MIN);
      card.hass = recHass(30, calls, { power: "off" });
      await settle(card);
      expect(anchor(card)).toBeDefined();
      // Re-point to another running entity: the old window is not inherited.
      card.setConfig({
        ...CONFIG,
        cooldown_target_temp: 25,
        entity_map: { ...MAP, heating: "binary_sensor.heat2" },
      });
      const h2 = recHass(30, calls, { power: "off" });
      h2.states["binary_sensor.heat2"] = {
        entity_id: "binary_sensor.heat2",
        state: "off",
        attributes: {},
      };
      card.hass = h2;
      await settle(card);
      expect(anchor(card)).toBeUndefined();
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("card: a new config for the same device keeps the curve", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 20 * MIN));
    try {
      const calls: Array<{ entity: string }> = [];
      const card = mountCard();
      card.hass = recHass(20, calls);
      await settle(card);
      const before = heatupPoints(card).length;
      expect(before).toBeGreaterThan(0);
      card.setConfig({ ...CONFIG, dashboard_tiles: ["humidity"] });
      await settle(card);
      expect(heatupPoints(card).length).toBeGreaterThanOrEqual(before);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });

  it("card: a reply from the previous device never lands in the new curve", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0 + 20 * MIN));
    try {
      let oldReply: (() => void) | undefined;
      const ws = (entity: string): Promise<unknown> => {
        if (entity === "sensor.cur") {
          return new Promise((r) => {
            oldReply = () =>
              r({ "sensor.cur": [{ s: "99", lu: Math.round(T0 / 1000) }] });
          });
        }
        if (entity.startsWith("binary_sensor")) {
          return Promise.resolve({
            [entity]: [
              { s: "off", lu: Math.round((T0 - 60 * MIN) / 1000) },
              { s: "on", lu: Math.round(T0 / 1000) },
            ],
          });
        }
        return Promise.resolve({});
      };
      const mk = (): Hass => {
        const h = hassAt(20, { target: 200 });
        (h as { callWS?: unknown }).callWS = vi.fn(
          (msg: { entity_ids?: string[] }) => ws(msg.entity_ids?.[0] ?? ""),
        );
        return h;
      };
      const card = mountCard();
      card.hass = mk();
      await settle(card);
      expect(oldReply).toBeDefined();
      // Re-point to another device before the old reply lands.
      card.setConfig({
        ...CONFIG,
        entity_map: {
          ...MAP,
          currentTemperature: "sensor.cur2",
          heating: "binary_sensor.heat2",
        },
      });
      const h2 = mk();
      h2.states["sensor.cur2"] = h2.states["sensor.cur"];
      h2.states["binary_sensor.heat2"] = h2.states["binary_sensor.heat"];
      card.hass = h2;
      await settle(card);
      oldReply!();
      await settle(card);
      // The old device's 99° never enters the new curve.
      expect(heatupPoints(card).every((p) => p.temp !== 99)).toBe(true);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the learned estimate without a session start", () => {
  const etaOf = (card: SaunaCard): number | undefined => {
    const text = card.shadowRoot?.querySelector(".eta")?.textContent ?? "";
    const m = text.match(/(\d{1,2}:\d{2})/);
    return m ? minutesOf(m[1]) : undefined;
  };

  for (const start of ["known", "unknown"] as const)
    for (const learned of ["present", "missing"] as const)
      it(`start ${start} × learned ${learned}: text, graph and badge agree`, async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(T0));
        try {
          const h = (minute: number): Hass => {
            const base = hassAt(minute, { target: 200 });
            if (learned === "present") {
              base.states["sensor.est"] = {
                entity_id: "sensor.est",
                state: "25",
                attributes: { unit_of_measurement: "min" },
              };
            }
            (base as { callWS?: unknown }).callWS = vi.fn(
              (msg: { entity_ids?: string[] }) =>
                msg.entity_ids?.[0] === "sensor.cur"
                  ? Promise.resolve({})
                  : Promise.resolve({}),
            );
            return base;
          };
          const card = mountCard({
            ...CONFIG,
            entity_map: { ...MAP, estimatedHeatUpTime: "sensor.est" },
          });
          const badge = new SaunaBadge();
          badge.setConfig({
            type: "custom:sauna-badge",
            integration: "manual",
            entity_map: { ...MAP, estimatedHeatUpTime: "sensor.est" },
            content: "single",
            single_item: "eta",
          });
          document.body.appendChild(badge);
          const minutes = start === "known" ? [0, 1, 2] : [2, 3];
          for (const m of minutes) {
            vi.setSystemTime(new Date(T0 + m * MIN));
            const next = h(m);
            if (start === "known" && m === 0) {
              next.states["switch.power"].state = "off";
              next.states["binary_sensor.heat"].state = "off";
            }
            card.hass = next;
            badge.hass = next;
            await card.updateComplete;
            await badge.updateComplete;
            await flush();
            await card.updateComplete;
            await badge.updateComplete;
          }
          const nowMin = minutes.at(-1)!;
          const etaRaw = Number(hassAt(nowMin).states["sensor.eta"].state);
          const eta = Number.isFinite(etaRaw) ? etaRaw : undefined;
          const expected =
            learned === "present"
              ? nowMin + 25
              : start === "known"
                ? 1 + 90
                : eta === undefined
                  ? undefined
                  : nowMin + eta;
          expect(etaOf(card)).toBe(expected);
          // The graph reaches the same time (its axis rounds up to 5 min), or
          // ends at now when there is no forecast.
          const axisEnd = minutesOf(axisLabels(card).at(-1)!);
          if (expected === undefined) {
            expect(axisEnd).toBeGreaterThanOrEqual(nowMin);
            expect(axisEnd).toBeLessThanOrEqual(nowMin + 5);
          } else {
            expect(Math.abs(axisEnd - expected)).toBeLessThanOrEqual(5);
          }
          // The badge's shared calculation says the same.
          const ds = (
            badge as unknown as {
              _displayState(x: SaunaState): SaunaState;
              _state(): SaunaState;
            }
          )._displayState(
            (badge as unknown as { _state(): SaunaState })._state(),
          );
          expect(ds.readyAtIso).toBe(
            expected === undefined
              ? undefined
              : new Date(T0 + expected * MIN).toISOString(),
          );
          document.body.removeChild(card);
          document.body.removeChild(badge);
        } finally {
          vi.useRealTimers();
        }
      });
});

describe("a moment without state is not a new pass", () => {
  const IDS = {
    power: "switch.power",
    heat: "binary_sensor.heat",
    cur: "sensor.cur",
    tgt: "sensor.tgt",
  };
  const ALT = {
    power: "switch.power2",
    heat: "binary_sensor.heat2",
    cur: "sensor.cur2",
    tgt: "sensor.tgt2",
  };
  type Ids = typeof IDS;
  interface Opts {
    power?: "on" | "off";
    cur?: number;
    outage?: "null" | "unavailable";
    ids?: Ids;
  }

  function world(minute: number, opts: Opts = {}): Hass {
    const ids = opts.ids ?? IDS;
    const states: Record<string, HassEntityState> = {};
    if (opts.outage !== "null") {
      const un = opts.outage === "unavailable";
      states[ids.power] = {
        entity_id: ids.power,
        state: un ? "unavailable" : (opts.power ?? "on"),
        attributes: {},
      };
      states[ids.heat] = {
        entity_id: ids.heat,
        state: un ? "unavailable" : opts.power === "off" ? "off" : "on",
        attributes: {},
      };
      states[ids.cur] = {
        entity_id: ids.cur,
        state: un ? "unavailable" : String(opts.cur ?? 40 + minute),
        attributes: { unit_of_measurement: "°C" },
      };
      states[ids.tgt] = {
        entity_id: ids.tgt,
        state: "72",
        attributes: { unit_of_measurement: "°C" },
      };
    }
    return {
      states,
      entities: {},
      devices: { d1: { id: "d1", name: "Bastu" } },
      config: { unit_system: { temperature: "°C" } },
      callWS: vi.fn().mockResolvedValue({}),
    } as unknown as Hass;
  }

  const configFor = (ids: Ids = IDS): Record<string, unknown> => ({
    type: "custom:sauna-card",
    integration: "manual",
    entity_map: {
      power: ids.power,
      heating: ids.heat,
      currentTemperature: ids.cur,
      targetTemperature: ids.tgt,
    },
  });

  interface Snap {
    start?: number;
    points: number;
    anchor?: number;
  }

  async function run(
    el: "card" | "badge",
    kind: "heating" | "ready" | "cooling",
    outage: "null" | "unavailable",
    ret: "same" | "new" | "off",
  ): Promise<{ during: Snap; after: Snap; afterOutage: Snap }> {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const ids = IDS;
      const card = el === "card" ? mountCard(configFor(ids)) : undefined;
      const badge =
        el === "badge"
          ? (() => {
              const b = new SaunaBadge();
              b.setConfig({
                type: "custom:sauna-badge",
                integration: "manual",
                entity_map: configFor(ids).entity_map,
                content: "single",
                single_item: "eta",
              });
              document.body.appendChild(b);
              return b;
            })()
          : undefined;
      const all: Array<SaunaCard | SaunaBadge> = [card ?? badge!];
      const set = async (
        h: Hass,
        cfg?: Record<string, unknown>,
      ): Promise<void> => {
        for (const x of all) {
          if (cfg)
            (x as unknown as { setConfig(c: unknown): void }).setConfig(cfg);
          (x as unknown as { hass: Hass }).hass = h;
          await x.updateComplete;
          await flush();
          await x.updateComplete;
        }
      };
      const snap = (): Snap => {
        const x = all[0] as unknown as {
          _sessionStart: { start?: number };
          _heatup?: { points: ReadonlyArray<unknown> };
          _cooldownAnchor?: { startedAt: number };
        };
        return {
          start: x._sessionStart.start,
          points: x._heatup?.points.length ?? 0,
          anchor: x._cooldownAnchor?.startedAt,
        };
      };

      await set(world(0, { power: "off", cur: 25 }));
      await set(world(0, { power: "on", cur: 40 }));
      if (kind === "heating") {
        vi.advanceTimersByTime(MIN);
        await set(world(1, { cur: 42 }));
        vi.advanceTimersByTime(MIN);
        await set(world(2, { cur: 45 }));
      } else if (kind === "ready") {
        vi.advanceTimersByTime(MIN);
        await set(world(1, { cur: 75 }));
      } else {
        vi.advanceTimersByTime(MIN);
        await set(world(1, { cur: 60 }));
        vi.advanceTimersByTime(MIN);
        await set(world(2, { power: "off", cur: 70 }));
      }
      const during = snap();

      // A while without state: several updates, nothing may change.
      for (let i = 0; i < 5; i++) await set(world(2, { outage }));

      if (ret === "same") {
        await set(
          world(3, {
            power: kind === "cooling" ? "off" : "on",
            cur: kind === "ready" ? 75 : kind === "cooling" ? 50 : 50,
          }),
        );
      } else if (ret === "new") {
        await set(
          world(3, {
            ids: ALT,
            power: kind === "cooling" ? "off" : "on",
            cur: 50,
          }),
          el === "card"
            ? configFor(ALT)
            : {
                type: "custom:sauna-badge",
                integration: "manual",
                entity_map: configFor(ALT).entity_map,
                content: "single",
                single_item: "eta",
              },
        );
      } else {
        await set(world(3, { power: "off", cur: 70 }));
      }
      const afterOutage = snap();
      // One more update so a refetch/reconstruct can settle.
      await set(world(4, { cur: kind === "ready" ? 75 : 52 }));
      const after = snap();
      for (const x of all) (x as HTMLElement).remove();
      return { during, after, afterOutage };
    } finally {
      vi.useRealTimers();
    }
  }

  for (const el of ["card", "badge"] as const)
    for (const kind of ["heating", "ready", "cooling"] as const)
      for (const outage of ["null", "unavailable"] as const)
        for (const ret of ["same", "new", "off"] as const) {
          it(`${el} × ${kind} × ${outage} × ${ret}`, async () => {
            const { during, afterOutage } = await run(el, kind, outage, ret);
            // The outage itself changes nothing, whatever the state was.
            expect(during.start).toBe(T0);
            // After the return:
            if (ret === "same") {
              expect(afterOutage.start).toBe(T0);
              if (el === "card") {
                // Kept, never cleared: a new live sample may only add.
                expect(afterOutage.points).toBeGreaterThanOrEqual(
                  during.points,
                );
                expect(afterOutage.anchor).toBe(during.anchor);
              }
            } else if (ret === "new") {
              expect(afterOutage.start).not.toBe(T0);
              if (el === "card") {
                // Only the new device's own first sample may exist.
                expect(afterOutage.points).toBeLessThanOrEqual(1);
                expect(afterOutage.anchor).toBeUndefined();
              }
            } else {
              // Switched off: the pass is not shown as ongoing.
              expect(afterOutage.start).toBe(T0);
              if (el === "card" && kind !== "cooling") {
                expect(afterOutage.anchor).toBeDefined();
              }
            }
          });
        }
});

describe("a temporarily missing entity is not a new device", () => {
  const IDS = {
    power: "switch.power",
    heat: "binary_sensor.heat",
    climate: "climate.thermostat",
    cur: "sensor.cur",
    tgt: "sensor.tgt",
  };
  type Missing = "heating" | "power" | "climate" | "cur" | "tgt";
  const ID_OF: Record<Missing, string> = {
    heating: IDS.heat,
    power: IDS.power,
    climate: IDS.climate,
    cur: IDS.cur,
    tgt: IDS.tgt,
  };

  function world(w: {
    power: "on" | "off";
    cur: number;
    missing?: Missing;
  }): Hass {
    const states: Record<string, HassEntityState> = {
      [IDS.power]: { entity_id: IDS.power, state: w.power, attributes: {} },
      [IDS.heat]: {
        entity_id: IDS.heat,
        state: w.power === "off" ? "off" : "on",
        attributes: {},
      },
      [IDS.climate]: {
        entity_id: IDS.climate,
        state: w.power === "off" ? "off" : "heat",
        attributes: {},
      },
      [IDS.cur]: {
        entity_id: IDS.cur,
        state: String(w.cur),
        attributes: { unit_of_measurement: "°C" },
      },
      [IDS.tgt]: {
        entity_id: IDS.tgt,
        state: "72",
        attributes: { unit_of_measurement: "°C" },
      },
    };
    if (w.missing) delete states[ID_OF[w.missing]];
    const entities: Record<string, HassRegistryEntry> = {};
    const reg: Array<[string, string]> = [
      [IDS.power, "power"],
      [IDS.heat, "heat_on"],
      [IDS.climate, "thermostat"],
      [IDS.cur, "current_temperature"],
      [IDS.tgt, "target_temperature"],
    ];
    for (const [id, tk] of reg) {
      entities[id] = {
        entity_id: id,
        platform: "harvia_sauna",
        translation_key: tk,
        device_id: "d1",
      };
    }
    return {
      states,
      entities,
      devices: { d1: { id: "d1", name: "Bastu" } },
      config: { unit_system: { temperature: "°C" } },
      callWS: vi.fn().mockResolvedValue({}),
    } as unknown as Hass;
  }

  const cardCfg = (source: "manual" | "harvia"): Record<string, unknown> => ({
    type: "custom:sauna-card",
    cooldown_target_temp: 25,
    ...(source === "manual"
      ? {
          integration: "manual",
          entity_map: {
            power: IDS.power,
            heating: IDS.heat,
            thermostat: IDS.climate,
            currentTemperature: IDS.cur,
            targetTemperature: IDS.tgt,
          },
        }
      : {}),
  });

  interface Snap {
    start?: number;
    points: number;
    anchor?: number;
  }

  async function run(
    source: "manual" | "harvia",
    el: "card" | "badge",
    kind: "heating" | "ready" | "cooling",
    missing: Missing,
    back: "same" | "off",
  ): Promise<{ before: Snap; during: Snap; after: Snap }> {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const cfg = cardCfg(source);
      const card = el === "card" ? mountCard(cfg) : undefined;
      const badge =
        el === "badge"
          ? (() => {
              const b = new SaunaBadge();
              b.setConfig({ type: "custom:sauna-badge", ...cfg } as never);
              document.body.appendChild(b);
              return b;
            })()
          : undefined;
      const all: Array<SaunaCard | SaunaBadge> = [card ?? badge!];
      const set = async (h: Hass): Promise<void> => {
        for (const x of all) {
          (x as unknown as { hass: Hass }).hass = h;
          await x.updateComplete;
          await flush();
          await x.updateComplete;
        }
      };
      const snap = (): Snap => {
        const x = all[0] as unknown as {
          _sessionStart: { start?: number };
          _heatup?: { points: ReadonlyArray<unknown> };
          _cooldownAnchor?: { startedAt: number };
        };
        return {
          start: x._sessionStart.start,
          points: x._heatup?.points.length ?? 0,
          anchor: x._cooldownAnchor?.startedAt,
        };
      };
      await set(world({ power: "off", cur: 25 }));
      await set(world({ power: "on", cur: 40 }));
      vi.advanceTimersByTime(MIN);
      await set(world({ power: "on", cur: kind === "ready" ? 75 : 45 }));
      if (kind === "cooling") {
        vi.advanceTimersByTime(MIN);
        await set(world({ power: "off", cur: 70 }));
      }
      const before = snap();
      // The gap: three updates with one entity gone.
      for (let i = 0; i < 3; i++) {
        await set(
          world({
            power: kind === "cooling" ? "off" : "on",
            cur: kind === "ready" ? 75 : kind === "cooling" ? 68 : 46,
            missing,
          }),
        );
      }
      const during = snap();
      await set(
        back === "same"
          ? world({ power: kind === "cooling" ? "off" : "on", cur: 47 })
          : world({ power: "off", cur: 70 }),
      );
      const after = snap();
      for (const x of all) (x as HTMLElement).remove();
      return { before, during, after };
    } finally {
      vi.useRealTimers();
    }
  }

  for (const source of ["manual", "harvia"] as const)
    for (const el of ["card", "badge"] as const)
      for (const kind of ["heating", "ready", "cooling"] as const)
        for (const missing of [
          "heating",
          "power",
          "climate",
          "cur",
          "tgt",
        ] as const)
          for (const back of ["same", "off"] as const) {
            it(`${source} × ${el} × ${kind} × ${missing} gone × back ${back}`, async () => {
              const { before, during, after } = await run(
                source,
                el,
                kind,
                missing,
                back,
              );
              expect(before.start).toBe(T0);
              // The gap is no information: nothing is dropped or restarted.
              expect(during.start).toBe(before.start);
              expect(during.points).toBeGreaterThanOrEqual(before.points);
              expect(during.anchor).toBe(before.anchor);
              expect(after.start).toBe(before.start);
              expect(after.points).toBeGreaterThanOrEqual(before.points);
              if (back === "same") {
                expect(after.anchor).toBe(before.anchor);
              } else if (kind !== "cooling" && el === "card") {
                // Switched off: the pass is shown as ended, not ongoing.
                expect(after.anchor).toBeDefined();
              }
            });
          }

  it("a real entity_map change during a gap still resets", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      const card = mountCard(cardCfg("manual"));
      await (async () => {
        card.hass = world({ power: "off", cur: 25 });
        await card.updateComplete;
        card.hass = world({ power: "on", cur: 40 });
        await card.updateComplete;
        await flush();
      })();
      const startOf = (): number | undefined =>
        (card as unknown as { _sessionStart: { start?: number } })._sessionStart
          .start;
      expect(startOf()).toBe(T0);
      // The heating entity is gone, and the map really changes.
      card.hass = world({ power: "on", cur: 46, missing: "heating" });
      await card.updateComplete;
      card.setConfig({
        ...cardCfg("manual"),
        entity_map: {
          ...(cardCfg("manual").entity_map as Record<string, string>),
          heating: "binary_sensor.heat2",
        },
      } as never);
      const h = world({ power: "on", cur: 47 });
      h.states["binary_sensor.heat2"] = {
        entity_id: "binary_sensor.heat2",
        state: "on",
        attributes: {},
      };
      card.hass = h;
      await card.updateComplete;
      await flush();
      await card.updateComplete;
      expect(startOf()).not.toBe(T0);
      document.body.removeChild(card);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("cooldown reconstruction retry", () => {
  const settle = async (card: SaunaCard): Promise<void> => {
    await card.updateComplete;
    await flush();
    await card.updateComplete;
  };
  const anchorOf = (card: SaunaCard): unknown =>
    (card as unknown as { _cooldownAnchor?: unknown })._cooldownAnchor;

  async function run(
    answer: (n: number) => Promise<unknown>,
  ): Promise<{ switchCalls: number; anchor: unknown }> {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    try {
      let n = 0;
      const switchCalls: number[] = [];
      const callWS = vi.fn((msg: { entity_ids?: string[] }) => {
        if (msg.entity_ids?.[0] !== "switch.power") return Promise.resolve({});
        switchCalls.push(Date.now());
        n++;
        return answer(n);
      });
      const h = hassAt(80, { power: "off" });
      h.states["sensor.cur"] = {
        entity_id: "sensor.cur",
        state: "70",
        attributes: { unit_of_measurement: "°C" },
      };
      (h as { callWS?: unknown }).callWS = callWS;
      const card = mountCard({ ...CONFIG, cooldown_target_temp: 25 });
      card.hass = h;
      await settle(card);
      // Within the interval nothing is retried.
      card.hass = { ...h };
      await settle(card);
      vi.advanceTimersByTime(5 * MIN);
      card.hass = { ...h };
      await settle(card);
      const out = { switchCalls: switchCalls.length, anchor: anchorOf(card) };
      document.body.removeChild(card);
      return out;
    } finally {
      vi.useRealTimers();
    }
  }

  it("a failed reconstruction is retried after five minutes", async () => {
    const { switchCalls, anchor } = await run((n) =>
      n === 1
        ? Promise.reject(new Error("boom"))
        : Promise.resolve({
            "switch.power": [
              { s: "on", lu: (T0 - 60 * MIN) / 1000 },
              { s: "off", lu: (T0 - 10 * MIN) / 1000 },
            ],
          }),
    );
    expect(switchCalls).toBe(2);
    expect(anchor).toBeDefined();
  });

  it("an empty reconstruction answer is final", async () => {
    const { switchCalls, anchor } = await run(() => Promise.resolve({}));
    expect(switchCalls).toBe(1);
    expect(anchor).toBeUndefined();
  });
});
