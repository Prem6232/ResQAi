import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app.core.config import settings
from app.core.exceptions import AppException
from app.models.entities import AuditLog, ResponderProfile, User
from app.modules.admin.schemas import OperatorCreateRequest
from app.modules.admin.service import (
    approve_or_revoke_operator,
    create_operator_by_admin,
    list_operators,
)
from app.modules.auth.schemas import OperatorAccessRequestPayload, RegisterPayload
from app.modules.auth.service import register_user, request_operator_access


def _drive(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


class _ScalarResult:
    def __init__(self, value=None, items=None):
        self._value = value
        self._items = items or []

    def scalar_one_or_none(self):
        return self._value

    def scalar_one(self):
        return self._value

    def scalars(self):
        return SimpleNamespace(all=lambda: self._items)


class _FakeAsyncSession:
    def __init__(self, execute_results=None):
        self._results = list(execute_results or [])
        self.added = []
        self.committed = 0

    async def execute(self, _stmt):
        if self._results:
            return self._results.pop(0)
        return _ScalarResult(None, [])

    def add(self, obj):
        if getattr(obj, "id", None) is None:
            obj.id = uuid.uuid4()
        self.added.append(obj)

    async def flush(self):
        return None

    async def commit(self):
        self.committed += 1

    async def refresh(self, obj):
        if getattr(obj, "id", None) is None:
            obj.id = uuid.uuid4()


def test_register_user_supports_custom_responder_unit_code_and_rejects_duplicate():
    expected_user = User(
        id=uuid.uuid4(),
        email="medic@bhopal.in",
        hashed_password="hash",
        full_name="Dr. Asha Verma",
        phone="+919876543210",
        role="responder",
        is_active=True,
    )
    expected_user.responder_profile = ResponderProfile(
        id=uuid.uuid4(),
        user_id=expected_user.id,
        unit_code="MED-04",
        display_name="Dr. Asha Verma",
        responder_type="medical_volunteer",
        capabilities=["first_aid", "rescue"],
        is_approved=False,
        is_on_duty=False,
        availability_status="off_duty",
    )
    db = _FakeAsyncSession(
        execute_results=[
            _ScalarResult(None),  # no existing email
            _ScalarResult(None),  # no existing unit_code MED-04
            _ScalarResult(expected_user),  # eager reload after commit
        ]
    )

    payload = RegisterPayload(
        email="medic@bhopal.in",
        password="StrongPassword123!",
        full_name="Dr. Asha Verma",
        phone="+919876543210",
        role="responder",
        unitCode="med-04",
        responder_type="medical_volunteer",
        capabilities=["first_aid", "rescue"],
    )

    with patch("app.modules.auth.service.store_refresh_token", return_value=None):
        res = _drive(register_user(db, payload))

    created_user = next(o for o in db.added if isinstance(o, User))
    assert created_user.responder_profile is not None
    assert created_user.responder_profile.unit_code == "MED-04"
    assert created_user.responder_profile.responder_type == "medical_volunteer"
    assert created_user.responder_profile.is_approved is False
    assert res.user.role == "responder"

    # Duplicate unit code returns 400 UNIT_CODE_ALREADY_EXISTS
    dup_db = _FakeAsyncSession(
        execute_results=[
            _ScalarResult(None),  # unique email
            _ScalarResult(expected_user.responder_profile),  # unit code clash
        ]
    )
    try:
        _drive(register_user(dup_db, payload))
        assert False, "Expected UNIT_CODE_ALREADY_EXISTS"
    except AppException as exc:
        assert exc.status_code == 400
        assert exc.code == "UNIT_CODE_ALREADY_EXISTS"


def test_register_user_rejects_direct_operator_self_activation():
    db = _FakeAsyncSession()
    try:
        _drive(
            register_user(
                db,
                RegisterPayload(
                    email="op@bhopal.in",
                    password="StrongPassword123!",
                    full_name="Control Op",
                    role="operator",
                ),
            )
        )
        assert False, "Expected INVALID_ROLE"
    except AppException as exc:
        assert exc.status_code == 400
        assert exc.code == "INVALID_ROLE"


def test_request_operator_access_pending_and_invite_code_modes(monkeypatch):
    monkeypatch.setattr(settings, "OPERATOR_INVITE_CODE", "BHOPAL-OPS-2026")

    # 1. Without invite code -> inactive operator + audit log + pendingApproval=True
    db_pending = _FakeAsyncSession(execute_results=[_ScalarResult(None)])
    res_pending = _drive(
        request_operator_access(
            db_pending,
            OperatorAccessRequestPayload(
                email="desk1@bhopal.in",
                password="StrongPassword123!",
                fullName="Rohan Sharma",
                phone="+919988776655",
                campusCode="BHOPAL-CENTRAL",
                deskCode="DESK-A1",
            ),
        )
    )
    assert res_pending.pendingApproval is True
    assert res_pending.status == "pending_approval"
    created_op = next(o for o in db_pending.added if isinstance(o, User))
    created_audit = next(o for o in db_pending.added if isinstance(o, AuditLog))
    assert created_op.role == "operator"
    assert created_op.is_active is False
    assert created_audit.action == "OPERATOR_ACCESS_REQUESTED"

    # 2. With valid invite code -> active operator + pendingApproval=False
    db_invite = _FakeAsyncSession(execute_results=[_ScalarResult(None)])
    res_invite = _drive(
        request_operator_access(
            db_invite,
            OperatorAccessRequestPayload(
                email="desk2@bhopal.in",
                password="StrongPassword123!",
                fullName="Kavita Joshi",
                inviteCode="BHOPAL-OPS-2026",
            ),
        )
    )
    assert res_invite.pendingApproval is False
    assert res_invite.status == "active"
    active_op = next(o for o in db_invite.added if isinstance(o, User))
    assert active_op.is_active is True


def test_admin_operator_listing_creation_and_approval():
    admin_user = MagicMock(spec=User)
    admin_user.id = uuid.uuid4()
    admin_user.email = "admin@bhopal.in"
    admin_user.role = "admin"

    pending_op = User(
        id=uuid.uuid4(),
        email="pending-op@bhopal.in",
        hashed_password="hash",
        full_name="Pending Op",
        phone="+919111222333",
        role="operator",
        is_active=False,
    )

    # list_operators
    list_db = _FakeAsyncSession(execute_results=[_ScalarResult(items=[pending_op])])
    items = _drive(list_operators(list_db))
    assert len(items) == 1
    assert items[0].is_active is False
    assert items[0].model_dump(by_alias=True)["isActive"] is False

    # approve_or_revoke_operator
    approve_db = _FakeAsyncSession(execute_results=[_ScalarResult(pending_op)])
    approved_out = _drive(approve_or_revoke_operator(approve_db, str(pending_op.id), True, admin_user))
    assert pending_op.is_active is True
    assert approved_out.is_active is True
    assert any(isinstance(o, AuditLog) and o.action == "APPROVE_OPERATOR" for o in approve_db.added)

    # create_operator_by_admin
    create_db = _FakeAsyncSession(execute_results=[_ScalarResult(None)])
    created_out = _drive(
        create_operator_by_admin(
            create_db,
            OperatorCreateRequest(
                email="new-op@bhopal.in",
                fullName="Direct Operator",
                phone="+919000111222",
                password="StrongPassword123!",
            ),
            admin_user,
        )
    )
    assert created_out.is_active is True
    assert created_out.email == "new-op@bhopal.in"
    assert any(isinstance(o, AuditLog) and o.action == "CREATE_OPERATOR" for o in create_db.added)


def test_bootstrap_admin_startup_creates_admin_when_configured(monkeypatch):
    from contextlib import asynccontextmanager
    from app.main import _ensure_bootstrap_admin

    monkeypatch.setattr(settings, "BOOTSTRAP_ADMIN_EMAIL", "mainadmin@resqai.org")
    monkeypatch.setattr(settings, "BOOTSTRAP_ADMIN_PASSWORD", "BootstrapPass123!")
    monkeypatch.setattr(settings, "BOOTSTRAP_ADMIN_NAME", "Main Admin")

    db = _FakeAsyncSession(execute_results=[_ScalarResult(None)])

    @asynccontextmanager
    async def _fake_session_local():
        yield db

    with patch("app.core.database.AsyncSessionLocal", _fake_session_local):
        _drive(_ensure_bootstrap_admin())

    created_admin = next(o for o in db.added if isinstance(o, User))
    assert created_admin.email == "mainadmin@resqai.org"
    assert created_admin.role == "admin"
    assert created_admin.is_active is True
    assert any(isinstance(o, AuditLog) and o.action == "BOOTSTRAP_ADMIN_CREATED" for o in db.added)

