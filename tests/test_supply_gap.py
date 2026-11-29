"""d's lower bound leaves room for BT2 running above the emitter (29 Nov).

The logged supply BT2 is the water going into the floor; the slab sees a
colder mean. The model can only take that constant gap in d (b x gap), so
with d's bound at -d/2 it pinned there and the optimiser was refused.
"""

from __future__ import annotations

import math
import random
import unittest
from dataclasses import replace
from datetime import datetime, timezone

import context  # noqa: F401
from logic.optimizer.heatcurve import HeatCurve
from logic.optimizer.house import HouseModel, fit_house_model, pinned_parameters, synthetic_history
from logic.optimizer.profile import HouseProfile, house_prior

START = datetime(2026, 11, 1, tzinfo=timezone.utc)
TRUTH = HouseModel(0.0097, 0.018, 0.0, 0.02, 2.5, 7.5)


def logged(gap: float):
    rnd = random.Random(5)
    offsets = {}

    def t_out(w):
        return 3 + 4 * math.sin((w - START).days / 3.0) + 2 * math.sin(2 * math.pi * (w.hour - 9) / 24)

    def supply(w, t_in):
        k = (w - START).total_seconds() // (6 * 3600)
        offsets.setdefault(k, rnd.choice([-2, -1, 0, 1, 2]))
        return TRUTH.steady_supply(21.0, t_out(w), 0.0) + 1.5 * (21.0 - t_in) + 0.8 * offsets[k]

    samples = synthetic_history(TRUTH, START, 28 * 24, t_out, supply, noise=lambda i: rnd.gauss(0, 0.03))
    return [replace(s, t_in=round(s.t_in * 10) / 10, t_supply=s.t_supply + gap) for s in samples]


class SupplyGapTest(unittest.TestCase):
    def test_a_supply_above_the_slab_is_not_pinned(self) -> None:
        profile = HouseProfile(196, 1, 21.0, "2011_later", "heavy", 1, "floor", 55.408, 12.951, 2)
        prior = house_prior(profile, HeatCurve(curve=6))
        self.assertLess(prior.bounds.d[0], -0.1)
        fit = fit_house_model(logged(4.0), prior.model, prior.bounds, sensor_margin=prior.sensor_margin)
        self.assertTrue(fit.ok, fit.reason)
        self.assertEqual(pinned_parameters(fit.model, prior.bounds), [])
        self.assertLess(fit.model.d, -0.0154)
        # The BT2 it takes to hold 21 °C at 0 °C, gap included.
        need = TRUTH.steady_supply(21.0, 0.0, 0.0) + 4.0
        self.assertAlmostEqual(fit.model.steady_supply(21.0, 0.0, 0.0), need, delta=0.5)


if __name__ == "__main__":
    unittest.main()
