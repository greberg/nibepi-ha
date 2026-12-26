from __future__ import annotations

import json
import os
import unittest
from datetime import timedelta

from context import ROOT, utc
from logic.alarm import INFORMATION, TEMPORARY, NotHeating, PumpAlarm, alarm_text, hold_minutes

T0 = utc(2026, 12, 26, 12, 0)


def at(minutes: float):
    return T0 + timedelta(minutes=minutes)


class PumpAlarmTest(unittest.TestCase):
    def test_real_alarm_after_five_minutes_and_clears(self) -> None:
        a = PumpAlarm()
        self.assertFalse(a.update(at(0), 0))
        self.assertIs(a.active, False)
        self.assertFalse(a.update(at(1), 51))
        self.assertIs(a.active, False)
        self.assertEqual(a.attributes()["code"], 51)
        self.assertFalse(a.update(at(5), 51))
        self.assertTrue(a.update(at(6), 51))
        self.assertEqual(a.confirmed, 51)
        self.assertFalse(a.update(at(7), 51))
        self.assertTrue(a.update(at(8), 0))
        self.assertIs(a.active, False)

    def test_temporary_alarms_wait_an_hour(self) -> None:
        for code in (163, 251):
            a = PumpAlarm()
            for m in range(60):
                self.assertFalse(a.update(at(m), code))
            self.assertTrue(a.update(at(60), code))

    def test_information_is_never_confirmed(self) -> None:
        a = PumpAlarm()
        for m in range(0, 600, 10):
            self.assertFalse(a.update(at(m), 183))
        self.assertIs(a.active, False)

    def test_a_new_number_keeps_the_warning(self) -> None:
        a = PumpAlarm()
        a.update(at(0), 420)
        self.assertTrue(a.update(at(5), 420))
        self.assertTrue(a.update(at(6), 421))  # told again: another number
        self.assertEqual(a.confirmed, 421)

    def test_missing_value_is_unknown_and_keeps_the_warning(self) -> None:
        a = PumpAlarm()
        a.update(at(0), 51)
        a.update(at(5), 51)
        self.assertFalse(a.update(at(6), None))
        self.assertIsNone(a.active)
        self.assertEqual(a.confirmed, 51)
        self.assertFalse(a.update(at(7), 51))
        self.assertIs(a.active, True)

    def test_texts(self) -> None:
        self.assertEqual(alarm_text(2), "sensor fault BT2")
        self.assertEqual(alarm_text(107), "sensor fault BT7")
        self.assertEqual(alarm_text(41), "compressor phase 2 missing")
        self.assertEqual(alarm_text(142), "compressor phase 3 missing")
        self.assertEqual(alarm_text(437), "inverter fault")
        self.assertEqual(alarm_text(9999).code, "alarm.unknown")
        self.assertEqual(alarm_text(251).render("sv"), "Ingen kontakt med MODBUS-tillbehöret (NibePi-gatewayen)")
        from logic.texts import CATALOGUE

        used = set()
        for code in range(1, 1000):
            used.add(alarm_text(code).code)
        self.assertEqual(used, {c for c in CATALOGUE if c.startswith("alarm.")})

    def test_holds(self) -> None:
        self.assertEqual(hold_minutes(54), 5)
        self.assertEqual(hold_minutes(162), 60)
        self.assertIsNone(hold_minutes(183))
        self.assertEqual(INFORMATION & TEMPORARY, frozenset())


class NotHeatingTest(unittest.TestCase):
    def run_minutes(self, n: NotHeating, start: int, count: int, **kw) -> list:
        base = dict(freq=0.0, steps=0.0, supply=24.0, target=32.0, dm=-400.0, outdoor=0.0)
        base.update(kw)
        return [m for m in range(start, start + count) if n.update(at(m), **base)]

    def test_warns_after_an_hour(self) -> None:
        n = NotHeating()
        self.assertEqual(self.run_minutes(n, 0, 90), [60])
        self.assertIs(n.active, True)
        self.assertEqual(n.reason(), "no heat is made and the supply is 8.0 K below its target")

    def test_setback_is_no_shortfall(self) -> None:
        # The target fell with the offset: six hours without the compressor.
        self.assertEqual(self.run_minutes(NotHeating(), 0, 360, target=24.5), [])

    def test_mild_weather_does_not_count(self) -> None:
        self.assertEqual(self.run_minutes(NotHeating(), 0, 300, outdoor=14.0), [])

    def test_running_or_addition_is_heating(self) -> None:
        self.assertEqual(self.run_minutes(NotHeating(), 0, 300, freq=20.0), [])
        self.assertEqual(self.run_minutes(NotHeating(), 0, 300, steps=2.0), [])

    def test_short_starts_do_not_hide_it(self) -> None:
        n = NotHeating()
        changed = []
        for m in range(0, 120):
            changed += self.run_minutes(n, m, 1, freq=20.0 if m % 20 < 3 else 0.0)
        self.assertEqual(changed, [60])

    def test_clears_after_ten_minutes_of_running(self) -> None:
        n = NotHeating()
        self.run_minutes(n, 0, 61)
        self.assertEqual(self.run_minutes(n, 61, 20, freq=30.0), [71])
        self.assertIs(n.active, False)

    def test_degree_minutes_without_a_target(self) -> None:
        self.assertEqual(self.run_minutes(NotHeating(), 0, 90, target=None), [60])
        self.assertEqual(self.run_minutes(NotHeating(), 0, 90, target=None, dm=-100.0), [])

    def test_missing_readings_are_unknown(self) -> None:
        n = NotHeating()
        self.assertEqual(self.run_minutes(n, 0, 90, freq=None), [])
        self.assertIsNone(n.active)
        # The time without readings is not counted.
        self.assertEqual(self.run_minutes(n, 90, 70), [150])
        # A warning given survives a gap.
        self.assertEqual(self.run_minutes(n, 160, 5, outdoor=None), [])
        self.assertIsNone(n.active)
        self.assertTrue(n.on)


class TranslationsTest(unittest.TestCase):
    def test_issues_and_names_in_every_language(self) -> None:
        for name in ("strings.json", "translations/en.json", "translations/sv.json"):
            with open(os.path.join(ROOT, name), encoding="utf-8") as handle:
                data = json.load(handle)
            for key, holder in (("pump_alarm", "{code}"), ("not_heating", "{reason}")):
                self.assertIn(key, data["entity"]["binary_sensor"])
                self.assertIn(holder, data["issues"][key]["description"])


if __name__ == "__main__":
    unittest.main()
