# NibePi for Home Assistant

A Home Assistant custom integration that controls a Nibe heat pump (built
and tested against an F1255) through a [NibePi](https://github.com/greberg/nibepi-backend)
gateway over MQTT.

The gateway runs on a Raspberry Pi with an RS485 HAT and owns the bus. This
integration runs in Home Assistant, usually on a different machine. It
computes the heating curve offset (register 47011, and 47010 for climate
system 2) from three parts, ported from NibePi's Node-RED controllers:

| Part | What it does | Ported from (`config_node.js`) |
|---|---|---|
| Indoor | Room temperature P-controller: `(setpoint - indoor) * factor` | `runIndoor` |
| Price | Price level (cheap ... very expensive) to offset, with an optional indoor guard | `runPrice`, `priceAdjustCurve`, `optimizeElectricityTrading`, `priceLevelsFromTrades` |
| Weather | Raises or lowers the curve ahead of a forecast temperature change, with optional wind and sun factors | `runWeather`, `checkWind` |

The parts are clamped to ±10 each, summed with the gateway's base
adjustment (`config.home.adjust_sN`), clamped to ±10 and rounded. A new
value is only chosen when the total moves more than 0.75 away from the
current one (`curveAdjust`).

Default mode **shadow**. Separately, it can feed a room temperature to
the pump's virtual RMU40 room unit (see [Room temperature to the
pump](#room-temperature-to-the-pump-rmu40)), control hot water with a
learned draw profile (see [Hot water](#hot-water-and-vv-learning)), and
plan heating and hot water against the electricity price with a learned
model of the house (see [Cost optimiser](#cost-optimiser)).

## Safety model

- **The gateway is the safety boundary.** Home Assistant never writes the
  register directly. In `active` mode it holds it through a *lease*:
  `<prefix>lease/47011/set` with `{"value": -2, "ttl": 900, "owner": "ha"}`.
- The lease is renewed every 5 minutes. If Home Assistant, the broker or the
  network goes away, renewals stop and the gateway restores the register by
  itself when the 15 minute TTL runs out.
- If an input is missing or stale (sensor older than the timeout, no price
  for the current hour, forecast older than 3 hours), that part contributes
  0 and says why. If the tick itself fails, nothing is sent, so the lease
  runs out and the gateway falls back.
- For the first 150 s after start no lease is sent: register values over
  MQTT are not retained, so the first totals would be built from zeros.
- Switching a system to `shadow` or `off`, or removing/reloading the
  integration, releases the lease: the gateway restores the register at
  once. Stopping Home Assistant does **not** release it; a restart within
  15 minutes picks the lease up again.
- After a gateway restart, an active lease becomes a grace lease (owner
  `grace`); the integration takes it over in `active` mode and releases it
  otherwise.
- Rejected lease requests (`error` in `lease/<reg>/state`) are shown on
  the lease sensor; "Heatpump is not ready yet." is retried after a minute,
  other rejections after 5 minutes.

## Modes

Each climate system has a **Mode** select, restored across restarts:

| Mode | Computes | Writes |
|---|---|---|
| `off` | no | no (releases a held lease) |
| `shadow` (default) | yes, shows the planned offset and reasons | never |
| `active` | yes | yes, through the lease |

The **Indoor/Price/Forecast control** switches turn single parts off
(they then contribute 0).

## Installation (HACS)

1. HACS -> Integrations -> menu -> *Custom repositories*, add
   `https://github.com/greberg/nibepi-ha` as an *Integration*.
2. Install **NibePi** and restart Home Assistant.
3. Make sure the MQTT integration is connected to the same broker as the
   gateway.
4. Settings -> Devices & services -> *Add integration* -> **NibePi**.

Manual installation: copy `custom_components/nibepi` into your
configuration's `custom_components` directory.

## Configuration

Setup asks, in this order:

1. A name, the gateway's topic prefix (`config.mqtt.topic`, default
   `nibe/modbus/`) and whether to control climate system 2.
2. The price source: one entry per loaded Tibber integration
   (`Tibber: <name>`), *Price sensor entity (attributes)*, or *None*.
   Then, for Tibber, the home (a list fetched from Tibber, skipped when
   the account has one home; a text field if the list cannot be fetched),
   or, for a price sensor, the sensor.
3. Per climate system: the indoor temperature sensor for the indoor
   component, the room temperature entity for the RMU40 feed (empty =
   the indoor sensor) and the indoor setpoint.
4. The house, for the cost optimiser: heated floor area, floors, building
   era, construction, heat emitters, how many indoor sensors are
   averaged, an optional electricity meter and what it measures, and the
   model confidence the optimiser needs before it may steer (see [House
   profile](#house-profile)).

Everything, including the above, can be changed later in the
integration's **Configure** dialog. Entries set up with an older version
keep working: settings they lack take the defaults below.

Shared:

| Option | Default | Notes |
|---|---|---|
| Sensor timeout | 60 min | 0 disables the check (as `config.home.sensor_timeout`) |
| Keep an offset set on the pump | 6 h | see [Offset changed on the pump](#offset-changed-on-the-pump); 0 puts it back at once |
| Price source | Tibber | a Tibber integration, a price sensor (attributes) or none, see below; none makes the price component contribute 0 |
| Tibber home | - | nickname of the home in the Tibber app; only asked with several homes |
| Price sensor | - | only for the price sensor source |
| Price unit factor | 100 | to öre: 100 for SEK/kWh (Tibber), 1 for öre/kWh |
| Price analysis window | 12 h | `config.price.time` |
| Minimum spread | 20 öre | `config.price.min_spread` |
| Own thresholds | - | both set: replaces the optimiser's level (`verycheap` / `veryexpensive`) |
| Weather entity | - | hourly forecast via `weather.get_forecasts`, refreshed every 30 min |
| Forecast adjust, allow raising/lowering | off, on, on | `forecast_adjust`, `enable_up`, `enable_down` |
| Wind control and factors N/S/W/E | off, 0 | `wind_enable`, `wind_factor_*` |
| Sun factor and values | off, 0 | `sun_enable`, `clear`, `half_clear` |
| House: floor area, floors, era, construction, emitters, sensors | 150 m², 1.5, unknown, unknown, floor heating, 1 | see [House profile](#house-profile); entries from 0.2.0 keep their emitter choice |
| Electricity meter | - | optional power or energy sensor; calibration and the heat pump's cost, never steering |
| The meter measures | the heat pump only | or the whole house |
| Minimum model confidence to steer | high | low / medium / high |
| Learning steps at night | on | +2/-2 offset steps while the house model is below that confidence |
| Optimiser hot water floor (hot water step) | 45 °C | BT6, for the optimiser's tank plan |
| Away: setback, lowest indoor, curve offset, hot water, heat back, return lead | 3 °C, 16 °C, -3, economy, on, 0 h | see [Away mode](#away-mode) |

Per climate system:

| Option | Default | Notes |
|---|---|---|
| Indoor sensor | pump's BT50 | a room temperature sensor such as Netatmo (recommended), see below |
| RMU40 room temperature | the indoor sensor | the entity fed to the pump's RMU40, see below |
| Setpoint | 20.0 °C | or an `input_number`/`number` entity; also the optimiser's target |
| Indoor factor | 2.0 | Nibe's default for menu 1.9.4 |
| Offsets per price level | 0 | `heat_very_cheap_sN` ... `heat_very_expensive_sN` |
| Price guard, margin | off, 0 | `enable_temp_sN`, `temp_low_sN` |
| Forecast hours ahead | 6 | `hours_sN` |
| Comfort band below / above the setpoint | 0.5 / 1.0 °C | cost optimiser; the upper edge is also the [ceiling for price boosts](#price-boost-and-the-room-temperature) |
| Hard floor below the setpoint | 1.5 °C | cost optimiser: below it, heat whatever the price |

The defaults are Node-RED's. When migrating, copy your values from the
gateway's `config.json` (`price`, `weather`, `indoor`, `home` sections).

### Offset changed on the pump

In `active` mode somebody may still change the curve offset on the pump's
display or in myUplink. NibePi notices when the pump reports another
value than the one last written, in two readings at least 90 seconds
apart. The value is then **kept for 6 hours** (an option), and control
goes on after that. Meanwhile:

- *Offset set on the pump* is on, with `value`, `instead_of`, `since` and
  `until` (`last` keeps the latest change), and the Climate card says so;
- *Planned curve offset* shows the value with `source: manual`, and the
  time does not count as steered by the optimiser.

*Resume control* (a button, also on the Climate card) ends it at once. So
does a change of mode, strategy or Away, and the optimiser's comfort
floor when it needs more heat. With 0 hours the change is put back within
a few minutes. A change in `shadow` or `off` mode is left alone.

### Price boost and the room temperature

A positive offset at a cheap price level is held at 0 while the room is at
or above the top of its comfort band (setpoint + *Comfort band above*,
1.0 °C by default), and comes back 0.2 °C below it. More heat would only
make the room too warm. While Away the lowered setpoint counts, and
during a fire the temperature from before it. Lowering at expensive
levels is unaffected, and without a usable indoor temperature the boost
applies as set. The price reason then reads "…, boost held: indoor 22.1
has reached the comfort band's top 22.0"; `held_boost` and
`boost_ceiling` are attributes of *Price offset*.

### Price boost and the compressor's capacity

A positive offset at a cheap price level stores heat only while the
compressor can go faster. When it already runs at its top and the supply
still lags (degree minutes well below zero), a higher offset only digs
the deficit deeper: the pump asks for its electric addition (direct
electricity) and pays the deficit back at full speed after the cheap
hours. So the price component's **boost is held at 0** while

- the priority is heating,
- the compressor frequency is at least 95 % of its top, the highest
  frequency seen in the last 14 days (learned; nothing is held until a
  top of 50 Hz or more has been seen), and
- the degree minutes are at most −300.

It is released when the frequency drops below 85 % of the top or the
degree minutes rise above −150; during a hot water charge the state is
kept. Lowering at expensive levels is unaffected. The price reason then
reads "…, boost held: the compressor is at its top (90 Hz, −800 DM)";
the state is in the diagnostics (`capacity`).

The cost optimiser knows the limit in two ways:

- **In the plan.** Every fit reads the pump's heat output from the whole
  hours at its top frequency without hot water (at least 12 of them; the
  median of the heat meter). Less the share of the time that goes to hot
  water, that is the most heat a plan may count on (`max_heat_kw` on the
  House model sensor, the fit in `max_heat_fit`). A boost beyond it stores
  nothing in the plan, and a cold night is heated for beforehand. Needs
  the heat meter and a single climate system.
- **Live.** While the compressor is held as at its top (the rules above)
  the optimiser may lower the offset but not raise it. Below the comfort
  band or the hard floor, comfort still goes first.

### Prices from Tibber (default)

The official Tibber integration has no price-list attributes; prices are
fetched with its `tibber.get_prices` action.

1. Settings -> Devices & services -> *Add integration* -> **Tibber**, and
   sign in. Do this before adding NibePi, so setup can offer it.
2. In NibePi's setup (or its **Configure** dialog), choose
   `Tibber: <name>`. With several homes on the Tibber account, choose the home
   from the list (with an empty home the first one is used and a warning
   is logged).
3. Keep the price unit factor at 100: Tibber prices are the total
   (energy + tax) in currency/kWh, e.g. SEK/kWh.

`tibber.get_prices` has no option to choose a Tibber account: Home
Assistant's Tibber integration always uses its **first** config entry
(`async_entries("tibber")[0]` in its `services.py`). With more than one
Tibber integration, choosing another one only records your choice; the
flow warns about this, and prices still come from the first. Remove the
other Tibber integration, or add the one you want first.

The action is called for today 00:00 through tomorrow 24:00 local time:
on start, at every new hour, every 15 minutes while no price covers the
current time, and every 15 minutes from 13:00 until tomorrow's prices are
published. Calls run in the background; the tick uses the last good list
for as long as it covers the current hour. Problems (action missing,
timeout, unknown home) show in the *Price level* sensor's `price_status`
attribute and the log, and a missing Tibber integration raises a repair
issue. Tibber returns 15-minute prices; they are averaged into hours as
below.

### Prices from a price sensor

With the source *Price sensor attributes*, the price sensor's attributes
are read every minute. Supported:

- **Nordpool (HACS)**: `raw_today` / `raw_tomorrow`, lists of
  `{start, end, value}`.
- Lists of numbers in `today` / `tomorrow`, spread evenly over the local
  day: 24 hourly, 96 quarter-hour, and 23/25 or 92/100 values on DST days.
- **Tibber style**: any attribute holding a list of `{startsAt, total}`.

Entries configured with a price sensor before the price source option
existed keep using it.

Slots are never assumed to be hourly (Nordic day-ahead prices have been
15-minute since 2025-10-01). As in NibePi, they are averaged into hours
before the level is computed.

### Indoor temperature from Netatmo

A room sensor gives the indoor controller a better value than the pump's
BT50 (or replaces a missing one). With the Netatmo integration set up,
pick the indoor module's temperature sensor (e.g.
`sensor.<room>_temperature`) as *Indoor temperature sensor* for each
climate system. Left empty, the pump's BT50 register is used instead.

Netatmo polls the cloud about every 10 minutes and often reports an
unchanged value, which does not move the entity's `last_updated`. The
sensor timeout is therefore checked against `last_reported` (Home
Assistant 2024.3+), so a steady temperature is not taken for a stale one.
`unavailable` and `unknown` count as missing: the indoor part, and the
price guard that needs it, contribute 0 until the sensor is back.

### Several room sensors

One sensor in one room is the largest source of noise in the house model
(a sunny window, a door left open, cooking). Two to four sensors in the
main rooms, averaged, give the model a much steadier indoor value. Make
the average a Home Assistant **sensor group** (Settings -> Devices &
services -> Helpers -> Create helper -> Group -> Sensor group, type
*Mean*, *Ignore non-numeric* on) and pick the group as *Indoor temperature
sensor*. NibePi then:

- counts its members as the *Indoor sensors averaged* of the house
  profile (two or more halve the safety margin, so confidence comes
  sooner); the option still sets a minimum;
- imports the members' recorder history averaged, so the group's 28 days
  are there even when the group itself is new;
- drops the old indoor sensor's history when the indoor sensor changes:
  another sensor is another measurement, and mixing the two levels would
  bias the fit. The model relearns on the new sensor's (or the members')
  history.

Keep the sensors out of direct sun and away from the heat pump, radiators
and the kitchen.

## Room temperature to the pump (RMU40)

The pump can take the room temperature from an RMU40 room unit. The
gateway emulates one per climate system, and this integration can feed it
any Home Assistant temperature sensor (e.g. Netatmo). The pump then uses
it like its own room sensor: for the display and, if enabled in the pump,
for its room sensor correction of the heating curve.

Turn on the switch **Send room temperature to pump (RMU40)** for the
system (off by default, restored on restart). The temperature comes from
the system's *RMU40 room temperature* entity, or from its *Indoor
temperature sensor* when that is empty. It is independent of the
curve-offset mode: shadow and off do not stop it.

How it is sent: a lease on register 10060 (S1) / 10160 (S2),
`<prefix>lease/10060/set` with `{"value": 21.4, "ttl": 900, "owner": "ha"}`
(°C, one decimal, limits 5..35 °C).

- A change of 0.1 °C or more is sent at once (the gateway writes at most
  once a minute); otherwise the lease is renewed every 5 minutes.
- When the switch is turned off, or the temperature is `unavailable`,
  `unknown`, outside -30..50 °C or older than the sensor timeout (checked
  against `last_reported`, as for the indoor component), the lease is
  released at once. Removing or reloading the integration releases it
  too.
- On release or expiry (Home Assistant gone for 15 minutes) the gateway
  writes the system's room setpoint as the room temperature, so the pump's
  room correction becomes zero instead of acting on an old value.
- Rejections show in the *RMU40 room temperature lease* sensor's `error`
  attribute and the log, e.g. "RMU40 S1 is not connected: enable RMU40
  for climate system 1 in the pump (menu 5.2) and keep
  system.rmu_emulation on". The request is retried after 5 minutes.

In the pump:

1. Menu 5.2 (system settings): enable RMU40 for the climate system.
2. The gateway's `system.rmu_emulation` must stay on.
3. To let the room temperature steer the heating, enable *Use room sensor
   S1* in menu 1.9.4 (register 47394) and set its factor (register 47402);
   S2 likewise.

**Do not correct twice.** The pump's room sensor correction (menu 1.9.4)
and this integration's indoor component both move the heating curve from
the same room temperature. With both on, the correction is applied twice
and the heating overshoots. Use one of them:

- recommended: RMU40 feed on, the pump's room sensor factor set, and the
  **Indoor control** switch off; or
- the indoor component on (curve offset via the lease), and *Use room
  sensor* off in the pump. The RMU40 feed can then stay on for the display
  only.

## Hot water and VV learning

Ported from NibePi's Node-RED VV-AI and hot water nodes; what it does, and
where it deliberately differs, is in [docs/hotwater.md](docs/hotwater.md).
It has its own **Hot water mode** select (`off` / `shadow` (default) /
`active`), separate from the curve-offset modes, and a switch per feature:

| Switch | Default | What it does | Registers |
|---|---|---|---|
| Hot water learning | on | Learns a weekly draw profile from BT6 (in shadow and active) | none |
| Hot water VV-AI control | off | Holds the hot water period at 0 and the comfort mode at economy, and starts charges itself before the learned draws, to the stop temperature of the day's mode; a min-temp floor on BT7 | 47134, 47041, 48132 |
| Hot water automatic luxury | off | A one-time increase when BT6 falls fast | 48132 |
| Hot water priority | off | A one-time increase when BT7 reaches the start temperature | 48132 |
| Hot water comfort mode by price | off | Comfort mode (economy/normal/luxury) per price level | 47041 |

The [legionella guard](#legionella-guard) is an option (on by default),
not a switch: with Hot water mode `active` it runs a legionella cycle
when the pump's own periodic increase has not reached the temperature in
time (47047, 48132, 47134).

Automatic luxury or priority on makes VV-AI control stand aside, as in
Node-RED. One controller owns the hot water registers (and, for the
[legionella guard](#legionella-guard), 47047) and writes them through
leases (`ttl` 900 s, renewed every 5 minutes):

- 48132 temporary lux is leased at 4 only while a charge is wanted, and
  released (the gateway writes 0) when it ends.
- 47134 hot water period is leased at 0 only while VV-AI control is in
  charge; otherwise it is released and the gateway restores the value it
  read before (the baseline). VV-AI control will not start while the
  pump's period reads 0 (the gateway would capture 0 and restore it), nor
  without the stop temperatures, nor with nothing learned and the floor
  off.
- 47041 comfort mode is held at economy while VV-AI control (or the
  optimiser's charges) is in charge: 47134 = 0 only holds hot water back
  while there is heating demand, and without it the pump would start its
  own charges at the comfort mode's start temperature (luxury 46 °C). In
  economy its own start (40 °C) is only a fallback below the floor; the
  integration's charges use temporary lux and heat to the luxury stop.
  This wins over price comfort mode. On release the gateway restores the
  pump's own mode.
- Otherwise 47041 follows price comfort mode, and is released (baseline)
  when the price for the current hour is missing or the level's setting is
  *Unchanged*.
- A stale or missing BT6/BT7 (sensor timeout), a failed tick, mode
  `shadow`/`off`, or unloading the integration releases the leases at
  once. If Home Assistant goes away, they expire after 15 minutes.

Registers read (and added to the gateway's polling): BT7 40013, BT6
40014, prio 43086, 47041, 47134, 48132, the start/stop temperatures
47043-47045 / 47047-47049, and the pump's periodic increase 47046, 47050,
47051.

The learned profile is stored in `.storage/nibepi_vv_profile_<entry id>`
(debounced saves, survives restarts, removed with the integration). Its
168 hours are local wall-clock time (DST-safe). Plans use the configured
price source in its own slot length (15-minute or hourly).

Options (**Configure** -> last step, *Hot water*), with Node-RED's
defaults: learning rate 10, smallest draw 3 °C, day sums for economy /
normal / luxury 1 / 3 / 6 °C, second peak threshold 3 °C, heating window
2 h, heat in the cheapest hours off, price search window 7 h, min-temp
floor on at 35 °C (Node-RED: off), automatic luxury 20 °C within 10
minutes, comfort mode per price level very cheap luxury, cheap normal,
the rest economy.

### Bringing over the Node-RED profile

Node-RED's VV-AI kept what it learned in `/etc/nibepi/vv_ai_profile.json`
inside its container, i.e. in the folder the Pi mounted there (often
`~/nibepi/etc/nibepi/` or `/opt/nibepi/etc/nibepi/`; old bare installs:
`~/.node-red/node_modules/node-red-contrib-nibepi/vv_ai_profile.json`).
Removing the container kept that folder.

1. On the Pi, find the file:

   ```sh
   docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/nibepi"}}{{.Source}}{{end}}{{end}}' nibepi  # if the container still exists
   ls -l ~/nibepi/etc/nibepi/vv_ai_profile.json
   ```

2. Copy it into Home Assistant's configuration directory, e.g. to
   `/config/nibepi/vv_ai_profile.json` (Samba share, or from the Pi with
   `scp ~/nibepi/etc/nibepi/vv_ai_profile.json root@<ha>:/config/nibepi/`
   through the *Terminal & SSH* add-on).
3. Developer tools -> Actions -> **NibePi: Import Node-RED hot water
   profile** (`nibepi.import_vv_profile`) with `path:
   nibepi/vv_ai_profile.json`. The response lists the learned hours; the
   *Hot water next expected draw* sensor shows them in `top_slots`.

Only paths inside the configuration directory are accepted. The import
replaces the current profile; days since Node-RED stopped are not decayed.

### Legionella guard

The F1255 heats the tank to a legionella temperature by itself every few
days: its *periodic increase* (47050 on/off, 47051 interval in days,
47046 stop temperature). The guard makes sure that keeps happening while
NibePi controls hot water, and steps in only when it does not.

- **It watches.** Every time BT7 holds the legionella temperature
  (- 0.5 °C) for 10 minutes counts as a cycle, whoever heated it: the
  pump's periodic increase, a luxury charge or the guard itself. That is
  *Legionella last done*. On the first start it is looked up in the
  recorder's BT7 history (the integration's own *Hot water top (BT7)*
  sensor, merged with the gateway's discovered one when its MQTT
  discovery is on); without one the guard counts from the start of that
  history, or from now.
- **Temperature and interval** come from the pump: 47046 and, when the
  periodic increase is on (47050 = 1), 47051. When they cannot be read,
  or the periodic increase is off, the options are used (60 °C, 14 days).
- **When it steps in.** With the pump's periodic increase on, the pump is
  expected to do it: the guard waits until one day after the pump's own
  run should have happened, so it does not run a redundant cycle just
  before the pump's. With it off, the guard is due one day before the
  interval ends. *Legionella next due* shows that time.
- **Where.** Once due, the cycle is placed in the cheapest 2 h window
  (prices of the configured source, time-weighted) before the deadline
  (one day later); on equal prices a night window wins. Without prices it
  starts at 02:00; with the deadline at hand or passed, at once. The plan
  shows in the sensor's attributes (`planned_start`, `planned_end`,
  `state`: off / disabled / idle / planned / running / done / aborted)
  and as a red block on the hot water card's 24 h strip; the cost
  optimiser treats it as a fixed charge and plans no extra charge right
  before it.
- **The cycle** (Hot water mode `active` only): 47047 (luxury stop
  temperature) is leased at the legionella temperature and 48132 = 4
  (one-time increase) is leased, and the 47134 hold is released so the
  pump can charge. It ends when BT7 has held the temperature for the hold
  time; the leases are released and the gateway restores 47047 to its
  baseline and 48132 to 0. After 4 h without success, or as soon as BT7
  is missing or stale, the cycle is aborted, a repair issue is raised and
  it is retried 12 h later. The cycle comes before every other hot water
  decision (VV-AI, the optimiser, the min-temp floor, Away).
- **Run legionella cycle now** (button) starts one at once; it is refused
  unless Hot water mode is `active` and the guard is on.
- **Shadow mode** shows the plan ("would run now") and writes nothing;
  `off` only keeps watching BT7.
- **Away.** Legionella safety does not pause while away: a due cycle runs
  whatever *Hot water while away* says (with Hot water mode `active`).

Verified by the user on the F1255: a one-time increase (48132 = 4) heats
the tank to the luxury stop temperature 47047. Believed but not verified:
holding the hot water period 47134 at 0 (VV-AI control, optimised charges)
does not block the pump's own periodic increase. If it does, the guard
still catches it one day late. Whether 47047 above the compressor's
maximum is reached depends on the immersion heater being allowed for hot
water.

Options (*Hot water* step): legionella guard on, temperature 60 °C and
interval 14 days (used when the pump's cannot be read or its periodic
increase is off), hold time 10 min, window 2 h, abort after 4 h, start
hour without prices 2.

## Cost optimiser

The cost optimiser plans the curve offset for every price slot ahead (up
to 36 h), and optionally the hot water charges, so that the heat pump
runs when electricity is cheap without the house getting cold. The design
and its evaluation are in the NibePi workspace's `docs/optimizer.md`; the
pure Python core is in `custom_components/nibepi/logic/optimizer/`.

### House profile

The optimiser starts from a small physical model of the house: how fast it
loses heat (W/K), how much heat it stores (kWh/K), how much heat the
emitters give per degree of supply temperature, and gains from people and
sun. The *House* step of the setup and options flow gives the starting
values ("priors"); the optimiser learns the real ones from the history.

| Field | Default | Used for |
|---|---|---|
| Heated floor area | 150 m² | heat loss, stored heat, gains |
| Floors (1, 1.5, 2, 3 or more) | 1.5 | heat loss per m²; one sensor on one floor of a taller house gets a safety margin (0.1-0.3 °C) |
| Built (before 1960 ... 2011 or later, unknown) | unknown | heat loss per m²; unknown gives a wider range |
| Construction (light, medium, heavy, unknown) | unknown | stored heat |
| Heat emitters (radiators, floor heating, both) | floor heating | how slowly the emitters react: the slab's lag (see below) |
| Indoor sensors averaged | 1 | two or more halve the margin |
| Electricity meter | none | calibrates the pump's efficiency; see below |
| The meter measures (the heat pump only, the whole house) | the heat pump only | see below |
| Minimum model confidence to steer | high | the gate, see below |
| Learning steps at night | on | see below |

The location (sun position, design outdoor temperature) and the time zone
are Home Assistant's own (Settings -> System -> General); the step shows
them. The target indoor temperature is the system's **setpoint**, the
same one the indoor component uses, so the rules and the optimiser can't
disagree about it. Around it, per system, the **comfort band** (default
0.5 °C below to 1.0 °C above: no comfort penalty inside it) and the **hard
floor** (default 1.5 °C below the setpoint).

**Floor heating.** The water heats a concrete slab, and the slab heats
the room: an offset change shows up indoors one to six hours later, and
the slab keeps heating after the offset drops. The model therefore has a
second state for floor heating (and both), the slab temperature, which
follows the supply with a lag (prior 3 h for floor heating, 1.5 h for
both, 0.3 h for radiators; the fit learns it) and coasts down slowly when
the compressor idles. The planner then buys heat hours before an
expensive period instead of just before it, and counts what is stored in
the slab.

The return temperature **BT3** (40012) makes the slab visible: while the
floor water circulates, the water comes back from the long floor loops
just above the slab's temperature (slab = BT3 − κ × (BT2 − BT3), κ
learned, typically 0.1-0.4). The fit uses it to learn the slab's lag and
how slowly it coasts (otherwise fixed at 3 × the lag) directly, and the
planner starts from the slab as BT3 shows it. BT3 is only used while the
heating medium pump (GP1, 43437) runs and no hot water is being charged
(BT2/BT3 then show the tank circuit); without pump data (older history)
only while the compressor runs. Without enough BT3 (48 h) the slab is
filtered from BT2 as before.

The meter may be a power sensor (W, kW) or an energy meter counting up
(Wh, kWh, MWh); the kind is taken from its unit and device class. **The
meter measures** says what it covers:

- *The heat pump only* (default): its readings are the heat pump's
  electricity. The compressor's efficiency is calibrated directly against
  them, and the *Heat pump cost today* sensor shows what the heat pump
  really cost against what the plans predicted.
- *The whole house*: the heat pump's share is estimated by regressing the
  meter on the pump's own power estimate, which needs weeks of data; it
  is only used as a check.

Either way the meter is never used to steer.

### History

Every minute the integration reads the indoor sensor, BT1, BT2 (40008 /
40007), the curve offset, brine in (BT10 40015), BT6, the priority
(43086), compressor power (43141) and frequency (43136), the electric
addition (43084), the heat meters (44300 heating, 44298 hot water), the
return BT3 (40012), whether the heating medium pump GP1 runs (43437 > 0)
and the meter, and keeps 10-minute means for 35 days in
`.storage/nibepi_optimizer_<entry id>` (saved hourly and at shutdown).
These registers are added to the gateway's polling.

What survives a restart: the 10-minute history, the fitted models, the
savings and cost tallies (`.storage/nibepi_optimizer_<entry id>`), the
hot water learning profile (`.storage/nibepi_vv_profile_<entry id>`) and
Away (`.storage/nibepi_away_<entry id>`). After an unclean stop (power
cut, crash) up to an hour of history was not saved; at the next start it
is filled from the recorder. Restarting or redeploying the gateway on the
Pi touches none of this: all learning lives in Home Assistant. Home
Assistant backups include `.storage`. Removing the integration and adding
it again starts with a new entry id and empty stores (the models refit
from the recorder's last 28 days, the hot water profile starts over), so
update it in place instead. Not kept: which plan was applied (savings
after a restart count from the restart) and a skipped learning step.

At the first start (and when the indoor sensor or the meter is changed)
it imports the last 28 days from Home Assistant's **recorder**, so the
model can be fitted at once. A register's history is read from the
integration's own sensor for it (BT1, BT6, BT2, BT3, BT50, the priority,
compressor power and frequency, the pump curve offset; see
[Entities](#entities)), which records from the moment 0.7.0 is installed.
The gateway's register sensors, when its MQTT discovery is on
(`NIBEPI_MQTT_DISCOVERY=true`), fill the bins the own sensor has no value
for (the time before it existed) and are the only source for brine in,
the addition, the heat meters and the pump: the gateway publishes
`homeassistant/device/<id>/config` with `<prefix>status` as availability,
and each register sensor has the unique id `<id>_<register>`. A column
with neither, or not recorded, is skipped (logged once, listed in the
diagnostics) and its history builds up live.

### Fitting

Ten minutes after start and every night at 03:15 the models are fitted on
the last 28 days, in the background: the house model (heat loss, emitter
gain, solar and internal gains and, with floor heating, the slab's lag,
chosen from 0.25-10 h by how well each predicts the indoor temperature;
with BT3 also the slab's coasting time, fitted against BT3, and of the
BT3 and the BT2-only fit the one that predicts the indoor temperature
better is kept),
the heat curve (bias, slope, offset gain from BT1, offset and BT2), the
emitter conductance from the heat meter (one climate system only; the
meter is shared) and from it the one the plans use (`emitter_fit.plan`:
the planned heat at the logged offsets equals the heat meter's over the
last 14 days), the floor loop's water flow from the heat meter and
BT2 − BT3 (a check of the slab's coasting time), the compressor's efficiency (Carnot fraction, from the
heat meter and the heat pump meter, or the compressor power with a
whole-house meter) and, with a whole-house meter, the heat pump's share
of it. Solar and internal gains that land just outside their range
(within one range width) are pinned at its edge and the rest refitted; a
fit that is still implausible is rejected and the priors are used. The *House model* sensor
shows the result; its state is the confidence (`prior`, `low`, `medium`,
`high`), from the amount of data, how well the model predicts the indoor
temperature 24 h ahead and how certain the emitter gain is.

The confidence only becomes high with offset movement in the history:
the supply follows the outdoor temperature through the curve, so without
the offset changing, heat loss and emitter gain can't be told apart. The
price and indoor components give some movement, often too little: a
house where the rules hold -1 day after day never learns, and the
optimiser never steers.

**The sun** in the house model is the sun through the windows: a clear
sky gives about as much in November as in June, because the low winter
sun shines straight in (the proxy until 0.17 was the sun on a roof and
forced the solar gain to its maximum in winter). Each day's cloud cover
comes from the weather entity's condition, logged every minute and
imported from its recorder history, so a sunny day and a grey one differ;
without it every day gets an average sky and the sun can't be told from
other daytime gains. A fit made with the old shape is not used: the
models take the prior until the next fit (10 minutes after start).

**A meter that counted wrong**: a pulse meter set to the wrong pulses
per kWh (a Sparsnäs at 1000 imp/kWh on a 400 imp/kWh meter) reports a
fixed fraction of the energy until it is fixed, and so does the
recorder's history of it. Call `nibepi.rescale_meter` once with
`factor` = wrong pulses / right pulses (1000 / 400 = 2.5) and `until` =
when the setting was fixed: the logged meter energy before then, the
cost of today and yesterday (scaled whole) and every meter value later
imported from the recorder for that period are multiplied, and the
models are refitted. The long-term statistics of *Heat pump energy
today* and *Heat pump cost today* (the savings card's sparklines) keep
the old days' figures.

```yaml
action: nibepi.rescale_meter
data:
  factor: 2.5
  until: "2026-11-28 09:30:00"
```

**Learning steps** provide it. With the strategy *Optimiser*, while the
model is below *Minimum model confidence to steer* and the rules steer,
the offset is stepped at night: +2 for 3 hours from 23:00, then -2 for 3
hours (the order alternates night by night), on top of the rules. What the
warm half costs, the cool half saves. A warming step is skipped when the
room is within 0.3 °C of the band's upper edge, a cooling step within
0.3 °C of its lower edge, and without an indoor temperature; a skipped
slot stays skipped until it ends. The climate card shows the step as its
own bar, *Learning*. Once the model reaches the level, the steps stop.
Turn them off in the options (House step).

### How it decides

Every 15 minutes, and on new prices or a mode or strategy change, it
plans in the background:

- **Horizon**: the known prices from the configured price source (15
  minutes or hourly, up to 36 h; averaged to 30 minutes with floor
  heating), the outdoor forecast from the weather entity (shifted to match
  BT1 now), and the sun.
- **Heating**: for each slot the curve offset, within ±3 of the offset
  that would hold the setpoint at the horizon's mean outdoor temperature
  (the *base offset*) and within ±2 (model confidence medium) or ±3
  (high) of what the rules would set now, that minimises electricity cost (price ×
  heat / COP) plus a comfort penalty for leaving the band, and a small
  cost for each change. It stores heat in cheap slots and coasts through
  expensive ones as far as the band allows, and counts the heat left in
  the house at the end. With floor heating it also tracks the slab
  temperature (estimated from the last day's BT2 and indoor history,
  pulled towards BT3 when the fit uses it),
  changes the offset at most once an hour, at a higher cost per change,
  and counts the heat left in the slab. Each block of the plan is explained in a
  sentence, e.g. *"16:00-21:00 offset -3: expensive (2.30 SEK/kWh vs 1.58
  average), coasting on stored heat, indoor 20.6 °C at 21:00"*.
- **Savings** are the plan's cost against holding the base offset on the
  same model, heat left at the end included.
- **Hot water**: charges are planned against a tank model and the draws
  the hot water learning expects, keeping the tank above the optimiser's
  hot water floor (default 45 °C). The tank is planned in BT6 terms but
  taken as at least BT7 − 3 °C: after a shower BT6 at the bottom drops
  20-30 °C while BT7 at the top stays hot, and planned on BT6 alone every
  shower forced a charge at once, at any price. The hot water control's
  BT7 floor still charges at once when the top really runs low.

Without a plan the `problem` attribute says why, e.g. *"indoor sensor
sensor.netatmo is unavailable"*, *"indoor temperature from BT50 is 75
min old (limit 60 min)"* or *"prices end at 23:00"*. A plan that failed
on a missing input (indoor temperature, prices, BT6, stop temperatures)
is made again within a minute of the input coming back; after a restart
it is retried every minute until the first plan succeeds.

### Heating strategy, the gate and shadow comparison

Each system has a **Heating strategy** select:

| Strategy | Curve offset |
|---|---|
| `rules` (default) | the sum of the indoor, price and forecast components, as before |
| `optimiser` | the optimiser's planned offset for the current slot, **instead of** the sum, while the gate passes; otherwise the sum |

The planned offset replaces the whole sum, base adjustment included: the
plan already takes the price, the forecast and the indoor temperature
into account. The gate passes only when the house model is fitted with
at least the configured confidence (default high), the prices cover at
least 6 h, the indoor sensor is fresh and the plan is less than 40 min
old. Whenever the indoor temperature is below the hard floor, the gate
heats at the base offset + 3 whatever the price or the confidence. When
the gate refuses, the rules are used and the *Planned curve offset*
sensor's `strategy_reason` says why.

A model never steers, whatever its confidence, when:

- a parameter sits at its bound (`pinned` on the *House model* sensor):
  the data did not decide it, and the others bent around it. The level
  shows as `low`, and the night learning steps resume;
- its neutral offset disagrees with history (`neutral_check`): over the
  last 14 days, on days when the room ended where it started, the mean
  offset is what held it; when the model's offset for the same days is
  more than 1.5 steps off, it is biased;
- it was wrong while steering: when the room stays 0.3 °C or more below
  what the plan made two hours earlier predicted, for 30 minutes, the
  optimiser pauses for 12 hours (kept over a restart) and the rules steer.

While it steers, its offset is guarded: at most 2 steps (medium) or 3
(high) from what the rules would set now; with the room below the
comfort band never colder than the rules; and lowered at most one step
per 15 minutes (raised at once). The `strategy_reason` names the guard
that held it.

The **Mode** select still decides whether anything is written: optimiser
in `shadow` mode only computes and shows, and the lease, its TTL and the
gateway's fall-back work as before.

The plan is computed whatever the strategy, so it can be compared with
the rules in shadow mode: *Optimiser plan* (the planned offset now) next
to *Planned curve offset* (what would be written) and the price/indoor
offsets, *Expected savings today*, and in the *Optimiser plan*
attributes the predicted indoor temperature for the next 24 h, to set
against the measured one. With a heat pump meter, *Heat pump cost today*
sets the measured cost against what the plans predicted for the same
hours; in shadow mode the pump follows the rules, so the gap includes the
difference between the strategies, in active mode it is the model's
error.

### Fireplace

A fire near the indoor sensor makes the whole house look warm: the rules
and the RMU40 feed (which the pump uses the same way) would lower the
heat, the rooms away from the fire would cool, and the house model would
learn the fire as sun or internal gains. The **Fireplace** switch (and a
chip on the climate and settings cards) tells NibePi a fire burns; with
*Detect a fire in the fireplace* on (the house step of the options,
default on) a room rising 0.5 °C within 30 minutes counts as one too.

While the fire burns, and in its afterglow until the room is back within
0.2 °C of where it was (at most 8 h), the indoor temperature for control
(rules, RMU40 feed when it is the same sensor, optimiser) is the value
from before the fire, so the heat pump keeps heating the rest of the
house; a room colder than that is seen as it is. The switch turns itself
off after 4 h (then the afterglow runs); a detected fire is over an hour
after the room stopped rising. Fire hours are left out of the house
model's history, also fires detected in the history from before. The
learning steps pause during a fire. The switch's attributes show the
phase (burning/afterglow), whether it was detected, the temperature held
and the number of fires in the last 30 days. Turning the switch off during
the afterglow ends it (the chip shows *End afterglow*): for a room that is
warm for another reason, or a wrong detection.

With a **flue gas fan** (rökgasfläkt) entity (*Flue gas fan* in the house
step: a binary sensor, switch, input boolean or fan that is on while the
fan runs, or a sensor: a flue temperature above 50 °C, a fan power above
5 W, or another number such as its speed above 0), the fan replaces the
temperature detection: the fire burns while the fan runs. The fan cycles
with the fire, so a stop shorter than 45 minutes is the same fire; after
a longer one the afterglow runs as above, from when the fan stopped. An
unknown or unavailable fan state falls back to the detection (when on),
and so does a fan that has reported running for 12 h straight (a wrong
or stuck signal; the switch's attributes show `fan_stuck`) until it
reports stopped.
Before each fit, the fan's recorded history marks the fires, each
extended by its afterglow in the indoor series (until the room is back
within 0.2 °C of the value before, at most 8 h); the temperature
detection only covers the time before the fan's history begins (the
recorder keeps 10 days by default, the fit uses 28). The chip says
"Fire burning (flue fan)".

### When to switch to the optimiser

1. Leave the strategy at `rules` and the mode as it is for at least two
   weeks, with the price component on, so the history has offset
   movement.
2. Wait for *House model* to show `high`, with `sim_rmse` (the model's
   24 h indoor prediction error) around 0.25 °C or less.
3. For a few days, compare *Optimiser plan*'s `plan_24h` predicted indoor
   temperature with the real one; expect them within about 0.3 °C, and
   *Expected savings today*'s `if_applied` (what the plans would have
   saved) above 0 on most days.
4. Set the strategy to `optimiser` (with the mode `active`). Watch the
   indoor temperature for a week; if it often goes under the band, widen
   the band or raise the setpoint, or go back to `rules`. With a heat
   pump meter, *Heat pump cost today*'s `cost_vs_predicted_pct` now
   measures the energy model: a day-after-day gap of more than about
   15 % means the efficiency or the emitter fit is off. (It is only given
   when the plans steered the pump for at least 90 % of the measured
   time, `plan_applied_share`; before that it would compare the plan with
   what the rules did.)

### Hot water charges

The switch **Optimise hot water charges** (off by default) lets the
optimiser's charge blocks replace the VV-AI plan's heating windows in the
hot water controller, which stays the one owner of 47134 and 48132: the
hot water period is held at 0, a block starts a charge with temporary lux
and ends when BT7 reaches its target (the normal or luxury stop
temperature), and the BT7 min-temp floor still applies. Automatic luxury
or hot water priority on still make it stand aside. Without a current
plan (BT6 or the stop temperatures missing, no prices) the VV-AI plan is
used when *VV-AI control* is on; otherwise hot water is left to the pump.
As before, nothing is written unless the **Hot water mode** is `active`.

### Optimiser entities

Per system:

- `select` Heating strategy (`rules` / `optimiser`)
- `sensor` Optimiser plan: the planned offset now; attributes `plan_24h`
  (`[time, offset, predicted indoor, start]` at each change and every
  hour; `time` is local "HH:MM", `start` the ISO timestamp), `comfort`
  (`target`, `lower`, `upper`, `floor`: the band the plan keeps indoor in),
  `explanation`, `summary`, `expected_cost`, `baseline_cost`, `savings`,
  `savings_pct`, `gate` (use, offset, reason, reason_code), `applied`,
  `strategy`, `model_confidence`, `base_offset`, `planned_at`, `problem`,
  `problem_code`,
  `slab_temp` (floor heating: the slab temperature the plan starts from,
  comparable with BT3), `slab_state` (the planner's slab state, which
  settles at the supply) and `slab_source` (`bt3`, `bt2`, or `settled`
  without history)
- `sensor` House model (`prior` / `low` / `medium` / `high`): `a`, `b`,
  `c`, `d`, `time_constant_h`, `emitter`, `emitter_lag_h`,
  `slab_coast_h` (`slab_coast_fitted`: from BT3, else 3 × the lag),
  `slab_coupling_per_h` (indoor °C/h per K of slab over room),
  `bt3_used`, `return_kappa` (κ), `slab_temperature` and `slab_source`
  (the slab now), `slab_fit_source`, `bt3_fit` and `loop_fit` (the BT3
  slab fit and the loop flow, unrecorded), `slab_capacity_kwh_per_k`,
  `planner` (`lagged` / `one_node`), `heat_loss_w_per_k`,
  `capacity_kwh_per_k`,
  `emitter_kw_per_k`, `carnot_eta`, `max_heat_kw` (None: no limit known),
  `max_heat_fit`, `confidence`, `sim_rmse`,
  `rel_se_b`, `data_hours`, `last_fit`, the fits of the emitter,
  efficiency and meter (`meter_share`: the regressed share, or with a heat
  pump meter its ratio to the pump's own power estimate), and the
  history's size

Shared:

- `sensor` Expected savings today (the price currency): what the plans
  expect to save today against the base offset, heating per system and
  hot water as attributes. It is an expectation from the model, not a
  measurement, and counts only the time a plan actually steered the pump:
  in shadow mode, with the gate closed (low model confidence, missing
  inputs) or with a hot water plan blocked by the pump's settings it stays
  at 0. `applied` says per plan whether it steers the pump now;
  `if_applied` is what the plans would have saved had they all been
  applied.
- `sensor` Heat pump cost today (the price currency), with a heat pump
  meter only: the meter's kWh priced per slot; attributes `kwh`,
  `predicted_cost`, `predicted_kwh`, `predicted_heating_cost`,
  `predicted_hot_water_cost`, `baseline_heating_cost`,
  `cost_vs_predicted_pct` (only when the plans steered the pump for at
  least 90 % of the measured time), `plan_applied_share`,
  `hours_measured`, `unpriced_kwh` and `yesterday` (with its `kwh`).
- `sensor` Heat pump energy today (kWh), with a heat pump meter only: the
  same meter's kWh since midnight, a daily total, so the statistics (and
  the cost card's sparkline) give the energy per day.

  Both are daily totals (state class `total`, reset at local midnight),
  so the long-term statistics give the savings and the cost per day.
- `sensor` Hot water optimiser plan: when the next planned charge starts;
  attributes `blocks` (next 24 h; `start`/`end` local "HH:MM",
  `start_at`/`end_at` ISO timestamps), `next_target`, `savings`, `min_temp`,
  `enabled`, `in_use`, `problem`, `problem_code`
- `switch` Optimise hot water charges

Long attributes (plans, explanations, fits) are not recorded in the
history database.

## Away mode

Away (vacation) mode lowers the heating while nobody is home. It is one
state for the whole entry (both climate systems and hot water), kept
across restarts:

- the **Away** switch turns it on without an end and off again; this is
  what an alarm automation toggles;
- the **`nibepi.set_away`** action turns it on or off and can give the
  expected return (`until`, when Away ends by itself; empty or in the past
  means no end) and a setback for this trip (`setback`, °C);
- the **Away until** sensor shows the return time (unknown without one).

```yaml
# The alarm knows when nobody is home.
automation:
  - alias: "Heat pump away when the alarm is armed away"
    triggers:
      - trigger: state
        entity_id: alarm_control_panel.house
        to: armed_away
    actions:
      - action: switch.turn_on
        target:
          entity_id: switch.nibe_f1255_away
  - alias: "Heat pump home when the alarm is disarmed"
    triggers:
      - trigger: state
        entity_id: alarm_control_panel.house
        to: disarmed
    actions:
      - action: switch.turn_off
        target:
          entity_id: switch.nibe_f1255_away

# A trip with a known return: back to normal (and warm) by then.
action: nibepi.set_away
data:
  enabled: true
  until: "2026-12-27 18:00:00"
  setback: 4
```

What it does (options under **Configure**, last step *Away*):

| Option | Default | Effect |
|---|---|---|
| Setback | 3 °C | the setpoint (and the optimiser's target) is lowered by this while away; `set_away` can override it |
| Lowest indoor temperature | 16 °C | absolute floor: the lowered target and the optimiser's hard floor never go below it |
| Curve offset without indoor control | -3 | rules strategy only, see below |
| Hot water while away | economy | `economy` / `normal` / `minimum`, see below |
| Heat back before the return | on | optimiser: plan so the house is at the normal target at `until` |
| Return lead | 0 h | rules and hot water go back to normal this long before `until`; the optimiser ramps its band over it |

- **Rules strategy.** The indoor component and the price guard work on
  the lowered setpoint (20 °C - 3 = 17 °C), so the curve goes down until
  the house is there and holds it. When the indoor component cannot
  steer (switched off, or its sensor is missing or stale) a fixed **away**
  component (-3) lowers the curve instead; while the indoor component is
  active the away component is 0, so the setback is never applied twice.
  The component shows in *Planned curve offset* (`components.away`,
  `reasons.away`) and as a bar in the climate card. Without a return time
  the rules simply go back to normal when Away is switched off; with one,
  at `until` (minus the return lead).
- **Cost optimiser.** The comfort target, the band's lower edge and the
  hard floor move down by the setback (the floor never below the lowest
  indoor temperature), and the gate's "below the floor: heat" rule uses
  the lowered floor. Warmer than the lowered target is only paid for in
  energy: the plan may still store heat in cheap hours. With a known
  return and *Heat back before the return* on, the plan holds the lowered
  band until `until` and the normal band from then on, so it heats back
  ahead of time; a floor-heated house needs many hours for 3 °C (in the
  tests about 16 h at -6 °C), so the return should be set a day ahead.
  While it heats back, *Expected savings* can be negative: the baseline
  holds the lowered base offset until the return and would come home to
  a cold house.
- **Hot water.** `economy`: comfort mode economy (47041 = 0), no VV-AI or
  optimiser charges, no automatic luxury or priority boosts; VV-AI
  control releases 47134, so the pump makes hot water itself in economy
  mode, including its own periodic increase (legionella); the min-temp
  floor still starts a one-time increase if BT7 falls under it.
  `normal`: unchanged. `minimum`: where VV-AI control (or optimised
  charges) is on and allowed to hold 47134 at 0, it keeps doing so and
  only the min-temp floor heats; otherwise as economy. It never takes
  47134 when VV-AI control is off, so it does not stop the pump's
  periodic increase where it was not already stopped. A due
  [legionella cycle](#legionella-guard) runs in every choice.
- **Learning.** VV learning neither learns nor decays while away: no
  draws are expected, and the days away must not fade the profile.

**Away does not change the modes.** It changes what is planned; what is
written still depends on *Mode* (per system) and *Hot water mode*. In
`shadow` the planned values show the setback but nothing reaches the
pump; the climate and hot water cards then show a warning ("Away is on
but heating mode S1 is shadow: nothing is written to the pump").

## Cards

The integration ships eight custom cards for your own dashboards; nothing
to install besides the integration. Edit a dashboard -> **Add card** ->
search for **NibePi**: each card shows a preview, and its editor has the
options below (or switch it to YAML). The cards follow your theme, light
or dark, and each viewer's language (the profile's): Swedish or English
(any other language shows English), with the profile's number and time
format (decimal comma, 12/24 h). The reasons, the plan's problem, summary
and explanation and the Gateway hint follow the viewer's language too:
the cards render them from the entities' `i18n` attribute, so a Swedish
profile shows Swedish texts on a server set to English (see
[Entities](#entities)).

Options common to all cards:

- `system`: `s1` (default) or `s2`, for the per-system cards
- `entry_id`: only with more than one NibePi integration
- `title`: replaces the card's title; `title: ""` hides the header

**Climate** (per system): indoor (big) and the target, outdoor (BT1),
the pump's curve offset against the planned one and its source (rules or
optimiser) with the strategy's reason, the indoor, price and forecast
parts as bars (or, with the optimiser, its offset against what the rules
would do), an **Away** chip (tap to toggle; shows the return time, and
the target shows the lowered and the normal value while away), and the
strategy and mode as buttons. Alerts show only when something is wrong:
gateway offline, a [pump alarm or no heating](#warnings), the curve lease in error, the house model at prior/low
confidence while the optimiser is selected, the RMU40 feed on without an
active lease, Away on while the mode is not `active`. Tap a value for its history; switching a
mode to `active` asks first.

```yaml
type: custom:nibepi-climate-card
system: s1
```

**Optimiser plan** (per system): the next `hours` (default 24) of the
optimiser's plan as a chart: the planned offset as steps (right axis), the
predicted indoor temperature in its comfort band (left axis; the band
steps up at the return when Away has one) and the price level as coloured
columns (green cheap, red expensive). Hover (on a
computer) for the values. Below it the plan's summary, the expected
savings, the plan's cost against the baseline and the explanation.

```yaml
type: custom:nibepi-plan-card
system: s1
hours: 24
```

**Hot water**: BT7 and BT6, the planned action and each feature's reason,
the next expected draw (with the profile's confidence), the next charge
(the optimiser's when it is in use, else VV-AI's), a 24 h strip of the
VV-AI windows, the optimiser's charges and a planned legionella cycle,
the legionella guard (last done and by whom, next due or the planned
window, running), the Away chip (with a warning when Away changes hot
water but the hot water mode is not `active`), the hot water mode, and the
state of the 47041, 47134, 48132 and 47047 leases as dots.

```yaml
type: custom:nibepi-hotwater-card
```

**Hot water history**: BT7 and BT6 over the last `history_hours` (default
24, from the recorder's history, refreshed every 5 minutes and live in
between), with reference lines for the min-temp floor, the pump's normal
and luxury stop temperatures and the legionella temperature, red shading
where the pump made hot water (the *Priority* sensor), the lowest BT7 and
the hours of hot water production, and the next `ahead_hours` (default 6,
0 for history only) with the planned charges and legionella cycle.

```yaml
type: custom:nibepi-hotwater-graph-card
history_hours: 24
ahead_hours: 6
```

**Gateway**: online and version, core state, last data from the pump,
raw writes (`raw_set`), bus errors per minute (the *Bus errors*
sensor), the last message, every lease with its state, value and time
left (curve offset and RMU40 per system, the hot water registers) and
errors, and the RMU40 feed per system; at the bottom the gateway's and
the integration's versions ("Gateway v2.0.0 (build 20261017-87eb233) ·
Integration v0.6.0"). `status_url` adds a link to the gateway's status
page.

```yaml
type: custom:nibepi-gateway-card
status_url: http://nibepi.local:8080
```

**Cost and savings**: the heat pump's power now (*Heat pump power now*),
its cost today (with a heat pump meter) and the optimiser's expected savings today (only while it steers the
pump; otherwise the card says so and shows what its plans would have
saved), the predicted cost so far and the gap (or that the plan was not
steering), yesterday's cost and savings, and 7-day sparklines of both from
the long-term statistics (left out until there are two days).

```yaml
type: custom:nibepi-savings-card
```

**Heat pump**: power now (from the meter, else the pump's own estimate;
the card says which), the compressor's frequency and input power, the
degree minutes, the electric addition (kW, with "6 steps on", or "asked
for, blocked" when 43084 asks for power while no step is on), the
priority, and the counters: compressor hours (of which hot water),
compressor starts (with the mean minutes per start) and the addition's
hours. Tap a value for its history.

```yaml
type: custom:nibepi-pump-card
```

**Settings**: the integration's settings (the configuration entities)
in the cards' design, in one place. Per system the mode and the
strategy as buttons and the indoor, price and forecast parts and the
RMU40 feed as toggles; for hot water its mode, its features (learning,
VV-AI, automatic luxury, priority, comfort by price, optimiser) as
toggles, and the pump's stop temperatures (economy, normal, luxury)
with − and + buttons. The buttons keep economy ≤ normal ≤ luxury, and a
quick series of taps is sent as one write after 1.5 s (each is a
permanent write in the pump; the gateway takes one per register every
30 s). While a lease holds a stop temperature (luxury during a
legionella cycle), the card shows the setting and the pump's current
value under it. A refused write shows its reason under the value.
Switching a mode to `active` asks first. Tap a temperature for its
history.

```yaml
type: custom:nibepi-settings-card
```

The cards find the entities through the Gateway entity's `entities`
attribute (see [Entities](#entities)), so renamed entities keep working;
keep the Gateway entity enabled. Outdoor, BT7, BT6, BT50 and the bus
errors come from the integration's own pump sensors: the gateway's MQTT
discovery is not needed (since 0.7.0). With one of them disabled, the
gateway's discovered sensor for the register is used instead, when there
is one.

**After an update** the browser may keep the old cards: reload with
Ctrl+F5 (Cmd+Shift+R), or in the app clear the frontend cache (Settings ->
Companion app -> Debugging -> Reset frontend cache).

### Tiles

The entities work as built-in tile cards too, with state icons. Useful
ones:

- *Planned curve offset S1*, *Pump curve offset S1*, *Optimiser plan S1*
- *Heating strategy S1* and *Mode S1* (add the *Select options* feature)
- *Price level*
- *Hot water planned action*, *Hot water next expected draw*, *Hot water
  optimiser plan* (the next charge), *Hot water mode*
- *Expected savings today*, *Heat pump cost today* (also as a statistics
  graph: they are daily totals)
- *Gateway*

## Warnings

Two `binary_sensor`s (device class problem) that also raise a repair
issue (Settings → System → Repairs) and an alert on the Climate card:

- **Pump alarm**: the pump's alarm number (45001). On after 5 minutes, or
  60 minutes for the alarms NIBE lists as temporary (163 in a hot water
  charge, 251 after a gateway restart, ...), never for information such as
  defrosting. The attributes `code`, `text` and `since` show the number at
  once. The names follow NIBE's alarm lists for its F series; the pump's
  display is what counts. NibePi does not reset the alarm (the gateway
  resets 251 only).
- **Not heating**: heat is needed and none is made, alarm or not. The
  compressor and the electric addition stand still while the supply (BT2)
  is at least 3 K below the pump's calculated supply for 60 minutes (or,
  without that value, the degree minutes are at −300 or lower), at 10 °C
  outdoors or colder. A setback or Away lowers the calculated supply, so
  their long stops do not count. Attributes: `reason`, `since`,
  `supply_shortfall` (K), `degree_minutes`. Clears when the compressor or
  the addition has run for 10 minutes.

Without fresh values from the pump both are unknown: watch the Gateway
sensor too. A notification to your phone (use your own entity ids and
notify action):

```yaml
automation:
  - alias: "Heat pump warning"
    triggers:
      - trigger: state
        entity_id:
          - binary_sensor.nibe_f1255_pump_alarm
          - binary_sensor.nibe_f1255_not_heating
        to: "on"
      - trigger: state
        entity_id: binary_sensor.nibe_f1255_gateway
        to: "off"
        for: "00:15:00"
    actions:
      - action: notify.mobile_app_your_phone
        data:
          title: "{{ trigger.to_state.name }}"
          message: >-
            {{ trigger.to_state.attributes.get('code') or '' }}
            {{ trigger.to_state.attributes.get('text')
               or trigger.to_state.attributes.get('reason')
               or trigger.to_state.state }}
```

## Diagnostics

Settings -> Devices & services -> NibePi -> menu -> **Download
diagnostics** gives a JSON file with the options (Tibber home and location
redacted), the register readings, each system's components, rules sum,
strategy choice, gate and leases, the hot water decision and leases, and
the optimiser's profile, fits, models, plans, savings and history
coverage, including what the recorder import found. Attach it when
reporting a problem.

## Entities

The texts in the attributes (reasons, the plan's explanation, summary
and problem, the legionella state, the Gateway hint) follow Home
Assistant's server language (Settings → System → General): Swedish for
`sv`, English otherwise, with a decimal comma in Swedish. A changed
language shows from the next update (within a minute). The same texts
are also in an `i18n` attribute as codes and parameters (`{"problem":
{"c": "opt.indoor_unavailable", "p": {"source": "sensor.netatmo"}}}`,
not recorded): the cards render them in each viewer's own language. For
automations, match the
codes rather than the texts: `strategy_reason_code`, `reason_codes`
(per component or hot water feature), `reason_code`, `problem_code`,
`price_status_code` and `last_result_code`; the codes are listed in
`custom_components/nibepi/logic/texts.py`. Diagnostics and the log stay
English.

Per system (`S1`, `S2`):

- `select` Mode
- `select` Heating strategy (see [Cost optimiser](#cost-optimiser))
- `switch` Indoor control, Price control, Forecast control
- `switch` Send room temperature to pump (RMU40), off by default
- `sensor` Planned curve offset (attributes: strategy, source, strategy_reason,
  strategy_reason_code, rules_total, total, components, reasons,
  reason_codes, inputs_ok, base_adjust, away, last_tick, healthy,
  last_action)
- `sensor` Indoor offset, Price offset, Forecast offset (attributes: reason,
  reason_code and inputs)
- `sensor` Pump curve offset (47011/47010 as last read)
- `sensor` Lease (active / grace / restoring / inactive / error; attributes:
  expires, owner, written, baseline, error, last_state_received). It shows
  `inactive` with `last_state_received: null` until the gateway has
  published a state for the register, which happens only after the first
  lease was taken (never in shadow mode).
- `sensor` RMU40 room temperature lease (same states and attributes, plus
  feed_enabled, source_entity, room_temperature, reason, reason_code,
  last_action)
- `sensor` Optimiser plan, House model (see [Optimiser
  entities](#optimiser-entities))

Away: `switch` Away (attributes: until, since, setback, min_indoor,
hot_water, preheat, return_lead_h, rules_away, targets per system, modes,
hw_mode), `sensor` Away until (timestamp), action `nibepi.set_away`
(`enabled`, `until`, `setback`, `config_entry_id`); see [Away
mode](#away-mode).

Shared: `sensor` Price level (attributes: price_ore, hour_start, levels,
price_source, price_status, price_status_code, and for Tibber tibber_home and
prices_fetched), `binary_sensor` Gateway (online/offline, see below), `binary_sensor` Pump
alarm and Not heating (see [Warnings](#warnings)),
`sensor` Expected savings today, Heat pump cost today and Hot water optimiser plan (see
[Optimiser entities](#optimiser-entities)), and the diagnostic `sensor`
Gateway version (the gateway's `version` from `gateway/state`, unknown
until one arrives; attributes: build (the image's build id, date and
backend commit), core, integration_version).

The device page (Settings → Devices → NibePi) shows both versions as its
firmware: "gateway 2.0.0 (20261017-87eb233), integration 0.6.0", updated
when the gateway reports a new version.

Pump values (read-only, from the register values the integration already
receives; the registers are added to the gateway's polling):

- `sensor` Outdoor temperature (BT1) 40004, Hot water top (BT7) 40013,
  Hot water charging (BT6) 40014, Return temperature (BT3) 40012 (°C)
- per system: `sensor` Supply temperature (BT2) S1 / S2 (40008 / 40007)
  and Room temperature (BT50) S1 / S2 (40033 / 40032), °C
- `sensor` Degree minutes 43005 (DM), Compressor frequency 43136 (Hz),
  Compressor power 43141 (W)
- `sensor` Priority 43086 (off / hot_water / heating / pool / pool_2 /
  transfer / cooling; unknown for another value)
- `sensor` Electric addition power 43084 (kW; the power the pump's
  controller asks of the addition, **also while the addition is
  blocked**), Electric addition steps 43091 (steps actually switched on)
  and Electric addition hours 43081 (total hours; grows only while the
  addition heats)
- `sensor` Compressor starts 43416, Compressor hours 43420 and
  Compressor hours, hot water 43424 (h)
- `sensor` Heat pump power now (W): the heat pump meter's power (a power
  sensor, or an energy sensor's rate over the last 15 minutes) when the
  meter scope is the heat pump; else compressor power 43141 plus the
  addition 43084 while its steps (43091) are on. Attributes `source`
  (`meter` / `pump`), `compressor_w`, `addition_w`
- diagnostic `sensor` Bus errors (errors per minute from the gateway's
  `<prefix>bus_health`: CHKSUM frames plus reads without a reply;
  attributes ok, chksum, no_respond)

Each has the attribute `register`. They are **unavailable** until a value
has arrived and when the last one is more than 60 minutes old: the
gateway sends every polled register on each poll (and the integration
asks again for one without a value for 30 minutes), so an old value means
the gateway or the bus is down, and it is not shown or recorded as
current. A BT50 without a connected sensor shows whatever the pump
reports for it; disable the entity.

Hot water:

- `select` Hot water mode
- `switch` Hot water learning, VV-AI control, automatic luxury, priority,
  comfort mode by price, optimise hot water charges
- `number` Hot water stop temperature economy (47049, 35–55 °C), normal
  (47048, 40–60 °C) and luxury (47047, 45–65 °C): the pump's own settings,
  changed for good through the gateway's settings channel (not a lease, so
  they stay when Home Assistant stops). They must stay economy ≤ normal ≤
  luxury. During a legionella cycle 47047 shows the value it returns to
  (attribute `pump_value`: what the pump holds now), and a change is
  written when the cycle ends. Unavailable until the gateway supports
  settings (build `e19a814` or later). Attributes: register, leased,
  pump_value, last_result.
- `sensor` Hot water planned action (off / fault / idle / heat_now /
  block / economy / normal / luxury / legionella; attributes: reasons per feature,
  reason_codes, targets per register, next_heat_start, closed_until, plan_24h, inputs,
  last_actions)
- `sensor` Hot water next expected draw (timestamp; attributes:
  confidence (the hour's learned value relative to the largest), slot,
  expected_drop, learned_draws, last_learned, last_event, day_sums,
  top_slots, imported_from, profile)
- `sensor` Hot water comfort mode lease (47041), Hot water period lease
  (47134), Temporary lux lease (48132), Luxury stop temperature lease
  (47047), as the lease sensors above
- `sensor` Legionella last done (timestamp; attributes: by (`pump`, `ha`,
  `history`), temperature, hold_since) and Legionella next due (timestamp;
  attributes: state, reason, reason_code, temperature, temperature_source,
  interval_days, interval_source, pump_periodic, deadline, planned_start,
  planned_end, placed_by, running_since, timeout_at, last_result (text),
  last_result_code (`done`, `cancelled`, `aborted: timeout`, `aborted: BT7
  missing or stale`), last_result_at, retry_after); see [Legionella guard](#legionella-guard)
- `button` Run legionella cycle now
- per system: `binary_sensor` Offset set on the pump, `button` Resume
  control (see [Offset changed on the pump](#offset-changed-on-the-pump))

The Gateway sensor is on when `<prefix>status` says `online` or a live
`gateway/state` arrived in the last 3 minutes, and off when the status
says `offline`. When nothing has arrived 120 s after setup it turns off
and a warning is logged once. Its attributes `status_topic`,
`last_status`, `last_message_at` and, while no status was received,
`hint` help find out why: usually the gateway is not running, or is
connected to another broker or with another topic prefix. Its `entities`
attribute (not recorded) maps keys to entity ids for the
[cards](#cards): the integration's entities by translation key
(`planned_offset_s1`, `price_level`), among them the pump sensors
(`outdoor`, `bt7_hw_top`, `bt6_hw_load`, `bt50_s1`, `supply_s1`,
`degree_minutes`, `bus_health`, ...; for one that is disabled, the
gateway's discovered sensor for the register, if any) and `indoor_s1` /
`indoor_s2`, the indoor sensor the integration uses.

## Going live

The NibePi gateway (`ghcr.io/greberg/nibepi-gateway`, installed on the Pi
with `pi/install.sh` from
[nibepi-docker](https://github.com/greberg/nibepi-docker)) replaces the old
Node-RED NibePi. Until this integration runs in `active` mode, the pump runs
on its own heat curve with no price, indoor or weather adjustment.

Leases move registers, not controllers: 47011 is the sum of indoor, price
and weather, so all three are controlled together.

1. Install the gateway on the Pi, pointing it at the same MQTT broker as
   Home Assistant.
2. Install this integration in `shadow` mode. Enter your settings (price
   level offsets, setpoint, weather); the old values are still in the
   Pi's `config.json` under `price`, `indoor` and `weather` for reference.
3. Watch *Planned curve offset* and its parts for a few days.
4. Switch the system to `active`, and check that the lease sensor shows
   an active lease.
5. Optionally set the gateway's `NIBEPI_RAW_SET=none`, so only leases can
   write to the pump.

Hot water starts the same way: `shadow`, watch *Hot water planned action*
for a few days, then `active`.
The Node-RED version of NibePi is kept under the `nodered-final` tag of
the NibePi repositories.

## Development

The control logic in `custom_components/nibepi/logic/` is plain Python with
no Home Assistant imports; each module's docstring says which Node-RED
function it ports and where it deliberately differs.

```sh
python3 -m unittest discover -s tests
node --test tests/js/*.test.mjs   # the cards (frontend/nibepi-core.js, nibepi-i18n.js)
```

The cards are plain ES modules in `custom_components/nibepi/frontend/`
with no build step: `nibepi-core.js` holds the entity resolution and data
shaping (unit tested), `nibepi-i18n.js` the English and Swedish texts
and the locale formatting (a key missing in Swedish shows the English
text), `nibepi-cards.js` the elements.
The texts the integration writes in its attributes are in
`logic/texts.py`, English and Swedish per code; a test checks that both
have every code with the same placeholders. The cards render them with a
copy, `frontend/nibepi-texts.js`, generated with
`python3 tools/gen_texts_js.py` (also `tests/js/texts-parity.json`,
Python's rendering of every code, which the JS tests compare with);
rerun it after changing a text, a test fails until you do.

## License

MIT, see [LICENSE](LICENSE).
