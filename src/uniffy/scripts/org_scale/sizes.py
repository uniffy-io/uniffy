"""How big the scale lab grows: one preset per question we ask of it."""

from dataclasses import dataclass, replace
from enum import StrEnum


class Size(StrEnum):
    SMALL = "small"
    LARGE = "large"


@dataclass(frozen=True, slots=True)
class Scale:
    members: int
    # The simulator signs in as these; they also carry the inbox, the DMs and the assignments.
    active: int
    teams: int
    big_channels: int
    dept_channels: int
    small_channels: int
    direct_channels: int
    general_messages: int
    big_messages: int
    dept_messages: int
    small_messages: int
    direct_messages: int
    projects: int
    big_project_tasks: int
    other_tasks: int
    notes: int
    tags: int
    tagged_notes: int
    tagged_tasks: int
    owner_notifications: int
    active_notifications: int


_LARGE = Scale(
    members=5_000,
    active=500,
    teams=100,
    big_channels=4,
    dept_channels=45,
    small_channels=350,
    direct_channels=3_000,
    general_messages=150_000,
    big_messages=50_000,
    dept_messages=8_000,
    small_messages=600,
    direct_messages=25,
    projects=300,
    big_project_tasks=50_000,
    other_tasks=100_000,
    notes=50_000,
    tags=200,
    tagged_notes=50_000,
    tagged_tasks=50_000,
    owner_notifications=100_000,
    active_notifications=200,
)

PRESETS = {
    Size.LARGE: _LARGE,
    # A tenth of the volume with the same shape, for a quick end to end check of the tooling.
    Size.SMALL: replace(
        _LARGE,
        members=500,
        active=50,
        teams=10,
        dept_channels=10,
        small_channels=40,
        direct_channels=200,
        general_messages=15_000,
        big_messages=5_000,
        dept_messages=800,
        small_messages=60,
        projects=30,
        big_project_tasks=5_000,
        other_tasks=10_000,
        notes=5_000,
        tags=50,
        tagged_notes=5_000,
        tagged_tasks=5_000,
        owner_notifications=10_000,
        active_notifications=100,
    ),
}
