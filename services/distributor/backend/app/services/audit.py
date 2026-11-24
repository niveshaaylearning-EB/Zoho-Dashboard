from sqlalchemy.orm import Session

from ..models import AuditLog


def log(db: Session, action: str, user_id: int | None = None, entity_type: str | None = None,
        entity_id: int | str | None = None, details: dict | None = None, ip: str | None = None) -> None:
    db.add(AuditLog(
        user_id=user_id, action=action, entity_type=entity_type,
        entity_id=str(entity_id) if entity_id is not None else None, details=details or {}, ip_address=ip,
    ))
