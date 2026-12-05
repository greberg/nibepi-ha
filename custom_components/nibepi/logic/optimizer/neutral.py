"""Check a fitted house model against the offsets that actually held the room.

The fit judges itself on how well it replays the past (``sim_rmse``), and
a model whose parameters bent around each other can replay the past well
and still put the offset that holds the target several steps off: on
13 Nov a "medium" model said -5 holds 21 °C at 7 °C outside, while -1 to
-2 had held it for weeks, and -5/-6 let the room fall 1.2 °C overnight.
The planner then plans around that wrong neutral offset.

This check needs no model of its own. Over whole days (24 h, so day and
night, sun and the slab's lag average out) in which the indoor
temperature ended where it started (within ``MAX_DRIFT``), the mean
offset was what held the mean indoor temperature at the mean outdoor
temperature. The model's neutral offset for the same day is compared
with it; the mean difference over the days is the model's bias in
offset steps. Beyond ``MAX_BIAS`` the model may show, never steer.

Replay (since 0.19.3). With the logged samples the model is run through
each day on the real BT2, hot water charges (the floor coasts) and
compressor stops included, and ``replay_delta`` finds how much warmer
(or colder) the supply would have had to be for the model's mean room to
match the measured one. That, over the curve's gain, is the model's bias
for the day. The steady formula alone (``model_neutral``) assumes the
floor is heated without pause: on 5 Dec, with a fifth of each day spent
on hot water, it said -1.6 where +0.3 held the room, while the replay
put the model within half a step.

The same days give the ``drive`` factor: the share of BT2's lift over
the room that acts as a steady supply (``steady_supply`` over the BT2
that held the room in the replay). The planner heats without pause too,
so its curve is scaled by it (``drive_curve``).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from dataclasses import replace
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from .heatcurve import HeatCurve
from .house import HW_SHARE, HouseModel, HouseSample, LagStep, slab_filter
from .solar import DEFAULT_CLOUD, solar_proxy

DAY_S = 86400
STEP_S = 600
MAX_DAYS = 14
MIN_DAYS = 3
MIN_COVERAGE = 0.8  # share of a day's bins with indoor, outdoor and offset
MAX_DRIFT = 0.3  # °C between the first and the last hour of a day
MAX_BIAS = 1.5  # offset steps
EDGE_BINS = 6  # an hour at either end for the drift
MAX_GAP_S = 1800  # a replayed day needs samples at least this often
DELTA_RANGE = 15.0  # °C searched for the replay's supply shift
DRIVE_RANGE = (0.6, 1.1)  # plausible drive factors


@dataclass(frozen=True)
class NeutralCheck:
    ok: bool  # False: the model is biased (or nothing to tell: see ``days``)
    days: int
    model: Optional[float] = None  # mean neutral offset by the model
    actual: Optional[float] = None  # mean offset that held the room
    bias: Optional[float] = None  # model - actual, offset steps
    replayed: int = 0  # days judged by replay (the rest by the steady formula)
    drive: Optional[float] = None  # steady supply's lift / BT2's lift (None: no replayed day)

    def as_dict(self) -> Dict[str, Any]:
        def r(v: Optional[float]) -> Optional[float]:
            return round(v, 2) if v is not None else None

        return {"ok": self.ok, "days": self.days, "model": r(self.model), "actual": r(self.actual),
                "bias": r(self.bias), "replayed": self.replayed, "drive": r(self.drive)}


def drive_curve(curve: HeatCurve, drive: float) -> HeatCurve:
    """``curve`` with its lift over the room reference scaled by ``drive``."""
    return replace(
        curve,
        bias=curve.bias * drive,
        slope_per_curve=curve.slope_per_curve * drive,
        offset_gain=curve.gain * drive,
    )


def _replay_mean(house: HouseModel, day: Sequence[HouseSample], t_f0: Optional[float], delta: float) -> float:
    """Mean modelled minus mean measured indoor over ``day``, BT2 shifted by ``delta``."""
    t = day[0].t_in
    t_f = t_f0
    lag = LagStep(house, (day[1].ts - day[0].ts).total_seconds() / 3600.0) if house.lagged else None
    err = 0.0
    for prev, s in zip(day, day[1:]):
        hours = (s.ts - prev.ts).total_seconds() / 3600.0
        free = house.a * prev.t_out + house.c * prev.solar + house.d
        heats = prev.hw < HW_SHARE
        if lag is not None and t_f is not None:
            if abs(hours - lag.hours) > 1e-6:
                lag = LagStep(house, hours)
            if heats:
                t, t_f, _ = lag.step(t, t_f, free, prev.t_supply + delta)
            else:
                t, t_f = lag.coast(t, t_f, free)
        else:
            t = house.step(t, prev.t_out, prev.t_supply + delta if heats else t, prev.solar, hours)
        err += t - s.t_in
    return err / (len(day) - 1)


def replay_delta(house: HouseModel, day: Sequence[HouseSample], t_f0: Optional[float]) -> Optional[float]:
    """The BT2 shift (°C, in the hours without hot water) that makes the
    model's mean indoor over ``day`` match the measured one; None when
    the range does not hold it."""
    lo, hi = -DELTA_RANGE, DELTA_RANGE
    if _replay_mean(house, day, t_f0, lo) > 0 or _replay_mean(house, day, t_f0, hi) < 0:
        return None
    for _ in range(30):
        mid = 0.5 * (lo + hi)
        if _replay_mean(house, day, t_f0, mid) > 0:
            hi = mid
        else:
            lo = mid
    return 0.5 * (lo + hi)


def _day_samples(
    samples: Sequence[HouseSample], slab: Sequence[Optional[float]], lo: int, hi: int
) -> Tuple[List[HouseSample], Optional[float]]:
    """The samples in [lo, hi) and the slab state at the first; [] when gappy."""
    idx = [i for i, s in enumerate(samples) if lo <= s.ts.timestamp() < hi]
    if len(idx) < MIN_COVERAGE * DAY_S / STEP_S:
        return [], None
    day = [samples[i] for i in idx]
    stamps = [s.ts.timestamp() for s in day]
    if stamps[0] - lo > MAX_GAP_S or hi - stamps[-1] > MAX_GAP_S + STEP_S:
        return [], None
    if any(b - a > MAX_GAP_S for a, b in zip(stamps, stamps[1:])):
        return [], None
    return day, slab[idx[0]] if slab else None


def model_neutral(house: HouseModel, curve: HeatCurve, t_in: float, t_out: float, solar: float = 0.0) -> float:
    """The offset (unrounded, unclamped) that holds ``t_in`` by the model."""
    return curve.offset_for_supply(t_out, house.steady_supply(t_in, t_out, solar))


def check_neutral(
    rows: Mapping[int, Mapping[str, float]],
    system: str,
    house: HouseModel,
    curve: HeatCurve,
    latitude: Optional[float] = None,
    longitude: Optional[float] = None,
    end: Optional[int] = None,
    samples: Optional[Sequence[HouseSample]] = None,
) -> NeutralCheck:
    """``rows``: the history bins (start -> column values). Passes (ok)
    with fewer than ``MIN_DAYS`` steady days: nothing to tell then.
    ``samples``: the house fit's samples (``house_samples``) for the
    replay; without them, or on a gappy day, the steady formula."""
    t_in_key, offset_key = "%s_t_in" % system, "%s_offset" % system
    starts = sorted(rows)
    if not starts:
        return NeutralCheck(True, 0)
    last = (end if end is not None else starts[-1] + STEP_S)
    model_sum = actual_sum = 0.0
    days = replayed = 0
    lifts: List[Tuple[float, float]] = []
    slab: List[Optional[float]] = []
    if samples and house.lagged:
        slab = slab_filter(samples, house.tau_f, house.drain_h)
    for k in range(MAX_DAYS):
        hi = last - k * DAY_S
        lo = hi - DAY_S
        day = [(t, rows[t]) for t in range(lo - lo % STEP_S, hi, STEP_S)
               if t >= lo and t in rows and t_in_key in rows[t] and "t_out" in rows[t] and offset_key in rows[t]]
        if len(day) < MIN_COVERAGE * DAY_S / STEP_S:
            continue
        first = [v[t_in_key] for _, v in day[:EDGE_BINS]]
        final = [v[t_in_key] for _, v in day[-EDGE_BINS:]]
        if abs(sum(final) / len(final) - sum(first) / len(first)) > MAX_DRIFT:
            continue
        n = len(day)
        t_in = sum(v[t_in_key] for _, v in day) / n
        t_out = sum(v["t_out"] for _, v in day) / n
        offset = sum(v[offset_key] for _, v in day) / n
        solar = 0.0
        if latitude is not None and longitude is not None:
            solar = sum(
                solar_proxy(datetime.fromtimestamp(t + STEP_S / 2, timezone.utc), latitude, longitude,
                            v.get("cloud", DEFAULT_CLOUD))
                for t, v in day
            ) / n
        delta = None
        if samples:
            day_s, t_f0 = _day_samples(samples, slab, lo, hi)
            if day_s and (t_f0 is not None or not house.lagged):
                delta = replay_delta(house, day_s, t_f0)
        if delta is None:
            model_sum += model_neutral(house, curve, t_in, t_out, solar)
        else:
            model_sum += offset + delta / curve.gain
            replayed += 1
            heated = [s.t_supply for s in day_s if s.hw < HW_SHARE]
            if heated:
                lift = sum(heated) / len(heated) + delta - t_in
                need = house.steady_supply(t_in, t_out, solar) - t_in
                if lift > 1.0:
                    lifts.append((need, lift))
        actual_sum += offset
        days += 1
    drive = None
    if lifts:
        drive = sum(n for n, _ in lifts) / sum(lf for _, lf in lifts)
        drive = max(DRIVE_RANGE[0], min(DRIVE_RANGE[1], drive))
    if days < MIN_DAYS:
        return NeutralCheck(True, days, replayed=replayed, drive=drive)
    model, actual = model_sum / days, actual_sum / days
    bias = model - actual
    return NeutralCheck(abs(bias) <= MAX_BIAS, days, model, actual, bias, replayed, drive)
