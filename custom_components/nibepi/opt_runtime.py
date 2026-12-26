"""Cost optimiser glue: history, recorder bootstrap, fitting and planning.

The optimiser itself is pure Python (``logic/optimizer``, ``logic/opt*``);
this module only collects its inputs from Home Assistant, runs the heavy
parts in executor jobs and keeps the results for the runtime and the
entities. See docs/optimizer.md in the workspace for the design.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any, Callable, Dict, List, Optional, Tuple

from homeassistant.const import UnitOfTemperature
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_call_later, async_track_time_change
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import TemperatureConverter

from homeassistant.components import mqtt

from .const import (
    DOMAIN,
    HOUSE_EMITTERS,
    METER_SCOPE_HEAT_PUMP,
    METER_SCOPES,
    OPT_COMFORT_ABOVE,
    OPT_COMFORT_BELOW,
    OPT_COMFORT_FLOOR,
    OPT_HOUSE_AREA,
    OPT_HOUSE_CONSTRUCTION,
    OPT_HOUSE_EMITTER,
    OPT_HOUSE_ERA,
    OPT_HOUSE_FLOORS,
    OPT_HOUSE_SENSORS,
    OPT_HW_OPT_FLOOR,
    OPT_INDOOR_ENTITY,
    OPT_METER_ENTITY,
    OPT_METER_SCOPE,
    OPT_OPT_MIN_LEVEL,
    OPT_FIRE_ENTITY,
    OPT_LEARN_STEPS,
    OPT_PRICE_UNIT_FACTOR,
    OPT_SENSOR_TIMEOUT,
    OPT_STORE_SAVE_DELAY,
    OPT_STORE_SAVE_EVERY,
    OPT_STORE_VERSION,
    OPT_WEATHER_ENTITY,
    REG_ADDITION_POWER,
    REG_ADDITION_STEPS,
    REG_BRINE_IN,
    REG_COMPRESSOR_FREQ,
    REG_COMPRESSOR_POWER,
    REG_HEAT_METER,
    REG_HW_METER,
    REG_OUTDOOR,
    REG_PUMP_SPEED,
    REG_RETURN,
    UNKNOWN,
    opt_store_key,
    signal_update,
)
from .logic.curve import TOTAL_LIMIT, CurvePlan, clamp, target_value
from .logic.learnstep import LearnSteps, learning_needed
from .logic.hotwater import START_REGISTERS, STOP_REGISTERS
from .logic.hwcontrol import REG_BT6, REG_BT7, REG_PRIO
from .logic.legionella import REG_LUX_STOP, legionella_pin
from .logic.lease import MODE_OFF
from .logic.indoor import MIN_VALID_INDOOR
from .logic.inputs import Reading, state_timestamp, state_value, to_float, unusable, usable
from .logic.opthistory import (
    BOOTSTRAP_DAYS,
    PRIO_HEAT,
    PRIO_HW,
    RETENTION_DAYS,
    STEP_S,
    group_members,
    is_indoor_column,
    mean_series,
    BinAccumulator,
    SampleLog,
    bin_meter_energy,
    column,
    discovery_device_id,
    gateway_ids,
    import_series,
    meter_kind,
    parse_states,
    register_unique_id,
    retention_start,
)
from .logic import metercorr, optcost
from .logic.applied import HOT_WATER, AppliedLog
from .logic.texts import code_of, msg
from .logic.pump import PRIORITY_VALUES, history_sources, own_unique_id, register_owner
from .logic.optimizer.gate import GateDecision, gate
from .logic.optimizer.meter import UNIT_TO_KW, UNIT_TO_KWH, MeterConfig, MeterReading
from .logic.away import HW_NORMAL as AWAY_HW_NORMAL
from .logic.away import away_comfort
from .logic.optimizer.planner import ComfortSettings, comfort_at
from .logic.optimizer.profile import HouseProfile
from .logic.optrun import (
    PLAN_MAX_UP,
    HeatingInputs,
    HeatingResult,
    Models,
    SystemSetup,
    TankInputs,
    TankResult,
    base_offset,
    comfort_settings,
    fit_all,
    indoor_problem,
    input_problem,
    models_for,
    plan_system,
    plan_tank,
    problem_input,
    profile_confidence,
    scale_prices,
    should_replan,
)
from .logic.optimizer.solar import CONDITION_CLOUD
from .logic.fireplace import FAN_STATES, running_threshold, without_fires
from .logic.power import PowerNow, meter_watts, power_now
from .logic.optwatch import ForecastWatch
from .logic.optstrategy import (
    SOURCE_OPTIMISER,
    SOURCE_RULES,
    STRATEGY_OPTIMISER,
    STRATEGY_RULES,
    STRATEGIES,
    StrategyChoice,
    apply_choice,
    choose_total,
    guard_choice,
    hours_left,
    hw_windows,
    offset_at,
    savings_between,
    time_share,
)

if TYPE_CHECKING:
    from .runtime import NibePiRuntime

_LOGGER = logging.getLogger(__name__)

DISCOVERY_TOPIC = "homeassistant/device/+/config"
BOOTSTRAP_DELAY_S = 60
FIT_DELAY_S = 600  # first fit after start (after the history import)
FIT_TIME = (3, 15)  # nightly, local time
DEFAULT_TARGET = 21.0
PLAN_MINUTES = (0, 15, 30, 45)
FIRST_PLAN_DELAY_S = 90
PLAN_MAX_AGE = timedelta(minutes=40)  # an older plan does not steer
FIRST_PLAN_AFTER = timedelta(seconds=150)  # register values are in by then
FORECAST_MAX_AGE = timedelta(hours=6)
# Live samples: a register value older than this is left out of the bin.
SAMPLE_MAX_AGE_MIN = 30.0
METER_BUFFER = timedelta(hours=2)
SLAB_HISTORY_S = 24 * 3600  # history for the slab temperature of a lagged house

# Shared columns from gateway registers: (column, register, import kind, wanted).
SHARED_SOURCES = (
    ("t_out", REG_OUTDOOR, "mean", None),
    ("bt10", REG_BRINE_IN, "mean", None),
    ("bt6", REG_BT6, "mean", None),
    ("prio_hw", REG_PRIO, "indicator", PRIO_HW),
    ("prio_heat", REG_PRIO, "indicator", PRIO_HEAT),
    ("power_w", REG_COMPRESSOR_POWER, "mean", None),
    ("add_kw", REG_ADDITION_POWER, "mean", None),
    ("freq_hz", REG_COMPRESSOR_FREQ, "mean", None),
    ("bt3", REG_RETURN, "mean", None),
    ("pump_on", REG_PUMP_SPEED, "running", None),
    ("heat_kwh", REG_HEAT_METER, "last", None),
    ("hw_kwh", REG_HW_METER, "last", None),
)


@dataclass(frozen=True)
class ImportItem:
    column: str
    entity_id: Optional[str]
    kind: str
    wanted: Optional[float] = None
    problem: Optional[str] = None
    # Read after ``entity_id``, for the bins it left empty (the gateway's
    # discovered sensor behind the integration's own one).
    fallbacks: Tuple[str, ...] = ()
    # Text state -> number (the own priority sensor's enum states).
    states: Optional[Dict[str, float]] = None

    @property
    def sources(self) -> Tuple[str, ...]:
        return ((self.entity_id,) if self.entity_id else ()) + self.fallbacks


def _tz() -> Any:
    getter = getattr(dt_util, "get_default_time_zone", None)
    return getter() if getter is not None else dt_util.DEFAULT_TIME_ZONE


def _celsius(unit: Optional[str]) -> Optional[Callable[[float], Optional[float]]]:
    if not unit or unit == UnitOfTemperature.CELSIUS:
        return None

    def convert(value: float) -> Optional[float]:
        try:
            return TemperatureConverter.convert(value, unit, UnitOfTemperature.CELSIUS)
        except Exception:  # noqa: BLE001 - unknown unit: drop the value
            return None

    return convert


def _fetch_history(hass: Any, entity_id: str, start: datetime, end: datetime) -> List[Any]:
    """Runs in the recorder's executor: one entity's state changes."""
    from homeassistant.components.recorder import history

    result = history.get_significant_states(
        hass,
        start,
        end,
        [entity_id],
        significant_changes_only=False,
        minimal_response=True,
        no_attributes=True,
        compressed_state_format=True,
    )
    return list(result.get(entity_id, []))


class OptimizerRuntime:
    """Owned by ``NibePiRuntime``; one per config entry."""

    def __init__(self, runtime: "NibePiRuntime") -> None:
        self.rt = runtime
        self.hass = runtime.hass
        self.store: Store = Store(self.hass, OPT_STORE_VERSION, opt_store_key(runtime.entry.entry_id))
        self.log = SampleLog()
        self.acc = BinAccumulator()
        self.loaded = False
        self.meter_buffer: List[MeterReading] = []
        self.meter_config: Optional[MeterConfig] = None
        self.meter_entity: Optional[str] = None
        self.meter_problem: Optional[str] = None
        self.discovery_id: Optional[str] = None
        # Bootstrap: column -> entity id imported; report: column -> text.
        self.imported: Dict[str, str] = {}
        self.bootstrap_report: Dict[str, str] = {}
        self.bootstrap_at: Optional[str] = None
        self.bootstrap_running = False
        self._logged: set = set()
        self._unsubs: List[Callable[[], None]] = []
        self._save_requested: Optional[datetime] = None
        # Fits: the persisted dict (``optrun.fit_all``) and the models built
        # from it per system.
        self.fits: Dict[str, Any] = {}
        self.models: Dict[str, Models] = {}
        self.fit_running = False
        self.fit_error: Optional[str] = None
        # Planning (in memory; replanned every 15 minutes).
        self.strategy: Dict[str, str] = {system: STRATEGY_RULES for system in runtime.systems}
        self.heating: Dict[str, HeatingResult] = {}
        self.tank: Optional[TankResult] = None
        self.gates: Dict[str, Optional[GateDecision]] = {}
        self.choices: Dict[str, StrategyChoice] = {}
        self.plan_running = False
        self.plan_error: Optional[str] = None
        self.last_plan_at: Optional[datetime] = None
        # A plan without a missing input since start: until then a failed
        # plan is retried every minute (``on_tick``).
        self.planned_ok = False
        self._plan_again = False
        self._price_key: Any = None
        # Expected savings today: {"day", "heating": {system: banked}, ...}.
        self.savings: Dict[str, Any] = {}
        self.savings_today: Dict[str, float] = {}
        # The same as if every plan had been applied (shadow mode, closed gate).
        self.savings_if_applied: Dict[str, float] = {}
        # When each plan (a system, or hot water) actually steered the pump:
        # savings and the plan-vs-measured gap only count that time.
        self.applied = AppliedLog()
        self.learn_steps = LearnSteps()
        # The reality check (logic/optwatch.py), the guards' state and the
        # rules' total per system (the planner keeps its range near it).
        self.watch = ForecastWatch()
        self.steering: Dict[str, bool] = {}
        self.last_down: Dict[str, datetime] = {}
        self.rules_total: Dict[str, float] = {}
        self.fire_spans_fitted: Optional[int] = None
        # Heat pump electricity today, measured (heat pump meter) vs planned.
        self.hp_cost: Dict[str, Any] = {}
        # (until epoch, factor): a meter that counted wrong (logic/metercorr.py).
        self.meter_corrections: List[Tuple[float, float]] = []
        self.saved_until: Optional[int] = None

    # -- lifecycle ----------------------------------------------------------

    async def async_start(self) -> None:
        await self._async_load()
        self._unsubs.append(await mqtt.async_subscribe(self.hass, DISCOVERY_TOPIC, self._on_discovery))
        self._unsubs.append(async_at_started(self.hass, self._started))
        self._unsubs.append(
            async_track_time_change(self.hass, self._fit_cb, hour=FIT_TIME[0], minute=FIT_TIME[1], second=0)
        )
        self._unsubs.append(
            async_track_time_change(self.hass, self._plan_cb, minute=list(PLAN_MINUTES), second=30)
        )
        self.refresh_models()

    @callback
    def _started(self, _hass: Any) -> None:
        self._unsubs.append(async_call_later(self.hass, BOOTSTRAP_DELAY_S, self._bootstrap_cb))
        self._unsubs.append(async_call_later(self.hass, FIT_DELAY_S, self._fit_cb))
        # The first plan once the pump's values and the prices are in, not at
        # the next quarter: until then the hot water optimiser holds the tank
        # ("waiting for the plan").
        self._unsubs.append(async_call_later(self.hass, FIRST_PLAN_DELAY_S, self._plan_cb))

    async def async_stop(self) -> None:
        while self._unsubs:
            self._unsubs.pop()()
        if self.loaded:
            await self.store.async_save(self._store_data())

    async def async_options_updated(self) -> None:
        # A new indoor sensor or meter may have history to import.
        self.meter_buffer = []
        self.refresh_models()
        self.request_plan()
        if self.loaded and not self.bootstrap_running:
            self.rt.entry.async_create_background_task(
                self.hass, self._async_import_and_fit(), "nibepi optimiser history import"
            )

    async def _async_import_and_fit(self) -> None:
        await self.async_bootstrap()
        await self.async_fit()

    async def _async_load(self) -> None:
        try:
            data = await self.store.async_load()
        except Exception:  # noqa: BLE001 - a broken file must not stop setup
            _LOGGER.exception("Could not load the optimiser's history; starting empty")
            data = None
        data = data if isinstance(data, dict) else {}
        self.log = SampleLog.from_dict(data.get("log"))
        span = self.log.span()
        # The last bin saved before this start: the history import fills the gap after it.
        self.saved_until = span[1] if span is not None else None
        imported = data.get("imported")
        self.imported = {str(k): str(v) for k, v in imported.items()} if isinstance(imported, dict) else {}
        self.bootstrap_at = data.get("bootstrap_at") if isinstance(data.get("bootstrap_at"), str) else None
        self._load_extra(data)
        self.loaded = True

    def _load_extra(self, data: Dict[str, Any]) -> None:
        fits = data.get("fits")
        self.fits = fits if isinstance(fits, dict) else {}
        savings = data.get("savings")
        self.savings = savings if isinstance(savings, dict) else {}
        hp_cost = data.get("hp_cost")
        self.hp_cost = hp_cost if isinstance(hp_cost, dict) else {}
        self.watch.load(data.get("watch"))
        self.rt.fireplace.load(data.get("fireplace"))
        self.rt.capacity.load(data.get("capacity"))
        manual = data.get("manual_offset")
        for system, sys in self.rt.systems.items():
            sys.manual.load(manual.get(system) if isinstance(manual, dict) else None)
        self.meter_corrections = metercorr.load(data.get("meter_corrections"))

    def _store_data(self) -> Dict[str, Any]:
        return {
            "log": self.log.to_dict(),
            "imported": dict(self.imported),
            "bootstrap_at": self.bootstrap_at,
            "fits": self.fits,
            "savings": self.savings,
            "hp_cost": self.hp_cost,
            "watch": self.watch.to_dict(),
            "fireplace": self.rt.fireplace.to_dict(),
            "capacity": self.rt.capacity.to_dict(),
            "manual_offset": {system: sys.manual.to_dict() for system, sys in self.rt.systems.items()},
            "meter_corrections": [list(c) for c in self.meter_corrections],
        }

    def save_soon(self) -> None:
        """Save within the hour (and always at shutdown)."""
        if not self.loaded:
            return
        now = dt_util.utcnow()
        last = self._save_requested
        if last is not None and (now - last).total_seconds() < OPT_STORE_SAVE_EVERY:
            return
        self._save_requested = now
        self.store.async_delay_save(self._store_data, OPT_STORE_SAVE_DELAY)

    # -- gateway discovery --------------------------------------------------

    @callback
    def _on_discovery(self, msg: Any) -> None:
        device_id = discovery_device_id(msg.payload, self.rt.prefix)
        if device_id and device_id != self.discovery_id:
            _LOGGER.debug("NibePi gateway discovery id %s", device_id)
            self.discovery_id = device_id

    def gateway_entity(self, register: Any) -> Optional[str]:
        """The entity id of the gateway's discovered sensor for ``register``.

        From the gateway's own discovery config when it was seen on MQTT,
        else from the entity registry, when exactly one NibePi gateway's
        sensors are registered.
        """
        registry = er.async_get(self.hass)
        if self.discovery_id:
            ids = [self.discovery_id]
        else:
            ids = sorted(
                gateway_ids(
                    e.unique_id
                    for e in registry.entities.values()
                    if e.platform == "mqtt" and e.domain == "sensor"
                )
            )
        if len(ids) != 1:
            return None
        return registry.async_get_entity_id("sensor", "mqtt", register_unique_id(ids[0], register))

    def own_entity(self, register: Any) -> Optional[str]:
        """The entity id of the integration's own sensor for ``register``
        (logic/pump.py, or the pump offset), unless it is disabled."""
        rt = self.rt
        offsets = {system: sys.registers["offset"] for system, sys in rt.systems.items()}
        owner = register_owner(register, rt.systems, offsets)
        if owner is None:
            return None
        key, system = owner
        registry = er.async_get(self.hass)
        entity_id = registry.async_get_entity_id("sensor", DOMAIN, own_unique_id(rt.entry.entry_id, key, system))
        entry = registry.async_get(entity_id) if entity_id else None
        if entry is None or entry.disabled_by is not None:
            return None
        return entity_id

    def history_sources(self, register: Any) -> Tuple[str, ...]:
        """Where ``register``'s recorder history is: the own sensor, then the
        gateway's discovered one (logic/pump.py ``history_sources``)."""
        return history_sources(self.own_entity(register), self.gateway_entity(register))

    @property
    def meter_scope(self) -> str:
        """What the meter measures: ``heat_pump`` (default) or ``whole_house``."""
        scope = self.rt.opt(OPT_METER_SCOPE)
        return str(scope) if scope in METER_SCOPES else METER_SCOPE_HEAT_PUMP

    # -- live sampling ----------------------------------------------------------

    def _fresh(self, reading: Optional[Reading], now: datetime, timeout: Optional[float] = None) -> Optional[float]:
        if usable(reading, now, timeout if timeout is not None else SAMPLE_MAX_AGE_MIN) is not None:
            return None
        assert reading is not None
        return float(reading.value)

    def _cloud_now(self) -> Optional[float]:
        """Cloud cover 0..1 from the weather entity's condition, for the
        house fit's sun (logic/optimizer/solar.py); None without one."""
        entity_id = self.rt.opt(OPT_WEATHER_ENTITY)
        state = self.hass.states.get(entity_id) if entity_id else None
        if state is None or state.state not in CONDITION_CLOUD:
            return None
        return CONDITION_CLOUD[state.state]

    def _meter_setup(self) -> None:
        """The meter entity and its kind, from the options and its state."""
        entity_id = self.rt.opt(OPT_METER_ENTITY) or None
        if entity_id != self.meter_entity:
            self.meter_buffer = []
            self.meter_config = None
        self.meter_entity = entity_id
        if not entity_id:
            self.meter_config = None
            self.meter_problem = None
            return
        state = self.hass.states.get(entity_id)
        if state is None:
            self.meter_problem = msg("meter.not_found", entity=entity_id)
            return
        kind = meter_kind(
            state.attributes.get("unit_of_measurement"),
            state.attributes.get("device_class"),
            state.attributes.get("state_class"),
        )
        if kind is None:
            self.meter_problem = msg(
                "meter.bad_unit", entity=entity_id, unit=repr(state.attributes.get("unit_of_measurement"))
            )
            self.meter_config = None
            return
        if self.meter_config is None or (self.meter_config.kind, self.meter_config.unit) != kind:
            self.meter_buffer = []
            self.meter_config = MeterConfig(kind[0], kind[1])
        self.meter_problem = None

    def _sample_meter(self, now: datetime) -> None:
        self._meter_setup()
        if self.meter_config is None or not self.meter_entity:
            return
        state = self.hass.states.get(self.meter_entity)
        value = state_value(state.state) if state is not None else None
        if value is not None and state is not None:
            ts = state_timestamp(getattr(state, "last_reported", None), state.last_updated)
            if ts is None or now - ts > self.meter_config.max_hold:
                if self.meter_config.kind == "power":
                    value = None  # a power value this old is not trusted to hold
        self.meter_buffer.append(MeterReading(now, value))
        limit = now - METER_BUFFER
        while self.meter_buffer and self.meter_buffer[0].ts < limit:
            self.meter_buffer.pop(0)

    def sample(self, now: datetime) -> None:
        """Called every tick: add this minute's values to the 10-minute bin."""
        if not self.loaded:
            return
        rt = self.rt
        readings = rt.readings
        values: Dict[str, Optional[float]] = {}
        for name, reg, kind, wanted in SHARED_SOURCES:
            value = self._fresh(readings.get(reg), now)
            if kind == "indicator":
                values[name] = None if value is None else (1.0 if int(value) == wanted else 0.0)
            elif kind == "running":
                values[name] = None if value is None else (1.0 if value > 0 else 0.0)
            else:
                values[name] = value
        timeout = rt.opt(OPT_SENSOR_TIMEOUT)
        for system, sys in rt.systems.items():
            values[column("t_in", system)] = self._fresh(rt._indoor_reading(sys), now, timeout)
            values[column("supply", system)] = self._fresh(readings.get(sys.registers["supply"]), now)
            values[column("offset", system)] = self._fresh(readings.get(sys.registers["offset"]), now)
            values[column("calc_supply", system)] = self._fresh(readings.get(sys.registers["calc_supply"]), now)
        values["cloud"] = self._cloud_now()
        self._sample_meter(now)
        done = self.acc.add(now.timestamp(), values)
        if done is None:
            return
        start, result = done
        if self.meter_config is not None and self.meter_buffer:
            energy = bin_meter_energy(self.meter_buffer, [start], self.meter_config)
            if start in energy:
                result["meter_kwh"] = energy[start]
                self._count_cost(start, energy[start])
        self.log.put(start, result)
        self.log.trim(retention_start(now, RETENTION_DAYS))
        self.save_soon()

    @property
    def measures_heat_pump(self) -> bool:
        return bool(self.meter_entity) and self.meter_scope == METER_SCOPE_HEAT_PUMP

    def power_now(self, now: datetime) -> PowerNow:
        """The heat pump's electricity use now (logic/power.py)."""
        meter_w = None
        config = self.meter_config
        if config is not None and self.measures_heat_pump:
            table = UNIT_TO_KW if config.kind == "power" else UNIT_TO_KWH
            scale = table.get(config.unit.lower())
            if scale is not None:
                meter_w = meter_watts(config.kind, scale, self.meter_buffer, now)
        readings = self.rt.readings
        return power_now(
            meter_w,
            self._fresh(readings.get(REG_COMPRESSOR_POWER), now),
            self._fresh(readings.get(REG_ADDITION_POWER), now),
            self._fresh(readings.get(REG_ADDITION_STEPS), now),
        )

    def _local_day(self, when: datetime) -> str:
        return dt_util.as_local(when).date().isoformat()

    def _count_cost(self, start: int, kwh: float) -> None:
        """A finished bin of a heat pump meter: price it into today's cost."""
        if not self.measures_heat_pump:
            return
        when = datetime.fromtimestamp(start, timezone.utc)
        prices = scale_prices(self.rt.price_slots, self.rt.opt(OPT_PRICE_UNIT_FACTOR))
        price = optcost.price_at(prices, when + timedelta(seconds=STEP_S / 2))
        day = self._local_day(when)
        self.hp_cost = optcost.roll(self.hp_cost, day)
        tally = optcost.bucket(self.hp_cost, day)
        if tally is None:
            return
        share = self.applied.share(self._plan_keys(), when, when + timedelta(seconds=STEP_S))
        optcost.add_measured(tally, kwh, price, applied=share is not None and share >= 0.5)
        if tally is not self.hp_cost:
            optcost.refresh(self.hp_cost)

    # -- bootstrap from the recorder ----------------------------------------

    @callback
    def _bootstrap_cb(self, _now: Any) -> None:
        self.rt.entry.async_create_background_task(
            self.hass, self.async_bootstrap(), "nibepi optimiser history import"
        )

    def _log_once(self, key: str, message: str, *args: Any) -> None:
        if key not in self._logged:
            self._logged.add(key)
            _LOGGER.info(message, *args)

    async def _async_import_item(
        self, item: ImportItem, start: datetime, end: datetime
    ) -> Tuple[int, List[str]]:
        """Import ``item`` over [start, end) into empty bins: (bins added, one report per source)."""
        from homeassistant.components.recorder import get_instance

        # The own sensor first; a fallback only fills the bins left empty.
        report = []
        total = 0

        async def fetch(entity_id: str) -> Tuple[Dict[int, float], int]:
            state = self.hass.states.get(entity_id)
            convert = None
            if item.kind == "mean" and state is not None and state.attributes.get("device_class") == "temperature":
                convert = _celsius(state.attributes.get("unit_of_measurement"))
            rows = await get_instance(self.hass).async_add_executor_job(
                _fetch_history, self.hass, entity_id, start, end
            )
            series = await self.hass.async_add_executor_job(
                import_series,
                rows,
                item.kind,
                start.timestamp(),
                end.timestamp(),
                convert,
                self.meter_config if item.kind == "meter" else None,
                item.wanted,
                item.states,
            )
            if item.column == metercorr.METER_COLUMN:
                # The recorder keeps what a wrongly set meter reported.
                series = metercorr.rescale_series(series, self.meter_corrections)
            return series, len(rows)

        for entity_id in item.sources:
            state = self.hass.states.get(entity_id)
            members = group_members(state.attributes if state is not None else None)
            if members and is_indoor_column(item.column):
                # A sensor group of room thermometers: its members' history
                # reaches back before the group existed; averaged like the group.
                fetched = [await fetch(member) for member in members]
                series = mean_series([one for one, _ in fetched])
                rows_n = sum(n for _, n in fetched)
            else:
                series, rows_n = await fetch(entity_id)
            added = self.log.fill(item.column, series)
            total += added
            report.append("%s: %d of %d bins imported (%d rows)" % (entity_id, added, len(series), rows_n))
        return total, report

    def import_plan(self) -> List[ImportItem]:
        """What to import from the recorder and from which entity."""
        items: List[ImportItem] = []

        def register_item(name: str, reg: int, kind: str, wanted: Optional[float] = None) -> ImportItem:
            sources = self.history_sources(reg)
            if not sources:
                return ImportItem(name, None, kind, wanted, "no own or discovered gateway sensor for register %d" % reg)
            states = PRIORITY_VALUES if reg == REG_PRIO else None
            return ImportItem(name, sources[0], kind, wanted, None, sources[1:], states)

        for name, reg, kind, wanted in SHARED_SOURCES:
            items.append(register_item(name, reg, kind, wanted))
        for system, sys in self.rt.systems.items():
            indoor = self.rt.opt(OPT_INDOOR_ENTITY, system)
            if indoor:
                items.append(ImportItem(column("t_in", system), indoor, "mean"))
            else:
                items.append(register_item(column("t_in", system), sys.registers["indoor"], "mean"))
            items.append(register_item(column("supply", system), sys.registers["supply"], "mean"))
            items.append(register_item(column("offset", system), sys.registers["offset"], "mean"))
            items.append(register_item(column("calc_supply", system), sys.registers["calc_supply"], "mean"))
        self._meter_setup()
        if self.meter_entity:
            problem = self.meter_problem if self.meter_config is None else None
            items.append(ImportItem("meter_kwh", self.meter_entity, "meter", None, problem))
        weather = self.rt.opt(OPT_WEATHER_ENTITY)
        if weather:
            # The condition's history: cloud cover of past days for the sun.
            items.append(ImportItem("cloud", weather, "mean", None, None, (), dict(CONDITION_CLOUD)))
        return items

    async def async_bootstrap(self) -> None:
        """Fill the log from the recorder's last 28 days, once per source.

        Runs at the first start and when an option points a column at a
        new entity. Only bins without a value are filled; values collected
        live always win.
        """
        if self.bootstrap_running or not self.loaded:
            return
        if "recorder" not in self.hass.config.components:
            self._log_once("recorder", "NibePi optimiser: the recorder is not loaded; no history import")
            return
        self.bootstrap_running = True
        try:
            await self._async_bootstrap()
        except Exception:  # noqa: BLE001 - the live history still builds up
            _LOGGER.exception("NibePi optimiser: history import failed")
        finally:
            self.bootstrap_running = False

    async def _async_bootstrap(self) -> None:
        end = dt_util.utcnow()
        start = end - timedelta(days=BOOTSTRAP_DAYS)
        missing = []
        changed = False
        for item in self.import_plan():
            if item.entity_id is None or item.problem:
                self.bootstrap_report[item.column] = "skipped: %s" % (item.problem or "no entity")
                missing.append(item.column)
                continue
            key = ",".join(item.sources)
            previous = self.imported.get(item.column)
            if previous == key:
                continue
            if previous and is_indoor_column(item.column) and previous.split(",")[0] != item.sources[0]:
                # Another room sensor (or a group of them) is another measurement:
                # mixing its level with the old sensor's would bias the house fit.
                dropped = self.log.drop(item.column)
                _LOGGER.info(
                    "NibePi optimiser: indoor sensor for %s changed (%s -> %s); %d bins of the old one dropped",
                    item.column, previous.split(",")[0], item.sources[0], dropped,
                )
            _added, report = await self._async_import_item(item, start, end)
            self.imported[item.column] = key
            self.bootstrap_report[item.column] = "; ".join(report)
            changed = True
        # After a restart: the bins between the last save and the stop (up to an
        # hour of live values) are back from the recorder; live values still win.
        last = self.saved_until
        self.saved_until = None
        if last is not None and last < end.timestamp() - 2 * STEP_S:
            gap_start = datetime.fromtimestamp(last, timezone.utc) - timedelta(hours=1)
            filled = 0
            for item in self.import_plan():
                if item.entity_id is None or item.problem:
                    continue
                added, _report = await self._async_import_item(item, gap_start, end)
                filled += added
            if filled:
                _LOGGER.info("NibePi optimiser: %d bins since %s filled from the recorder", filled, gap_start)
                changed = True
        if missing:
            self._log_once(
                "missing",
                "NibePi optimiser: no recorder history for %s (no own sensor for it, and "
                "no gateway sensor from MQTT discovery). The history builds up from now on.",
                ", ".join(missing),
            )
        if changed:
            self.log.trim(retention_start(end, RETENTION_DAYS))
            self.bootstrap_at = end.isoformat()
            _LOGGER.info(
                "NibePi optimiser: history imported, %d bins of %d min", len(self.log), STEP_S // 60
            )
            await self.store.async_save(self._store_data())

    # -- house profile and fitting --------------------------------------------

    def profile(self, system: str) -> HouseProfile:
        rt = self.rt
        config = self.hass.config
        floors = to_float(str(rt.opt(OPT_HOUSE_FLOORS) or "").replace("_", ".")) or 1.5
        era = rt.opt(OPT_HOUSE_ERA)
        construction = rt.opt(OPT_HOUSE_CONSTRUCTION)
        emitter = rt.opt(OPT_HOUSE_EMITTER)
        sensors = to_float(rt.opt(OPT_HOUSE_SENSORS)) or 1
        sys = rt.systems.get(system)
        # A sensor group as the indoor sensor counts its thermometers.
        indoor = rt.opt(OPT_INDOOR_ENTITY, system) if sys is not None else None
        state = self.hass.states.get(indoor) if indoor else None
        sensors = max(sensors, len(group_members(state.attributes if state is not None else None)))
        target = rt._setpoint(sys) if sys is not None else None
        return HouseProfile(
            floor_area_m2=to_float(rt.opt(OPT_HOUSE_AREA)) or 150.0,
            floors=floors,
            target_temp=target if target is not None else DEFAULT_TARGET,
            era=None if era in (None, UNKNOWN) else str(era),
            construction=None if construction in (None, UNKNOWN) else str(construction),
            indoor_sensors=int(sensors),
            emitter=str(emitter) if emitter in HOUSE_EMITTERS else "floor",
            latitude=config.latitude,
            longitude=config.longitude,
            elevation_m=float(config.elevation or 0),
            time_zone=str(config.time_zone),
        )

    def setup(self, system: str) -> SystemSetup:
        sys = self.rt.systems[system]
        return SystemSetup(system, self.profile(system), self.rt._value(sys.registers["curve"]) or 0.0)

    def refresh_models(self) -> None:
        """Rebuild the models from the stored fits and the current options."""
        models: Dict[str, Models] = {}
        for system in self.rt.systems:
            try:
                models[system] = models_for(self.setup(system), self.fits)
            except Exception:  # noqa: BLE001 - keep the previous models
                _LOGGER.exception("NibePi optimiser: could not build the %s models", system)
                if system in self.models:
                    models[system] = self.models[system]
        self.models = models

    @callback
    def _fit_cb(self, _now: Any) -> None:
        self.rt.entry.async_create_background_task(self.hass, self.async_fit(), "nibepi optimiser fit")

    async def async_fit(self) -> None:
        """Fit all models in an executor job and keep the result."""
        if self.fit_running or not self.loaded:
            return
        self.fit_running = True
        try:
            for _ in range(40):  # the history import may still be running
                if not self.bootstrap_running:
                    break
                await asyncio.sleep(30)
            now = dt_util.utcnow()
            rows = self.log.snapshot(since=now.timestamp() - BOOTSTRAP_DAYS * 86400)
            # Fires near the indoor sensor are not the house: their hours are left out.
            fan = await self._fan_history(now)
            rows, fires = without_fires(rows, list(self.rt.systems), self.rt.fireplace.spans_until(now), fan=fan)
            self.fire_spans_fitted = len(fires)
            setups = [self.setup(system) for system in self.rt.systems]
            fits = await self.hass.async_add_executor_job(fit_all, rows, setups, now, self.meter_scope)
            self.fits = fits
            self.fit_error = None
            self.refresh_models()
            self.request_plan()  # plan with the new models now
            for system, models in self.models.items():
                fit = models.fit
                _LOGGER.info(
                    "NibePi optimiser %s: house model %s (%s, confidence %.2f, sim RMSE %.2f °C, %d h)",
                    system, "fitted" if fit.ok else "prior", fit.reason, fit.confidence, fit.sim_rmse, fit.samples,
                )
            await self.store.async_save(self._store_data())
        except Exception as err:  # noqa: BLE001 - keep the previous fits
            _LOGGER.exception("NibePi optimiser: fitting failed")
            self.fit_error = repr(err)
        finally:
            self.fit_running = False
        async_dispatcher_send(self.hass, signal_update(self.rt.entry.entry_id))

    async def async_rescale_meter(self, factor: float, until: datetime) -> Dict[str, Any]:
        """``nibepi.rescale_meter``: the meter counted ``1/factor`` of the
        real energy until ``until`` (logic/metercorr.py); fix its history,
        today's cost and refit."""
        if factor <= 0:
            raise ValueError("factor must be above 0")
        edge = until.timestamp()
        bins = metercorr.rescale_rows(self.log.rows, edge, factor)
        days: List[str] = []
        if isinstance(self.hp_cost, dict) and self.hp_cost:
            days = metercorr.rescale_tally(self.hp_cost, self._local_day(until), factor)
            optcost.refresh(self.hp_cost)
        self.meter_corrections.append((edge, factor))
        _LOGGER.warning(
            "NibePi optimiser: meter rescaled by %.4g before %s (%d bins, cost days %s); refitting",
            factor, until.isoformat(), bins, ", ".join(days) or "none",
        )
        await self.store.async_save(self._store_data())
        self.rt.entry.async_create_background_task(self.hass, self.async_fit(), "nibepi optimiser refit")
        async_dispatcher_send(self.hass, signal_update(self.rt.entry.entry_id))
        return {"bins": bins, "cost_days": days, "factor": factor, "until": until.isoformat()}

    async def _fan_history(self, now: datetime) -> Optional[List[Tuple[float, Optional[float]]]]:
        """The flue gas fan's recorded states over the fit's window (epoch,
        1/0 or its number), or None without a fan entity or history."""
        entity_id = self.rt.opt(OPT_FIRE_ENTITY)
        if not entity_id:
            return None
        from homeassistant.components.recorder import get_instance

        try:
            raw = await get_instance(self.hass).async_add_executor_job(
                _fetch_history, self.hass, entity_id, now - timedelta(days=BOOTSTRAP_DAYS), now
            )
        except Exception:  # noqa: BLE001 - fit without the fan
            _LOGGER.exception("NibePi optimiser: could not read the flue gas fan's history")
            return None
        convert = None
        state = self.hass.states.get(entity_id)
        if entity_id.startswith("sensor.") and state is not None:
            limit = running_threshold(state.attributes.get("unit_of_measurement"), state.attributes.get("device_class"))
            convert = lambda value: 1.0 if value > limit else 0.0  # noqa: E731
        series = parse_states(raw, convert=convert, states=FAN_STATES)
        return series or None

    # -- strategy and the live gate -------------------------------------------

    def set_strategy(self, system: str, strategy: str) -> None:
        if strategy not in STRATEGIES or self.strategy.get(system) == strategy:
            return
        _LOGGER.info("NibePi %s heating strategy %s -> %s", system, self.strategy.get(system), strategy)
        self.strategy[system] = strategy
        self.rt.end_manual(system)
        self.request_plan()

    def normal_comfort(self, system: str) -> ComfortSettings:
        """The comfort band around the setpoint, as when nobody is away."""
        rt = self.rt
        sys = rt.systems[system]
        target = rt._setpoint(sys)
        models = self.models.get(system)
        return comfort_settings(
            target if target is not None else DEFAULT_TARGET,
            to_float(rt.opt(OPT_COMFORT_BELOW, system)) or 0.0,
            to_float(rt.opt(OPT_COMFORT_ABOVE, system)) or 0.0,
            to_float(rt.opt(OPT_COMFORT_FLOOR, system)) or 1.5,
            models.prior.sensor_margin if models is not None else 0.0,
        )

    def comfort_plan(self, system: str, now: datetime):
        """(band now, band after the return, return time, ramp hours).

        Not away: the normal band, nothing after. Away: the lowered band;
        with preheat and a known return, the normal band from the return,
        ramping over the return lead before it.
        """
        normal = self.normal_comfort(system)
        away = self.rt.away
        if not away.active(now):
            return normal, None, None, 0.0
        settings = self.rt.away_settings()
        lowered = away_comfort(normal, settings.setback_for(away), settings.min_indoor)
        if settings.preheat and away.until is not None:
            return lowered, normal, away.until, settings.return_lead_h
        return lowered, None, None, 0.0

    def comfort(self, system: str, when: Optional[datetime] = None) -> ComfortSettings:
        """The comfort band in force at ``when`` (default now): the gate's
        floor and the band shown on the sensor."""
        when = when or dt_util.utcnow()
        now_band, after, change, ramp = self.comfort_plan(system, when)
        return comfort_at(now_band, after, change, when, ramp)

    def _indoor(self, system: str, now: datetime):
        """(t_in, problem, reason): the indoor temperature for the plans and
        the gate, else None with "missing"/"stale" and the text saying
        which sensor and why (unavailable, stale for how long, ...)."""
        reading, absent, source = self.rt._indoor_check(self.rt.systems[system])
        why = absent if reading is None and absent is not None else unusable(
            reading, now, self.rt.opt(OPT_SENSOR_TIMEOUT), minimum=MIN_VALID_INDOOR
        )
        if why is None:
            assert reading is not None
            # During a fire: the value from before it (logic/fireplace.py).
            return float(self.rt.fireplace.effective(system, float(reading.value))), None, None
        return None, ("stale" if why[0] == "stale" else "missing"), indoor_problem(source, *why)

    def live_gate(self, system: str, now: datetime) -> Optional[GateDecision]:
        """The gate with this minute's indoor temperature and the last plan."""
        models = self.models.get(system)
        if models is None:
            return None
        comfort = self.comfort(system, now)
        t_in, problem, reason = self._indoor(system, now)
        result = self.heating.get(system)
        planned = None
        horizon = 0.0
        if result is not None:
            base = result.base_offset
            if result.plan is not None and now - result.planned_at <= PLAN_MAX_AGE:
                steps = result.plan.plan.steps
                planned = offset_at(steps, now)
                horizon = hours_left(steps, now)
        else:
            t_out = self._fresh(self.rt.readings.get(REG_OUTDOOR), now)
            base = base_offset(models, t_out if t_out is not None else 0.0, comfort.target)
        decision = gate(
            models.fit,
            planned,
            horizon,
            t_in,
            comfort.floor,
            base,
            PLAN_MAX_UP,
            indoor_problem=problem,
            min_level=str(self.rt.opt(OPT_OPT_MIN_LEVEL) or "high"),
            indoor_reason=reason,
        )
        if code_of(decision.reason) == "opt.no_plan" and result is not None:
            why = result.problem or _plan_too_old()
            decision = GateDecision(False, None, msg("opt.no_plan_why", why=why))
        pause = self.watch.paused(system, now)
        if pause is not None and code_of(decision.reason) == "gate.optimiser":
            decision = GateDecision(False, None, msg(
                "gate.paused", until=dt_util.as_local(pause.until).strftime("%H:%M"),
                measured=pause.measured, predicted=pause.predicted,
            ))
        return decision

    def decide(
        self, system: str, now: datetime, rules: CurvePlan, current: Optional[float], active: bool = True
    ) -> CurvePlan:
        """The curve plan for this tick: the rules, or the optimiser's offset.

        ``active``: the system's mode writes to the pump (not shadow/off).
        """
        t_in, _problem, _reason = self._indoor(system, now)
        # The reality check on the plans that steered until this tick.
        if self.watch.check(system, now, t_in, self.steering.get(system, False)) is not None:
            _LOGGER.warning("NibePi optimiser %s: the room fell below the plan's forecast; paused", system)
            self.save_soon()
        self.rules_total[system] = rules.total
        decision = self.live_gate(system, now)
        strategy = self.strategy.get(system, STRATEGY_RULES)
        choice = choose_total(strategy, rules.total, decision)
        models = self.models.get(system)
        choice, last_down = guard_choice(
            choice, rules.total, current, t_in, self.comfort(system, now).lower,
            models.fit.level if models is not None else "low", self.last_down.get(system), now,
            saturated=self.rt.capacity.saturated,
        )
        if last_down is not None:
            self.last_down[system] = last_down
        self.steering[system] = active and choice.source == SOURCE_OPTIMISER
        self.gates[system] = decision
        self.choices[system] = choice
        self.applied.mark(system, now, active and choice.source != SOURCE_RULES)
        if choice.source == SOURCE_RULES and strategy == STRATEGY_OPTIMISER:
            rules = self._learning_step(system, now, rules, current)
        return apply_choice(rules, choice, current)

    def _learning_step(self, system: str, now: datetime, rules: CurvePlan, current: Optional[float]) -> CurvePlan:
        """The rules plan with tonight's learning step (logic/learnstep.py) added
        while the house model is below the gate's level."""
        models = self.models.get(system)
        if models is None or not self.rt.opt(OPT_LEARN_STEPS) or self.rt.fireplace.active:
            return rules
        min_level = str(self.rt.opt(OPT_OPT_MIN_LEVEL) or "high")
        if not learning_needed(models.fit.ok, models.fit.level, min_level):
            return rules
        comfort = self.comfort(system, now)
        t_in, _problem, _reason = self._indoor(system, now)
        step = self.learn_steps.at(system, dt_util.as_local(now), t_in, comfort.lower, comfort.upper)
        if step is None:
            return rules
        total = clamp(rules.total + step.offset, -TOTAL_LIMIT, TOTAL_LIMIT)
        target = target_value(total, current)
        return replace(
            rules,
            total=total,
            target=target,
            write=current is None or target != current,
            components={**rules.components, "learn": step.offset},
            reasons={**rules.reasons, "learn": step.reason},
            inputs_ok={**rules.inputs_ok, "learn": True},
        )

    def mark_hot_water(self, now: datetime, applied: bool) -> None:
        """Whether the hot water controller follows the optimiser's plan this tick."""
        self.applied.mark(HOT_WATER, now, applied)

    def _plan_keys(self) -> List[str]:
        """The plans whose prediction is banked: heating systems and hot water."""
        keys = [system for system, result in self.heating.items() if result.plan is not None]
        if self.tank is not None and self.tank.plan is not None:
            keys.append(HOT_WATER)
        return keys

    def on_tick(self, now: datetime) -> None:
        """Replan when the prices changed, the first time after start, and
        when a plan that failed on a missing input can succeed."""
        started = self.rt.started
        if started is None or now - started < FIRST_PLAN_AFTER:
            return
        slots = self.rt.price_slots
        key = (len(slots), slots[0].start, slots[-1].end) if slots else None
        if self.last_plan_at is None or key != self._price_key:
            self._price_key = key
            self.request_plan()
        elif not self.plan_running and should_replan(
            now, self.last_plan_at, self._inputs_back(now), self.planned_ok, since_start=now - started
        ):
            self.request_plan()

    def _inputs_back(self, now: datetime) -> List[bool]:
        """For each current plan that failed on an input: is it usable now?"""
        out: List[bool] = []
        tank_inputs: Any = False
        failed = [(system, r.problem) for system, r in self.heating.items() if input_problem(r.problem)]
        if self.tank is not None and input_problem(self.tank.problem):
            failed.append((None, self.tank.problem))
        for system, problem in failed:
            kind = problem_input(problem)
            if kind == "indoor":
                out.append(system in self.rt.systems and self._indoor(system, now)[0] is not None)
            elif kind == "prices":
                out.append(any(slot.start <= now < slot.end for slot in self.rt.price_slots))
            else:
                if tank_inputs is False:
                    tank_inputs = self._tank_inputs(now)
                if tank_inputs is None:
                    out.append(False)
                elif kind == "bt6":
                    out.append(tank_inputs.bt6 is not None)
                else:
                    out.append(None not in (tank_inputs.economy_stop, tank_inputs.normal_stop, tank_inputs.lux_stop))
        return out

    # -- planning ----------------------------------------------------------------

    @callback
    def _plan_cb(self, _now: Any) -> None:
        self.request_plan()

    def request_plan(self) -> None:
        if not self.loaded or self.rt.started is None:
            return
        if self.plan_running:
            self._plan_again = True
            return
        self.rt.entry.async_create_background_task(self.hass, self.async_plan(), "nibepi optimiser plan")

    async def async_plan(self) -> None:
        if self.plan_running:
            self._plan_again = True
            return
        self.plan_running = True
        try:
            while True:
                self._plan_again = False
                try:
                    await self._async_plan_once()
                    self.plan_error = None
                except Exception as err:  # noqa: BLE001 - the rules keep running
                    _LOGGER.exception("NibePi optimiser: planning failed")
                    self.plan_error = repr(err)
                self.last_plan_at = dt_util.utcnow()
                if not self._plan_again:
                    break
        finally:
            self.plan_running = False
        async_dispatcher_send(self.hass, signal_update(self.rt.entry.entry_id))

    def _heating_inputs(self, now: datetime) -> List[HeatingInputs]:
        rt = self.rt
        tz = _tz()
        prices = scale_prices(rt.price_slots, rt.opt(OPT_PRICE_UNIT_FACTOR))
        fetched = rt.forecast_fetched
        forecast = list(rt.forecast or []) if fetched is not None and now - fetched <= FORECAST_MAX_AGE else []
        t_out = self._fresh(rt.readings.get(REG_OUTDOOR), now, rt.opt(OPT_SENSOR_TIMEOUT))
        t_brine = self._fresh(rt.readings.get(REG_BRINE_IN), now)
        currency = str(getattr(self.hass.config, "currency", None) or "SEK")
        history = self.log.snapshot(since=now.timestamp() - SLAB_HISTORY_S)
        out = []
        for system, sys in rt.systems.items():
            if sys.mode == MODE_OFF or system not in self.models:
                continue
            t_in, _problem, t_in_problem = self._indoor(system, now)
            current = rt._value(sys.registers["offset"])
            band, after, change, ramp = self.comfort_plan(system, now)
            out.append(
                HeatingInputs(
                    system=system,
                    models=self.models[system],
                    comfort=band,
                    prices=prices,
                    now=now,
                    tz=tz,
                    t_in=t_in,
                    t_out=t_out,
                    forecast=forecast,
                    t_brine=t_brine,
                    current_offset=int(round(current)) if current is not None else None,
                    latitude=self.hass.config.latitude,
                    longitude=self.hass.config.longitude,
                    currency=currency,
                    history=history,
                    comfort_after=after,
                    comfort_change=change,
                    comfort_ramp_h=ramp,
                    t_in_problem=t_in_problem,
                    price_status=rt.price_status,
                    rules_offset=self.rules_total.get(system),
                )
            )
        return out

    def away_blocks_charges(self, now: datetime) -> bool:
        """Away with economy or minimum hot water: no planned charges."""
        return self.rt.away_rules(now) and self.rt.away_settings().hot_water != AWAY_HW_NORMAL

    def _tank_inputs(self, now: datetime) -> Optional[TankInputs]:
        rt = self.rt
        if rt.hotwater.mode == MODE_OFF or self.away_blocks_charges(now):
            return None
        readings = rt.readings
        timeout = rt.opt(OPT_SENSOR_TIMEOUT)

        def value(reg: int) -> Optional[float]:
            return self._fresh(readings.get(reg), now, timeout)

        profile = rt.hotwater.controller.profile
        guard = rt.hotwater.controller.legionella
        lux_held = rt.hotwater.leases.held().get(REG_LUX_STOP, False)
        return TankInputs(
            prices=scale_prices(rt.price_slots, rt.opt(OPT_PRICE_UNIT_FACTOR)),
            now=now,
            tz=_tz(),
            bt6=value(REG_BT6),
            bt7=value(REG_BT7),
            economy_stop=value(STOP_REGISTERS[0]),
            normal_start=value(START_REGISTERS[1]),
            normal_stop=value(STOP_REGISTERS[1]),
            lux_stop=guard.lux_stop(now, value(STOP_REGISTERS[2]), lux_held),
            floor=to_float(rt.opt(OPT_HW_OPT_FLOOR)) or 45.0,
            profile=list(profile.profile),
            confidence=profile_confidence(profile.learned, bool(profile.imported_from)),
            t_brine=self._fresh(readings.get(REG_BRINE_IN), now),
            legionella=legionella_pin(guard.status),
            price_status=rt.price_status,
            charging_now=value(REG_PRIO) == PRIO_HW,
        )

    def hw_plan_windows(self, now: datetime):
        """(windows, None) from a current hot water plan, or (None, why not)."""
        tank = self.tank
        if tank is None:
            return None, msg("opt.not_planned")
        if tank.plan is None:
            return None, tank.problem or msg("opt.no_plan")
        if now - tank.planned_at > PLAN_MAX_AGE:
            return None, _plan_too_old()
        return hw_windows(tank.plan.blocks, now, _tz()), None

    async def _async_plan_once(self) -> None:
        now = dt_util.utcnow()
        self.refresh_models()
        inputs = self._heating_inputs(now)
        tank_inputs = self._tank_inputs(now)
        results, tank = await self.hass.async_add_executor_job(_run_plans, inputs, tank_inputs)
        if tank is None and self.away_blocks_charges(now):
            tank = TankResult(now, problem=msg("away.no_charges"))
        self._book_savings(now, results, tank)
        self.tank = tank
        active = {r.system for r in results}
        for system in list(self.heating):
            if system not in active:
                del self.heating[system]
        for result in results:
            self.heating[result.system] = result
            if result.plan is not None and self.steering.get(result.system):
                self.watch.record(result.system, result.planned_at, result.plan.plan.steps)
        if not any(input_problem(r.problem) for r in results) and not (tank is not None and input_problem(tank.problem)):
            self.planned_ok = True
        self.save_soon()

    # -- expected savings today ------------------------------------------------

    def _book_savings(self, now: datetime, heating: List[HeatingResult], tank: Optional[TankResult]) -> None:
        """Bank what the previous plans expected to save until now; add the
        new plans' share of the rest of today.

        Two tallies: ``savings_today`` counts only the time a plan actually
        steered the pump (``applied``); a plan in shadow mode, behind a
        closed gate or blocked by the pump's settings saves nothing, and the
        rest of today is counted only when the plan is applied now.
        ``savings_if_applied`` counts all of it: what the plans would have
        saved, for judging the optimiser before switching it on."""
        day_start = dt_util.start_of_local_day(dt_util.as_local(now))
        day_end = dt_util.start_of_local_day(dt_util.as_local(now) + timedelta(days=1))
        day = day_start.date().isoformat()
        if self.savings.get("day") != day:
            self.savings = {"day": day}
        elif "if_applied" not in self.savings:
            # Banked before 0.9.4, when every plan counted: hypothetical.
            self.savings = {
                "day": day,
                "if_applied": {
                    "heating": self.savings.get("heating") or {},
                    "hot_water": self.savings.get("hot_water") or 0.0,
                },
            }
        if self.measures_heat_pump:
            self.hp_cost = optcost.roll(self.hp_cost, day)
            # A plan made before midnight: its part up to midnight goes to
            # the previous day, which no booking covers otherwise.
            yesterday_start = dt_util.start_of_local_day(dt_util.as_local(day_start - timedelta(hours=12)))
            yesterday = optcost.bucket(self.hp_cost, yesterday_start.date().isoformat())

            def book(key: str, steps, planned_at: datetime) -> None:
                optcost.add_planned(self.hp_cost, key, *optcost.energy_between(steps, max(planned_at, day_start), now))
                if yesterday is not None and planned_at < day_start:
                    optcost.add_planned(
                        yesterday, key, *optcost.energy_between(steps, max(planned_at, yesterday_start), day_start)
                    )

            for result in heating:
                prev = self.heating.get(result.system)
                if prev is not None and prev.plan is not None:
                    book("heating", prev.plan.plan.steps, prev.planned_at)
                    book("baseline", prev.plan.baseline.steps, prev.planned_at)
            prev_tank = self.tank
            if prev_tank is not None and prev_tank.plan is not None and prev_tank.plan.steps:
                book("hot_water", prev_tank.plan.steps, prev_tank.planned_at)
            optcost.refresh(self.hp_cost)

        def applied_spans(key: str, start: datetime, end: datetime):
            return self.applied.spans(key, start, end)

        def all_spans(key: str, start: datetime, end: datetime):
            return [(start, end)] if end > start else []

        self.savings_today = self._bank(
            self.savings, now, day_start, day_end, heating, tank, applied_spans, self.applied.applied_now
        )
        self.savings_if_applied = self._bank(
            self.savings.setdefault("if_applied", {}), now, day_start, day_end, heating, tank, all_spans,
            lambda key: True,
        )
        self.applied.prune(day_start - timedelta(days=1))

    def _bank(self, store, now, day_start, day_end, heating, tank, spans, applied_now) -> Dict[str, float]:
        """One savings tally: bank the previous plans over ``spans`` into
        ``store`` (``heating`` per system, ``hot_water``), return today's
        expected total per key."""
        banked: Dict[str, float] = store.setdefault("heating", {})
        today: Dict[str, float] = {}
        for result in heating:
            prev = self.heating.get(result.system)
            if prev is not None and prev.plan is not None:
                since = max(prev.planned_at, day_start)
                banked[result.system] = banked.get(result.system, 0.0) + sum(
                    savings_between(prev.plan, a, b) for a, b in spans(result.system, since, now)
                )
            ahead = (
                savings_between(result.plan, now, day_end)
                if result.plan is not None and applied_now(result.system)
                else 0.0
            )
            today[result.system] = banked.get(result.system, 0.0) + ahead
        # Hot water: spread over the plan's span by time.
        prev_tank = self.tank
        hw_banked = float(store.get("hot_water") or 0.0)
        if prev_tank is not None and prev_tank.plan is not None and prev_tank.plan.steps:
            span = (prev_tank.plan.steps[0].start, prev_tank.plan.steps[-1].end)
            since = max(prev_tank.planned_at, day_start)
            hw_banked += prev_tank.plan.savings * sum(
                time_share(a, b, *span) for a, b in spans(HOT_WATER, since, now)
            )
        store["hot_water"] = hw_banked
        if tank is not None and tank.plan is not None and tank.plan.steps and applied_now(HOT_WATER):
            span = (tank.plan.steps[0].start, tank.plan.steps[-1].end)
            today["hot_water"] = hw_banked + tank.plan.savings * time_share(now, day_end, *span)
        elif hw_banked:
            today["hot_water"] = hw_banked
        return today

def _plan_too_old():
    return msg("opt.plan_old", minutes=int(PLAN_MAX_AGE.total_seconds() // 60))


def _run_plans(inputs: List[HeatingInputs], tank: Optional[TankInputs]):
    """Executor job: one plan per system and the hot water plan; a failure
    is that plan's problem."""
    results = []
    for item in inputs:
        try:
            results.append(plan_system(item))
        except Exception as err:  # noqa: BLE001
            _LOGGER.exception("NibePi optimiser: planning %s failed", item.system)
            results.append(HeatingResult(item.system, item.now, 0, problem=msg("common.error", error=repr(err))))
    tank_result = None
    if tank is not None:
        try:
            tank_result = plan_tank(tank)
        except Exception as err:  # noqa: BLE001
            _LOGGER.exception("NibePi optimiser: hot water planning failed")
            tank_result = TankResult(tank.now, problem=msg("common.error", error=repr(err)))
    return results, tank_result
