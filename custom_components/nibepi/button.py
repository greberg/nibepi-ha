"""Buttons: run a legionella cycle now (hot water mode active only), and
resume control after an offset was set on the pump."""

from __future__ import annotations

from homeassistant.components.button import ButtonEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import NibePiConfigEntry
from .entity import NibePiEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: NibePiConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    runtime = entry.runtime_data
    entities: list = [LegionellaRunButton(runtime)]
    entities.extend(ResumeControlButton(runtime, system) for system in runtime.systems)
    async_add_entities(entities)


class LegionellaRunButton(NibePiEntity, ButtonEntity):
    """Starts a legionella cycle at once; refused unless hot water mode is
    active and the guard is on (the press then fails with the reason)."""

    def __init__(self, runtime) -> None:
        super().__init__(runtime, "hw_legionella_run")

    async def async_press(self) -> None:
        await self.runtime.async_run_legionella()


class ResumeControlButton(NibePiEntity, ButtonEntity):
    """Stops keeping an offset set on the pump; nothing to do otherwise."""

    def __init__(self, runtime, system: str) -> None:
        super().__init__(runtime, "manual_resume", system)

    async def async_press(self) -> None:
        await self.runtime.async_resume_control(self.system)
