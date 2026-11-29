"""The sun through the windows (29 Nov): with the roof-shaped proxy the
November sun forced the solar gain c to its maximum."""

from __future__ import annotations

import math
import random
import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import context  # noqa: F401
from logic.opthistory import house_samples
from logic.optimizer.heatcurve import HeatCurve
from logic.optimizer.house import HouseModel, fit_house_model, pinned_parameters, synthetic_history
from logic.optimizer.profile import HouseProfile, house_prior
from logic.optimizer.solar import solar_proxy, sun_elevation, window_shape

LAT, LON = 55.408, 12.951
START = datetime(2026, 11, 1, tzinfo=timezone.utc)


def at_noon(month: int, day: int) -> float:
    return sun_elevation(datetime(2026, month, day, 11, tzinfo=timezone.utc), LAT, LON)


class ShapeTest(unittest.TestCase):
    def test_winter_sun_through_a_window_is_nearly_as_strong(self) -> None:
        winter, summer = window_shape(at_noon(11, 29)), window_shape(at_noon(6, 21))
        self.assertGreater(winter, 0.6)
        self.assertLess(abs(winter - summer), 0.25)
        self.assertEqual(window_shape(-3.0), 0.0)
        self.assertLessEqual(max(window_shape(e / 10.0) for e in range(1, 900)), 1.0 + 1e-6)

    def test_clouds_dim_it(self) -> None:
        when = datetime(2026, 11, 29, 11, tzinfo=timezone.utc)
        self.assertLess(solar_proxy(when, LAT, LON, 1.0), 0.4 * solar_proxy(when, LAT, LON, 0.0))

    def test_house_samples_use_the_logged_cloud(self) -> None:
        start = int(datetime(2026, 11, 29, 11, tzinfo=timezone.utc).timestamp())
        row = {"s1_t_in": 21.0, "t_out": 2.0, "s1_supply": 30.0}
        sunny = house_samples({start: dict(row, cloud=0.0)}, "s1", LAT, LON)[0].solar
        grey = house_samples({start: dict(row, cloud=1.0)}, "s1", LAT, LON)[0].solar
        self.assertGreater(sunny, 3 * grey)


class FitTest(unittest.TestCase):
    def test_strong_window_sun_in_november_is_not_pinned(self) -> None:
        profile = HouseProfile(196, 1, 21.0, "2011_later", "heavy", 1, "floor", LAT, LON, 2)
        prior = house_prior(profile, HeatCurve(curve=6))
        p = prior.model
        truth = HouseModel(p.a, p.b, 1.0, p.d, p.tau_f, p.drain_h)  # c 1: the sun term is in °C/h
        rnd = random.Random(2)
        cloud = {d: (0.9 if rnd.random() < 0.5 else 0.1) for d in range(40)}

        def t_out(w):
            return 5 + 2 * math.sin(2 * math.pi * ((w.hour + 1) - 9) / 24)

        def sun(w):  # 0.2 °C/h at a clear noon: about 2 kW through the glass
            return 0.2 * solar_proxy(w, LAT, LON, cloud[(w - START).days]) / solar_proxy(w.replace(hour=11), LAT, LON, 0.0) \
                if solar_proxy(w.replace(hour=11), LAT, LON, 0.0) > 0 else 0.0

        def supply(w, t_in):
            return p.steady_supply(21.0, t_out(w), 0.0) + 1.5 * (21.0 - t_in)

        samples = synthetic_history(truth, START, 21 * 24, t_out, supply, sun, noise=lambda i: rnd.gauss(0, 0.03))
        logged = [replace(s, t_in=round(s.t_in * 10) / 10,
                          solar=solar_proxy(s.ts, LAT, LON, cloud[(s.ts - START).days])) for s in samples]
        fit = fit_house_model(logged, p, prior.bounds, sensor_margin=prior.sensor_margin)
        self.assertNotIn("c", pinned_parameters(fit.model, prior.bounds))
        self.assertGreater(fit.model.c, p.c)


if __name__ == "__main__":
    unittest.main()
