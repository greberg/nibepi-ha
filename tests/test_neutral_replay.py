"""The neutral check replayed on the real BT2 (5 Dec).

With a fifth of each day on hot water the steady formula said -1.6 where
+0.3 held the room; replayed through the day the model was within half
a step. The planner gets the curve scaled by the drive factor.
"""

from __future__ import annotations

import math
import random
import unittest
from datetime import datetime, timezone

import context  # noqa: F401
from logic.opthistory import house_samples
from logic.optimizer.heatcurve import HeatCurve
from logic.optimizer.house import HouseModel, synthetic_history
from logic.optimizer.neutral import check_neutral, drive_curve, model_neutral

START = datetime(2026, 11, 20, tzinfo=timezone.utc)
HOUSE = HouseModel(0.01, 0.0175, 0.0, 0.0, 1.5, 4.5)
CURVE = HeatCurve(curve=6, slope_per_curve=0.1, offset_gain=1.6, bias=2.0)


def history(days: int = 8):
    rnd = random.Random(4)

    def t_out(w):
        return 4.0 + 1.5 * math.sin(2 * math.pi * (w.hour - 9) / 24)

    def supply(w, t_in):  # the pump's rules: back to 21 °C, pausing for hot water
        return HOUSE.steady_supply(21.0, t_out(w)) + 2.5 + 3.0 * (21.0 - t_in)

    def hot_water(w):  # 5 h a day
        return w.hour in (2, 3, 13, 14, 20)

    samples = synthetic_history(HOUSE, START, days * 24, t_out, supply, hot_water=hot_water,
                                noise=lambda i: rnd.gauss(0, 0.02))
    rows = {}
    for s in samples:
        offset = CURVE.offset_for_supply(s.t_out, s.t_supply) if s.hw < 0.1 else None
        row = {"s1_t_in": s.t_in, "t_out": s.t_out, "s1_supply": s.t_supply, "prio_hw": s.hw}
        rows[int(s.ts.timestamp())] = row
        if offset is not None:
            row["s1_offset"] = offset
    # Hot water bins keep the offset of the bin before (the pump's setting).
    last = None
    for t in sorted(rows):
        if "s1_offset" in rows[t]:
            last = rows[t]["s1_offset"]
        elif last is not None:
            rows[t]["s1_offset"] = last
    return rows


class ReplayTest(unittest.TestCase):
    def test_hot_water_pauses_fool_the_steady_formula_not_the_replay(self) -> None:
        rows = history()
        steady = check_neutral(rows, "s1", HOUSE, CURVE)
        self.assertLess(steady.bias, -0.5)
        self.assertEqual(steady.replayed, 0)
        replay = check_neutral(rows, "s1", HOUSE, CURVE, samples=house_samples(rows, "s1"))
        self.assertGreaterEqual(replay.replayed, 5)
        self.assertLess(abs(replay.bias), 0.3)
        self.assertTrue(replay.ok)
        self.assertLess(replay.drive, 0.95)
        # The planner's curve then holds the room near the offsets that did.
        planned = drive_curve(CURVE, replay.drive)
        self.assertLess(abs(model_neutral(HOUSE, planned, 21.0, 4.0) - replay.actual), 0.5)

    def test_drive_curve_scales_the_lift(self) -> None:
        c = drive_curve(CURVE, 0.8)
        for t_out, off in ((-5, 0), (5, 2)):
            self.assertAlmostEqual(c.supply(t_out, off) - c.room, 0.8 * (CURVE.supply(t_out, off) - CURVE.room))


if __name__ == "__main__":
    unittest.main()
