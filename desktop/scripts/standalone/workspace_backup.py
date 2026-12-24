"""Authenticated local snapshots. Run with the desktop's isolated Python."""

import fcntl
import hashlib
import io
import json
import os
import re
import secrets
import shutil
import sys
import tempfile
import zipfile
from datetime import date, datetime, timedelta
from pathlib import Path

import psycopg
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from psycopg import sql

ROOT = Path.cwd()
STORE = ROOT.parent / "DailyBackups"
PENDING = STORE / ".pending"
MAGIC = b"PlanPilot-v1\0"
NAME = re.compile(r"(daily|before)-(\d{4}-\d\d-\d\d)(?:-\d{12})?\.ppbackup")
SKIP = {
    "auth_sessions",
    "password_reset_tokens",
    "email_verification_tokens",
    "alembic_version",
}
LIMIT = 512 * 1024**2


def connect():
    return psycopg.connect(
        host="127.0.0.1",
        port=38474,
        dbname="postgres",
        user="localdb",
        password=(ROOT / "pg.key").read_text().strip(),
        connect_timeout=5,
    )


def cipher():
    return AESGCM(hashlib.sha256(MAGIC + (ROOT / "session.key").read_bytes()).digest())


def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def schema(db):
    rows = db.execute("""select table_name, column_name, udt_name from information_schema.columns
        where table_schema='public' and table_name in
        (select tablename from pg_tables where schemaname='public')
        order by table_name,ordinal_position""").fetchall()
    tables = sorted({t for t, _, _ in rows} - SKIP)
    versions = db.execute(
        "select version_num from alembic_version order by 1"
    ).fetchall()
    return tables, hashlib.sha256(repr((rows, versions)).encode()).hexdigest()


def snapshot(db, target):
    tables, signature = schema(db)
    info = {
        "created": datetime.now().astimezone().isoformat(timespec="seconds"),
        "schema": signature,
        "counts": {
            t: db.execute(
                sql.SQL("select count(*) from public.{}").format(sql.Identifier(t))
            ).fetchone()[0]
            for t in ("goals", "tasks", "coach_conversations", "knowledge_items")
        },
    }
    buf = io.BytesIO()
    total = 0
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest", json.dumps(info))
        for t in tables:
            with (
                db.cursor().copy(
                    sql.SQL("COPY public.{} TO STDOUT").format(sql.Identifier(t))
                ) as rows,
                z.open("db/" + t, "w") as out,
            ):
                for chunk in rows:
                    total += len(chunk)
                    if total > LIMIT:
                        raise ValueError("size")
                    out.write(chunk)
        uploads = ROOT / "uploads"
        for p in uploads.rglob("*"):
            rel = p.relative_to(uploads)
            if rel.parts[0] == "system":
                continue
            if p.is_symlink():
                raise ValueError("link")
            if p.is_file():
                total += p.stat().st_size
                if total > LIMIT:
                    raise ValueError("size")
                z.write(p, "uploads/" + rel.as_posix())
    nonce = secrets.token_bytes(12)
    save(target, MAGIC + nonce + cipher().encrypt(nonce, buf.getvalue(), MAGIC))
    return info


def read(path):
    if path.is_symlink() or path.stat().st_size > LIMIT + 8 * 1024**2:
        raise ValueError("size")
    data = path.read_bytes()
    n = len(MAGIC)
    if not data.startswith(MAGIC):
        raise ValueError("format")
    raw = cipher().decrypt(data[n : n + 12], data[n + 12 :], MAGIC)
    z = zipfile.ZipFile(io.BytesIO(raw))
    return z, json.loads(z.read("manifest"))


def daily():
    today = datetime.now().astimezone().date()
    target = STORE / f"daily-{today}.ppbackup"
    if target.exists():
        try:
            read(target)
        except Exception:  # noqa: BLE001 - replace only after a valid new snapshot exists
            print("Rebuilding invalid daily snapshot", file=sys.stderr)
        else:
            return
    with connect() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        snapshot(db, STORE / f"daily-{today}.ppbackup")
    for p in STORE.iterdir():
        if NAME.fullmatch(p.name) and date.fromisoformat(
            p.stem.split("-", 1)[1][:10]
        ) < today - timedelta(days=6):
            p.unlink()


def recover_files(db):
    old = STORE / ".original"
    if not old.exists():
        return
    token = (STORE / ".swap").read_text()
    committed = db.execute("select token from pp_restore.marker").fetchone()
    if committed == (token,):
        PENDING.unlink(missing_ok=True)
        shutil.rmtree(old)
        return True
    else:
        if (ROOT / "uploads").exists():
            shutil.rmtree(ROOT / "uploads")
        old.rename(ROOT / "uploads")


def restore():
    with connect() as db:
        db.execute("create schema if not exists pp_restore")
        db.execute("create table if not exists pp_restore.marker(token text)")
        db.commit()
        if recover_files(db):
            return True
        if not PENDING.exists():
            return False
        z, info = read(PENDING)
        tables, sig = schema(db)
        if info["schema"] != sig:
            raise ValueError("version")
        with tempfile.TemporaryDirectory(dir=STORE) as td:
            staged = Path(td) / "uploads"
            staged.mkdir()
            for name in z.namelist():
                if not name.startswith("uploads/"):
                    continue
                rel = Path(name[8:])
                if rel.is_absolute() or ".." in rel.parts or rel.parts[0] == "system":
                    raise ValueError("path")
                dest = staged / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                with z.open(name) as src, dest.open("xb") as out:
                    shutil.copyfileobj(src, out)
            current = ROOT / "uploads"
            current.mkdir(exist_ok=True)
            if (current / "system").exists():
                shutil.copytree(current / "system", staged / "system")
            snapshot(
                db,
                STORE
                / datetime.now()
                .astimezone()
                .strftime("before-%Y-%m-%d-%H%M%S%f.ppbackup"),
            )
            db.execute("set local session_replication_role = replica")
            db.execute(
                sql.SQL("TRUNCATE {}").format(
                    sql.SQL(",").join(
                        sql.Identifier("public", t)
                        for t in tables + sorted(SKIP - {"alembic_version"})
                    )
                )
            )
            for t in tables:
                with (
                    z.open("db/" + t) as src,
                    db.cursor().copy(
                        sql.SQL("COPY public.{} FROM STDIN").format(sql.Identifier(t))
                    ) as rows,
                ):
                    while chunk := src.read(65536):
                        rows.write(chunk)
            for t, n in info["counts"].items():
                if (
                    db.execute(
                        sql.SQL("select count(*) from public.{}").format(
                            sql.Identifier(t)
                        )
                    ).fetchone()[0]
                    != n
                ):
                    raise ValueError("count")
            db.execute("""SELECT setval('agent_audit_event_sequence',
                greatest((SELECT last_value FROM agent_audit_event_sequence),
                         (SELECT coalesce(max(sequence), 1) FROM agent_audit_events)))""")
            token = secrets.token_hex(16)
            db.execute("delete from pp_restore.marker")
            db.execute("insert into pp_restore.marker values (%s)", (token,))
            save(STORE / ".swap", token.encode())
            current.rename(STORE / ".original")
            staged.rename(current)
            db.commit()
            recover_files(db)
            return True


def command(action, arg=""):
    STORE.mkdir(mode=0o700, exist_ok=True)
    with (STORE / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if action == "startup":
            (STORE / ".preview").unlink(missing_ok=True)
            if not PENDING.exists() and not (STORE / ".original").exists():
                return None
            try:
                return "restored" if restore() else None
            except Exception:  # noqa: BLE001 - roll back filesystem on any failed import
                with connect() as db:
                    if recover_files(db):
                        return "restored"
                PENDING.unlink(missing_ok=True)
                return "failed"
        if action == "daily":
            return daily()
        if action == "list":
            return [
                {
                    "name": p.name,
                    "size": p.stat().st_size,
                    "created": int(p.stat().st_mtime * 1000),
                }
                for p in sorted(
                    STORE.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True
                )
                if NAME.fullmatch(p.name) and not p.is_symlink()
            ]
        if action == "export":
            with connect() as db:
                db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                return snapshot(db, Path(arg))
        if action == "preview":
            path = Path(arg) if Path(arg).is_absolute() else STORE / arg
            if not Path(arg).is_absolute() and not NAME.fullmatch(arg):
                raise ValueError("name")
            with connect() as db:
                z, info = read(path)
                if schema(db)[1] != info["schema"] or z.testzip():
                    raise ValueError("invalid")
                nonce = secrets.token_bytes(12)
                save(
                    STORE / ".preview",
                    MAGIC + nonce + cipher().encrypt(nonce, z.fp.getvalue(), MAGIC),
                )
                return info
        if action == "confirm":
            (STORE / ".preview").replace(PENDING)
            return True
        raise ValueError("action")


if __name__ == "__main__":
    os.umask(0o077)
    print(json.dumps(command(*sys.argv[1:])))
