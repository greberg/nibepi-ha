// NibePi Lovelace cards: climate, plan, hot water, gateway, savings and settings.
//
// Served by the integration (frontend_cards.py) and loaded on every
// dashboard; plain custom elements, no build step and no external imports.
// Entity resolution and data shaping are in nibepi-core.js (unit tested),
// texts and locale formatting in nibepi-i18n.js; both are imported with
// this module's own ?v= query so all update together. The cards follow
// the viewer's profile language (Swedish or English) and number/time
// format, the integration's own texts too (rendered from the entities'
// i18n attribute; the plain attributes are in the server's language).

const moduleUrl = (name) => new URL(`./${name}${new URL(import.meta.url).search}`, import.meta.url).href;
const core = await import(moduleUrl("nibepi-core.js"));
const { hasKey, langOf, localeOf, registrationLang, t: translate, weekdayText, dateText } = await import(moduleUrl("nibepi-i18n.js"));
const {
  HW_LEASES,
  LEASES,
  PRICE_COLORS,
  attrText,
  awayModel,
  climateAlerts,
  contributions,
  countdown,
  dailyValues,
  formatAge,
  formatClock,
  formatNumber,
  formatSigned,
  historyPoints,
  PLAUSIBLE_WATER,
  historyRows,
  hotwaterAlerts,
  hotwaterChart,
  hotwaterWindows,
  isMissing,
  leaseColor,
  leaseLabel,
  legionellaModel,
  leaseRows,
  num,
  parseTime,
  planChart,
  resolveEntities,
  savingsModel,
  sparkline,
  stateOf,
  stateSpans,
  sysKey,
  versionLine,
  toNumber,
} = core;

const VERSION = new URL(import.meta.url).searchParams.get("v") || "dev";
const DOCS = "https://github.com/greberg/nibepi-ha#cards";

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const SYSTEM_LABEL = (system) => String(system || "").toUpperCase();

// Problems from resolveEntities() shown instead of the card.
const PROBLEMS = new Set(["no_entry", "unknown_entry"]);
// Share of the day the plans must have steered the pump for the cost
// card to compare measured with predicted (as MIN_APPLIED_SHARE in optcost.py).
const APPLIED_SHARE_MIN = 0.9;

const STYLES = `
  :host { display: block; }
  ha-card { height: 100%; overflow: hidden; }
  .header { display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 12px 16px 0; }
  .title { font-size: 16px; font-weight: 500; color: var(--primary-text-color);
    display: flex; align-items: center; gap: 8px; min-width: 0; }
  .title ha-icon { color: var(--state-icon-color); --mdc-icon-size: 20px; }
  .sub { color: var(--secondary-text-color); font-size: 12px; }
  .content { padding: 8px 16px 16px; display: flex; flex-direction: column; gap: 12px; }
  .row { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: baseline; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; }
  .stat { display: flex; flex-direction: column; min-width: 0; }
  .label { color: var(--secondary-text-color); font-size: 12px; line-height: 16px; }
  .value { font-size: 16px; color: var(--primary-text-color); overflow-wrap: anywhere; }
  .big { font-size: 34px; line-height: 40px; font-weight: 400; white-space: nowrap; }
  .unit { font-size: 0.5em; color: var(--secondary-text-color); margin-left: 2px; }
  .muted { color: var(--secondary-text-color); }
  .small { font-size: 12px; }
  button.link { all: unset; cursor: pointer; display: inline-flex; flex-direction: column;
    min-width: 0; border-radius: 6px; }
  button.link:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
  button.link:hover .value { text-decoration: underline dotted; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .chips .label { margin-right: 2px; }
  .chip { font: inherit; font-size: 13px; line-height: 18px; padding: 4px 10px; border-radius: 16px;
    border: 1px solid var(--divider-color); background: transparent; color: var(--primary-text-color);
    cursor: pointer; }
  .chip:hover { border-color: var(--primary-color); }
  .chip.on { background: var(--primary-color); border-color: var(--primary-color);
    color: var(--text-primary-color, #fff); cursor: default; }
  .chip:disabled { opacity: 0.5; cursor: default; }
  .chip.toggle.on { cursor: pointer; }
  .chip ha-icon { --mdc-icon-size: 16px; vertical-align: -3px; margin-right: 4px; }
  .alerts { display: flex; flex-direction: column; gap: 6px; }
  .alert { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border-radius: 8px;
    font-size: 13px; cursor: pointer; color: var(--primary-text-color); }
  .alert ha-icon { --mdc-icon-size: 18px; flex: none; }
  .alert.error { background: color-mix(in srgb, var(--error-color, #db4437) 14%, transparent); }
  .alert.error ha-icon { color: var(--error-color, #db4437); }
  .alert.warning { background: color-mix(in srgb, var(--warning-color, #ffa600) 16%, transparent); }
  .alert.warning ha-icon { color: var(--warning-color, #ffa600); }
  .bars { display: flex; flex-direction: column; gap: 4px; }
  .bar { display: grid; grid-template-columns: 96px 1fr 44px; gap: 8px; align-items: center;
    font-size: 12px; color: var(--secondary-text-color); cursor: pointer; }
  .track { position: relative; height: 8px; border-radius: 4px; background: var(--divider-color); }
  .track .mid { position: absolute; left: 50%; top: -2px; bottom: -2px; width: 1px;
    background: var(--secondary-text-color); opacity: 0.5; }
  .fill { position: absolute; top: 0; bottom: 0; border-radius: 4px; }
  .fill.pos { background: var(--warning-color, #ffa600); }
  .fill.neg { background: var(--info-color, var(--primary-color)); }
  .num { text-align: right; color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
  .reason { color: var(--secondary-text-color); font-size: 12px; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; flex: none; }
  .leases { display: flex; flex-direction: column; gap: 4px; }
  .lease { display: grid; grid-template-columns: 10px 1fr auto; gap: 8px; align-items: center;
    font-size: 13px; cursor: pointer; }
  .lease .meta { color: var(--secondary-text-color); font-size: 12px; text-align: right;
    font-variant-numeric: tabular-nums; }
  .lease .err { grid-column: 2 / 4; color: var(--error-color); font-size: 12px; }
  .dots { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--secondary-text-color); }
  .dots span { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
  .strip { position: relative; height: 18px; border-radius: 4px; background: var(--divider-color);
    overflow: hidden; }
  .strip .seg { position: absolute; top: 0; bottom: 0; }
  .strip .seg.vv { background: var(--info-color, var(--primary-color)); opacity: 0.55; }
  .strip .seg.charge { background: var(--warning-color, #ffa600); }
  .strip .seg.legionella { background: var(--error-color, #db4437); }
  .ticks { position: relative; height: 14px; font-size: 10px; color: var(--secondary-text-color); }
  .ticks span { position: absolute; transform: translateX(-50%); }
  ul { margin: 0; padding-left: 18px; font-size: 13px; color: var(--primary-text-color); }
  li { margin: 2px 0; }
  details summary { cursor: pointer; font-size: 13px; color: var(--secondary-text-color); }
  .empty { color: var(--secondary-text-color); font-size: 14px; padding: 8px 0; }
  .legend { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 11px; color: var(--secondary-text-color); }
  .legend i { display: inline-block; width: 12px; height: 3px; margin-right: 4px; vertical-align: middle; }
  svg { display: block; width: 100%; height: auto; overflow: visible; }
  svg text { font-size: 10px; fill: var(--secondary-text-color); font-family: inherit; }
  a { color: var(--primary-color); }
  .divider { height: 1px; background: var(--divider-color); }
  .section { display: flex; flex-direction: column; gap: 8px; }
  .section-title { font-size: 14px; font-weight: 500; color: var(--primary-text-color); }
  .steppers { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; }
  .stepper { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .stepper .ctl { display: flex; align-items: center; gap: 4px; }
  .stepper .ctl .value { flex: 1; text-align: center; font-variant-numeric: tabular-nums; cursor: pointer; }
  .step { font: inherit; width: 32px; height: 32px; border-radius: 50%; flex: none; padding: 0;
    border: 1px solid var(--divider-color); background: transparent; color: var(--primary-text-color);
    cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
  .step:hover { border-color: var(--primary-color); }
  .step:disabled { opacity: 0.4; cursor: default; border-color: var(--divider-color); }
  .step ha-icon { --mdc-icon-size: 18px; }
  .stepper .pending { opacity: 0.6; }
  .stepper .note { font-size: 11px; color: var(--secondary-text-color); text-align: center; }
  .stepper .note.err { color: var(--error-color, #db4437); }
`;

// --------------------------------------------------------------------------
// Base card
// --------------------------------------------------------------------------

class NibePiCard extends HTMLElement {
  static cardType = "";
  static defaultIcon = "mdi:heat-pump";
  // ms between re-renders for clocks and countdowns (0: only on changes)
  tickMs = 0;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._seen = new Map();
    this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    this.shadowRoot.addEventListener("keydown", (ev) => {
      if ((ev.key === "Enter" || ev.key === " ") && ev.target?.dataset?.more && ev.target.tagName !== "BUTTON") {
        ev.preventDefault();
        this._onClick(ev);
      }
    });
  }

  static getConfigElement() {
    return createEditor(this);
  }

  static getStubConfig(hass) {
    const found = hass ? resolveEntities(hass, {}) : null;
    return { system: found?.systems?.[0] || "s1" };
  }

  // Extra ha-form schema items for this card.
  static extraSchema() {
    return [];
  }

  static perSystem = true;

  setConfig(config) {
    if (!config || typeof config !== "object") throw new Error("Invalid configuration");
    if (config.system !== undefined && !["s1", "s2"].includes(config.system)) {
      throw new Error("system must be s1 or s2");
    }
    this._config = { ...config };
    this._seen.clear();
    this._render();
  }

  get system() {
    return this._config?.system || "s1";
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first || hass.entities !== this._entitiesRef || hass.locale !== this._localeRef || hass.language !== this._languageRef || this._changed()) {
      this._entitiesRef = hass.entities;
      this._localeRef = hass.locale;
      this._languageRef = hass.language;
      this._render();
    }
  }

  get hass() {
    return this._hass;
  }

  connectedCallback() {
    if (this.tickMs && !this._timer) this._timer = setInterval(() => this._render(), this.tickMs);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    this._timer = undefined;
  }

  getCardSize() {
    return 4;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  // The entity ids whose state changes re-render the card.
  watched() {
    return Object.values(this._ids || {});
  }

  _changed() {
    let changed = false;
    for (const id of this.watched()) {
      const s = this._hass.states[id];
      if (this._seen.get(id) !== s) {
        this._seen.set(id, s);
        changed = true;
      }
    }
    return changed;
  }

  st(key) {
    return stateOf(this._hass, this._ids, key);
  }

  sk(key) {
    return sysKey(key, this.system);
  }

  // Texts and numbers in the viewer's language and formats.
  t(key, vars) {
    return translate(this.lang, key, vars);
  }

  // The integration's text at ``path`` in an entity's attributes, in the
  // viewer's language (from the i18n attribute; else the attribute's own).
  text(attrs, path, nested = false) {
    return attrText(this.loc, attrs, path, nested);
  }

  n(value, digits = 1) {
    return formatNumber(value, digits, this.loc);
  }

  signed(value, digits = 0) {
    return formatSigned(value, digits, this.loc);
  }

  clock(time) {
    return formatClock(time, this.loc);
  }

  age(since, now, coarse = false) {
    return formatAge(since, now, coarse, this.loc);
  }

  fmt(stateObj, digits) {
    if (isMissing(stateObj)) return "–";
    if (digits === undefined && this._hass.formatEntityState) return this._hass.formatEntityState(stateObj);
    const unit = stateObj.attributes?.unit_of_measurement;
    const n = toNumber(stateObj.state);
    const text = n !== null && digits !== undefined ? this.n(n, digits) : stateObj.state;
    return unit ? `${text} ${unit}` : text;
  }

  fmtOption(stateObj, option) {
    try {
      if (stateObj && this._hass.formatEntityState) return this._hass.formatEntityState(stateObj, option);
    } catch (_err) {
      // older frontends: fall through
    }
    return String(option).replace(/_/g, " ");
  }

  fmtTime(value) {
    const t = parseTime(value);
    if (t === null) return "–";
    const d = new Date(t);
    const sameDay = new Date().toDateString() === d.toDateString();
    const time = this.clock(t);
    if (sameDay) return time;
    return `${weekdayText(t, this.loc)} ${time}`;
  }

  // A tappable value that opens the more-info dialog.
  stat(key, label, text, extraClass = "") {
    const id = this._ids?.[key];
    const inner = `<span class="label">${esc(label)}</span><span class="value ${extraClass}">${text}</span>`;
    if (!id) return `<div class="stat">${inner}</div>`;
    return `<button class="link stat" data-more="${esc(key)}" title="${esc(id)}">${inner}</button>`;
  }

  chips(key, label) {
    const s = this.st(key);
    if (!s) return "";
    const options = s.attributes?.options || [];
    const disabled = isMissing(s) ? "disabled" : "";
    return `<div class="chips"><span class="label">${esc(label)}</span>${options
      .map(
        (o) =>
          `<button class="chip ${o === s.state ? "on" : ""}" ${disabled} data-select="${esc(key)}" data-option="${esc(o)}" title="${esc(
            this.fmtOption(s, o),
          )}">${esc(this.fmtOption(s, o))}</button>`,
      )
      .join("")}</div>`;
  }

  // The Away toggle chip with its return time; "" without the switch.
  awayChip(now) {
    const away = awayModel(this._hass, this._ids, now, this.loc);
    if (!away) return "";
    let text = this.t("away.home");
    if (away.on) text = away.until !== null ? this.t("away.until", { time: this.fmtTime(away.until) }) : this.t("away.away");
    const title = away.on ? this.t("away.tap_end") : this.t("away.tap_start");
    return `<div class="chips"><button class="chip toggle ${away.on ? "on" : ""}" ${away.available ? "" : "disabled"} data-toggle="away" title="${esc(
      title,
    )}"><ha-icon icon="${away.on ? "mdi:home-export-outline" : "mdi:home"}"></ha-icon>${esc(text)}</button></div>`;
  }

  // The Fireplace toggle chip, with the temperature control uses while a
  // fire counts; "" without the switch.
  fireChip() {
    const s = this.st("fireplace");
    if (!s) return "";
    const a = s.attributes || {};
    const burning = s.state === "on";
    let text = this.t("fire.label");
    if (burning) text = `${this.t("fire.burning")}${a.source === "detected" ? ` (${this.t("fire.detected")})` : a.source === "fan" ? ` (${this.t("fire.fan")})` : ""}`;
    else if (a.phase === "afterglow") text = this.t("fire.afterglow");
    const base = a.baseline && typeof a.baseline === "object" ? toNumber(a.baseline[this.system] ?? Object.values(a.baseline)[0]) : null;
    const held = a.phase && a.phase !== "off" && base !== null ? ` <span class="muted small">${esc(this.t("fire.held", { value: this.n(base) }))}</span>` : "";
    // In the afterglow the chip means another log; a second chip ends it.
    const end =
      a.phase === "afterglow" && !isMissing(s)
        ? `<button class="chip" data-fireend="fireplace" title="${esc(this.t("fire.end_title"))}"><ha-icon icon="mdi:close"></ha-icon>${esc(this.t("fire.end"))}</button>`
        : "";
    return `<div class="chips"><button class="chip toggle ${burning ? "on" : ""}" ${isMissing(s) ? "disabled" : ""} data-toggle="fireplace" title="${esc(
      this.t(burning ? "fire.tap_end" : "fire.tap_start"),
    )}"><ha-icon icon="${burning ? "mdi:fireplace" : "mdi:fireplace-off"}"></ha-icon>${esc(text)}</button>${end}${held}</div>`;
  }

  // Ends the hold of an offset set on the pump.
  resumeChip() {
    const key = this.sk("manual_resume");
    if (this.st(this.sk("manual_offset"))?.state !== "on" || !this._ids?.[key]) return "";
    return `<div class="chips"><button class="chip" data-press="${esc(key)}"><ha-icon icon="mdi:play-circle-outline"></ha-icon>${esc(this.t("climate.resume"))}</button></div>`;
  }

  alertList(alerts) {
    return alerts
      .map(
        (a) =>
          `<div class="alert ${a.level}" data-more="${esc(a.key)}" role="button" tabindex="0"><ha-icon icon="${
            a.level === "error" ? "mdi:alert-circle" : "mdi:alert"
          }"></ha-icon><span>${esc(a.text)}</span></div>`,
      )
      .join("");
  }

  _onClick(ev) {
    const target = ev.composedPath().find((el) => el.dataset && (el.dataset.more || el.dataset.select || el.dataset.toggle || el.dataset.fireend || el.dataset.press));
    if (!target) return;
    if (target.dataset.press) {
      this._hass.callService("button", "press", { entity_id: this._ids[target.dataset.press] });
    } else if (target.dataset.fireend) {
      const s = this.st(target.dataset.fireend);
      if (s) this._hass.callService("switch", "turn_off", { entity_id: s.entity_id || this._ids[target.dataset.fireend] });
    } else if (target.dataset.toggle) {
      this._toggle(target.dataset.toggle);
    } else if (target.dataset.select) {
      this._select(target.dataset.select, target.dataset.option);
    } else {
      const entityId = this._ids?.[target.dataset.more];
      if (entityId) {
        this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true }));
      }
    }
  }

  // A switch toggle (reversible, so no confirmation).
  _toggle(key) {
    const s = this.st(key);
    if (!s || isMissing(s)) return;
    this._hass.callService("switch", s.state === "on" ? "turn_off" : "turn_on", { entity_id: s.entity_id || this._ids[key] });
  }

  _select(key, option) {
    const s = this.st(key);
    if (!s || s.state === option) return;
    if (option === "active") {
      const name = s.attributes?.friendly_name || s.entity_id;
      // eslint-disable-next-line no-alert
      if (!window.confirm(this.t("away.confirm_active", { name }))) return;
    }
    this._hass.callService("select", "select_option", { entity_id: s.entity_id, option });
  }

  _render() {
    if (!this._config || !this._hass) return;
    this.lang = langOf(this._hass);
    this.loc = localeOf(this._hass);
    const found = resolveEntities(this._hass, this._config);
    this._ids = found.ids;
    this._systems = found.systems;
    for (const id of this.watched()) this._seen.set(id, this._hass.states[id]);
    let body;
    if (PROBLEMS.has(found.problem)) {
      body = `<div class="content"><div class="empty">${esc(this.t(`problem.${found.problem}`))}</div></div>`;
    } else if (this.constructor.perSystem && found.systems.length && !found.systems.includes(this.system)) {
      body = `<div class="content"><div class="empty">${esc(
        this.t("problem.system_missing", { system: SYSTEM_LABEL(this.system), systems: found.systems.map(SYSTEM_LABEL).join(", ") }),
      )}</div></div>`;
    } else {
      try {
        body = this.renderBody(Date.now());
      } catch (err) {
        body = `<div class="content"><div class="empty">${esc(this.t("problem.card_error", { error: err?.message || err }))}</div></div>`;
        console.error("NibePi card", err);
      }
    }
    const note = found.problem === "several_entries" ? `<div class="content sub">${esc(this.t("problem.several_entries"))}</div>` : "";
    this.shadowRoot.innerHTML = `<style>${STYLES}</style><ha-card>${this.renderHeader()}${body}${note}</ha-card>`;
  }

  renderHeader(extra = "") {
    const title = this._config.title ?? this.defaultTitle();
    if (!title && !extra) return "";
    return `<div class="header"><div class="title"><ha-icon icon="${esc(this._config.icon || this.constructor.defaultIcon)}"></ha-icon><span>${esc(
      title,
    )}</span></div>${extra}</div>`;
  }

  defaultTitle() {
    return "NibePi";
  }

  renderBody() {
    return "";
  }
}

// --------------------------------------------------------------------------
// Climate
// --------------------------------------------------------------------------

class NibePiClimateCard extends NibePiCard {
  static cardType = "nibepi-climate-card";
  static defaultIcon = "mdi:home-thermometer";

  defaultTitle() {
    return this.t("climate.title", { system: SYSTEM_LABEL(this.system) });
  }

  watched() {
    const ids = this._ids || {};
    const s = this.system;
    return [
      `indoor_${s}`,
      "outdoor",
      "gateway_online",
      "pump_alarm",
      "not_heating",
      "away",
      "away_until",
      "fireplace",
      ...["planned_offset", "pump_offset", "manual_offset", "optimiser_plan", "mode", "strategy", "lease_state", "house_model", "rmu_feed", "rmu_lease_state", "indoor_offset"].map(
        (k) => sysKey(k, s),
      ),
    ]
      .map((k) => ids[k])
      .filter(Boolean);
  }

  getCardSize() {
    return 6;
  }

  renderBody(now) {
    const s = this.system;
    const planned = this.st(this.sk("planned_offset"));
    const plan = this.st(this.sk("optimiser_plan"));
    const pump = this.st(this.sk("pump_offset"));
    const indoor = this.st(`indoor_${s}`);
    const outdoor = this.st("outdoor");
    const pa = planned?.attributes || {};
    const away = awayModel(this._hass, this._ids, now, this.loc);
    const comfort = plan?.attributes?.comfort || {};
    const awayTarget = away?.on ? toNumber(away.targets?.[s]) : null;
    // While away: the lowered target (the optimiser's band, else the switch's).
    const target = away?.on
      ? (comfort.away ? toNumber(comfort.target) : null) ?? awayTarget ?? toNumber(this.st(this.sk("indoor_offset"))?.attributes?.setpoint)
      : toNumber(comfort.target) ?? toNumber(this.st(this.sk("indoor_offset"))?.attributes?.setpoint);
    const normalTarget = toNumber(comfort.normal_target);
    const targetText =
      target === null
        ? "–"
        : `${this.n(target)} °C${
            away?.on
              ? ` <span class="muted small">${esc(this.t("climate.away"))}${
                  normalTarget !== null && normalTarget !== target ? ` · ${esc(this.t("climate.normal", { value: this.n(normalTarget) }))}` : ""
                }</span>`
              : ""
          }`;
    const source = pa.source || "rules";
    const sourceText = hasKey(`source.${source}`) ? this.t(`source.${source}`) : source;

    const temps = `<div class="row">
      ${this.stat(`indoor_${s}`, this.t("climate.indoor"), indoor ? `${this.n(num(indoor))}<span class="unit">°C</span>` : "–", "big")}
      <div class="grid" style="flex:1; min-width: 180px">
        ${
          this._ids?.[this.sk("optimiser_plan")]
            ? this.stat(this.sk("optimiser_plan"), this.t("climate.target"), targetText)
            : `<div class="stat"><span class="label">${esc(this.t("climate.target"))}</span><span class="value">${targetText}</span></div>`
        }
        ${this.stat("outdoor", this.t("climate.outdoor"), outdoor ? `${this.n(num(outdoor))} °C` : "–")}
      </div>
    </div>`;

    const offsets = `<div class="grid">
      ${this.stat(this.sk("pump_offset"), this.t("climate.pump_offset"), this.signed(num(pump)))}
      ${this.stat(this.sk("planned_offset"), this.t("climate.planned", { source: sourceText }), this.signed(num(planned)))}
      ${
        plan && !isMissing(plan)
          ? this.stat(this.sk("optimiser_plan"), this.t("climate.optimiser_now"), this.signed(num(plan)))
          : ""
      }
    </div>`;
    const strategyReason = this.text(pa, "strategy_reason");
    const reason = strategyReason ? `<div class="reason">${esc(strategyReason)}</div>` : "";

    const bars = contributions(planned, num(plan), this.loc)
      .map((c) => {
        const width = Math.abs(c.frac) * 50;
        const left = c.frac < 0 ? 50 - width : 50;
        const key = ["indoor", "price", "weather"].includes(c.key)
          ? this.sk(`${c.key}_offset`)
          : c.key === "away" && this._ids?.away
            ? "away"
            : this.sk("planned_offset");
        return `<div class="bar" data-more="${esc(key)}" title="${esc(c.reason || c.label)}" role="button" tabindex="0">
          <span>${esc(c.label)}</span>
          <span class="track"><span class="mid"></span><span class="fill ${c.frac < 0 ? "neg" : "pos"}" style="left:${left}%;width:${width}%"></span></span>
          <span class="num">${this.signed(c.value, 1)}</span></div>`;
      })
      .join("");

    const alerts = this.alertList(climateAlerts(this._hass, this._ids, s, this.loc));

    return `<div class="content">
      ${alerts ? `<div class="alerts">${alerts}</div>` : ""}
      ${this.resumeChip()}
      ${temps}
      <div class="divider"></div>
      ${offsets}${reason}
      ${planned ? `<div class="bars">${bars}</div>` : ""}
      ${this.awayChip(now)}
      ${this.fireChip()}
      ${this.chips(this.sk("strategy"), this.t("climate.strategy"))}
      ${this.chips(this.sk("mode"), this.t("climate.mode"))}
    </div>`;
  }
}

// --------------------------------------------------------------------------
// Optimiser plan chart
// --------------------------------------------------------------------------

class NibePiPlanCard extends NibePiCard {
  static cardType = "nibepi-plan-card";
  static defaultIcon = "mdi:chart-timeline-variant-shimmer";
  tickMs = 60000;

  static extraSchema() {
    return [{ name: "hours", selector: { number: { min: 6, max: 48, step: 1, mode: "slider" } } }];
  }

  defaultTitle() {
    return this.t("plan.title", { system: SYSTEM_LABEL(this.system) });
  }

  watched() {
    const ids = this._ids || {};
    return [ids[this.sk("optimiser_plan")], ids.price_level, ids.away].filter(Boolean);
  }

  connectedCallback() {
    super.connectedCallback();
    if (!this._resize && "ResizeObserver" in window) {
      this._resize = new ResizeObserver((entries) => {
        const w = Math.round(entries[0]?.contentRect?.width || 0);
        if (w && Math.abs(w - (this._width || 0)) > 8) {
          this._width = w;
          this._render();
        }
      });
      this._resize.observe(this);
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._resize?.disconnect();
    this._resize = undefined;
  }

  getCardSize() {
    return 7;
  }

  renderBody(now) {
    const plan = this.st(this.sk("optimiser_plan"));
    const a = plan?.attributes || {};
    const hours = toNumber(this._config.hours) || 24;
    const width = Math.max(280, Math.min(1200, (this._width || this.clientWidth || 600) - 32));
    const height = width < 420 ? 200 : 220;
    const chart = planChart({
      rows: a.plan_24h,
      planEnd: a.plan_end,
      levels: this.st("price_level")?.attributes?.levels,
      comfort: a.comfort,
      now,
      hours,
      width,
      height,
      loc: this.loc,
    });
    if (!plan || chart.empty) {
      // The optimiser's problem, inside the sentence.
      const problem = this.text(a, "problem", true);
      const text = problem ? this.t("plan.empty_why", { hours, problem }) : this.t("plan.empty", { hours });
      return `<div class="content"><div class="empty">${esc(text)}</div></div>`;
    }
    const p = chart.plot;
    // Planned on the profile's starting values, not a learned house: a sketch, not a forecast.
    const unlearned = a.model_level === "prior";
    const svg = `<svg viewBox="0 0 ${chart.width} ${chart.height}" role="img" aria-label="${esc(this.t("plan.aria"))}"${unlearned ? ' style="opacity: .45"' : ""}>
      ${chart.priceBands
        .map((b) => {
          const c = PRICE_COLORS[b.level] || PRICE_COLORS.normal;
          return `<rect x="${b.x}" y="${p.y0}" width="${b.w}" height="${p.y1 - p.y0}" fill="${c.color}" fill-opacity="${c.opacity}"><title>${esc(
            b.label,
          )}</title></rect>`;
        })
        .join("")}
      ${chart.bands
        .map(
          (b) =>
            `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="var(--primary-color)" fill-opacity="0.10" stroke="var(--primary-color)" stroke-opacity="0.35" stroke-dasharray="3 3"><title>${esc(
              this.t("plan.comfort_band_range", { lower: this.n(b.lower), upper: this.n(b.upper) }),
            )}</title></rect>`,
        )
        .join("")}
      <line x1="${p.x0}" x2="${p.x1}" y1="${chart.zeroY}" y2="${chart.zeroY}" stroke="var(--divider-color)" />
      ${chart.tempTicks.map((t) => `<text x="${p.x0 - 4}" y="${t.y + 3}" text-anchor="end">${esc(t.label)}</text>`).join("")}
      ${chart.offsetTicks.map((t) => `<text x="${p.x1 + 4}" y="${t.y + 3}">${esc(t.label)}</text>`).join("")}
      ${chart.timeTicks
        .map(
          (t) =>
            `<line x1="${t.x}" x2="${t.x}" y1="${p.y0}" y2="${p.y1}" stroke="var(--divider-color)" stroke-opacity="0.6" /><text x="${t.x}" y="${p.y1 + 14}" text-anchor="middle">${esc(
              t.label,
            )}</text>`,
        )
        .join("")}
      <path d="${chart.offsetPath}" fill="none" stroke="var(--warning-color, #ffa600)" stroke-width="2" />
      ${chart.indoorPath ? `<path d="${chart.indoorPath}" fill="none" stroke="var(--primary-color)" stroke-width="2" stroke-linejoin="round" />` : ""}
      <line x1="${chart.nowX}" x2="${chart.nowX}" y1="${p.y0 - 4}" y2="${p.y1}" stroke="var(--primary-text-color)" stroke-dasharray="2 3" />
      <text x="${chart.nowX + 3}" y="${p.y0 + 2}">${esc(this.t("plan.now"))}</text>
      ${chart.segments
        .map((s) => `<rect x="${s.x}" y="${p.y0}" width="${s.w}" height="${p.y1 - p.y0}" fill="transparent"><title>${esc(s.label)}</title></rect>`)
        .join("")}
    </svg>`;
    const legend = `<div class="legend">
      <span><i style="background: var(--warning-color, #ffa600)"></i>${esc(this.t("plan.legend_offset"))}</span>
      <span><i style="background: var(--primary-color)"></i>${esc(this.t("plan.legend_indoor"))}</span>
      ${chart.band ? `<span><i style="background: var(--primary-color); opacity: .3; height: 8px"></i>${esc(this.t("plan.legend_band"))}</span>` : ""}
      ${
        chart.priceBands.length
          ? `<span><i style="background: var(--success-color, #43a047); opacity:.5; height: 8px"></i>${esc(
              this.t("plan.legend_cheap"),
            )}</span><span><i style="background: var(--error-color, #db4437); opacity:.5; height: 8px"></i>${esc(this.t("plan.legend_expensive"))}</span>`
          : ""
      }
    </div>`;
    const currency = a.currency || "";
    const savings =
      toNumber(a.savings) !== null
        ? `${this.stat(this.sk("optimiser_plan"), this.t("plan.expected_savings"), `${this.n(a.savings, 2)} ${esc(currency)}${
            toNumber(a.savings_pct) !== null ? ` <span class="muted small">(${this.n(a.savings_pct)} %)</span>` : ""
          }`)}`
        : "";
    const cost =
      toNumber(a.expected_cost) !== null
        ? `<div class="stat"><span class="label">${esc(this.t("plan.cost_baseline"))}</span><span class="value">${this.n(a.expected_cost, 2)} / ${this.n(
            a.baseline_cost,
            2,
          )} ${esc(currency)}</span></div>`
        : "";
    const status = `<div class="stat"><span class="label">${esc(this.t("plan.planned"))}</span><span class="value">${esc(
      a.planned_at ? this.age(a.planned_at, now, true) : "–",
    )}${a.applied ? "" : ` <span class="muted small">${esc(this.t("plan.not_applied"))}</span>`}</span></div>`;
    // The summary and explanation are the optimiser's texts, in the viewer's language.
    const explanation = Array.isArray(a.explanation) && a.explanation.length
      ? `<details><summary>${esc(this.t("plan.why", { count: a.explanation.length }))}</summary><ul>${a.explanation
          .map((_l, i) => `<li>${esc(this.text(a, ["explanation", i]))}</li>`)
          .join("")}</ul></details>`
      : "";
    const summary = this.text(a, "summary");
    const unlearnedNote = unlearned ? `<div class="sub">${esc(this.t("plan.unlearned"))}</div>` : "";
    return `<div class="content">
      ${unlearnedNote}${svg}${legend}
      ${summary ? `<div class="small">${esc(summary)}</div>` : ""}
      <div class="grid">${savings}${cost}${status}</div>
      ${explanation}
    </div>`;
  }
}

// --------------------------------------------------------------------------
// Hot water
// --------------------------------------------------------------------------

class NibePiHotWaterCard extends NibePiCard {
  static cardType = "nibepi-hotwater-card";
  static defaultIcon = "mdi:water-boiler";
  static perSystem = false;
  tickMs = 60000;

  defaultTitle() {
    return this.t("hw.title");
  }

  watched() {
    const ids = this._ids || {};
    return ["bt7_hw_top", "bt6_hw_load", "hw_mode", "hw_planned_action", "hw_draw_profile", "hw_optimiser_plan", "hw_legionella_next_due", "hw_legionella_last_done", "away", "away_until", ...HW_LEASES.map((l) => l.key)]
      .map((k) => ids[k])
      .filter(Boolean);
  }

  getCardSize() {
    return 6;
  }

  renderBody(now) {
    const action = this.st("hw_planned_action");
    const aa = action?.attributes || {};
    const draw = this.st("hw_draw_profile");
    const opt = this.st("hw_optimiser_plan");
    const oa = opt?.attributes || {};
    const bt7 = this.st("bt7_hw_top");
    const bt6 = this.st("bt6_hw_load");

    const temps = `<div class="row">
      ${this.stat("bt7_hw_top", this.t("hw.top"), bt7 ? `${this.n(num(bt7))}<span class="unit">°C</span>` : "–", "big")}
      <div class="grid" style="flex:1; min-width: 180px">
        ${this.stat("bt6_hw_load", this.t("hw.charging"), bt6 ? `${this.n(num(bt6))} °C` : "–")}
        ${this.stat("hw_planned_action", this.t("hw.planned_action"), esc(this.fmt(action)))}
      </div>
    </div>`;

    // The reasons are the control's texts (in the viewer's language); their labels are ours.
    const reasons =
      aa.reasons && typeof aa.reasons === "object" ? Object.keys(aa.reasons).map((k) => [k, this.text(aa, ["reasons", k])]).filter(([, v]) => v) : [];
    const reasonLabel = (k) => (hasKey(`reason.${k}`) ? this.t(`reason.${k}`) : k.replace(/_/g, " "));
    const reasonList = reasons.length
      ? `<details><summary>${esc(this.t("hw.reasons", { count: reasons.length }))}</summary><ul>${reasons
          .map(([k, v]) => `<li><span class="muted">${esc(reasonLabel(k))}:</span> ${esc(v)}</li>`)
          .join("")}</ul></details>`
      : "";

    const confidence = toNumber(draw?.attributes?.confidence);
    const drawText = isMissing(draw)
      ? "–"
      : `${esc(this.fmtTime(draw.state))}${confidence !== null ? ` <span class="muted small">(${this.n(confidence * 100, 0)} %)</span>` : ""}`;
    const vvNext = aa.next_heat_start ? this.fmtTime(aa.next_heat_start) : null;
    const optNext = !isMissing(opt) ? this.fmtTime(opt.state) : null;
    const usingOpt = oa.in_use || (oa.enabled && optNext);
    let nextCharge = "–";
    if (usingOpt && optNext) nextCharge = `${esc(optNext)} <span class="muted small">${esc(this.t("hw.by_optimiser"))}</span>`;
    else if (vvNext) nextCharge = `${esc(vvNext)} <span class="muted small">${esc(this.t("hw.by_vvai"))}</span>`;

    const leg = legionellaModel(this.st("hw_legionella_next_due"), this.st("hw_legionella_last_done"), this.loc);
    const windows = hotwaterWindows({ vvPlan: aa.plan_24h, blocks: oa.blocks, blockTexts: oa.i18n?.blocks, legionella: leg?.window, now, hours: 24, loc: this.loc });
    const ticks = [];
    const hour = new Date(now);
    hour.setMinutes(0, 0, 0);
    for (let t = hour.getTime() + 3600000; t < now + 24 * 3600000 - 1800000; t += 3600000) {
      // Skip a tick that would sit on top of the "now" label.
      if (new Date(t).getHours() % 6 === 0 && t - now >= 1.5 * 3600000) ticks.push(`<span style="left:${(((t - now) / (24 * 3600000)) * 100).toFixed(2)}%">${esc(this.clock(t))}</span>`);
    }
    const strip = `<div>
      <div class="label">${esc(this.t("hw.next_24h"))}</div>
      <div class="strip">${windows
        .map(
          (w) =>
            `<div class="seg ${w.kind}" style="left:${(w.from * 100).toFixed(2)}%;width:${((w.to - w.from) * 100).toFixed(2)}%" title="${esc(w.label)}"></div>`,
        )
        .join("")}</div>
      <div class="ticks"><span style="left:0; transform:none">${esc(this.t("hw.now"))}</span>${ticks.join("")}</div>
      <div class="legend"><span><i style="background: var(--info-color, var(--primary-color)); opacity:.55; height: 8px"></i>${esc(
        this.t("hw.legend_vv"),
      )}</span><span><i style="background: var(--warning-color, #ffa600); height: 8px"></i>${esc(this.t("hw.legend_charge"))}</span>${
        windows.some((w) => w.kind === "legionella")
          ? `<span><i style="background: var(--error-color, #db4437); height: 8px"></i>${esc(this.t("hw.legend_legionella"))}</span>`
          : ""
      }${windows.length ? "" : `<span>${esc(this.t("hw.nothing_planned"))}</span>`}</div>
    </div>`;

    const leases = HW_LEASES.map((l) => {
      const s = this.st(l.key);
      if (!s) return "";
      return `<span data-more="${esc(l.key)}" title="${esc(`${leaseLabel(l, this.loc)} (${l.register}): ${this.fmt(s)}`)}" role="button" tabindex="0"><i class="dot" style="background:${leaseColor(
        s.state,
      )}"></i>${esc(l.register)}</span>`;
    }).join("");

    let legionella = "";
    if (leg) {
      const known = (prefix, value) => (hasKey(`${prefix}${value}`) ? this.t(`${prefix}${value}`) : value);
      const last = leg.lastDone !== null ? `${esc(this.age(leg.lastDone, now, true))}${leg.lastBy ? ` <span class="muted small">${esc(known("leg.by.", leg.lastBy))}</span>` : ""}` : "–";
      const small = (text) => ` <span class="muted small">${esc(text)}</span>`;
      let next;
      if (leg.running) next = `<b>${esc(this.t("leg.running"))}</b>${leg.temperature !== null ? small(this.t("leg.to", { temperature: this.n(leg.temperature) })) : ""}`;
      else if (leg.state === "planned" && leg.window) next = `${esc(this.fmtTime(leg.window.start))}–${esc(this.clock(leg.window.end))}${small(this.t("leg.planned"))}`;
      else if (leg.state === "off" || leg.state === "disabled") next = `<span class="muted">${esc(this.t(leg.state === "off" ? "leg.hot_water_off" : "leg.guard_off"))}</span>`;
      else if (leg.due !== null) next = `${esc(this.fmtTime(leg.due))}${leg.pumpPeriodic ? small(this.t("leg.if_pump_not")) : ""}`;
      else next = "–";
      if (leg.state === "aborted" && leg.lastResult) next += small(known("leg.result.", leg.lastResult));
      legionella = `<div class="grid">
        ${this.stat("hw_legionella_last_done", leg.temperature !== null ? this.t("leg.label_temp", { temperature: this.n(leg.temperature) }) : this.t("leg.label"), last)}
        ${this.stat("hw_legionella_next_due", this.t("leg.next"), next)}
      </div>`;
    }

    const alerts = this.alertList(hotwaterAlerts(this._hass, this._ids, this.loc));
    const awayReason = this.text(aa, ["reasons", "away"]);
    const awayNote = awayReason ? `<div class="reason">${esc(awayReason)}</div>` : "";

    return `<div class="content">
      ${alerts ? `<div class="alerts">${alerts}</div>` : ""}
      ${temps}
      ${awayNote}
      ${reasonList}
      <div class="grid">
        ${this.stat("hw_draw_profile", this.t("hw.next_draw"), drawText)}
        ${this.stat(usingOpt ? "hw_optimiser_plan" : "hw_planned_action", this.t("hw.next_charge"), nextCharge)}
      </div>
      ${legionella}
      ${strip}
      ${this.awayChip(now)}
      ${this.chips("hw_mode", this.t("hw.mode"))}
      ${leases ? `<div class="dots"><span class="label" style="cursor:default">${esc(this.t("hw.leases"))}</span>${leases}</div>` : ""}
    </div>`;
  }
}

// --------------------------------------------------------------------------
// Hot water graph
// --------------------------------------------------------------------------

// Between history fetches; the latest values are added live in between.
const HISTORY_REFRESH_MS = 5 * 60000;

// Reference lines: [key, colour, dash].
const HW_REFS = [
  ["floor", "var(--error-color, #db4437)", ""],
  ["normal", "#8e5bd0", ""],
  ["luxury", "#00897b", "4 3"],
  ["legionella", "#e2b100", ""],
];

class NibePiHotWaterGraphCard extends NibePiCard {
  static cardType = "nibepi-hotwater-graph-card";
  static defaultIcon = "mdi:chart-bell-curve-cumulative";
  static perSystem = false;
  tickMs = 60000;

  static extraSchema() {
    return [
      { name: "history_hours", selector: { number: { min: 6, max: 72, step: 1, mode: "slider" } } },
      { name: "ahead_hours", selector: { number: { min: 0, max: 24, step: 1, mode: "slider" } } },
    ];
  }

  defaultTitle() {
    return this.t("hwg.title");
  }

  watched() {
    const ids = this._ids || {};
    return ["bt7_hw_top", "bt6_hw_load", "priority", "hw_planned_action", "hw_optimiser_plan", "hw_legionella_next_due"].map((k) => ids[k]).filter(Boolean);
  }

  connectedCallback() {
    super.connectedCallback();
    if (!this._resize && "ResizeObserver" in window) {
      this._resize = new ResizeObserver((entries) => {
        const w = Math.round(entries[0]?.contentRect?.width || 0);
        if (w && Math.abs(w - (this._width || 0)) > 8) {
          this._width = w;
          this._render();
        }
      });
      this._resize.observe(this);
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._resize?.disconnect();
    this._resize = undefined;
  }

  getCardSize() {
    return 6;
  }

  _maybeFetchHistory(now, hours) {
    const ids = ["bt7_hw_top", "bt6_hw_load", "priority"].map((k) => this._ids?.[k]).filter(Boolean);
    if (!ids.length || !this._hass?.callWS) return;
    const key = `${ids.join(",")}|${hours}`;
    if (this._histKey === key && now - (this._histAt || 0) < HISTORY_REFRESH_MS) return;
    this._histKey = key;
    this._histAt = now;
    this._hass
      .callWS({
        type: "history/history_during_period",
        start_time: new Date(now - hours * 3600000).toISOString(),
        end_time: new Date(now).toISOString(),
        entity_ids: ids,
        minimal_response: true,
        no_attributes: true,
        significant_changes_only: false,
      })
      .then((result) => {
        this._hist = result || {};
        this._render();
      })
      .catch(() => {
        // Recorder off or no access: the card says there is no history.
        this._hist = {};
        this._render();
      });
  }

  // History rows of a key, with the current state added (it arrives live).
  _rows(key) {
    const id = this._ids?.[key];
    if (!id) return [];
    const rows = historyRows(this._hist?.[id]);
    const cur = this.st(key);
    const t = parseTime(cur?.last_updated);
    if (cur && t !== null && (!rows.length || t > rows[rows.length - 1].t)) rows.push({ t, state: cur.state });
    return rows;
  }

  renderBody(now) {
    const hours = toNumber(this._config.history_hours) || 24;
    const aheadCfg = toNumber(this._config.ahead_hours);
    const ahead = aheadCfg === null ? 6 : aheadCfg;
    this._maybeFetchHistory(now, hours);
    if (!this._ids?.bt7_hw_top && !this._ids?.bt6_hw_load) {
      return `<div class="content"><div class="empty">${esc(this.t("hwg.no_sensors"))}</div></div>`;
    }
    if (this._hist === undefined) {
      return `<div class="content"><div class="empty">${esc(this.t("hwg.loading"))}</div></div>`;
    }
    const start = now - hours * 3600000;
    const action = this.st("hw_planned_action")?.attributes || {};
    const stops = action.inputs?.stop_temperatures || {};
    const floor = action.floor && action.floor.enabled ? action.floor.temperature : null;
    const leg = legionellaModel(this.st("hw_legionella_next_due"), this.st("hw_legionella_last_done"), this.loc);
    const refValues = { floor, normal: stops.normal, luxury: stops.luxury, legionella: leg?.temperature ?? null };
    const whole = (v) => this.n(v, Number.isInteger(toNumber(v)) ? 0 : 1);
    const refs = HW_REFS.map(([key]) => ({ key, value: refValues[key], label: this.t(`hwg.ref_${key}`, { value: whole(refValues[key]) }) }));
    const opt = this.st("hw_optimiser_plan")?.attributes || {};
    const windows = ahead
      ? hotwaterWindows({ vvPlan: action.plan_24h, blocks: opt.blocks, blockTexts: opt.i18n?.blocks, legionella: leg?.window, now, hours: ahead, loc: this.loc })
      : [];
    const width = Math.max(280, Math.min(1200, (this._width || this.clientWidth || 600) - 32));
    const height = width < 420 ? 200 : 230;
    const chart = hotwaterChart({
      bt7: historyPoints(this._rows("bt7_hw_top"), start, now, PLAUSIBLE_WATER),
      bt6: historyPoints(this._rows("bt6_hw_load"), start, now, PLAUSIBLE_WATER),
      producing: stateSpans(this._rows("priority"), start, now, "hot_water"),
      windows,
      refs,
      now,
      hours,
      ahead,
      width,
      height,
      loc: this.loc,
    });
    if (chart.empty) {
      return `<div class="content"><div class="empty">${esc(this.t("hwg.empty", { hours }))}</div></div>`;
    }
    const p = chart.plot;
    const color = Object.fromEntries(HW_REFS.map(([k, c, d]) => [k, { c, d }]));
    const bt7c = "var(--primary-color)";
    const bt6c = "var(--warning-color, #ffa600)";
    const svg = `<svg viewBox="0 0 ${chart.width} ${chart.height}" role="img" aria-label="${esc(this.t("hwg.aria"))}">
      ${chart.producing
        .map((s) => `<rect x="${s.x}" y="${p.y0}" width="${s.w}" height="${p.y1 - p.y0}" fill="var(--error-color, #db4437)" fill-opacity="0.10"><title>${esc(this.t("hwg.producing_at", { span: s.label }))}</title></rect>`)
        .join("")}
      ${chart.futureW > 0 ? `<rect x="${chart.nowX}" y="${p.y0}" width="${chart.futureW}" height="${p.y1 - p.y0}" fill="var(--secondary-text-color)" fill-opacity="0.05" />` : ""}
      ${chart.windows
        .map((w) => {
          const c = w.kind === "legionella" ? "var(--error-color, #db4437)" : w.kind === "charge" ? "var(--warning-color, #ffa600)" : "var(--info-color, var(--primary-color))";
          return `<rect x="${w.x}" y="${p.y0}" width="${w.w}" height="${p.y1 - p.y0}" fill="${c}" fill-opacity="0.22"><title>${esc(w.label)}</title></rect>`;
        })
        .join("")}
      ${chart.temps.map((t) => `<line x1="${p.x0}" x2="${p.x1}" y1="${t.y}" y2="${t.y}" stroke="var(--divider-color)" stroke-opacity="0.5" /><text x="${p.x0 - 4}" y="${t.y + 3}" text-anchor="end">${esc(t.label)}</text>`).join("")}
      ${chart.timeTicks.map((t) => `<text x="${t.x}" y="${p.y1 + 14}" text-anchor="middle">${esc(t.label)}</text>`).join("")}
      ${chart.bt7.area ? `<path d="${chart.bt7.area}" fill="${bt7c}" fill-opacity="0.08" stroke="none" />` : ""}
      ${chart.refs
        .map((r) => `<line x1="${p.x0}" x2="${p.x1}" y1="${r.y}" y2="${r.y}" stroke="${color[r.key].c}" stroke-width="1.5" ${color[r.key].d ? `stroke-dasharray="${color[r.key].d}"` : ""}><title>${esc(r.label)}</title></line>`)
        .join("")}
      ${chart.bt6.path ? `<path d="${chart.bt6.path}" fill="none" stroke="${bt6c}" stroke-width="2" stroke-linejoin="round" />` : ""}
      ${chart.bt7.path ? `<path d="${chart.bt7.path}" fill="none" stroke="${bt7c}" stroke-width="2" stroke-linejoin="round" />` : ""}
      ${chart.lowest ? `<circle cx="${chart.lowest.x}" cy="${chart.lowest.y}" r="3" fill="${bt7c}"><title>${esc(this.t("hwg.lowest_at", { value: this.n(chart.lowest.v), at: this.clock(chart.lowest.t) }))}</title></circle>` : ""}
      ${ahead ? `<line x1="${chart.nowX}" x2="${chart.nowX}" y1="${p.y0 - 4}" y2="${p.y1}" stroke="var(--primary-text-color)" stroke-dasharray="2 3" /><text x="${chart.nowX + 3}" y="${p.y0 + 2}">${esc(this.t("plan.now"))}</text>` : ""}
    </svg>`;
    const item = (c, text, dash = "", h = 3) => `<span><i style="background: ${c}; height: ${h}px${dash ? "; opacity:.7" : ""}"></i>${esc(text)}</span>`;
    const legend = `<div class="legend">
      ${item(bt7c, this.t("hwg.bt7"))}${item(bt6c, this.t("hwg.bt6"))}
      ${chart.refs.map((r) => item(color[r.key].c, r.label, color[r.key].d, 2)).join("")}
      ${chart.producing.length ? `<span><i style="background: var(--error-color, #db4437); opacity:.25; height: 8px"></i>${esc(this.t("hwg.producing"))}</span>` : ""}
      ${chart.windows.length ? `<span><i style="background: var(--warning-color, #ffa600); opacity:.45; height: 8px"></i>${esc(this.t("hwg.planned"))}</span>` : ""}
    </div>`;
    const stats = `<div class="grid">
      ${this.stat("bt7_hw_top", this.t("hwg.lowest", { hours }), chart.lowest ? `${this.n(chart.lowest.v)} °C <span class="muted small">${esc(this.clock(chart.lowest.t))}</span>` : "–")}
      ${this._ids?.priority ? this.stat("priority", this.t("hwg.produced", { hours }), `${this.n(chart.producedHours, 1)} h`) : ""}
    </div>`;
    return `<div class="content">${svg}${legend}${stats}</div>`;
  }
}

// --------------------------------------------------------------------------
// Gateway
// --------------------------------------------------------------------------

class NibePiGatewayCard extends NibePiCard {
  static cardType = "nibepi-gateway-card";
  static defaultIcon = "mdi:router-wireless";
  static perSystem = false;
  tickMs = 1000;

  static extraSchema() {
    return [{ name: "status_url", selector: { text: { type: "url" } } }];
  }

  static getStubConfig() {
    return {};
  }

  defaultTitle() {
    return this.t("gw.title");
  }

  getCardSize() {
    return 7;
  }

  renderHeader() {
    const url = this._config.status_url;
    const link = url && /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="small">${esc(this.t("gw.status_page"))}</a>` : "";
    return super.renderHeader(link);
  }

  renderBody(now) {
    const gw = this.st("gateway_online");
    const ga = gw?.attributes || {};
    const online = this.t(gw?.state === "on" ? "gw.online" : gw?.state === "off" ? "gw.offline" : "gw.unknown");
    const color = gw?.state === "on" ? "var(--success-color, #43a047)" : gw?.state === "off" ? "var(--error-color, #db4437)" : "var(--disabled-color, #bdbdbd)";
    const bus = this.st("bus_health");
    const status = `<div class="grid">
      ${this.stat("gateway_online", this.t("gw.gateway"), `<i class="dot" style="background:${color}"></i> ${esc(online)}${ga.version ? ` <span class="muted small">${esc(ga.version)}</span>` : ""}`)}
      <div class="stat"><span class="label">${esc(this.t("gw.core"))}</span><span class="value">${esc(ga.core ?? "–")}</span></div>
      <div class="stat"><span class="label">${esc(this.t("gw.last_data"))}</span><span class="value">${esc(this.age(ga.last_data, now) || "–")}</span></div>
      <div class="stat"><span class="label">${esc(this.t("gw.raw_writes"))}</span><span class="value">${esc(Array.isArray(ga.raw_set) ? ga.raw_set.join(", ") : ga.raw_set ?? "–")}</span></div>
      ${bus ? this.stat("bus_health", this.t("gw.bus_errors"), esc(this.fmt(bus))) : ""}
      <div class="stat"><span class="label">${esc(this.t("gw.last_message"))}</span><span class="value">${esc(this.age(ga.last_message_at, now) || "–")}</span></div>
    </div>`;
    const hintText = this.text(ga, "hint");
    const hint = hintText ? `<div class="alert warning" data-more="gateway_online"><ha-icon icon="mdi:alert"></ha-icon><span>${esc(hintText)}</span></div>` : "";

    const rows = leaseRows(
      this._hass,
      this._ids,
      now,
      LEASES.filter((l) => !/_s[12]$/.test(l.key) || this._systems.some((s) => l.key.endsWith(s))),
      this.loc,
    );
    const leases = rows.length
      ? `<div class="leases"><div class="label">${esc(this.t("gw.leases"))}</div>${rows
          .map(
            (r) => `<div class="lease" data-more="${esc(r.key)}" role="button" tabindex="0" title="${esc(`${r.label} (${r.register})`)}">
              <i class="dot" style="background:${leaseColor(r.state)}"></i>
              <span>${esc(r.label)} <span class="muted small">${esc(r.register)}</span></span>
              <span class="meta">${esc(this.fmt(this.st(r.key)))}${r.value !== null && r.state !== "inactive" ? ` · ${esc(this.t("gw.value", { value: r.value }))}` : ""}${
                r.countdown ? ` · ${esc(r.countdown.expired ? this.t("time.expired") : this.t("time.left", { duration: r.countdown.text }))}` : ""
              }</span>
              ${r.error ? `<span class="err">${esc(r.error)}</span>` : ""}
            </div>`,
          )
          .join("")}</div>`
      : "";

    const rmu = this._systems
      .map((s) => {
        const feed = this.st(sysKey("rmu_feed", s));
        if (!feed) return "";
        const lease = this.st(sysKey("rmu_lease_state", s));
        const room = toNumber(lease?.attributes?.room_temperature);
        const text = feed.state === "on" ? `${this.t("on")}${room !== null ? ` · ${this.n(room)} °C` : ""}` : this.t("off");
        return this.stat(sysKey("rmu_feed", s), this.t("gw.rmu_feed", { system: SYSTEM_LABEL(s) }), esc(text));
      })
      .join("");

    const versions = versionLine(this.st("gateway_version"), gw, this.loc);
    return `<div class="content">
      ${hint}${status}
      ${leases ? `<div class="divider"></div>${leases}` : ""}
      ${rmu ? `<div class="grid">${rmu}</div>` : ""}
      ${versions ? `<div class="muted small" data-more="gateway_version" role="button" tabindex="0">${esc(versions)}</div>` : ""}
    </div>`;
  }
}

// --------------------------------------------------------------------------
// Savings
// --------------------------------------------------------------------------

const STATS_REFRESH_MS = 30 * 60000;

class NibePiSavingsCard extends NibePiCard {
  static cardType = "nibepi-savings-card";
  static defaultIcon = "mdi:piggy-bank-outline";
  static perSystem = false;

  static getStubConfig() {
    return {};
  }

  defaultTitle() {
    return this.t("sav.title");
  }

  watched() {
    const ids = this._ids || {};
    return [ids.heat_pump_cost_today, ids.optimiser_savings_today, ids.heat_pump_energy_today, ids.heat_pump_power].filter(Boolean);
  }

  getCardSize() {
    return 4;
  }

  _maybeFetchStats(now) {
    const ids = [this._ids?.optimiser_savings_today, this._ids?.heat_pump_cost_today, this._ids?.heat_pump_energy_today].filter(Boolean);
    if (!ids.length || !this._hass?.callWS) return;
    const key = ids.join(",");
    if (this._statsKey === key && now - (this._statsAt || 0) < STATS_REFRESH_MS) return;
    this._statsKey = key;
    this._statsAt = now;
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 7);
    this._hass
      .callWS({
        type: "recorder/statistics_during_period",
        start_time: start.toISOString(),
        statistic_ids: ids,
        period: "day",
        types: ["change"],
      })
      .then((result) => {
        this._stats = result;
        this._render();
      })
      .catch(() => {
        // No long-term statistics (recorder off, too new): no sparkline.
        this._stats = null;
      });
  }

  _history(key, now) {
    const id = this._ids?.[key];
    if (!id || !this._stats) return [];
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    return dailyValues(this._stats, id).filter((v) => v.start < today.getTime()).slice(-7);
  }

  renderBody(now) {
    this._maybeFetchStats(now);
    const cost = this.st("heat_pump_cost_today");
    const savings = this.st("optimiser_savings_today");
    if (!cost && !savings && !this.st("heat_pump_power")) {
      return `<div class="content"><div class="empty">${esc(this.t("sav.no_sensors"))}</div></div>`;
    }
    const energy = this.st("heat_pump_energy_today");
    const m = savingsModel(cost, savings, this.loc, energy);
    const cur = esc(m.currency);
    const money = (v) => (v === null ? "–" : `${this.n(v, 2)} ${cur}`);
    const bigMoney = (v) => (v === null ? "–" : `${this.n(v, 2)}<span class="unit">${cur}</span>`);
    // The gap is the model's error only when the plans steered the pump;
    // otherwise say so (an unknown share, e.g. a figure from an older
    // version, shows nothing).
    const gap = (pct, share) => {
      if (share !== null && share < APPLIED_SHARE_MIN) {
        return ` <span class="muted small">${esc(this.t("sav.not_applied"))}</span>`;
      }
      if (pct === null || share === null) return "";
      return ` <span class="muted small">${esc(this.t("sav.vs_plan", { pct: this.signed(pct, 1) }))}</span>`;
    };
    const label = (key) => `<span class="label">${esc(this.t(key))}</span>`;

    const costHist = this._history("heat_pump_cost_today", now);
    const saveHist = this._history("optimiser_savings_today", now);
    const energyHist = this._history("heat_pump_energy_today", now);
    const kwh = (v) => (v === null ? "–" : `${this.n(v, 1)} kWh`);
    const spark = (hist, labelKey, stroke, unit = m.currency, digits = 2) => {
      const d = sparkline(hist.map((h) => h.value), 120, 32);
      if (!d) return "";
      const total = hist.reduce((acc, h) => acc + h.value, 0);
      return `<div class="stat"><span class="label">${esc(this.t("sav.days", { label: this.t(labelKey), count: hist.length }))}</span>
        <svg viewBox="0 0 120 32" style="max-width:160px" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.5" vector-effect="non-scaling-stroke"><title>${esc(
          hist.map((h) => `${dateText(h.start, this.loc)}: ${this.n(h.value, digits)} ${unit}`).join("\n"),
        )}</title></path></svg>
        <span class="muted small">${esc(this.t("sav.total", { value: this.n(total, digits), currency: unit }))}</span></div>`;
    };
    const savedYesterday = saveHist.length ? saveHist[saveHist.length - 1] : null;
    const yesterdayDate = new Date(now);
    yesterdayDate.setHours(0, 0, 0, 0);
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const isYesterday = savedYesterday && savedYesterday.start === yesterdayDate.getTime();

    const power = this.st("heat_pump_power");
    const watts = power && !isMissing(power) ? num(power) : null;
    const powerText = (w) => (w >= 1000 ? `${this.n(w / 1000, 2)}<span class="unit">kW</span>` : `${this.n(w, 0)}<span class="unit">W</span>`);
    const pAttr = power?.attributes || {};
    const addW = toNumber(pAttr.addition_w);
    const powerNote = [
      pAttr.source === "meter" ? this.t("sav.src_meter") : pAttr.source === "pump" ? this.t("sav.src_pump") : null,
      addW ? this.t("sav.addition", { value: `${this.n(addW / 1000, 1)} kW` }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const powerStat =
      watts !== null
        ? `<div class="stat big" data-more="heat_pump_power" role="button" tabindex="0"><span class="label">${esc(this.t("sav.power_now"))}</span><span class="value">${powerText(watts)}</span>${
            powerNote ? `<span class="muted small">${esc(powerNote)}</span>` : ""
          }</div>`
        : "";
    const today = `<div class="grid">
      ${powerStat}
      ${cost ? this.stat("heat_pump_cost_today", this.t("sav.cost_today"), bigMoney(m.costToday), "big") : ""}
      ${savings ? this.stat("optimiser_savings_today", this.t("sav.savings_today"), bigMoney(m.savingsToday), "big") : ""}
    </div>`;
    const detail = `<div class="grid">
      ${cost ? `<div class="stat">${label("sav.predicted")}<span class="value">${money(m.predictedCost)}${gap(m.gapPct, m.appliedShare)}</span></div>` : ""}
      ${m.yesterday ? `<div class="stat">${label("sav.cost_yesterday")}<span class="value">${money(m.yesterday.cost)}${gap(m.yesterday.gapPct, m.yesterday.appliedShare)}</span></div>` : ""}
      ${isYesterday ? `<div class="stat">${label("sav.saved_yesterday")}<span class="value">${money(savedYesterday.value)}</span></div>` : ""}
      ${m.energyToday !== null ? `<div class="stat">${label("sav.energy_today")}<span class="value">${kwh(m.energyToday)}</span></div>` : ""}
      ${m.yesterday && m.yesterday.kwh !== null ? `<div class="stat">${label("sav.energy_yesterday")}<span class="value">${kwh(m.yesterday.kwh)}</span></div>` : ""}
    </div>`;
    const parts = m.savingsParts.length
      ? `<div class="sub">${esc(
          this.t("sav.parts", { parts: m.savingsParts.map((p) => `${p.label} ${this.n(p.value, 2)}`).join(" · "), currency: m.currency }),
        )}</div>`
      : "";
    const sparks = `${spark(costHist, "sav.cost_per_day", "var(--warning-color, #ffa600)")}${spark(saveHist, "sav.savings_per_day", "var(--success-color, #43a047)")}${spark(energyHist, "sav.energy_per_day", "var(--info-color, #039be5)", "kWh", 1)}`;
    const costNote = cost && m.costToday === null ? `<div class="sub">${esc(this.t("sav.cost_note"))}</div>` : "";
    const savingsNote =
      savings && m.savingsApplied === false
        ? `<div class="sub">${esc(
            m.savingsIfApplied === null
              ? this.t("sav.savings_off")
              : this.t("sav.savings_off_would", { value: this.n(m.savingsIfApplied, 2), currency: m.currency }),
          )}</div>`
        : "";
    return `<div class="content">${today}${detail}${parts}${savingsNote}${sparks ? `<div class="grid">${sparks}</div>` : ""}${costNote}</div>`;
  }
}

// --------------------------------------------------------------------------
// Heat pump: power now, compressor, degree minutes, addition, counters
// --------------------------------------------------------------------------

const PUMP_KEYS = [
  "heat_pump_power",
  "compressor_frequency",
  "compressor_power",
  "degree_minutes",
  "priority",
  "addition_power",
  "addition_steps",
  "compressor_hours",
  "compressor_hours_hw",
  "compressor_starts",
  "addition_hours",
];

// The addition's state: 43084 also shows what the controller asks of a
// blocked addition, so the steps (43091) tell whether it really heats.
function additionModel(power, steps) {
  const kw = isMissing(power) ? null : num(power);
  const on = isMissing(steps) ? null : num(steps);
  if (kw === null) return null;
  if (on === null) return { kw, state: kw > 0 ? "unknown" : "off" };
  if (on > 0) return { kw, steps: on, state: "on" };
  return { kw, state: kw > 0 ? "blocked" : "off" };
}

class NibePiPumpCard extends NibePiCard {
  static cardType = "nibepi-pump-card";
  static defaultIcon = "mdi:heat-pump-outline";
  static perSystem = false;

  static getStubConfig() {
    return {};
  }

  defaultTitle() {
    return this.t("pump.title");
  }

  watched() {
    const ids = this._ids || {};
    return PUMP_KEYS.map((k) => ids[k]).filter(Boolean);
  }

  getCardSize() {
    return 5;
  }

  renderBody() {
    if (!PUMP_KEYS.some((k) => this.st(k))) {
      return `<div class="content"><div class="empty">${esc(this.t("pump.no_sensors"))}</div></div>`;
    }
    const value = (key, digits, unit) => {
      const s = this.st(key);
      if (!s || isMissing(s)) return "–";
      return `${this.n(num(s), digits)}${unit ? `<span class="unit">${esc(unit)}</span>` : ""}`;
    };
    const note = (text) => (text ? ` <span class="muted small">${esc(text)}</span>` : "");

    const power = this.st("heat_pump_power");
    const pa = power?.attributes || {};
    const watts = power && !isMissing(power) ? num(power) : null;
    const powerText =
      watts === null ? "–" : watts >= 1000 ? `${this.n(watts / 1000, 2)}<span class="unit">kW</span>` : `${this.n(watts, 0)}<span class="unit">W</span>`;
    const source = pa.source === "meter" ? this.t("sav.src_meter") : pa.source === "pump" ? this.t("sav.src_pump") : "";

    const comp = this.st("compressor_power");
    const compNote = comp && !isMissing(comp) ? `${this.n(num(comp), 0)} W` : "";
    const prio = this.st("priority");

    const top = `<div class="grid">
      ${power ? this.stat("heat_pump_power", this.t("pump.power_now"), `${powerText}${note(source)}`, "big") : ""}
      ${this.stat("compressor_frequency", this.t("pump.compressor"), `${value("compressor_frequency", 0, "Hz")}${note(compNote)}`, "big")}
      ${this.stat("degree_minutes", this.t("pump.degree_minutes"), value("degree_minutes", 0, ""), "big")}
    </div>`;

    const add = additionModel(this.st("addition_power"), this.st("addition_steps"));
    const addText =
      add === null
        ? "–"
        : `${this.n(add.kw, 1)}<span class="unit">kW</span>${note(
            add.state === "on"
              ? this.t("pump.addition_on", { steps: add.steps })
              : add.state === "blocked"
                ? this.t("pump.addition_blocked")
                : add.state === "unknown"
                  ? this.t("pump.addition_asked")
                  : "",
          )}`;
    const now = `<div class="grid">
      ${this.stat("addition_power", this.t("pump.addition"), addText)}
      ${prio ? this.stat("priority", this.t("pump.priority"), esc(this.fmt(prio))) : ""}
    </div>`;

    const hours = this.st("compressor_hours");
    const hoursHw = this.st("compressor_hours_hw");
    const starts = this.st("compressor_starts");
    const h = hours && !isMissing(hours) ? num(hours) : null;
    const n = starts && !isMissing(starts) ? num(starts) : null;
    const hwNote = hoursHw && !isMissing(hoursHw) ? this.t("pump.of_which_hw", { value: this.n(num(hoursHw), 0) }) : "";
    const perStart = h !== null && n ? this.t("pump.per_start", { value: this.n((h * 60) / n, 0) }) : "";
    const counters = `<div class="grid">
      ${this.stat("compressor_hours", this.t("pump.compressor_hours"), `${value("compressor_hours", 0, "h")}${note(hwNote)}`)}
      ${this.stat("compressor_starts", this.t("pump.compressor_starts"), `${value("compressor_starts", 0, "")}${note(perStart)}`)}
      ${this.stat("addition_hours", this.t("pump.addition_hours"), value("addition_hours", 0, "h"))}
    </div>`;
    return `<div class="content">${top}${now}<div class="divider"></div>${counters}</div>`;
  }
}

// --------------------------------------------------------------------------
// Settings
// --------------------------------------------------------------------------

const SETTING_PARTS = [
  ["indoor_enabled", "indoor", "mdi:home-thermometer-outline"],
  ["price_enabled", "price", "mdi:cash"],
  ["weather_enabled", "weather", "mdi:weather-partly-cloudy"],
  ["rmu_feed", "rmu_feed", "mdi:thermostat"],
];
const HW_FEATURES = [
  ["learning", "mdi:school-outline"],
  ["vv_control", "mdi:water-boiler-auto"],
  ["autoluxury", "mdi:water-plus-outline"],
  ["priority", "mdi:priority-high"],
  ["price_comfort", "mdi:cash-clock"],
  ["optimiser", "mdi:chart-timeline-variant-shimmer"],
];
// Lowest to highest: economy <= normal <= luxury (as logic/settings.py).
const HW_STOPS = ["economy", "normal", "luxury"];
// A burst of taps becomes one write: the gateway takes a setting once per
// 30 s per register, and each write is a permanent write in the pump.
const SETTING_DEBOUNCE_MS = 1500;

class NibePiSettingsCard extends NibePiCard {
  static cardType = "nibepi-settings-card";
  static defaultIcon = "mdi:tune-variant";
  static perSystem = false;

  static getStubConfig() {
    return {};
  }

  constructor() {
    super();
    this._pending = new Map(); // card key -> value not yet sent
    this._timers = new Map();
    this._sending = new Set();
    this._errors = new Map(); // card key -> message of the failed write
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    // Leaving the page sends what the viewer set, not drops it.
    for (const key of [...this._timers.keys()]) this._send(key);
  }

  defaultTitle() {
    return this.t("set.title");
  }

  getCardSize() {
    return 6;
  }

  watched() {
    const ids = this._ids || {};
    const keys = ["fireplace", "hw_mode", ...HW_FEATURES.map(([f]) => `hw_${f}`), ...HW_STOPS.map((k) => `hw_stop_${k}`)];
    for (const s of this._systems || []) keys.push(sysKey("mode", s), sysKey("strategy", s), ...SETTING_PARTS.map(([k]) => sysKey(k, s)));
    return keys.map((k) => ids[k]).filter(Boolean);
  }

  // A switch as a toggle chip; "" without the entity.
  toggleChip(key, label, icon) {
    const s = this.st(key);
    if (!s) return "";
    const on = s.state === "on";
    return `<button class="chip toggle ${on ? "on" : ""}" ${isMissing(s) ? "disabled" : ""} data-toggle="${esc(key)}" aria-pressed="${on}" title="${esc(
      s.attributes?.friendly_name || label,
    )}"><ha-icon icon="${esc(icon)}"></ha-icon>${esc(label)}</button>`;
  }

  toggleRow(label, chips) {
    const inner = chips.filter(Boolean).join("");
    return inner ? `<div class="chips"><span class="label">${esc(label)}</span>${inner}</div>` : "";
  }

  // The stop temperature's value (a pending one first) and its limits,
  // the neighbours' values included.
  stopModel(name) {
    const key = `hw_stop_${name}`;
    const s = this.st(key);
    if (!s) return null;
    const a = s.attributes || {};
    const value = this._pending.has(key) ? this._pending.get(key) : toNumber(s.state);
    const step = toNumber(a.step) || 0.5;
    let min = toNumber(a.min) ?? -Infinity;
    let max = toNumber(a.max) ?? Infinity;
    const i = HW_STOPS.indexOf(name);
    const at = (n) => {
      const k = `hw_stop_${n}`;
      return this._pending.has(k) ? this._pending.get(k) : toNumber(this.st(k)?.state);
    };
    const lower = i > 0 ? at(HW_STOPS[i - 1]) : null;
    const upper = i < HW_STOPS.length - 1 ? at(HW_STOPS[i + 1]) : null;
    if (lower !== null) min = Math.max(min, lower);
    if (upper !== null) max = Math.min(max, upper);
    return { key, s, value, step, min, max, available: !isMissing(s) && value !== null };
  }

  stepper(name) {
    const m = this.stopModel(name);
    if (!m) return "";
    const label = this.t(`set.stop.${name}`);
    const pending = this._pending.has(m.key) || this._sending.has(m.key);
    const a = m.s.attributes || {};
    let note = "";
    if (pending) note = this.t("set.sending");
    else if (this._errors.has(m.key)) note = this.t("set.failed", { name: label, error: this._errors.get(m.key) });
    else if (a.leased && toNumber(a.pump_value) !== null) note = this.t("set.leased", { value: this.n(a.pump_value) });
    const can = (v) => m.available && v >= m.min - 1e-9 && v <= m.max + 1e-9;
    const btn = (dir, icon, textKey) =>
      `<button class="step" data-step="${esc(m.key)}" data-dir="${dir}" ${can(m.value + dir * m.step) ? "" : "disabled"} aria-label="${esc(
        this.t(textKey, { name: label }),
      )}" title="${esc(this.t(textKey, { name: label }))}"><ha-icon icon="${icon}"></ha-icon></button>`;
    const text = m.available ? `${this.n(m.value)} °C` : "–";
    return `<div class="stepper">
      <span class="label">${esc(label)}</span>
      <div class="ctl">${btn(-1, "mdi:minus", "set.lower")}<span class="value ${pending ? "pending" : ""}" data-more="${esc(
        m.key,
      )}" role="button" tabindex="0">${text}</span>${btn(1, "mdi:plus", "set.raise")}</div>
      ${note ? `<span class="note ${this._errors.has(m.key) && !pending ? "err" : ""}">${esc(note)}</span>` : ""}
    </div>`;
  }

  _onClick(ev) {
    const target = ev.composedPath().find((el) => el.dataset && el.dataset.step);
    if (target) {
      if (!target.disabled) this._step(target.dataset.step, Number(target.dataset.dir));
      return;
    }
    super._onClick(ev);
  }

  _step(key, dir) {
    const name = key.replace(/^hw_stop_/, "");
    const m = this.stopModel(name);
    if (!m || !m.available) return;
    const next = Math.round((m.value + dir * m.step) / m.step) * m.step;
    if (next < m.min - 1e-9 || next > m.max + 1e-9) return;
    this._pending.set(key, next);
    this._errors.delete(key);
    clearTimeout(this._timers.get(key));
    this._timers.set(key, setTimeout(() => this._send(key), SETTING_DEBOUNCE_MS));
    this._render();
  }

  _send(key) {
    clearTimeout(this._timers.get(key));
    this._timers.delete(key);
    if (!this._pending.has(key)) return;
    const value = this._pending.get(key);
    this._pending.delete(key);
    const s = this.st(key);
    if (!s || !this._hass) return;
    if (toNumber(s.state) === value) {
      this._render();
      return;
    }
    this._sending.add(key);
    this._render();
    Promise.resolve(this._hass.callService("number", "set_value", { entity_id: s.entity_id || this._ids[key], value }))
      .catch((err) => this._errors.set(key, err?.message || String(err)))
      .finally(() => {
        this._sending.delete(key);
        this._render();
      });
  }

  renderBody() {
    const systems = (this._systems || []).filter((s) => this.st(sysKey("mode", s)) || this.st(sysKey("strategy", s)));
    const heating = systems
      .map((s) => {
        const parts = this.toggleRow(
          this.t("set.parts"),
          SETTING_PARTS.map(([k, part, icon]) => this.toggleChip(sysKey(k, s), this.t(`set.part.${part}`), icon)),
        );
        return `<div class="section">
          <div class="section-title">${esc(this.t("set.heating", { system: SYSTEM_LABEL(s) }))}</div>
          ${s === systems[0] ? this.fireChip() : ""}
          ${this.chips(sysKey("mode", s), this.t("set.mode"))}
          ${this.chips(sysKey("strategy", s), this.t("set.strategy"))}
          ${parts}
        </div>`;
      })
      .join('<div class="divider"></div>');

    const features = this.toggleRow(
      this.t("set.features"),
      HW_FEATURES.map(([f, icon]) => this.toggleChip(`hw_${f}`, this.t(`set.feature.${f}`), icon)),
    );
    const steppers = HW_STOPS.map((n) => this.stepper(n)).join("");
    const stops = HW_STOPS.map((n) => this.st(`hw_stop_${n}`)).filter(Boolean);
    const unsupported = stops.length && stops.every((x) => x.state === "unavailable") ? `<div class="sub">${esc(this.t("set.unsupported"))}</div>` : "";
    const hwMode = this.chips("hw_mode", this.t("set.mode"));
    const hotWater =
      hwMode || features || steppers
        ? `<div class="section">
          <div class="section-title">${esc(this.t("set.hot_water"))}</div>
          ${hwMode}${features}
          ${steppers ? `<div class="label">${esc(this.t("set.stops"))}</div><div class="steppers">${steppers}</div>${unsupported}` : ""}
        </div>`
        : "";
    if (!heating && !hotWater) return `<div class="content"><div class="empty">${esc(this.t("set.nothing"))}</div></div>`;
    return `<div class="content">${heating}${heating && hotWater ? '<div class="divider"></div>' : ""}${hotWater}</div>`;
  }
}

// --------------------------------------------------------------------------
// Editor (ha-form)
// --------------------------------------------------------------------------

// Editor labels and helper texts: "editor.<field>" and "editor.<field>_help".
const editorText = (lang, name, suffix = "") => {
  const key = `editor.${name}${suffix}`;
  return hasKey(key) ? translate(lang, key) : suffix ? undefined : name;
};

async function ensureHaForm() {
  if (customElements.get("ha-form")) return;
  // ha-form is lazy-loaded by the frontend; creating a built-in card's
  // editor loads it.
  try {
    const helpers = await window.loadCardHelpers?.();
    const card = await helpers?.createCardElement({ type: "entities", entities: [] });
    await card?.constructor?.getConfigElement?.();
  } catch (_err) {
    // the editor falls back to YAML when ha-form never appears
  }
}

async function createEditor(cardClass) {
  await ensureHaForm();
  const editor = document.createElement("nibepi-card-editor");
  const schema = [];
  if (cardClass.perSystem) {
    schema.push({
      name: "system",
      selector: {
        select: {
          mode: "dropdown",
          options: [
            { value: "s1", label: "S1" },
            { value: "s2", label: "S2" },
          ],
        },
      },
    });
  }
  schema.push({ name: "entry_id", selector: { config_entry: { integration: "nibepi" } } });
  schema.push({ name: "title", selector: { text: {} } });
  schema.push(...cardClass.extraSchema());
  editor.schema = schema;
  return editor;
}

class NibePiCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = { ...config };
    this._update();
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }

  _update() {
    if (!this._hass || !this._config) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => editorText(langOf(this._hass), s.name);
      this._form.computeHelper = (s) => editorText(langOf(this._hass), s.name, "_help");
      this._form.addEventListener("value-changed", (ev) => {
        ev.stopPropagation();
        const config = { ...ev.detail.value };
        for (const [k, v] of Object.entries(config)) if (v === "" || v === undefined || v === null) delete config[k];
        this._config = config;
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.schema = this.schema || [];
    this._form.data = this._config;
  }
}

// --------------------------------------------------------------------------
// Registration
// --------------------------------------------------------------------------

const CARDS = [NibePiClimateCard, NibePiPlanCard, NibePiHotWaterCard, NibePiHotWaterGraphCard, NibePiGatewayCard, NibePiSavingsCard, NibePiPumpCard, NibePiSettingsCard];

// The card picker's names and descriptions: there is no hass yet, so the
// page's (or the browser's) language.
const pickerLang = registrationLang();
if (!customElements.get("nibepi-card-editor")) customElements.define("nibepi-card-editor", NibePiCardEditor);
window.customCards = window.customCards || [];
for (const cls of CARDS) {
  if (!customElements.get(cls.cardType)) customElements.define(cls.cardType, cls);
  if (!window.customCards.some((c) => c.type === cls.cardType)) {
    window.customCards.push({
      type: cls.cardType,
      name: translate(pickerLang, `card.${cls.cardType}.name`),
      description: translate(pickerLang, `card.${cls.cardType}.description`),
      preview: true,
      documentationURL: DOCS,
    });
  }
}

console.info(`%c NibePi cards %c ${VERSION} `, "background:#0b6b3a;color:#fff;border-radius:3px 0 0 3px", "background:#555;color:#fff;border-radius:0 3px 3px 0");
