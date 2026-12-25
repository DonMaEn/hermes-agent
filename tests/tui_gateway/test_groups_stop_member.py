"""groups.stop with ``member_id`` cancels only that member's tasks; empty stops the room."""

from __future__ import annotations

import threading
from pathlib import Path
from types import SimpleNamespace

from gateway import hosted_room_driver as driver
from persistence.gateway.hosted_rooms import HostedTaskIdentity
from gateway.hosted_room_context import set_room_context
from tests.gateway.fixtures.storage_handles import storage_handle
from tui_gateway.hosted_room_service import HostedRoomService

PROFILES = ("alpha", "beta")
ROOM_ID = "stop-member-room"


def _service(root: Path) -> HostedRoomService:
    server = SimpleNamespace(_methods={}, _sessions={}, _sessions_lock=threading.Lock())
    service = HostedRoomService(server, store=storage_handle(root), placement="profile")
    service.local_profiles = lambda: PROFILES
    return service


def _room(service: HostedRoomService) -> None:
    service.create_room(room_id=ROOM_ID, name="Stop member test", members=[
        {"member_id": profile, "profile": profile, "handle": profile} for profile in PROFILES])
    set_room_context(service.store, placement=service.placement, room_id=ROOM_ID, event_id="ctx",
                     purpose="Ship releases", notes="", routing="everyone", lead_member_id=None)


def _admit(service: HostedRoomService, member: str, task_id: str) -> None:
    driver.admit_task(
        service.store,
        HostedTaskIdentity(room_id=ROOM_ID, task_id=task_id, thread_id=task_id, turn_id=task_id),
        placement=service.placement,
        payload={"prompt": "go", "target_profile": member, "target_member_id": member,
                 "source_event_seq": 1},
        clock=lambda: 0.0)


def _queued(service: HostedRoomService) -> list[str]:
    return [task["payload"]["target_member_id"]
            for task in driver.list_tasks(service.store, placement=service.placement,
                                          room_id=ROOM_ID, status="queued")]


def test_per_member_stop_leaves_other_member_work(tmp_path: Path) -> None:
    service = _service(tmp_path)
    _room(service)
    _admit(service, "alpha", "t-alpha")
    _admit(service, "beta", "t-beta")
    assert sorted(_queued(service)) == ["alpha", "beta"]

    cancelled = service.stop_room(ROOM_ID, cancel_id="stop-alpha", member_id="alpha")
    assert cancelled == 1
    assert _queued(service) == ["beta"]

    cancelled = service.stop_room(ROOM_ID, cancel_id="stop-rest")
    assert cancelled == 1
    assert _queued(service) == []


def test_group_wide_stop_cancels_every_member(tmp_path: Path) -> None:
    service = _service(tmp_path)
    _room(service)
    _admit(service, "alpha", "t-alpha")
    _admit(service, "beta", "t-beta")
    assert len(_queued(service)) == 2

    cancelled = service.stop_room(ROOM_ID, cancel_id="stop-all")
    assert cancelled == 2
    assert _queued(service) == []

def test_member_session_roundtrip():
    from tui_gateway.hosted_room_member_activity import member_session, record_member_session
    record_member_session("r1", "m1", "s1")
    assert member_session("r1", "m1") == "s1"
    assert member_session("r1", "m2") is None
