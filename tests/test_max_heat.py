"""The compressor's limit in the fit and in both planners."""

from __future__ import annotations

import unittest
from dataclasses import replace

import context  # noqa: F401
from logic.optimizer.horizon import HorizonSlot
from logic.optimizer.planner import ComfortSettings, PlannerSettings, _Ctx, plan_heating, simulate
from logic.optrun import fit_max_heat
from test_opt_floor import BASE, COMFORT, CURVE, ENERGY, FLOOR_SETTINGS, HOUSE, half_hours

START = 1764000000 // 3600 * 3600
NODE = HOUSE.one_node()
UA = ENERGY.emitter_kw_per_k * HOUSE.a / HOUSE.b  # kW/K
NEED = UA * 27.0  # about what 21 °C takes at -6 °C


def rows(hours, hw_every=0):
    """``hours``: (frequency, heat kWh) per hour; every ``hw_every``-th is hot water."""
    out = {}
    counter = 100.0
    for h, (freq, heat) in enumerate(hours):
        hw = 1.0 if hw_every and h % hw_every == 0 else 0.0
        for b in range(6):
            counter += 0.0 if hw else heat / 6
            out[START + h * 3600 + b * 600] = {"freq_hz": freq, "heat_kwh": counter, "prio_hw": hw}
    return out


class FitTest(unittest.TestCase):
    def test_the_output_at_full_speed_less_the_hot_water(self) -> None:
        fit = fit_max_heat(rows([(90.0, 8.0) if h % 2 else (50.0, 4.0) for h in range(80)], hw_every=5))
        self.assertTrue(fit["ok"])
        self.assertAlmostEqual(fit["kw"], 8.0, places=1)
        self.assertAlmostEqual(fit["hw_share"], 0.2, places=2)
        self.assertAlmostEqual(fit["average_kw"], 6.4, places=1)

    def test_a_modulating_compressor_shows_no_limit(self) -> None:
        self.assertFalse(fit_max_heat(rows([(40.0 + h % 40, 4.0) for h in range(200)]))["ok"])
        self.assertFalse(fit_max_heat(rows([(45.0, 4.0)] * 60))["ok"])
        self.assertFalse(fit_max_heat({})["ok"])


class CappedStepTest(unittest.TestCase):
    def test_energy_is_conserved(self) -> None:
        # Heat in = given off to the outside + stored in air and slab. The
        # step's own trapezoid error is the same with and without a limit.
        for house, t_f in ((HOUSE, 27.0), (NODE, None)):
            energy = replace(ENERGY, max_heat_kw=0.5 * NEED)
            slot = HorizonSlot(*_span(), 1.0, -6.0)
            ctx = _Ctx([slot], house, CURVE, energy, COMFORT, FLOOR_SETTINGS)
            t, _, _, heat, _, f = ctx.transition(slot, BASE + 3, 21.0, t_f)
            self.assertAlmostEqual(heat, 0.5 * NEED * slot.hours)
            free = house.a * slot.t_out + house.d
            mean = 0.5 * (21.0 + t)
            stored = ctx.capacity * (t - 21.0) + (ctx.slab_capacity * (f - t_f) if t_f is not None else 0.0)
            lost = ctx.capacity * (house.a * mean - free) * slot.hours
            self.assertAlmostEqual(heat, stored + lost, delta=0.02 * heat)

    def test_a_high_limit_changes_nothing(self) -> None:
        for house in (HOUSE, NODE):
            free = _plan(house, None)
            high = _plan(house, 100.0)
            self.assertEqual(free.offsets, high.offsets)
            self.assertAlmostEqual(free.plan.total, high.plan.total, places=6)

    def test_offsets_beyond_the_limit_heat_no_more(self) -> None:
        energy = replace(ENERGY, max_heat_kw=0.8 * NEED)
        slots = half_hours(24, [1.0] * 24, lambda h: -6.0)
        for house in (HOUSE, NODE):
            runs = [simulate(slots, [o] * 48, 21.0, house, CURVE, energy, COMFORT, FLOOR_SETTINGS, t_f0=30.0)
                    for o in (BASE + 1, BASE + 3)]
            self.assertAlmostEqual(runs[0].steps[-1].t_in_end, runs[1].steps[-1].t_in_end, delta=0.05)
            self.assertLess(runs[0].energy_cost, runs[1].energy_cost)


class CappedPlanTest(unittest.TestCase):
    def test_no_pointless_boost(self) -> None:
        # Cheap hours, but nothing left to give: the plan does not boost.
        prices = [1.0] * 4 + [0.3] * 4 + [4.0] * 6 + [1.0] * 10
        slots = half_hours(24, prices, lambda h: -6.0)
        for house in (HOUSE, NODE):
            limit = 0.8 * NEED
            free = _plan(house, None, slots)
            capped = _plan(house, limit, slots)
            self.assertGreater(max(free.offsets[:16]), BASE)
            self.assertLessEqual(max(capped.offsets[:16]), BASE)
            self.assertLessEqual(max(s.heat_kwh / 0.5 for s in capped.plan.steps), limit + 1e-6)

    def test_not_below_the_base_when_the_pump_cannot_keep_up(self) -> None:
        # All offsets give the same heat: no reason to ask for less.
        slots = half_hours(24, [1.0] * 24, lambda h: -14.0)
        base = 1
        for house in (HOUSE, NODE):
            capped = _plan(house, 0.7 * NEED, slots, replace(FLOOR_SETTINGS, base_offset=base), current=base)
            self.assertEqual(set(capped.offsets[:40]), {base})

    def test_heats_before_a_cold_night_it_cannot_keep_up_with(self) -> None:
        slots = half_hours(36, [1.0] * 36, lambda h: 0.0 if h < 12 else -14.0)
        settings = replace(FLOOR_SETTINGS, max_up=4)
        limit = UA * 29.0
        free = _plan(HOUSE, None, slots, settings)
        capped = _plan(HOUSE, limit, slots, settings)

        def at_cold(plan):
            return plan.plan.steps[23].t_in_end

        self.assertGreater(at_cold(capped), at_cold(free) + 0.1)
        # Better than the uncapped plan carried out by the real pump.
        real = simulate(slots, free.offsets, 21.0, HOUSE, CURVE, replace(ENERGY, max_heat_kw=limit),
                        COMFORT, settings, BASE, t_f0=CURVE.supply(-6, BASE))
        self.assertLess(capped.plan.total, real.total)


def _span():
    slot = half_hours(1)[0]
    return slot.start, slot.end


def _plan(house, limit, slots=None, settings: PlannerSettings = FLOOR_SETTINGS, current=BASE):
    comfort: ComfortSettings = COMFORT
    return plan_heating(slots or half_hours(24), 21.0, house, CURVE, replace(ENERGY, max_heat_kw=limit), comfort,
                        settings, current_offset=current, t_f0=CURVE.supply(-6, BASE))


if __name__ == "__main__":
    unittest.main()
