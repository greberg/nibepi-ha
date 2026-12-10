"""The pump's heat meters checked against a heat pump meter (5 Dec).

44300 + 44298 read 1.1-1.5 times the Sparsnäs per day, a COP of 1.3 at
50-80 Hz; the Carnot fraction came out 0.14. Corrected by 0.6 / 0.14 the
house capacity matched the profile and the floor flow became 23 l/min.
"""

from __future__ import annotations

import unittest

import context  # noqa: F401
from logic.optimizer.energy import EnergyModel
from logic.optrun import heat_meter_scale, scale_heat

START = 1764000000 // 3600 * 3600


def rows(undercount: float, hours: int = 48):
    cop = EnergyModel().cop(32.0, 0.0)
    out = {}
    counter = 1000.0
    for h in range(hours):
        heat = 2.0 + (h % 5) * 0.4  # kWh this hour, real
        for b in range(6):
            counter += heat / 6 / undercount
            out[START + h * 3600 + b * 600] = {
                "heat_kwh": counter, "hw_kwh": 500.0, "meter_kwh": heat / cop / 6,
                "s1_supply": 32.0, "bt10": 0.0, "prio_hw": 0.0,
            }
    return out


class HeatMeterScaleTest(unittest.TestCase):
    def test_an_undercounting_heat_meter_is_found(self) -> None:
        scale = heat_meter_scale(rows(4.0), "s1")
        self.assertAlmostEqual(scale, 4.0, delta=0.1)
        fixed = scale_heat(rows(4.0), scale)
        self.assertIsNone(heat_meter_scale(fixed, "s1"))
        first = min(fixed)
        self.assertAlmostEqual(fixed[first]["hw_kwh"], 500.0 * scale)

    def test_a_right_one_or_too_little_data_is_left_alone(self) -> None:
        self.assertIsNone(heat_meter_scale(rows(1.0), "s1"))
        self.assertIsNone(heat_meter_scale(rows(4.0, hours=8), "s1"))
        # Beyond any plausible error: not a scale problem.
        self.assertIsNone(heat_meter_scale(rows(20.0), "s1"))


if __name__ == "__main__":
    unittest.main()
