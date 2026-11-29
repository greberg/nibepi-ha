// Smoke tests of the card elements with a minimal DOM shim: each card
// renders from a fake hass without throwing, shows its main figures and
// its empty states. Real rendering (ha-card, ha-form, theme) needs a
// Home Assistant frontend.
import test from "node:test";
import assert from "node:assert/strict";

class FakeElement {
  constructor() {
    this.children = [];
    this.events = [];
  }
  attachShadow() {
    this.shadowRoot = { innerHTML: "", addEventListener() {} };
    return this.shadowRoot;
  }
  dispatchEvent(ev) {
    this.events.push(ev);
    return true;
  }
  appendChild(el) {
    this.children.push(el);
  }
  addEventListener() {}
}
const registry = new Map();
globalThis.HTMLElement = FakeElement;
globalThis.customElements = { get: (n) => registry.get(n), define: (n, c) => registry.set(n, c) };
globalThis.window = globalThis;
globalThis.document = {
  createElement(tag) {
    const C = registry.get(tag);
    return C ? new C() : { tag, addEventListener() {} };
  },
};
globalThis.confirm = () => true;
const realInfo = console.info;
console.info = () => {};
await import("../../custom_components/nibepi/frontend/nibepi-cards.js?v=test");
console.info = realInfo;

const H = 3600000;
const now = Date.now();
const iso = (t) => new Date(t).toISOString();

function makeHass() {
  const ids = {
    gateway_online: "binary_sensor.nibe_gateway",
    indoor_s1: "sensor.netatmo",
    outdoor: "sensor.bt1",
    bt7_hw_top: "sensor.bt7",
    bt6_hw_load: "sensor.bt6",
    bus_health: "sensor.bus",
    planned_offset_s1: "sensor.planned_s1",
    pump_offset_s1: "sensor.pump_s1",
    optimiser_plan_s1: "sensor.plan_s1",
    mode_s1: "select.mode_s1",
    strategy_s1: "select.strategy_s1",
    lease_state_s1: "sensor.lease_s1",
    house_model_s1: "sensor.model_s1",
    price_level: "sensor.price_level",
    hw_mode: "select.hw_mode",
    hw_planned_action: "sensor.hw_action",
    hw_draw_profile: "sensor.hw_draw",
    hw_optimiser_plan: "sensor.hw_opt",
    hw_comfort_lease_state: "sensor.hw_comfort_lease",
    heat_pump_cost_today: "sensor.cost",
    optimiser_savings_today: "sensor.savings",
    heat_pump_energy_today: "sensor.energy",
    priority: "sensor.prio",
    heat_pump_power: "sensor.hp_power",
    compressor_frequency: "sensor.freq",
    compressor_power: "sensor.comp_w",
    degree_minutes: "sensor.dm",
    addition_power: "sensor.add_kw",
    addition_steps: "sensor.add_steps",
    compressor_hours: "sensor.comp_h",
    compressor_hours_hw: "sensor.comp_h_hw",
    compressor_starts: "sensor.starts",
    addition_hours: "sensor.add_h",
  };
  const states = {
    "binary_sensor.nibe_gateway": {
      entity_id: "binary_sensor.nibe_gateway",
      state: "on",
      attributes: { entities: ids, systems: ["s1"], version: "1.2", core: "up", raw_set: "none", last_data: now - 4000, last_message_at: iso(now - 2000) },
    },
    "sensor.netatmo": { state: "21.3", attributes: { unit_of_measurement: "°C" } },
    "sensor.bt1": { state: "4.2", attributes: {} },
    "sensor.bt7": { state: "51.0", attributes: {} },
    "sensor.bt6": { state: "47.5", attributes: {} },
    "sensor.bus": { state: "0", attributes: { unit_of_measurement: "errors/min" } },
    "sensor.planned_s1": { state: "2", attributes: { source: "rules", components: { indoor: 1, price: 1, weather: 0 }, reasons: { price: "cheap" }, strategy_reason: "rules selected" } },
    "sensor.pump_s1": { state: "2", attributes: {} },
    "sensor.plan_s1": {
      state: "1",
      attributes: {
        comfort: { target: 21, lower: 20.5, upper: 22 },
        plan_24h: [["", 1, 21.1, iso(now - 60000)], ["", -1, 21.4, iso(now + 5 * H)]],
        summary: "Pre-heats before the expensive evening.",
        savings: 3.21,
        savings_pct: 8.5,
        currency: "SEK",
        explanation: ["line <b>1</b>"],
        planned_at: iso(now - 120000),
        applied: false,
      },
    },
    "select.mode_s1": { entity_id: "select.mode_s1", state: "shadow", attributes: { options: ["off", "shadow", "active"], friendly_name: "Mode S1" } },
    "select.strategy_s1": { entity_id: "select.strategy_s1", state: "optimiser", attributes: { options: ["rules", "optimiser"] } },
    "sensor.lease_s1": { state: "active", attributes: { expires: iso(now + 240000), value: 2 } },
    "sensor.model_s1": { state: "low", attributes: {} },
    "sensor.price_level": { state: "cheap", attributes: { levels: { [iso(now)]: "CHEAP", [iso(now + 3 * H)]: "EXPENSIVE" } } },
    "select.hw_mode": { entity_id: "select.hw_mode", state: "active", attributes: { options: ["off", "shadow", "active"] } },
    "sensor.hw_action": { state: "economy", attributes: { reasons: { vv_control: "no draw expected" }, next_heat_start: iso(now + 2 * H), plan_24h: [{ start: iso(now + 2 * H), end: iso(now + 3 * H), mode: "normal" }] } },
    "sensor.hw_draw": { state: iso(now + 6 * H), attributes: { confidence: 0.8 } },
    "sensor.hw_opt": { state: "unknown", attributes: { enabled: false, blocks: [] } },
    "sensor.hw_comfort_lease": { state: "error", attributes: { error: "refused" } },
    "sensor.cost": { state: "12.34", attributes: { unit_of_measurement: "SEK", predicted_cost: 11.5, cost_vs_predicted_pct: 7.3, plan_applied_share: 0.95, yesterday: { cost: 20.1, kwh: 14.25, cost_vs_predicted_pct: -2, plan_applied_share: 0.4 } } },
    "sensor.energy": { state: "8.37", attributes: { unit_of_measurement: "kWh" } },
    "sensor.prio": { state: "heating", attributes: {} },
    "sensor.hp_power": { state: "1850", attributes: { unit_of_measurement: "W", source: "meter", compressor_w: 400, addition_w: 0 } },
    "sensor.freq": { state: "90", attributes: { unit_of_measurement: "Hz" } },
    "sensor.comp_w": { state: "400", attributes: { unit_of_measurement: "W" } },
    "sensor.dm": { state: "-812", attributes: {} },
    "sensor.add_kw": { state: "3.0", attributes: { unit_of_measurement: "kW" } },
    "sensor.add_steps": { state: "0", attributes: {} },
    "sensor.comp_h": { state: "55458", attributes: { unit_of_measurement: "h" } },
    "sensor.comp_h_hw": { state: "9120", attributes: { unit_of_measurement: "h" } },
    "sensor.starts": { state: "18900", attributes: {} },
    "sensor.add_h": { state: "412.5", attributes: { unit_of_measurement: "h" } },
    "sensor.savings": { state: "3.5", attributes: { unit_of_measurement: "SEK", s1: 3.0, hot_water: 0.5, day: "x", applied: { s1: true, hot_water: false } } },
  };
  const calls = [];
  return {
    calls,
    entities: {
      "binary_sensor.nibe_gateway": { entity_id: "binary_sensor.nibe_gateway", platform: "nibepi", translation_key: "gateway_online", device_id: "d1" },
    },
    devices: { d1: { name: "Nibe F1255", config_entries: ["e1"] } },
    states,
    callService: (...args) => calls.push(args),
    callWS: () => Promise.resolve({
      "sensor.cost": [{ start: now - 3 * 86400000, change: 10 }, { start: now - 2 * 86400000, change: 12 }],
      "sensor.energy": [{ start: now - 3 * 86400000, change: 9.5 }, { start: now - 2 * 86400000, change: 11.25 }],
    }),
  };
}

function render(type, config, hass = makeHass()) {
  const card = document.createElement(type);
  card.setConfig({ type: `custom:${type}`, ...config });
  card.hass = hass;
  return { card, html: card.shadowRoot.innerHTML, hass };
}

test("all cards are registered for the card picker", () => {
  const types = window.customCards.map((c) => c.type);
  for (const t of ["nibepi-climate-card", "nibepi-plan-card", "nibepi-hotwater-card", "nibepi-hotwater-graph-card", "nibepi-gateway-card", "nibepi-savings-card", "nibepi-pump-card", "nibepi-settings-card"]) {
    assert.ok(types.includes(t), t);
    assert.ok(customElements.get(t), t);
    assert.ok(window.customCards.find((c) => c.type === t).preview);
  }
});

test("climate card", () => {
  const { html } = render("nibepi-climate-card", { system: "s1" });
  assert.match(html, /<ha-card>/);
  assert.match(html, /Climate S1/);
  assert.match(html, /21\.3<span class="unit">°C/);
  assert.match(html, /Target<\/span><span class="value ">21\.0 °C/);
  assert.match(html, /4\.2 °C/);
  assert.match(html, /data-select="mode_s1" data-option="active"/);
  assert.match(html, /confidence is low/);
  assert.match(html, /data-more="price_offset_s1"/);
});

test("climate card for a system that is not configured", () => {
  const { html } = render("nibepi-climate-card", { system: "s2" });
  assert.match(html, /S2 is not configured/);
});

test("plan card escapes text and draws the chart", () => {
  const { html } = render("nibepi-plan-card", { system: "s1", hours: 12 });
  assert.match(html, /<svg viewBox="0 0 \d+ \d+"/);
  assert.match(html, /Pre-heats/);
  assert.match(html, /3\.21 SEK/);
  assert.match(html, /line &lt;b&gt;1&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>1<\/b>/);
});

test("plan card marks a plan from the unlearned prior", () => {
  const hass = makeHass();
  const learned = render("nibepi-plan-card", { system: "s1" }, hass).html;
  assert.doesNotMatch(learned, /learned yet/);
  hass.states["sensor.plan_s1"].attributes = { ...hass.states["sensor.plan_s1"].attributes, model_level: "prior" };
  const { html } = render("nibepi-plan-card", { system: "s1" }, hass);
  assert.match(html, /house model isn&#39;t learned yet/);
  assert.match(html, /<svg[^>]*opacity: \.45/);
});

test("plan card empty state", () => {
  const hass = makeHass();
  hass.states["sensor.plan_s1"] = { state: "unknown", attributes: { problem: "no prices" } };
  const { html } = render("nibepi-plan-card", { system: "s1" }, hass);
  assert.match(html, /No optimiser plan for the next 24 h yet: no prices/);
});

test("hot water card", () => {
  const { html } = render("nibepi-hotwater-card", {});
  assert.match(html, /51\.0<span class="unit">°C/);
  assert.match(html, /47\.5 °C/);
  assert.match(html, /80 %/);
  assert.match(html, /VV-AI/);
  assert.match(html, /class="seg vv"/);
  assert.match(html, /no draw expected/);
  assert.match(html, /47041/);
});

test("gateway card with leases and status link", () => {
  const { html } = render("nibepi-gateway-card", { status_url: "http://pi:8080" });
  assert.match(html, /Online/);
  assert.match(html, /href="http:\/\/pi:8080"/);
  assert.match(html, /4 s ago/);
  assert.match(html, /Curve offset S1/);
  assert.match(html, /\d min \d\d s/);
  assert.match(html, /refused/);
  assert.match(html, /errors\/min/);
  const bad = render("nibepi-gateway-card", { status_url: "javascript:alert(1)" }).html;
  assert.doesNotMatch(bad, /javascript:/);
});

test("savings card and its statistics", async () => {
  const { card, hass } = render("nibepi-savings-card", {});
  assert.match(card.shadowRoot.innerHTML, /12\.34<span class="unit">SEK/);
  assert.match(card.shadowRoot.innerHTML, /3\.50<span class="unit">SEK/);
  assert.match(card.shadowRoot.innerHTML, /20\.10 SEK/);
  await new Promise((r) => setTimeout(r, 0));
  assert.match(card.shadowRoot.innerHTML, /Cost per day, 2 days/);
  assert.ok(hass);
});

test("no NibePi entry", () => {
  const hass = { entities: {}, devices: {}, states: {} };
  const { html } = render("nibepi-climate-card", {}, hass);
  assert.match(html, /No NibePi integration found/);
});

test("chips call select.select_option and values open more-info", () => {
  const { card, hass } = render("nibepi-climate-card", { system: "s1" });
  const chip = { dataset: { select: "strategy_s1", option: "rules" } };
  card._onClick({ composedPath: () => [chip] });
  assert.deepEqual(hass.calls[0], ["select", "select_option", { entity_id: "select.strategy_s1", option: "rules" }]);
  card._onClick({ composedPath: () => [{ dataset: { more: "outdoor" } }] });
  const ev = card.events.at(-1);
  assert.equal(ev.type, "hass-more-info");
  assert.equal(ev.detail.entityId, "sensor.bt1");
});

test("invalid system is refused", () => {
  const card = document.createElement("nibepi-climate-card");
  assert.throws(() => card.setConfig({ system: "s3" }), /s1 or s2/);
});

test("editor schema per card", async () => {
  const climate = await customElements.get("nibepi-climate-card").getConfigElement();
  assert.deepEqual(climate.schema.map((s) => s.name), ["system", "entry_id", "title"]);
  const plan = await customElements.get("nibepi-plan-card").getConfigElement();
  assert.deepEqual(plan.schema.map((s) => s.name), ["system", "entry_id", "title", "hours"]);
  const gw = await customElements.get("nibepi-gateway-card").getConfigElement();
  assert.deepEqual(gw.schema.map((s) => s.name), ["entry_id", "title", "status_url"]);
  assert.deepEqual(customElements.get("nibepi-plan-card").getStubConfig(makeHass()), { system: "s1" });
});

test("away chip, lowered target and the shadow-mode alert", () => {
  const hass = makeHass();
  const ids = hass.states["binary_sensor.nibe_gateway"].attributes.entities;
  ids.away = "switch.away";
  ids.away_until = "sensor.away_until";
  hass.states["switch.away"] = {
    entity_id: "switch.away",
    state: "on",
    attributes: { until: iso(now + 30 * H), setback: 3, hot_water: "economy", targets: { s1: 18 } },
  };
  hass.states["sensor.away_until"] = { state: iso(now + 30 * H), attributes: {} };
  hass.states["sensor.plan_s1"].attributes.comfort = { target: 18, lower: 17.6, upper: 22, away: true, normal_target: 21 };
  const { card, html } = render("nibepi-climate-card", { system: "s1" }, hass);
  assert.match(html, /data-toggle="away"/);
  assert.match(html, /Away until/);
  assert.match(html, /18\.0 °C <span class="muted small">away · normal 21\.0/);
  assert.match(html, /Away is on but heating mode S1 is shadow/);
  card._onClick({ composedPath: () => [{ dataset: { toggle: "away" } }] });
  assert.deepEqual(hass.calls.at(-1), ["switch", "turn_off", { entity_id: "switch.away" }]);

  hass.states["select.hw_mode"].state = "shadow";
  const hw = render("nibepi-hotwater-card", {}, hass).html;
  assert.match(hw, /data-toggle="away"/);
  assert.match(hw, /hot water mode is shadow/);

  hass.states["switch.away"] = { entity_id: "switch.away", state: "off", attributes: {} };
  const home = render("nibepi-climate-card", { system: "s1" }, hass);
  assert.match(home.html, />Home<\/button>/);
  assert.doesNotMatch(home.html, /Away is on/);
  home.card._onClick({ composedPath: () => [{ dataset: { toggle: "away" } }] });
  assert.deepEqual(hass.calls.at(-1), ["switch", "turn_on", { entity_id: "switch.away" }]);
});

function swedish(hass = makeHass()) {
  hass.locale = { language: "sv", time_format: "language", number_format: "language" };
  hass.language = "sv";
  return hass;
}

test("every card renders in Swedish and in English", () => {
  for (const type of ["nibepi-climate-card", "nibepi-plan-card", "nibepi-hotwater-card", "nibepi-gateway-card", "nibepi-savings-card", "nibepi-pump-card", "nibepi-settings-card"]) {
    for (const hass of [makeHass(), swedish()]) {
      const { html } = render(type, { system: "s1" }, hass);
      assert.match(html, /<ha-card>/, type);
      assert.doesNotMatch(html, /card error|kortet:|undefined|NaN|\{\w+\}/, type);
    }
  }
});

test("climate card in Swedish", () => {
  const hass = swedish();
  const ids = hass.states["binary_sensor.nibe_gateway"].attributes.entities;
  ids.away = "switch.away";
  hass.states["switch.away"] = { entity_id: "switch.away", state: "on", attributes: { until: iso(now + 30 * H) } };
  const { html } = render("nibepi-climate-card", { system: "s1" }, hass);
  assert.match(html, /Klimat S1/);
  assert.match(html, /Inomhus<\/span><span class="value big">21,3<span class="unit">°C/);
  assert.match(html, /Börvärde/);
  assert.match(html, /Utomhus<\/span><span class="value ">4,2 °C/);
  assert.match(html, /Pumpens kurvjustering/);
  assert.match(html, /Planerad \(regler\)/);
  assert.match(html, /Husmodellens säkerhet är låg/);
  assert.match(html, /Borta är på men läge S1 är Skugga/);
  assert.match(html, /Borta till \S+ \d\d:\d\d</);
  assert.match(html, /<span class="num">\+1,0<\/span>/);
  assert.match(html, /Strategi/);
  const home = swedish();
  assert.match(render("nibepi-climate-card", { system: "s2" }, home).html, /Klimatsystem S2 är inte konfigurerat/);
  assert.match(render("nibepi-climate-card", {}, swedish({ entities: {}, devices: {}, states: {} })).html, /Ingen NibePi-integration hittades/);
});

test("plan, hot water, gateway and savings cards in Swedish", async () => {
  const plan = render("nibepi-plan-card", { system: "s1" }, swedish()).html;
  assert.match(plan, /Optimerarens plan S1/);
  assert.match(plan, />nu</);
  assert.match(plan, /3,21 SEK/);
  assert.match(plan, /för 2 min sedan/);
  assert.match(plan, /Varför \(1\)/);
  assert.match(plan, /Komfortintervall/);
  assert.match(plan, /<text[^>]*>\d\d:\d\d<\/text>/); // 24 h ticks

  const hass = swedish();
  hass.states["sensor.hw_action"].attributes.reasons = { price_comfort: "cheap", autoluxury: "off", vv_control: "no draw expected", new_feature: "x" };
  const hw = render("nibepi-hotwater-card", {}, hass).html;
  assert.match(hw, /Varmvatten/);
  assert.match(hw, /Topp \(BT7\)/);
  assert.match(hw, /51,0<span class="unit">°C/);
  assert.match(hw, /Laddning \(BT6\)/);
  assert.match(hw, /Orsaker \(4\)/);
  assert.match(hw, /Prisstyrd komfort:<\/span> cheap/);
  assert.match(hw, /Automatisk lyx:/);
  assert.match(hw, /VV-styrning:<\/span> no draw expected/);
  assert.match(hw, /new feature:/); // a reason without a label: its key
  assert.match(hw, /Nästa tappning/);
  assert.match(hw, /Nästa laddning/);
  assert.match(hw, /Närmaste 24 h/);
  assert.match(hw, /VV-AI-fönster/);
  assert.match(hw, /Optimerad laddning/);
  assert.match(hw, /title="VV-AI normal \d\d:\d\d–\d\d:\d\d"/);

  const gw = render("nibepi-gateway-card", { status_url: "http://pi:8080" }, swedish()).html;
  assert.match(gw, /NibePi-gateway/);
  assert.match(gw, /Statussida/);
  assert.match(gw, /Ansluten/);
  assert.match(gw, /för 4 s sedan/);
  assert.match(gw, /Kurvjustering S1/);
  assert.match(gw, /\d min \d\d s kvar/);
  const offline = swedish();
  offline.states["binary_sensor.nibe_gateway"].state = "off";
  assert.match(render("nibepi-gateway-card", {}, offline).html, /Frånkopplad/);
  assert.match(render("nibepi-climate-card", { system: "s1" }, offline).html, /Gateway frånkopplad/);

  const { card } = render("nibepi-savings-card", {}, swedish());
  const sav = card.shadowRoot.innerHTML;
  assert.match(sav, /Värmepumpens kostnad/);
  assert.match(sav, /Kostnad idag/);
  assert.match(sav, /12,34<span class="unit">SEK/);
  assert.match(sav, /\+7,3 % mot planen/);
  assert.match(sav, /Kostnad igår/);
  // Yesterday the plan steered only 40 % of the day: no gap, a note instead.
  assert.doesNotMatch(sav, /-2,0 % mot planen/);
  assert.match(sav, /planen styrde inte pumpen/);
  assert.doesNotMatch(sav, /Ingen besparing räknas/);
  assert.match(sav, /Varmvatten 0,50/);
  assert.match(sav, /Energi idag<\/span><span class="value">8,4 kWh/);
  assert.match(sav, /Energi igår<\/span><span class="value">14,3 kWh/);
  await new Promise((r) => setTimeout(r, 0));
  assert.match(card.shadowRoot.innerHTML, /Kostnad per dag, 2 dagar/);
  assert.match(card.shadowRoot.innerHTML, /Energi per dag, 2 dagar/);
  assert.match(card.shadowRoot.innerHTML, /totalt 20,8 kWh/);
});

test("the integration's texts follow the viewer's language", () => {
  // An English server: the attributes are English, i18n has the codes.
  const hass = swedish();
  const plan = hass.states["sensor.plan_s1"].attributes;
  plan.summary = "Planned 1.0 kWh";
  plan.explanation = ["06:00-08:00 offset -2: normal operation, indoor 20.9 °C at 08:00", "a text from a newer version"];
  plan.i18n = {
    summary: { c: "explain.summary", p: { kwh: 1, cost: 2, unit: "SEK", base: 0, base_kwh: 1.5, base_cost: 3, savings: 1, t_min: 20.5, t_max: 21.5, changes: 2 } },
    explanation: [{ c: "explain.line", p: { span: "06:00-08:00", offset: -2, why: { c: "explain.neutral" }, t_end: 20.9, at: "08:00" } }, { c: "explain.from_the_future" }],
  };
  let html = render("nibepi-plan-card", { system: "s1" }, hass).html;
  assert.match(html, /Planerat 1,0 kWh för 2,00 SEK/);
  assert.match(html, /<li>06:00-08:00 kurvjustering −2: normal drift, inomhus 20,9 °C kl\. 08:00<\/li>/);
  assert.match(html, /<li>a text from a newer version<\/li>/);

  hass.states["sensor.plan_s1"] = {
    state: "unknown",
    attributes: { problem: "no plan (indoor temperature missing)", i18n: { problem: { c: "opt.no_plan_why", p: { why: { c: "opt.no_indoor" } } } } },
  };
  html = render("nibepi-plan-card", { system: "s1" }, hass).html;
  assert.match(html, /Ingen plan från optimeraren för de närmaste 24 h än: ingen plan \(inomhustemperatur saknas\)\./);
  const en = makeHass();
  en.states["sensor.plan_s1"] = hass.states["sensor.plan_s1"];
  assert.match(render("nibepi-plan-card", { system: "s1" }, en).html, /24 h yet: no plan \(indoor temperature missing\)\./);

  const sv = swedish();
  sv.states["sensor.planned_s1"].attributes.i18n = { strategy_reason: { c: "strategy.rules" } };
  assert.match(render("nibepi-climate-card", { system: "s1" }, sv).html, /<div class="reason">Regler<\/div>/);
  sv.states["sensor.hw_action"].attributes.reasons = { away: "away: economy", vv_control: "no draw expected" };
  sv.states["sensor.hw_action"].attributes.i18n = { reasons: { away: { c: "hw.away_economy" }, vv_control: { c: "vv.no_window" } } };
  const hw = render("nibepi-hotwater-card", {}, sv).html;
  assert.match(hw, /<div class="reason">Borta: ekonomi<\/div>/);
  assert.match(hw, /VV-styrning:<\/span> Inget värmefönster planerat/);
  const gw = swedish();
  Object.assign(gw.states["binary_sensor.nibe_gateway"].attributes, {
    hint: "No message on nibe/status: is the NibePi gateway running?",
    i18n: { hint: { c: "gateway.no_status", p: { topic: "nibe/status" } } },
  });
  assert.match(render("nibepi-gateway-card", {}, gw).html, /Ingen data på nibe\/status: körs NibePi-gatewayen/);
});

test("a language change re-renders the card", () => {
  const hass = makeHass();
  const { card } = render("nibepi-hotwater-card", {}, hass);
  assert.match(card.shadowRoot.innerHTML, /Next charge/);
  card.hass = swedish({ ...hass });
  assert.match(card.shadowRoot.innerHTML, /Nästa laddning/);
});

test("editor labels and helpers follow the language", async () => {
  const editor = await customElements.get("nibepi-gateway-card").getConfigElement();
  editor.setConfig({});
  editor.hass = { locale: { language: "sv" } };
  const form = editor._form;
  assert.equal(form.computeLabel({ name: "status_url" }), "Adress till gatewayns statussida");
  assert.equal(form.computeHelper({ name: "status_url" }), "t.ex. http://nibepi.local:8080");
  assert.equal(form.computeLabel({ name: "system" }), "Klimatsystem");
  assert.equal(form.computeHelper({ name: "title" }), "Ersätter kortets standardrubrik");
  assert.equal(form.computeHelper({ name: "system" }), undefined);
  assert.equal(form.computeLabel({ name: "other" }), "other");
  editor.hass = { locale: { language: "en" } };
  assert.equal(form.computeLabel({ name: "hours" }), "Hours ahead");
});

test("savings card when no plan steers the pump", () => {
  const hass = swedish();
  hass.states["sensor.savings"].attributes.applied = { s1: false, hot_water: false };
  delete hass.states["sensor.cost"].attributes.plan_applied_share;
  const sav = render("nibepi-savings-card", {}, hass).card.shadowRoot.innerHTML;
  assert.match(sav, /Ingen besparing räknas medan optimeraren inte styr pumpen/);
  hass.states["sensor.savings"].attributes.if_applied = 0.42;
  const would = render("nibepi-savings-card", {}, hass).card.shadowRoot.innerHTML;
  assert.match(would, /Om planerna hade tillämpats: 0,42 SEK idag/);
  assert.doesNotMatch(would, /IF_APPLIED/);
  // An unknown share (older integration): neither the gap nor the note.
  assert.doesNotMatch(sav, /mot planen/);
});

test("hot water graph card", async () => {
  const hass = swedish();
  const sec = (t) => t / 1000;
  hass.states["sensor.hw_action"].attributes.inputs = { stop_temperatures: { economy: 44, normal: 47, luxury: 50 } };
  hass.states["sensor.hw_action"].attributes.floor = { enabled: true, temperature: 44 };
  let asked = null;
  hass.callWS = (msg) => {
    asked = msg;
    return Promise.resolve({
      "sensor.bt7": [{ s: "50", lu: sec(now - 20 * H) }, { s: "36.3", lu: sec(now - 3 * H) }, { s: "48", lu: sec(now - H) }],
      "sensor.bt6": [{ s: "47", lu: sec(now - 20 * H) }, { s: "29.9", lu: sec(now - 3 * H) }],
      "sensor.prio": [{ s: "heating", lu: sec(now - 5 * H) }, { s: "hot_water", lu: sec(now - 2 * H) }, { s: "heating", lu: sec(now - H) }],
    });
  };
  const { card } = render("nibepi-hotwater-graph-card", { history_hours: 24 }, hass);
  assert.match(card.shadowRoot.innerHTML, /Hämtar historik/);
  assert.equal(asked.type, "history/history_during_period");
  assert.deepEqual(asked.entity_ids, ["sensor.bt7", "sensor.bt6", "sensor.prio"]);
  await new Promise((r) => setTimeout(r, 0));
  const html = card.shadowRoot.innerHTML;
  assert.match(html, /Varmvatten, historik/);
  assert.match(html, /<svg viewBox/);
  assert.match(html, /Lägsta 44 °C/);
  assert.match(html, /Stopp normal 47 °C/);
  assert.match(html, /Stopp lyx 50 °C/);
  assert.match(html, /Pumpen gör varmvatten/);
  assert.match(html, /Lägsta BT7, 24 h<\/span><span class="value ">36,3 °C/);
  assert.match(html, /Varmvattenproduktion, 24 h<\/span><span class="value ">1,0 h/);
  assert.doesNotMatch(html, /NaN|undefined|\{\w+\}/);
});


function settingsHass() {
  const hass = makeHass();
  const map = hass.states["binary_sensor.nibe_gateway"].attributes.entities;
  const add = (key, id, state, attributes = {}) => {
    map[key] = id;
    hass.states[id] = { entity_id: id, state, attributes };
  };
  add("indoor_enabled_s1", "switch.indoor_s1", "on");
  add("price_enabled_s1", "switch.price_s1", "off");
  add("weather_enabled_s1", "switch.weather_s1", "on");
  add("rmu_feed_s1", "switch.rmu_s1", "off");
  add("hw_learning", "switch.hw_learning", "on");
  add("hw_optimiser", "switch.hw_optimiser", "off");
  const num = { min: 35, max: 65, step: 0.5, unit_of_measurement: "°C" };
  add("hw_stop_economy", "number.hw_stop_economy", "44.0", num);
  add("hw_stop_normal", "number.hw_stop_normal", "47.0", num);
  add("hw_stop_luxury", "number.hw_stop_luxury", "55.0", { ...num, leased: true, pump_value: 65 });
  return hass;
}

test("settings card shows modes, switches and stop temperatures", () => {
  const { html } = render("nibepi-settings-card", {}, settingsHass());
  assert.match(html, /Settings/);
  assert.match(html, /Heating S1/);
  assert.match(html, /data-select="mode_s1" data-option="active"/);
  assert.match(html, /data-select="hw_mode"/);
  assert.match(html, /chip toggle on" +data-toggle="indoor_enabled_s1"/);
  assert.match(html, /chip toggle " +data-toggle="price_enabled_s1"/);
  assert.match(html, /data-toggle="hw_optimiser"/);
  assert.match(html, /47\.0 °C/);
  assert.match(html, /pump now 65\.0 °C \(lease\)/);
  assert.doesNotMatch(html, /undefined|NaN/);
});

test("settings card keeps the stop temperatures in order and debounces writes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hass = settingsHass();
  hass.states["number.hw_stop_normal"].state = "55.0";
  const { card } = render("nibepi-settings-card", {}, hass);
  const step = (key, dir) => card._onClick({ composedPath: () => [{ dataset: { step: key, dir: String(dir) } }] });
  // Normal is at luxury: raising is refused, the button is disabled.
  assert.match(card.shadowRoot.innerHTML, /data-step="hw_stop_normal" data-dir="1" disabled/);
  step("hw_stop_normal", 1);
  step("hw_stop_normal", -1);
  step("hw_stop_normal", -1);
  assert.match(card.shadowRoot.innerHTML, /54\.0 °C/);
  assert.match(card.shadowRoot.innerHTML, /sending…/);
  assert.equal(hass.calls.length, 0);
  t.mock.timers.tick(1600);
  assert.deepEqual(hass.calls, [["number", "set_value", { entity_id: "number.hw_stop_normal", value: 54 }]]);
});

test("settings card toggles a switch and shows a refused write", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hass = settingsHass();
  const { card } = render("nibepi-settings-card", {}, hass);
  card._onClick({ composedPath: () => [{ dataset: { toggle: "price_enabled_s1" } }] });
  assert.deepEqual(hass.calls[0], ["switch", "turn_on", { entity_id: "switch.price_s1" }]);
  hass.callService = () => Promise.reject(new Error("must be at most 47"));
  card._onClick({ composedPath: () => [{ dataset: { step: "hw_stop_economy", dir: "1" } }] });
  t.mock.timers.tick(1600);
  await new Promise((r) => setImmediate(r));
  assert.match(card.shadowRoot.innerHTML, /note err">Economy: must be at most 47/);
});

test("settings card in Swedish and without settings", () => {
  const hass = settingsHass();
  hass.language = "sv";
  hass.locale = { language: "sv" };
  const { html } = render("nibepi-settings-card", {}, hass);
  assert.match(html, /Inställningar/);
  assert.match(html, /Värme S1/);
  assert.match(html, /47,0 °C/);
  const empty = makeHass();
  for (const k of ["mode_s1", "strategy_s1", "hw_mode"]) delete empty.states["binary_sensor.nibe_gateway"].attributes.entities[k];
  assert.match(render("nibepi-settings-card", {}, empty).html, /No NibePi settings found/);
});

test("fireplace chip on the climate and settings cards", () => {
  const hass = settingsHass();
  const map = hass.states["binary_sensor.nibe_gateway"].attributes.entities;
  map.fireplace = "switch.fireplace";
  hass.states["switch.fireplace"] = { entity_id: "switch.fireplace", state: "on", attributes: { phase: "burning", source: "detected", baseline: { s1: 20.9 } } };
  for (const type of ["nibepi-climate-card", "nibepi-settings-card"]) {
    const { html } = render(type, { system: "s1" }, hass);
    assert.match(html, /chip toggle on" +data-toggle="fireplace"/, type);
    assert.match(html, /Fire burning \(detected\)/, type);
    assert.match(html, /control uses 20\.9 °C, from before the fire/, type);
  }
  hass.states["switch.fireplace"] = { entity_id: "switch.fireplace", state: "off", attributes: { phase: "afterglow", baseline: { s1: 20.9 } } };
  const { card, html } = render("nibepi-climate-card", { system: "s1" }, hass);
  assert.match(html, /Fire: afterglow/);
  card._onClick({ composedPath: () => [{ dataset: { toggle: "fireplace" } }] });
  assert.deepEqual(hass.calls.at(-1), ["switch", "turn_on", { entity_id: "switch.fireplace" }]);
  hass.states["switch.fireplace"] = { entity_id: "switch.fireplace", state: "off", attributes: { phase: "off" } };
  const off = render("nibepi-climate-card", { system: "s1" }, hass).html;
  assert.match(off, />Fireplace<\/button>/);
  assert.doesNotMatch(off, /from before the fire/);
});

test("pump card: power, compressor, a blocked addition and the counters", () => {
  const { html } = render("nibepi-pump-card", {});
  assert.match(html, /Heat pump/);
  assert.match(html, /1\.85<span class="unit">kW/);
  assert.match(html, /meter/);
  assert.match(html, /90<span class="unit">Hz/);
  assert.match(html, /-812|−812/);
  assert.match(html, /3\.0<span class="unit">kW<\/span> <span class="muted small">asked for, blocked/);
  assert.match(html, /55,458|55 458|55458/);
  assert.match(html, /176 min per start/);
  const hass = makeHass();
  hass.states["sensor.add_steps"] = { state: "6", attributes: {} };
  assert.match(render("nibepi-pump-card", {}, hass).html, /6 steps on/);
  const empty = makeHass();
  empty.states["binary_sensor.nibe_gateway"].attributes.entities = { gateway_online: "binary_sensor.nibe_gateway" };
  assert.match(render("nibepi-pump-card", {}, empty).html, /No NibePi pump sensors found/);
});

test("savings card shows the power now", () => {
  assert.match(render("nibepi-savings-card", {}).html, /Power now/);
});

test("fire chip: an afterglow can be ended", () => {
  const hass = makeHass();
  hass.states["switch.fire"] = { entity_id: "switch.fire", state: "off", attributes: { phase: "afterglow", baseline: { s1: 20.6 } } };
  hass.states["binary_sensor.nibe_gateway"].attributes.entities.fireplace = "switch.fire";
  const { html } = render("nibepi-climate-card", { system: "s1" }, hass);
  assert.match(html, /data-fireend="fireplace"/);
  assert.match(html, /End afterglow/);
});
