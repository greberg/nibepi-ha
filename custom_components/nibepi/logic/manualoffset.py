"""The curve offset changed on the pump (its display, myUplink) while leased.

The gateway writes a leased value once and again only when it changes. An
offset somebody sets on the pump therefore stayed until the plan next
changed, for a random time, and was then overwritten without a word, with
the optimiser believing its own offset ruled meanwhile.

Now the change is noticed and **kept for a while** (``hours``, an option),
then control goes on. During the hold the manual value is what the lease
asks for. That writes nothing new to the pump, but the gateway then knows
the value the register holds: without it, going back to the offset it
wrote last would not be written at all.

What counts as a change: the pump reports another value than the gateway
last wrote,

- with no write under way (the lease's ``value`` equals ``written``),
- in two readings at least ``CONFIRM`` apart, both after that write, and
- the written value was seen on the pump before; or the pump shows
  neither it nor the one before it (else the write may just not have been
  taken).

The hold ends at its time, by the Resume button, when the mode, the
strategy or Away changes, or when the comfort floor asks for more heat.

Plain Python, no Home Assistant imports.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Dict, Mapping, Optional, Tuple

from .inputs import Reading

CONFIRM = timedelta(seconds=90)
# The hold lasts until the gateway has taken the value over, at least this
# long (0 hours: put back at once) and at most this much over its time.
SHORTEST = timedelta(minutes=1)
TAKE_OVER = timedelta(minutes=10)


def written_value(remote: Mapping[str, Any], owner: str) -> Optional[int]:
    """What the gateway last wrote under our lease; None while it is
    writing, or when the lease is not ours."""
    if remote.get("active") is not True or remote.get("owner") != owner:
        return None
    value, written = remote.get("value"), remote.get("written")
    for v in (value, written):
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            return None
    return int(round(written)) if value == written else None


class ManualOffset:
    def __init__(self) -> None:
        self.value: Optional[int] = None  # held now
        self.instead_of: Optional[int] = None
        self.since: Optional[datetime] = None
        self.until: Optional[datetime] = None
        self.last: Dict[str, Any] = {}  # the last change, also after its hold
        self._written: Optional[int] = None
        self._written_at: Optional[datetime] = None
        self._before: Optional[int] = None
        self._settled = False
        self._other: Optional[Tuple[int, datetime]] = None

    @property
    def active(self) -> bool:
        return self.value is not None

    def update(self, now: datetime, written: Optional[int], reading: Optional[Reading], hours: float) -> Optional[str]:
        """One tick: "changed", "ended" or None."""
        event = "ended" if self._expire(now, written) else None
        if written is None:
            self._other = None
            return event
        if written != self._written:
            self._before, self._written, self._written_at = self._written, written, now
            self._settled = False
            self._other = None
        if reading is None or self._written_at is None or reading.ts < self._written_at:
            return event
        value = int(round(float(reading.value)))
        if value == written:
            self._settled = True
            self._other = None
            return event
        if value == self.value:
            return event  # held already, the gateway takes it over
        if not self._settled and value == self._before:
            return event
        if self._other is None or self._other[0] != value:
            self._other = (value, reading.ts)
            return event
        if reading.ts - self._other[1] < CONFIRM:
            return event
        self._other = None
        self.instead_of = self.value if self.value is not None else written
        self.value = value
        self.since = now
        self.until = now + max(SHORTEST, timedelta(hours=max(0.0, hours)))
        self.last = {"value": value, "instead_of": self.instead_of, "at": now.isoformat()}
        return "changed"

    def _expire(self, now: datetime, written: Optional[int]) -> bool:
        if self.value is None or self.until is None or now < self.until:
            return False
        if written != self.value and now < self.until + TAKE_OVER:
            return False
        self.end()
        return True

    def end(self) -> bool:
        """Control goes on; True when a value was held."""
        was = self.value is not None
        self.value = self.instead_of = None
        self.since = self.until = None
        return was

    def to_dict(self) -> Dict[str, Any]:
        return {
            "value": self.value,
            "instead_of": self.instead_of,
            "since": self.since.isoformat() if self.since is not None else None,
            "until": self.until.isoformat() if self.until is not None else None,
            "last": dict(self.last),
        }

    def load(self, data: Any) -> None:
        if not isinstance(data, Mapping):
            return
        last = data.get("last")
        self.last = dict(last) if isinstance(last, Mapping) else {}
        try:
            value, until, since = int(data["value"]), _time(data["until"]), _time(data["since"])
            instead = data.get("instead_of")
            self.instead_of = int(instead) if instead is not None else None
        except (KeyError, TypeError, ValueError):
            return
        self.value, self.until, self.since = value, until, since


def _time(raw: Any) -> datetime:
    when = datetime.fromisoformat(raw)
    if when.tzinfo is None:
        raise ValueError("no time zone")
    return when
