"""The pump's alarm (45001) and "the house is not being heated".

Two warnings for Home Assistant:

**Pump alarm.** 45001 holds the number of the most severe active alarm
(0: none). Many numbers are harmless: 163 in a normal hot water charge,
183 while defrosting, 251 for a minute after a gateway restart (the
gateway resets it). So an alarm is *confirmed*, and warned about, only
after it has been active for a while (``hold_minutes``): 5 min, or 60 min
for the ones NIBE lists as temporary, and never for plain information. A
confirmed alarm clears when 45001 is 0 again.

The names follow NIBE's "Alarm list, NIBE products with Emmy display"
(1747-1) and its November 2018 overview. A number without a name is
shown as the number.

**Not heating.** Alarm or not (a tripped breaker, heating switched off in
the menu, a blocked compressor): the house needs heat and none comes. The
compressor and the electric addition stand still while the supply (BT2)
is ``GAP_ON`` K or more below the pump's own target (43009) for
``STOP_MINUTES``. The target follows the curve and the offset, so a
setback or Away lowers it and a long stop then is no shortfall. In the
history this was tuned on (29 Nov - 5 Dec 2026) no normal stop kept a
shortfall of even 1.5 K for more than 30 min.

- Without 43009 the degree minutes decide (``DM_ON``).
- A start shorter than ``RUN_MINUTES`` does not count as heating: a
  compressor that trips after every start is caught too.
- Only at ``OUTDOOR_MAX`` or colder: above it the pump may have stopped
  heating for the season.
- With a reading missing nothing is known; the gateway sensor tells.

Plain Python, no Home Assistant imports.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Dict, FrozenSet, Optional

from .texts import Msg, msg

REG_ALARM = 45001

ALARM_MINUTES = 5
TEMPORARY_MINUTES = 60

STOP_MINUTES = 60
RUN_MINUTES = 10
GAP_ON = 3.0
GAP_OFF = 1.5
DM_ON = -300.0
OUTDOOR_MAX = 10.0

# -- alarm numbers -----------------------------------------------------------

_SENSORS: Dict[int, str] = {
    1: "BT1", 2: "BT2", 3: "BT3", 6: "BT6", 7: "BT7", 10: "BT10", 11: "BT11", 12: "BT12", 16: "BT16",
    25: "BT25", 27: "BP8", 28: "BT71", 29: "BT29", 31: "BT63", 36: "EP21-BT2", 37: "EP22-BT2", 38: "EP23-BT2",
}
_NAMED: Dict[int, str] = {
    43: "phase_order", 44: "softstart", 45: "phase", 50: "high_pressure", 51: "low_pressure",
    52: "temp_limiter", 53: "level_switch", 54: "motor_protection", 55: "hot_gas", 58: "pressure_switch",
    60: "brine_low", 70: "com_input", 71: "com_base", 72: "com_softstart", 100: "com_inverter",
    145: "phase", 155: "hot_gas", 160: "brine_low", 161: "brine_high", 162: "condenser_out",
    163: "condenser_in", 170: "com_input", 171: "com_base", 172: "com_softstart", 180: "freeze",
    181: "periodic", 182: "load_monitor", 183: "defrosting", 200: "com_inverter", 251: "com_modbus",
    255: "brine_pump", 270: "preheating", 273: "hw_reset", 274: "load_monitor", 275: "load_monitor",
    351: "accuracy", 352: "accuracy", 353: "accuracy", 356: "accuracy", 425: "pressure_switch",
    995: "external", 996: "addition_blocked", 997: "compressor_blocked", 998: "restart",
}
# The inverter's: the even number is the temporary stop, the odd one after
# it the same fault three times in two hours or for an hour.
_INVERTER: Dict[int, str] = {
    420: "com_inverter", 421: "com_inverter", 430: "inv_voltage_high", 431: "inv_voltage_high",
    432: "inv_voltage_low", 433: "inv_voltage_low", 434: "inv_phase", 435: "inv_phase",
    438: "inv_hot", 439: "inv_hot", 440: "inv_current", 441: "inv_current", 442: "inv_hot", 443: "inv_hot",
    446: "inv_phase", 447: "inv_phase", 448: "inv_slow", 449: "inv_slow",
}
_INVERTER_OTHER: FrozenSet[int] = frozenset(
    list(range(201, 206)) + list(range(213, 217)) + [422, 423, 426, 427, 428, 429, 436, 437, 444, 445]
    + list(range(452, 456)) + [460, 461]
)

# Not a fault: never warned about.
INFORMATION: FrozenSet[int] = frozenset([182, 183, 270, 273, 274, 998])
# NIBE lists these as temporary: they clear by themselves.
TEMPORARY: FrozenSet[int] = frozenset(
    list(range(101, 121)) + [140, 141, 142, 145, 150, 155] + list(range(158, 165))
    + list(range(170, 180)) + [180, 181] + list(range(187, 201)) + [202, 207, 213, 214, 215]
    + [245, 247, 250, 251, 252, 257, 282]
)


def alarm_text(code: int) -> Msg:
    """What alarm ``code`` means, as far as NIBE's lists tell."""
    if code in _SENSORS:
        return msg("alarm.sensor", sensor=_SENSORS[code])
    if 101 <= code <= 120:
        return msg("alarm.sensor", sensor="BT%d" % (code - 100))
    if code in (40, 41, 42):
        return msg("alarm.phase_missing", phase=code - 39)
    if code in (140, 141, 142):
        return msg("alarm.phase_missing", phase=code - 139)
    name = _NAMED.get(code) or _INVERTER.get(code)
    if name is None and code in _INVERTER_OTHER:
        name = "inverter"
    return msg("alarm.%s" % (name or "unknown"))


def hold_minutes(code: int) -> Optional[int]:
    """How long the alarm must stay before it is warned about; None: never."""
    if code in INFORMATION:
        return None
    return TEMPORARY_MINUTES if code in TEMPORARY else ALARM_MINUTES


class PumpAlarm:
    def __init__(self) -> None:
        self.code: Optional[int] = None  # as last read; None: not known
        self.since: Optional[datetime] = None  # when that number was first seen
        self.confirmed: Optional[int] = None  # the number warned about

    def update(self, now: datetime, value: Optional[float]) -> bool:
        """One tick; True when the confirmed alarm changed. A missing
        reading keeps what was confirmed."""
        before = self.confirmed
        if value is None:
            self.code = None
            self.since = None
            return False
        code = int(value)
        if code != self.code:
            self.code = code
            self.since = now if code else None
        hold = hold_minutes(code) if code > 0 else None
        if code <= 0:
            self.confirmed = None
        elif hold is None:
            self.confirmed = None
        elif self.confirmed is not None or (self.since is not None and now - self.since >= timedelta(minutes=hold)):
            # Once confirmed, another number is the same trouble going on.
            self.confirmed = code
        return self.confirmed != before

    @property
    def active(self) -> Optional[bool]:
        return None if self.code is None else self.confirmed is not None

    def attributes(self) -> Dict[str, Any]:
        return {
            "code": self.code,
            "text": alarm_text(self.code) if self.code else None,
            "since": self.since.isoformat() if self.since is not None else None,
        }


class NotHeating:
    def __init__(self) -> None:
        self.on = False
        self.known = False
        self.since: Optional[datetime] = None  # when the shortfall began
        self.run_since: Optional[datetime] = None
        self.gap: Optional[float] = None
        self.dm: Optional[float] = None

    def update(
        self,
        now: datetime,
        freq: Optional[float],
        steps: Optional[float],
        supply: Optional[float],
        target: Optional[float],
        dm: Optional[float],
        outdoor: Optional[float],
    ) -> bool:
        """One tick with the current readings (None: missing or stale);
        True when the warning changed. ``steps`` may be missing: a pump
        without an electric addition."""
        before = self.on
        self.gap = target - supply if target is not None and supply is not None else None
        self.dm = dm
        self.known = freq is not None and outdoor is not None and (self.gap is not None or dm is not None)
        if not self.known:
            # Not counted as standing still; a warning given stays.
            self.run_since = None
            if not self.on:
                self.since = None
            return False
        if (freq or 0.0) >= 1.0 or (steps or 0.0) > 0:
            if self.run_since is None:
                self.run_since = now
        else:
            self.run_since = None
        ran = self.run_since is not None and now - self.run_since >= timedelta(minutes=RUN_MINUTES)
        if ran or (outdoor is not None and outdoor > OUTDOOR_MAX) or not self._short(self.since is not None):
            self.on = False
            self.since = None
        else:
            if self.since is None:
                self.since = now
            if now - self.since >= timedelta(minutes=STOP_MINUTES):
                self.on = True
        return self.on != before

    def _short(self, already: bool) -> bool:
        if self.gap is not None:
            return self.gap >= (GAP_OFF if already else GAP_ON)
        return self.dm is not None and self.dm <= DM_ON

    @property
    def active(self) -> Optional[bool]:
        return self.on if self.known else None

    def reason(self) -> Optional[Msg]:
        if not self.on:
            return None
        if self.gap is not None:
            return msg("heating.no_heat", gap=self.gap)
        return msg("heating.no_heat_dm", dm=self.dm if self.dm is not None else 0.0)

    def attributes(self) -> Dict[str, Any]:
        return {
            "reason": self.reason(),
            "since": self.since.isoformat() if self.since is not None else None,
            "supply_shortfall": round(self.gap, 1) if self.gap is not None else None,
            "degree_minutes": self.dm,
        }
