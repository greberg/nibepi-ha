"""The planner's heat matched to the heat meter (31 Dec: 30-60 % over plan)."""

from __future__ import annotations

import unittest

import context  # noqa: F401
from logic.optimizer.heatcurve import HeatCurve
from logic.optimizer.neutral import drive_curve
from logic.optimizer.profile import HouseProfile
from logic.optrun import SystemSetup, fit_plan_emitter, models_for

START = 1764000000 // 3600 * 3600
CURVE = HeatCurve(curve=6.0, slope_per_curve=0.11, bias=2.0)
K = 0.42


def rows(hours=240, k=K, cap=99.0, skip_old=0):
    """The pump heats ``k`` per K of the unscaled curve's lift."""
    out = {}
    counter = 100.0
    for h in range(hours):
        t_out, offset = -4.0 + h % 11, float(h % 3 - 1)
        heat = min(cap, k * (CURVE.supply(t_out, offset) - 21.0))
        if h < skip_old:
            heat *= 3.0
        for b in range(6):
            counter += heat / 6
            out[START + h * 3600 + b * 600] = {
                "heat_kwh": counter, "t_out": t_out, "s1_offset": offset, "s1_t_in": 21.0}
    return out


class PlanEmitterTest(unittest.TestCase):
    def test_an_unscaled_curve_gives_the_fitted_value(self) -> None:
        fit = fit_plan_emitter(rows(), "s1", CURVE, None, K)
        self.assertTrue(fit["ok"], fit)
        self.assertAlmostEqual(fit["value"], K, places=2)

    def test_what_the_drive_factor_takes_is_given_back(self) -> None:
        curve = drive_curve(CURVE, 0.85)
        value = fit_plan_emitter(rows(), "s1", curve, None, K)["value"]
        self.assertGreater(value, K * 1.1)
        meter = sum(K * (CURVE.supply(-4.0 + h % 11, h % 3 - 1) - 21.0) for h in range(240))
        plan = sum(value * (curve.supply(-4.0 + h % 11, h % 3 - 1) - 21.0) for h in range(240))
        self.assertAlmostEqual(plan / meter, 1.0, delta=0.01)

    def test_hours_at_the_limit(self) -> None:
        fit = fit_plan_emitter(rows(cap=5.0), "s1", CURVE, 5.0, K)
        self.assertAlmostEqual(fit["value"], K, places=2)

    def test_only_the_last_two_weeks_count(self) -> None:
        fit = fit_plan_emitter(rows(hours=600, skip_old=250), "s1", CURVE, None, K)
        self.assertAlmostEqual(fit["value"], K, places=2)

    def test_too_little_or_implausible(self) -> None:
        self.assertFalse(fit_plan_emitter({}, "s1", CURVE, None, K)["ok"])
        self.assertFalse(fit_plan_emitter(rows(hours=60), "s1", CURVE, None, K)["ok"])
        self.assertFalse(fit_plan_emitter(rows(k=4 * K), "s1", CURVE, None, K)["ok"])

    def test_the_planner_uses_it_when_it_is_there(self) -> None:
        setup = SystemSetup("s1", HouseProfile(), 6.0)

        def used(**plan):
            emitter = {"ok": True, "value": 0.41, **plan}
            return models_for(setup, {"systems": {"s1": {"emitter": emitter}}}).energy.emitter_kw_per_k

        self.assertEqual(used(), 0.41)
        self.assertEqual(used(plan={"ok": True, "value": 0.48}), 0.48)
        self.assertEqual(used(plan={"ok": False, "hours": 3}), 0.41)


if __name__ == "__main__":
    unittest.main()
