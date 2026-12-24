"""The group-control param refusals name the field that fired, not a bare code.

A client that sends a wrong-shaped params object gets ``invalid_params`` plus the
field and detail, so it can tell an unknown method from an unknown key from a
non-string profile instead of guessing.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from gateway.session_group_controls import dispatch_group_control
from persistence.core.errors import AuthorityRefusal

HOME = '/tmp/hgr-test-home'


def _connection() -> SimpleNamespace:
    authority = SimpleNamespace(profile_id=HOME)
    actor = SimpleNamespace(
        profile_id=HOME,
        capabilities={'session:read', 'groups:read', 'groups:control'},
    )
    return SimpleNamespace(authority=authority, actor=actor)


def _run(method: str, params) -> AuthorityRefusal:
    with pytest.raises(AuthorityRefusal) as excinfo:
        asyncio.run(dispatch_group_control(_connection(), method, params))
    return excinfo.value


def test_unknown_method_names_the_method():
    exc = _run('groups.nope', {})
    assert exc.reason == 'invalid_params'
    assert exc.field == 'method'
    assert 'groups.nope' in exc.detail


def test_unknown_keys_name_them():
    exc = _run('groups.state', {'room_id': 'r1', 'bogus': 1, 'also': 2})
    assert exc.reason == 'invalid_params'
    assert exc.field == 'params'
    assert 'also' in exc.detail and 'bogus' in exc.detail


def test_non_dict_params_names_params():
    exc = _run('groups.state', ['room_id'])
    assert exc.reason == 'invalid_params'
    assert exc.field == 'params'


def test_non_string_profile_names_profile():
    exc = _run('groups.state', {'room_id': 'r1', 'profile': 5})
    assert exc.reason == 'invalid_params'
    assert exc.field == 'profile'