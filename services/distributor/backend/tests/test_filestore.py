"""Files live in the database (stored_files), never on disk: step attachments (served by the signed link and attached
to emails), the AMFI upload archive, exports and reports — plus the one-time move of files older versions left on disk."""
import io
from datetime import date, timedelta
from pathlib import Path

import pandas as pd
from sqlalchemy import delete, select

from app.config import get_settings
from app.db import engine
from app.models import CommStep, CommTrack, ExportJob, StoredFile
from app.services import communications as comm
from app.services import filestore


def _files_on_disk() -> list[Path]:
    d = get_settings().storage_dir
    return [p for p in d.rglob("*") if p.is_file()] if d.exists() else []


def test_attachment_lives_in_db_signed_link_and_email(client, admin_headers, db, monkeypatch):
    track = db.scalar(select(CommTrack).where(CommTrack.key == "factsheet"))
    step = next(s for s in track.steps if s.channel == "email")
    pdf = b"%PDF-1.4 factsheet for test\n"
    r = client.post(f"/api/comm/steps/{step.id}/attachment", headers=admin_headers,
                    files={"file": ("Factsheet Dec 2026.pdf", pdf, "application/pdf")})
    assert r.status_code == 200, r.text
    db.expire_all()
    step = db.get(CommStep, step.id)
    assert step.attachment_path.startswith("comm_attachments/step") and step.attachment_name == "Factsheet Dec 2026.pdf"
    stored = filestore.get(db, step.attachment_path)
    assert stored.content == pdf and stored.size == len(pdf) and stored.content_type == "application/pdf"
    assert not _files_on_disk()

    assert client.get(f"/api/public/comm-file/{step.id}?t=wrong").status_code == 404
    ok = client.get(f"/api/public/comm-file/{step.id}?t={comm.attachment_token(step.id)}")
    assert ok.status_code == 200 and ok.content == pdf and ok.headers["content-type"] == "application/pdf"
    assert ok.headers["content-disposition"] == "attachment; filename*=utf-8''Factsheet%20Dec%202026.pdf"

    # The email step sends the stored bytes under the attachment's name.
    s = get_settings()
    monkeypatch.setattr(s, "smtp_host", "smtp.test.local")
    monkeypatch.setattr(s, "email_from", "partners@niveshaay.com")
    sent = []
    monkeypatch.setattr(comm, "send_email", lambda to, subject, body, attachment=None, reply_to=None: sent.append(attachment) or "<f1>")
    org = client.post("/api/prospects", headers=admin_headers, json={
        "name": "Filestore Factsheet Wealth", "website": "filestorefactsheet.in", "email": "hello@filestorefactsheet.in",
        "phone": "+91 98200 77001", "city": "Pune", "source_url": "https://filestorefactsheet.in/contact"}).json()
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [org["id"]], "track_id": track.id, "approve": True})
    assert r.json()["enrolled"] == 1, r.text
    assert sent == [("Factsheet Dec 2026.pdf", pdf)]

    client.delete(f"/api/comm/steps/{step.id}/attachment", headers=admin_headers)


def _amfi_xlsx() -> bytes:
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        pd.DataFrame([{"ARN": "ARN-990001", "ARN Holder's Name": "FILESTORE TEST ADVISORS", "City": "Pune",
                       "ARN Valid Till": (date.today() + timedelta(days=300)).strftime("%d-%b-%Y")}]).to_excel(xw, index=False)
    return buf.getvalue()


def test_amfi_upload_is_archived_in_db(client, admin_headers, db):
    content = _amfi_xlsx()
    r = client.post("/api/imports/amfi", headers=admin_headers, data={"dry_run": "true"},
                    files={"file": ("amfi pune.xlsx", content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert r.status_code == 200, r.text
    f = db.scalars(select(StoredFile).where(StoredFile.key.like("uploads/amfi_%")).order_by(StoredFile.id.desc())).first()
    assert f.name == "amfi pune.xlsx" and f.size == len(content) and f.key.endswith("_amfi pune.xlsx")
    assert not _files_on_disk()


def test_exports_and_reports_live_in_db(client, admin_headers, db):
    r = client.post("/api/exports", headers=admin_headers, json={"export_type": "all", "file_format": "csv"})
    assert r.status_code == 200, r.text
    job = db.get(ExportJob, r.json()["id"])
    assert job.file_path == f"exports/{r.json()['file']}"
    d = client.get(f"/api/exports/{job.id}/download", headers=admin_headers)
    assert d.status_code == 200 and d.content.startswith(b"\xef\xbb\xbf")  # utf-8-sig, as before
    assert d.headers["content-disposition"] == f'attachment; filename="{r.json()["file"]}"'
    assert [e["file"] for e in client.get("/api/exports", headers=admin_headers).json() if e["id"] == job.id] == [r.json()["file"]]
    rep = client.get("/api/reports/data-quality.xlsx", headers=admin_headers)
    assert rep.status_code == 200 and "Metrics" in pd.read_excel(io.BytesIO(rep.content), sheet_name=None)
    assert not _files_on_disk()


def test_files_left_on_disk_are_moved_into_db(db, tmp_path):
    storage = tmp_path / "storage"
    for sub in ("comm_attachments", "exports", "uploads"):
        (storage / sub).mkdir(parents=True)
    att = storage / "comm_attachments" / "step99_20260101000000_old.pdf"
    att.write_bytes(b"old pdf")
    (storage / "exports" / "prospects_all_20260101_000000.xlsx").write_bytes(b"old xlsx")
    (storage / "uploads" / "amfi_20260101_000000_list.csv").write_bytes(b"arn\n1")
    track = db.scalar(select(CommTrack).where(CommTrack.key == "reminder"))
    step = CommStep(track_id=track.id, channel="email", body="x", position=99, is_active=False,
                    attachment_path=str(att), attachment_name="old.pdf")
    moved = ExportJob(export_type="all", file_format="xlsx", filters={}, row_count=0,
                      file_path=r"C:\old\pc\storage\exports\prospects_all_20260101_000000.xlsx")  # elsewhere: found by name
    gone = ExportJob(export_type="all", file_format="xlsx", filters={}, row_count=0, file_path=r"C:\old\pc\nothing.xlsx")
    db.add_all([step, moved, gone])
    db.commit()
    try:
        with engine.begin() as conn:
            stats = filestore.import_storage_dir(conn, storage)
        assert stats == {"files": 3, "bytes": len(b"old pdf") + len(b"old xlsx") + len(b"arn\n1"), "references": 2, "missing": 1}
        db.expire_all()
        assert db.get(CommStep, step.id).attachment_path == "comm_attachments/step99_20260101000000_old.pdf"
        assert db.get(ExportJob, moved.id).file_path == "exports/prospects_all_20260101_000000.xlsx"
        assert db.get(ExportJob, gone.id).file_path == r"C:\old\pc\nothing.xlsx"
        assert filestore.get(db, "uploads/amfi_20260101_000000_list.csv").content == b"arn\n1"
        assert filestore.get(db, "comm_attachments/step99_20260101000000_old.pdf").name == "old.pdf"
        with engine.begin() as conn:  # idempotent
            assert filestore.import_storage_dir(conn, storage) == {"files": 0, "bytes": 0, "references": 0, "missing": 1}
        assert att.is_file()  # files on disk are left alone
    finally:
        db.rollback()
        db.execute(delete(CommStep).where(CommStep.id == step.id))
        db.execute(delete(ExportJob).where(ExportJob.id.in_([moved.id, gone.id])))
        db.execute(delete(StoredFile).where(StoredFile.key.in_([
            "comm_attachments/step99_20260101000000_old.pdf", "exports/prospects_all_20260101_000000.xlsx",
            "uploads/amfi_20260101_000000_list.csv"])))
        db.commit()
