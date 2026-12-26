from __future__ import annotations

import unittest
from datetime import timedelta
from typing import Optional

from context import utc
from logic.inputs import Reading
from logic.curve import CurvePlan
from logic.manualoffset import ManualOffset, written_value
from logic.optstrategy import SOURCE_FLOOR, SOURCE_MANUAL, SOURCE_OPTIMISER, StrategyChoice, hold_choice

T0 = utc(2026, 12, 26, 12, 0)


def at(minutes: float):
    return T0 + timedelta(minutes=minutes)


class WrittenValueTest(unittest.TestCase):
    def test_only_a_finished_write_of_ours(self) -> None:
        state = {"active": True, "owner": "ha", "value": -2, "written": -2}
        self.assertEqual(written_value(state, "ha"), -2)
        self.assertIsNone(written_value({**state, "value": 1}, "ha"))  # on its way
        self.assertIsNone(written_value({**state, "owner": "grace", "value": None, "written": None}, "ha"))
        self.assertIsNone(written_value({**state, "active": False}, "ha"))
        self.assertIsNone(written_value({}, "ha"))


class ManualOffsetTest(unittest.TestCase):
    def setUp(self) -> None:
        self.m = ManualOffset()

    def tick(self, minute: float, written: Optional[int], pump: float, hours: float = 6, age: float = 0):
        return self.m.update(at(minute), written, Reading(pump, at(minute - age)), hours)

    def test_change_is_held_and_ends(self) -> None:
        self.assertIsNone(self.tick(0, -2, -2))
        self.assertIsNone(self.tick(1, -2, 3))
        self.assertIsNone(self.tick(2, -2, 3))
        self.assertEqual(self.tick(3, -2, 3), "changed")
        self.assertEqual((self.m.value, self.m.instead_of, self.m.until), (3, -2, at(363)))
        # Our lease asks for 3: the gateway takes it over.
        for m in range(4, 363):
            self.assertIsNone(self.tick(m, -2 if m < 6 else 3, 3))
        self.assertEqual(self.tick(363, 3, 3), "ended")
        self.assertFalse(self.m.active)
        self.assertEqual(self.m.last["value"], 3)
        # Back to the plan: an ordinary write.
        self.assertIsNone(self.tick(364, -2, 3, age=1))
        for m in range(365, 380):
            self.assertIsNone(self.tick(m, -2, -2))

    def test_our_own_writes_are_no_change(self) -> None:
        self.tick(0, -2, -2)
        self.assertIsNone(self.tick(1, None, -2))  # writing
        self.assertIsNone(self.tick(2, 1, -2, age=1.5))  # an old reading
        for m in range(3, 30):  # slow to show, or not taken
            self.assertIsNone(self.tick(m, 1, -2))
        self.assertIsNone(self.tick(30, 1, 1))
        self.assertFalse(self.m.active)

    def test_the_reading_before_the_state(self) -> None:
        self.tick(0, -2, -2)
        self.assertIsNone(self.tick(1, -2, 1))  # the new value, the state not yet
        self.assertIsNone(self.tick(2, 1, 1))
        for m in range(3, 10):
            self.assertIsNone(self.tick(m, 1, 1))

    def test_one_odd_reading_is_ignored(self) -> None:
        self.tick(0, -2, -2)
        for m in range(1, 20):
            self.assertIsNone(self.tick(m, -2, 5 if m % 2 else -2))

    def test_the_same_reading_twice_is_one(self) -> None:
        self.tick(0, -2, -2)
        reading = Reading(3, at(1))
        for m in range(1, 10):
            self.assertIsNone(self.m.update(at(m), -2, reading, 6))

    def test_changed_while_home_assistant_was_down(self) -> None:
        self.assertIsNone(self.tick(0, -2, 4))
        self.assertIsNone(self.tick(1, -2, 4))
        self.assertEqual(self.tick(2, -2, 4), "changed")

    def test_changed_again_during_the_hold(self) -> None:
        self.tick(0, 0, 0)
        for m in (1, 2, 3):
            self.tick(m, 0, 3)
        self.tick(5, 3, 3)
        self.tick(60, 3, 1)
        self.assertEqual(self.tick(62, 3, 1), "changed")
        self.assertEqual((self.m.value, self.m.instead_of, self.m.until), (1, 3, at(422)))

    def test_zero_hours_puts_it_back_once_the_gateway_knows(self) -> None:
        self.tick(0, -2, -2, hours=0)
        for m in (1, 2, 3):
            self.tick(m, -2, 3, hours=0)
        self.assertTrue(self.m.active)
        self.assertIsNone(self.tick(4.5, -2, 3, hours=0))  # not taken over yet
        self.assertEqual(self.tick(5, 3, 3, hours=0), "ended")

    def test_hold_survives_a_restart(self) -> None:
        self.tick(0, -2, -2)
        for m in (1, 2, 3):
            self.tick(m, -2, 3)
        again = ManualOffset()
        again.load(self.m.to_dict())
        self.assertEqual(again.to_dict(), self.m.to_dict())
        self.assertIsNone(again.update(at(30), 3, Reading(3, at(30)), 6))
        self.assertTrue(again.active)
        for bad in (None, {}, {"value": 1, "until": "x", "since": None}, {"value": 1, "until": "2026-12-26T12:00:00", "since": "2026-12-26T12:00:00"}):
            m = ManualOffset()
            m.load(bad)
            self.assertFalse(m.active)

    def test_end(self) -> None:
        self.assertFalse(self.m.end())
        self.tick(0, -2, -2)
        for m in (1, 2, 3):
            self.tick(m, -2, 3)
        self.assertTrue(self.m.end())
        self.assertFalse(self.m.active)


class HoldChoiceTest(unittest.TestCase):
    def test_replaces_the_plan(self) -> None:
        plan = CurvePlan(total=-2.0, target=-2, write=True)
        held = hold_choice(plan, StrategyChoice("optimiser", SOURCE_OPTIMISER, -2.0, "x"), 3, "18:00")
        assert held is not None
        self.assertEqual((held[0].total, held[0].target, held[0].write), (3.0, 3, False))
        self.assertEqual((held[1].strategy, held[1].source), ("optimiser", SOURCE_MANUAL))
        self.assertEqual(held[1].reason, "offset +3 set on the pump, kept until 18:00")
        self.assertIsNotNone(hold_choice(plan, None, 3, "18:00"))

    def test_the_comfort_floor_goes_first(self) -> None:
        plan = CurvePlan(total=5.0, target=5, write=True)
        floor = StrategyChoice("optimiser", SOURCE_FLOOR, 5.0, "x")
        self.assertIsNone(hold_choice(plan, floor, -4, "18:00"))
        self.assertIsNotNone(hold_choice(plan, floor, 7, "18:00"))


if __name__ == "__main__":
    unittest.main()
