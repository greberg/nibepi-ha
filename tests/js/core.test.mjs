import test from "node:test";
import assert from "node:assert/strict";

import {
  awayAlert,
  awayModel,
  climateAlerts,
  contributions,
  countdown,
  dailyValues,
  formatAge,
  formatDuration,
  formatSigned,
  historyPoints,
  historyRows,
  hotwaterAlerts,
  hotwaterChart,
  hotwaterWindows,
  stateSpans,
  leaseRows,
  legionellaModel,
  versionLine,
  nibepiEntries,
  planChart,
  planPoints,
  priceSlots,
  registryIds,
  resolveEntities,
  savingsModel,
  sparkline,
} from "../../custom_components/nibepi/frontend/nibepi-core.js";

const H = 3600000;
const NOW = Date.parse("2026-10-12T10:05:00Z");
const iso = (t) => new Date(t).toISOString();

function reg(entity_id, translation_key, device_id = "dev1", platform = "nibepi") {
  return { entity_id, translation_key, device_id, platform };
}

function hassWith({ entities = [], states = {}, devices } = {}) {
  return {
    entities: Object.fromEntries(entities.map((e) => [e.entity_id, e])),
    devices: devices || { dev1: { name: "Nibe F1255", config_entries: ["entry1"] } },
    states,
  };
}

test("resolveEntities reads the Gateway entity's map", () => {
  const hass = hassWith({
    entities: [reg("binary_sensor.nibe_gateway", "gateway_online"), reg("sensor.other", "x", "devX", "mqtt")],
    states: {
      "binary_sensor.nibe_gateway": {
        state: "on",
        attributes: { systems: ["s1"], entities: { planned_offset_s1: "sensor.renamed", outdoor: "sensor.bt1" } },
      },
    },
  });
  const r = resolveEntities(hass, {});
  assert.equal(r.problem, null);
  assert.equal(r.gateway, "binary_sensor.nibe_gateway");
  assert.deepEqual(r.systems, ["s1"]);
  assert.equal(r.ids.planned_offset_s1, "sensor.renamed");
  assert.equal(r.ids.outdoor, "sensor.bt1");
  assert.equal(r.ids.gateway_online, "binary_sensor.nibe_gateway");
});

test("resolveEntities falls back to the registry without the map", () => {
  const hass = hassWith({
    entities: [
      reg("binary_sensor.nibe_gateway", "gateway_online"),
      reg("select.nibe_mode_s1", "mode"),
      reg("select.nibe_mode_s2", "mode"),
      reg("sensor.nibe_price_level", "price_level"),
      reg("sensor.foreign_mode_s1", "mode", "dev2"),
    ],
    states: { "binary_sensor.nibe_gateway": { state: "on", attributes: {} } },
  });
  const r = resolveEntities(hass, {});
  assert.equal(r.ids.mode_s1, "select.nibe_mode_s1");
  assert.equal(r.ids.mode_s2, "select.nibe_mode_s2");
  assert.equal(r.ids.price_level, "sensor.nibe_price_level");
  assert.deepEqual(r.systems, ["s1", "s2"]);
});

test("the registry fallback finds the own pump sensors", () => {
  const hass = hassWith({
    entities: [
      reg("binary_sensor.nibe_gateway", "gateway_online"),
      reg("sensor.nibe_outdoor_temperature_bt1", "outdoor"),
      reg("sensor.nibe_hot_water_top_bt7", "bt7_hw_top"),
      reg("sensor.nibe_hot_water_charging_bt6", "bt6_hw_load"),
      reg("sensor.nibe_supply_temperature_bt2_s1", "supply"),
      reg("sensor.nibe_room_temperature_bt50_s1", "bt50"),
      reg("sensor.nibe_bus_errors", "bus_health"),
    ],
    states: { "binary_sensor.nibe_gateway": { state: "on", attributes: {} } },
  });
  const r = resolveEntities(hass, {});
  assert.equal(r.ids.outdoor, "sensor.nibe_outdoor_temperature_bt1");
  assert.equal(r.ids.bt7_hw_top, "sensor.nibe_hot_water_top_bt7");
  assert.equal(r.ids.bt6_hw_load, "sensor.nibe_hot_water_charging_bt6");
  assert.equal(r.ids.bus_health, "sensor.nibe_bus_errors");
  assert.equal(r.ids.supply_s1, "sensor.nibe_supply_temperature_bt2_s1");
  assert.equal(r.ids.bt50_s1, "sensor.nibe_room_temperature_bt50_s1");
  assert.equal(r.ids.indoor_s1, "sensor.nibe_room_temperature_bt50_s1");
});

test("registryIds: per-system pump sensors and BT50 as indoor", () => {
  const hass = hassWith({
    entities: [reg("sensor.nibe_supply_s1", "supply"), reg("sensor.nibe_bt50_s2", "bt50")],
  });
  const ids = registryIds(hass);
  assert.equal(ids.supply_s1, "sensor.nibe_supply_s1");
  assert.equal(ids.bt50_s2, "sensor.nibe_bt50_s2");
  assert.equal(ids.indoor_s2, "sensor.nibe_bt50_s2");
  assert.equal(ids.indoor_s1, undefined);
});

test("resolveEntities chooses the entry and reports ambiguity", () => {
  const hass = hassWith({
    entities: [reg("binary_sensor.a_gateway", "gateway_online", "dev1"), reg("binary_sensor.b_gateway", "gateway_online", "dev2")],
    devices: { dev1: { name: "A", config_entries: ["e1"] }, dev2: { name: "B", name_by_user: "Barn", config_entries: ["e2"] } },
    states: {},
  });
  assert.equal(resolveEntities(hass, {}).problem, "several_entries");
  assert.equal(resolveEntities(hass, {}).gateway, "binary_sensor.a_gateway");
  const r = resolveEntities(hass, { entry_id: "e2" });
  assert.equal(r.problem, null);
  assert.equal(r.gateway, "binary_sensor.b_gateway");
  assert.equal(resolveEntities(hass, { entry_id: "nope" }).problem, "unknown_entry");
  assert.deepEqual(nibepiEntries(hass), [
    { entry_id: "e1", name: "A" },
    { entry_id: "e2", name: "Barn" },
  ]);
});

test("resolveEntities without any NibePi entity", () => {
  const r = resolveEntities(hassWith(), {});
  assert.equal(r.problem, "no_entry");
  assert.deepEqual(r.systems, []);
  assert.deepEqual(registryIds({}), {});
});

test("durations, countdowns and signs", () => {
  assert.equal(formatDuration(45000), "45 s");
  assert.equal(formatDuration(245000), "4 min 05 s");
  assert.equal(formatDuration(3720000), "1 h 02 min");
  assert.equal(formatDuration(2 * 86400000 + 3 * H), "2 d 3 h");
  assert.equal(formatDuration(null), "");
  assert.equal(formatDuration(245000, true), "4 min");
  assert.equal(formatDuration(45000, true), "45 s");
  assert.deepEqual(countdown(iso(NOW + 90000), NOW), { ms: 90000, expired: false, text: "1 min 30 s" });
  assert.equal(countdown(iso(NOW - 1000), NOW).text, "expired");
  assert.equal(countdown(null, NOW), null);
  assert.equal(countdown((NOW + 5000) / 1000, NOW).text, "5 s"); // epoch seconds
  assert.equal(formatAge(NOW - 12000, NOW), "12 s ago"); // epoch ms
  assert.equal(formatSigned(2), "+2");
  assert.equal(formatSigned(-1.5, 1), "−1.5");
  assert.equal(formatSigned(-0.01, 1), "0.0");
  assert.equal(formatSigned(null), "–");
});

test("plan points use the ISO start, else HH:MM after the first row", () => {
  const rows = [
    ["12:00", 1, 21.0, iso(NOW - 5 * 60000)],
    ["13:00", -2, 21.2, iso(NOW + 55 * 60000)],
  ];
  const pts = planPoints(rows, NOW);
  assert.equal(pts.length, 2);
  assert.equal(pts[1].t - pts[0].t, H);
  assert.equal(pts[1].offset, -2);

  // Without ISO: the first row is the running step, the rest follow it,
  // across midnight.
  const hm = (date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const first = new Date(NOW - 5 * 60000);
  const legacy = planPoints([[hm(first), 0, 20], [hm(new Date(first.getTime() + 15 * H)), 1, 20]], NOW);
  assert.ok(legacy[0].t <= NOW + 60000 && NOW - legacy[0].t < 86400000);
  assert.equal(legacy[1].t - legacy[0].t, 15 * H);
  assert.equal(planPoints(null, NOW).length, 0);
});

test("price slots merge and clip", () => {
  const levels = {
    [iso(NOW - H)]: "CHEAP",
    [iso(NOW + H)]: "CHEAP",
    [iso(NOW + 2 * H)]: "EXPENSIVE",
  };
  const slots = priceSlots(levels, NOW, NOW + 24 * H);
  assert.deepEqual(slots, [
    { start: NOW, end: NOW + 2 * H, level: "cheap" },
    { start: NOW + 2 * H, end: NOW + 3 * H, level: "expensive" },
  ]);
  assert.deepEqual(priceSlots(undefined, 0, 1), []);
});

test("plan chart geometry", () => {
  const rows = [
    ["", 0, 20.5, iso(NOW - 5 * 60000)],
    ["", 2, 20.8, iso(NOW + 6 * H)],
    ["", -1, 21.4, iso(NOW + 12 * H)],
  ];
  const chart = planChart({ rows, levels: { [iso(NOW)]: "VERY_CHEAP" }, comfort: { lower: 20, upper: 21.5 }, now: NOW, hours: 24, width: 600, height: 220 });
  assert.equal(chart.empty, false);
  assert.equal(chart.nowX, chart.plot.x0);
  assert.equal(chart.segments.length, 3);
  // Steps tile the plot from now to the horizon.
  assert.equal(chart.segments[0].x, chart.plot.x0);
  const last = chart.segments[2];
  assert.equal(Math.round((last.x + last.w) * 10) / 10, chart.plot.x1);
  assert.equal(Math.round(chart.segments[1].x), Math.round(chart.plot.x0 + (chart.plot.x1 - chart.plot.x0) / 4));
  assert.match(chart.offsetPath, /^M34 [\d.]+ H/);
  assert.match(chart.indoorPath, /^M34 /);
  assert.ok(chart.band && chart.band.h > 0);
  assert.equal(chart.priceBands.length, 1);
  assert.equal(chart.priceBands[0].level, "very_cheap");
  assert.ok(chart.timeTicks.length >= 7);
  assert.ok(chart.offsetTicks.some((t) => t.label === "+2"));
  // Higher offsets are drawn higher up.
  const ys = chart.offsetPath.match(/V([\d.]+)/g).map((v) => Number(v.slice(1)));
  assert.ok(ys[0] < ys[1]);
});

test("plan chart empty states", () => {
  assert.equal(planChart({ rows: [], now: NOW }).empty, true);
  assert.equal(planChart({ rows: undefined, now: NOW }).empty, true);
  // A plan that ended before now.
  assert.equal(planChart({ rows: [["", 1, 20, iso(NOW + 30 * H)]], now: NOW, hours: 24 }).empty, true);
  // The line stops where the plan does (no prices for tomorrow yet).
  const short = planChart({ rows: [["", 1, 21, iso(NOW)]], planEnd: iso(NOW + 12 * H), now: NOW, hours: 24 });
  const seg = short.segments[0];
  assert.ok(Math.abs(seg.x + seg.w - (short.plot.x0 + short.plot.x1) / 2) < 0.2);
  // Without a comfort band or indoor predictions the chart still draws.
  const chart = planChart({ rows: [["", 1, null, iso(NOW)]], now: NOW });
  assert.equal(chart.empty, false);
  assert.equal(chart.band, null);
  assert.equal(chart.indoorPath, "");
});

test("hot water windows", () => {
  const out = hotwaterWindows({
    vvPlan: [{ start: iso(NOW + 2 * H), end: iso(NOW + 3 * H), mode: "normal" }],
    blocks: [
      { action: "charge", start: "11:00", end: "12:00", start_at: iso(NOW - H), end_at: iso(NOW + H), target: 50 },
      { action: "hold", start_at: iso(NOW), end_at: iso(NOW + H) },
      { action: "charge", start_at: iso(NOW + 30 * H), end_at: iso(NOW + 31 * H) },
    ],
    now: NOW,
    hours: 24,
  });
  assert.equal(out.length, 2);
  assert.equal(out[0].kind, "charge");
  assert.equal(out[0].from, 0);
  assert.equal(out[0].to, 1 / 24);
  assert.equal(out[1].kind, "vv");
  assert.deepEqual(hotwaterWindows({ now: NOW }), []);
});

test("contributions: rules components or the optimiser", () => {
  const rules = contributions({ attributes: { source: "rules", components: { indoor: 1.5, price: -3, weather: 0 }, reasons: { price: "expensive" } } });
  assert.deepEqual(rules.map((c) => c.key), ["indoor", "price", "weather"]);
  assert.equal(rules[1].frac, -1);
  assert.equal(rules[1].reason, "expensive");
  const opt = contributions({ attributes: { source: "optimiser", rules_total: 1, strategy_reason: "plan" } }, -2);
  assert.equal(opt[0].key, "optimiser");
  assert.equal(opt[0].value, -2);
  assert.equal(opt[1].value, 1);
  assert.equal(contributions(undefined).length, 3);
});

test("contributions: the learning step shows as its own bar", () => {
  const items = contributions({ attributes: { source: "rules", components: { indoor: 0, price: 0, weather: -1, learn: 2 } } }, null, "sv");
  assert.deepEqual(items.map((c) => c.key), ["indoor", "price", "weather", "learn"]);
  assert.equal(items[3].label, "Inlärning");
  assert.equal(items[3].value, 2);
});

test("climate alerts", () => {
  const ids = {
    gateway_online: "g",
    lease_state_s1: "l",
    strategy_s1: "st",
    house_model_s1: "hm",
    rmu_feed_s1: "rf",
    rmu_lease_state_s1: "rl",
  };
  const hass = {
    states: {
      g: { state: "off" },
      l: { state: "error", attributes: { error: "write refused" } },
      st: { state: "optimiser" },
      hm: { state: "low" },
      rf: { state: "on" },
      rl: { state: "inactive" },
    },
  };
  const alerts = climateAlerts(hass, ids, "s1");
  assert.deepEqual(alerts.map((a) => a.level), ["error", "error", "warning", "warning"]);
  assert.match(alerts[1].text, /write refused/);
  hass.states = { g: { state: "on" }, l: { state: "active" }, st: { state: "rules" }, hm: { state: "low" }, rf: { state: "off" } };
  assert.deepEqual(climateAlerts(hass, ids, "s1"), []);
});

test("climate alerts: pump alarm and not heating", () => {
  const ids = { pump_alarm: "pa", not_heating: "nh" };
  const hass = {
    states: {
      pa: { state: "on", attributes: { code: 51, text: "Low pressure alarm", i18n: { text: { c: "alarm.low_pressure" } } } },
      nh: { state: "on", attributes: { reason: "x", i18n: { reason: { c: "heating.no_heat", p: { gap: 6.2 } } } } },
    },
  };
  assert.deepEqual(climateAlerts(hass, ids, "s1", "en").map((a) => [a.level, a.key, a.text]), [
    ["error", "pump_alarm", "Pump alarm 51: low pressure alarm"],
    ["error", "not_heating", "The pump is not heating the house: no heat is made and the supply is 6.2 K below its target"],
  ]);
  assert.match(climateAlerts(hass, ids, "s1", "sv")[1].text, /^Pumpen värmer inte huset: ingen värme görs .* 6,2 K/);
  hass.states = { mo: { state: "on", attributes: { value: 3, instead_of: -2, until: iso(NOW + 3600000) } } };
  const [held] = climateAlerts(hass, { manual_offset_s1: "mo" }, "s1", "en");
  assert.deepEqual([held.level, held.key], ["warning", "manual_offset_s1"]);
  assert.match(held.text, /changed on the pump from .2 to \+3; kept until \d/);
  // A passing alarm has a code but is not on.
  hass.states = { pa: { state: "off", attributes: { code: 163 } }, nh: { state: "unknown" } };
  assert.deepEqual(climateAlerts(hass, ids, "s1", "en"), []);
});

test("lease rows with countdowns", () => {
  const hass = {
    states: {
      a: { state: "active", attributes: { expires: iso(NOW + 300000), value: 2 } },
      b: { state: "error", attributes: { error: "boom", expires: iso(NOW + 300000) } },
    },
  };
  const rows = leaseRows(hass, { lease_state_s1: "a", hw_comfort_lease_state: "b" }, NOW);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].countdown.text, "5 min 00 s");
  assert.equal(rows[0].value, 2);
  assert.equal(rows[1].countdown, null);
  assert.equal(rows[1].error, "boom");
});

test("savings model, daily values and sparkline", () => {
  const model = savingsModel(
    { state: "12.5", attributes: { unit_of_measurement: "SEK", predicted_cost: 11, cost_vs_predicted_pct: 13.6, yesterday: { cost: 20, predicted_cost: 19, cost_vs_predicted_pct: 5.3, day: "2026-10-11" } } },
    { state: "3.2", attributes: { s1: 2.7, hot_water: 0.5, day: "2026-10-12", unit_of_measurement: "SEK", state_class: "total" } },
  );
  assert.equal(model.costToday, 12.5);
  assert.equal(model.savingsToday, 3.2);
  assert.equal(model.currency, "SEK");
  assert.equal(model.yesterday.cost, 20);
  assert.deepEqual(model.savingsParts.map((p) => p.label), ["S1", "Hot water"]);
  const empty = savingsModel(undefined, { state: "unknown", attributes: {} });
  assert.equal(empty.costToday, null);
  assert.equal(empty.savingsToday, null);
  assert.equal(empty.yesterday, null);

  const values = dailyValues({ "sensor.s": [{ start: NOW, change: 1 }, { start: NOW - 86400000, change: 2 }, { start: NOW, change: null }] }, "sensor.s");
  assert.deepEqual(values.map((v) => v.value), [2, 1]);
  assert.deepEqual(dailyValues({}, "sensor.s"), []);
  assert.equal(sparkline([1]), "");
  assert.match(sparkline([1, 3, 2], 100, 20), /^M0 [\d.]+ L50 2 L100 [\d.]+$/);
});

test("plan points and chart carry a band per row (Away's return)", () => {
  const rows = [
    ["", -3, 18.0, iso(NOW - 5 * 60000), 17.6, 22.0],
    ["", 3, 19.5, iso(NOW + 6 * H), 17.6, 22.0],
    ["", 0, 20.8, iso(NOW + 12 * H), 20.6, 22.0],
  ];
  const pts = planPoints(rows, NOW);
  assert.deepEqual([pts[0].lower, pts[2].lower], [17.6, 20.6]);
  const chart = planChart({ rows, comfort: { lower: 17.6, upper: 22 }, now: NOW, hours: 24, width: 600, height: 220 });
  assert.equal(chart.bands.length, 2);
  assert.equal(chart.bands[0].x, chart.plot.x0);
  assert.equal(Math.round(chart.bands[1].x), Math.round(chart.plot.x0 + (chart.plot.x1 - chart.plot.x0) / 2));
  // The normal band sits higher: a smaller height from the same upper edge.
  assert.ok(chart.bands[1].h < chart.bands[0].h);
  assert.equal(chart.band, chart.bands[0]);
  // Old rows without a band use the comfort attribute throughout.
  const old = planChart({ rows: rows.map((r) => r.slice(0, 4)), comfort: { lower: 20, upper: 21.5 }, now: NOW });
  assert.equal(old.bands.length, 1);
  assert.equal(old.bands[0].lower, 20);
});

test("contributions show the away component when present", () => {
  const items = contributions({ attributes: { source: "rules", components: { indoor: 0, price: 0, weather: 0, away: -3 }, reasons: { away: "away: fixed" } } });
  assert.deepEqual(items.map((c) => c.key), ["indoor", "price", "weather", "away"]);
  assert.equal(items[3].label, "Away");
  assert.equal(items[3].value, -3);
});

test("away model and alerts", () => {
  const ids = { away: "switch.away", away_until: "sensor.away_until", mode_s1: "select.mode_s1", hw_mode: "select.hw_mode", gateway_online: "g" };
  const hass = {
    states: {
      g: { state: "on" },
      "switch.away": { entity_id: "switch.away", state: "on", attributes: { until: iso(NOW + 26 * H), setback: 3, hot_water: "economy", targets: { s1: 17 } } },
      "sensor.away_until": { state: iso(NOW + 26 * H) },
      "select.mode_s1": { state: "shadow" },
      "select.hw_mode": { state: "active" },
    },
  };
  const model = awayModel(hass, ids, NOW);
  assert.equal(model.on, true);
  assert.equal(model.until, NOW + 26 * H);
  assert.equal(model.countdown.text, "1 d 2 h");
  assert.equal(model.targets.s1, 17);
  assert.equal(model.entity, "switch.away");
  const alerts = climateAlerts(hass, ids, "s1");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /Away is on but heating mode S1 is shadow: nothing is written/);
  assert.equal(alerts[0].key, "mode_s1");
  assert.deepEqual(hotwaterAlerts(hass, ids), []); // hot water is active
  hass.states["select.hw_mode"].state = "shadow";
  assert.match(hotwaterAlerts(hass, ids)[0].text, /hot water mode is shadow/);
  hass.states["switch.away"].attributes.hot_water = "normal";
  assert.deepEqual(hotwaterAlerts(hass, ids), []); // away leaves hot water alone
  hass.states["select.mode_s1"].state = "active";
  assert.deepEqual(climateAlerts(hass, ids, "s1"), []);
  hass.states["select.mode_s1"].state = "shadow";
  hass.states["switch.away"].state = "off";
  assert.equal(awayAlert(hass, ids, "mode_s1", "x"), null);
  assert.equal(awayModel(hass, ids, NOW).until, null);
  assert.equal(awayModel({ states: {} }, {}, NOW), null);
});

test("hotwaterWindows marks a legionella window", () => {
  const out = hotwaterWindows({ legionella: { start: NOW + 2 * H, end: NOW + 4 * H, temperature: 60 }, now: NOW, hours: 24 });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "legionella");
  assert.equal(out[0].from, 2 / 24);
  assert.match(out[0].label, /^Legionella .* to 60\.0 °C$/);
  assert.deepEqual(hotwaterWindows({ legionella: null, now: NOW }), []);
});

test("legionellaModel reads the two sensors", () => {
  assert.equal(legionellaModel(undefined, undefined), null);
  const next = {
    state: iso(NOW + 30 * H),
    attributes: {
      state: "planned", temperature: 60, temperature_source: "pump", interval_days: 14, pump_periodic: true,
      planned_start: iso(NOW + 2 * H), planned_end: iso(NOW + 4 * H), reason: "due",
    },
  };
  const last = { state: iso(NOW - 100 * H), attributes: { by: "pump" } };
  const m = legionellaModel(next, last);
  assert.equal(m.state, "planned");
  assert.equal(m.running, false);
  assert.equal(m.lastDone, NOW - 100 * H);
  assert.equal(m.lastBy, "pump");
  assert.equal(m.due, NOW + 30 * H);
  assert.deepEqual(m.window, { start: NOW + 2 * H, end: NOW + 4 * H, temperature: 60 });
  assert.equal(m.pumpPeriodic, true);
  const idle = legionellaModel({ state: "unknown", attributes: { state: "idle", planned_start: null } }, { state: "unknown" });
  assert.equal(idle.window, null);
  assert.equal(idle.due, null);
  assert.equal(idle.lastDone, null);
  assert.equal(legionellaModel({ state: iso(NOW), attributes: { state: "running", planned_start: iso(NOW - H), planned_end: iso(NOW + H) } }).running, true);
  // last_result is the localised text; the card keys on its code.
  const aborted = { state: iso(NOW), attributes: { state: "aborted", last_result: "Avbruten: tidsgräns", last_result_code: "aborted: timeout" } };
  assert.equal(legionellaModel(aborted).lastResult, "aborted: timeout");
  assert.equal(legionellaModel({ state: iso(NOW), attributes: { state: "aborted", last_result: "done" } }).lastResult, "done");
});

test("versionLine shows the gateway and integration versions", () => {
  const v = { state: "2.0.0", attributes: { build: "20261017-87eb233", integration_version: "0.6.0" } };
  assert.equal(versionLine(v, null), "Gateway v2.0.0 (build 20261017-87eb233) · Integration v0.6.0");
  assert.equal(versionLine({ state: "unknown", attributes: { integration_version: "0.6.0" } }, { attributes: { version: "1.9.0" } }), "Gateway v1.9.0 · Integration v0.6.0");
  assert.equal(versionLine(undefined, undefined), "");
});

test("legionellaModel gives the guard's reason in the viewer's language", () => {
  const nextDue = {
    state: iso(NOW),
    attributes: { state: "due", reason: "due: would run now (hot water mode shadow)", i18n: { reason: { c: "leg.would_run", p: { mode: { c: "mode.shadow" } } } } },
  };
  assert.equal(legionellaModel(nextDue, null, "sv").reason, "Dags: skulle köra nu (varmvattenläge skugga)");
  assert.equal(legionellaModel(nextDue, null).reason, "due: would run now (hot water mode shadow)");
  assert.equal(legionellaModel({ state: iso(NOW), attributes: {} }, null, "sv").reason, null);
});

test("hot water history: rows, points carried to the edge, spans", () => {
  const H = 3600000;
  const now = Date.UTC(2026, 10, 1, 12);
  const sec = (t) => t / 1000;
  const rows = historyRows([
    { s: "50.5", lu: sec(now - 30 * H) },
    { s: "unavailable", lu: sec(now - 20 * H) },
    { s: "45", lu: sec(now - 10 * H) },
    { s: "38.5", lu: sec(now - 2 * H) },
  ]);
  assert.equal(rows.length, 4);
  const pts = historyPoints(rows, now - 24 * H, now);
  // The value before the window starts the line at its edge; non-numbers are skipped.
  assert.deepEqual(pts.map((p) => p.v), [50.5, 45, 38.5]);
  assert.equal(pts[0].t, now - 24 * H);
  const prio = historyRows([
    { s: "heating", lu: sec(now - 5 * H) },
    { s: "hot_water", lu: sec(now - 4 * H) },
    { s: "heating", lu: sec(now - 3 * H) },
    { s: "hot_water", lu: sec(now - 0.5 * H) },
  ]);
  const spans = stateSpans(prio, now - 24 * H, now, "hot_water");
  assert.deepEqual(spans, [{ start: now - 4 * H, end: now - 3 * H }, { start: now - 0.5 * H, end: now }]);
});

test("hot water chart geometry", () => {
  const H = 3600000;
  const now = Date.UTC(2026, 10, 1, 12);
  const chart = hotwaterChart({
    bt7: [{ t: now - 20 * H, v: 50 }, { t: now - 3 * H, v: 36.3 }, { t: now - H, v: 48 }],
    bt6: [{ t: now - 20 * H, v: 47 }, { t: now - 3 * H, v: 29.9 }],
    producing: [{ start: now - 2 * H, end: now - H }],
    windows: [{ kind: "charge", start: now + H, end: now + 2 * H, label: "x" }],
    refs: [{ key: "floor", value: 44, label: "Min" }, { key: "legionella", value: null, label: "-" }],
    now,
    hours: 24,
    ahead: 6,
    width: 600,
    height: 230,
    loc: { lang: "en" },
  });
  assert.equal(chart.empty, false);
  assert.equal(chart.refs.length, 1, "a reference without a value is left out");
  assert.equal(chart.lowest.v, 36.3);
  assert.equal(chart.producedHours, 1);
  assert.equal(chart.windows.length, 1);
  assert.ok(chart.nowX > chart.plot.x0 && chart.nowX < chart.plot.x1);
  // BT6's last value is held to now.
  assert.match(chart.bt6.path, new RegExp(`L${chart.nowX} `));
  assert.ok(chart.temps.every((t) => !t.label.includes("NaN")));
  assert.equal(hotwaterChart({ now, loc: { lang: "en" } }).empty, true);
});


test("historyPoints skips the pump's no-value", async () => {
  const { historyPoints: hp, PLAUSIBLE_WATER: range } = await import("../../custom_components/nibepi/frontend/nibepi-core.js");
  const rows = [{ t: 1000, state: "48.2" }, { t: 2000, state: "-3276.8" }, { t: 3000, state: "47.9" }];
  assert.deepEqual(hp(rows, 0, 5000, range).map((p) => p.v), [48.2, 47.9]);
  assert.equal(hp(rows, 0, 5000).length, 3);
});
