"""GET /api/audit/logs — the audit trail (admin only), as the Analyser app's Audit Log tab expects it."""
from typing import Optional

from fastapi import APIRouter, Depends, Query

from app import db
from app.hub_auth import HubUser, require_roles

router = APIRouter()


@router.get("/logs")
def get_audit_logs(
    page: int = Query(1, ge=1),
    limit: int = Query(100, ge=1, le=1000),
    action: Optional[str] = Query(None, description="Filter by action keyword"),
    _: HubUser = Depends(require_roles("admin")),
):
    where, params = "", []
    if action:
        where, params = "WHERE a.action ILIKE %s", [f"%{action}%"]
    with db.conn() as c:
        total = c.execute(f"SELECT count(*) FROM {db.S}.audit_logs a {where}", params).fetchone()[0]
        rows = c.execute(
            f"SELECT a.id, u.username, a.action, a.details, a.ip_address, a.created_at "
            f"FROM {db.S}.audit_logs a LEFT JOIN {db.S}.users u ON u.id = a.user_id {where} "
            "ORDER BY a.created_at DESC OFFSET %s LIMIT %s",
            [*params, (page - 1) * limit, limit]).fetchall()
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "logs": [
            {
                "id": str(log_id),
                # Someone signed in through the dashboard without an account of their own here: their e-mail.
                "username": username or ((details or {}).get("email") if isinstance(details, dict) else None),
                "action": act,
                "details": details,
                "ip_address": ip,
                "created_at": created_at.isoformat(),
            }
            for log_id, username, act, details, ip, created_at in rows
        ],
    }
