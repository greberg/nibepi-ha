"""The heat curve from the pump's calculated supply (43009/43008, 0.19.0).

29 Nov: fitted on BT2 the gain came out 0.44 °C per step on curve 6 and
the house model's neutral offset at -8.9 where -0 held the room.
"""

from __future__ import annotations

import random
import unittest

import context  # noqa: F401
from logic.optimizer.heatcurve import HeatCurve, fit_heat_curve
from logic.opthistory import SYSTEM_COLUMNS
from logic.optrun import CALC_SUPPLY_HOURS, fit_curve
from logic.pump import pump_registers

TRUE = HeatCurve(curve=6, slope_per_curve=0.08, offset_gain=1.48, bias=1.0)
START = 1764000000 // 3600 * 3600


def cycling(hours: int, calc: bool = True):
    """Mild weather: the compressor heats two hours of three; in the third
    BT2 falls to the slab, 7 °C below the target (prio off)."""
    rows = {}
    for h in range(hours):
        t_out, off = 2.0 + (h % 5) - 2, float((h % 7) - 3)
        target = TRUE.supply(t_out, off)
        running = h % 3 != 2
        for b in range(6):
            row = {"t_out": t_out, "s1_offset": off, "s1_supply": target if running else target - 7.0,
                   "prio_heat": 1.0 if running else 0.0, "prio_hw": 0.0}
            if calc:
                row["s1_calc_supply"] = target
            rows[START + h * 3600 + b * 600] = row
    return rows


def history(hours: int, gap: float = -1.0, calc: bool = True, seed: int = 3):
    """Bins where BT2 follows only 0.44 of each offset step, ``gap`` below the target."""
    rnd = random.Random(seed)
    rows = {}
    for h in range(hours):
        t_out = rnd.uniform(-8, 8)
        off = (h % 7) - 3  # evenly around 0
        target = TRUE.supply(t_out, off)
        bt2 = TRUE.supply(t_out, 0) + 0.44 * off + gap
        for b in range(6):
            row = {"t_out": t_out, "s1_offset": float(off), "s1_supply": bt2 + rnd.gauss(0, 0.3), "prio_heat": 1.0}
            if calc:
                row["s1_calc_supply"] = target
            rows[START + h * 3600 + b * 600] = row
    return rows


class CalcSupplyTest(unittest.TestCase):
    def test_logged_and_polled(self) -> None:
        self.assertIn("calc_supply", SYSTEM_COLUMNS)
        self.assertIn(43009, pump_registers(["s1"]))
        self.assertIn(43008, pump_registers(["s2"]))

    def test_the_target_gives_the_real_gain_and_bt2_the_bias(self) -> None:
        fit, gap = fit_curve(history(98), "s1", HeatCurve(curve=6))
        self.assertTrue(fit.ok, fit.reason)
        self.assertAlmostEqual(fit.curve.gain, 1.48, delta=0.05)
        self.assertAlmostEqual(gap, -1.0, delta=0.1)
        # The curve predicts BT2 at offset 0: the target plus the gap.
        for t_out in (-8, 0, 8):
            self.assertAlmostEqual(fit.curve.supply(t_out, 0), TRUE.supply(t_out, 0) - 1.0, delta=0.25)

    def test_without_targets_the_gain_stays_nominal(self) -> None:
        base = HeatCurve(curve=6)
        for rows in (history(96, calc=False), history(CALC_SUPPLY_HOURS - 1)):
            fit, gap = fit_curve(rows, "s1", base)
            self.assertTrue(fit.ok, fit.reason)
            self.assertIsNone(gap)
            self.assertAlmostEqual(fit.curve.gain, base.gain)
        # Fitting the gain on BT2 is what went wrong.
        rows = history(96, calc=False)
        free = fit_heat_curve(
            [(v["t_out"], v["s1_offset"], v["s1_supply"]) for v in rows.values()], base
        )
        self.assertLess(free.curve.gain, 0.8)


class MeanSupplyTest(unittest.TestCase):
    def test_the_curve_predicts_the_mean_bt2_with_the_stops(self) -> None:
        # 1 Dec: fitted on the heating hours the curve said 2-3 °C more
        # than the house got, and the neutral offset was -2.9 for -0.1.
        for calc in (True, False):
            fit, _ = fit_curve(cycling(98, calc), "s1", HeatCurve(curve=6))
            self.assertTrue(fit.ok, fit.reason)
            # On BT2 alone the gain is the nominal 1.42, not the true 1.48.
            for t_out in (0.0, 2.0, 4.0):
                self.assertAlmostEqual(fit.curve.supply(t_out, 0), TRUE.supply(t_out, 0) - 7.0 / 3,
                                       delta=0.25 if calc else 0.8)

    def test_hot_water_hours_are_left_out(self) -> None:
        rows = history(98)
        for start, row in rows.items():
            if (start - START) // 3600 % 4 == 0:
                row.update(prio_hw=1.0, s1_supply=50.0)
        fit, gap = fit_curve(rows, "s1", HeatCurve(curve=6))
        self.assertAlmostEqual(gap, -1.0, delta=0.15)


if __name__ == "__main__":
    unittest.main()
