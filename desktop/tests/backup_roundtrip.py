import secrets
import psycopg
import workspace_backup as w
from pathlib import Path


def connect():
    return psycopg.connect(
        dbname="postgres", host=str(Path.cwd().parent), port=39499, user="localdb"
    )


w.connect = connect
if not Path.cwd().parent.name.startswith("ppbackup-test-") or Path.cwd().name != "Workspace":
    raise RuntimeError("Run via tests/backup_roundtrip.sh in an isolated workspace")
Path("session.key").write_text(secrets.token_hex(32))
Path("uploads/system").mkdir(parents=True, exist_ok=True)
Path("uploads/a").write_text("first")
with connect() as db:
    db.execute("create table if not exists demo(k text)")
    db.execute("truncate demo")
    db.execute("insert into demo values ('A')")
w.command("daily")
file = Path.cwd() / "manual.ppbackup"
w.command("export", str(file))
Path("uploads/a").write_text("second")
Path("uploads/system/config").write_text("keep")
with connect() as db:
    db.execute("update demo set k='B'")
w.command("preview", str(file))
w.command("confirm")
assert w.command("startup") == "restored"
assert Path("uploads/a").read_text() == "first"
assert Path("uploads/system/config").read_text() == "keep"
with connect() as db:
    assert db.execute("select k from demo").fetchone() == ("A",)
print("restored", w.command("list"))
from datetime import date, timedelta

for i in (6, 7, 8):
    (w.STORE / f"daily-{date.today() - timedelta(days=i)}.ppbackup").write_bytes(
        file.read_bytes()
    )
(w.STORE / f"daily-{date.today()}.ppbackup").unlink()
w.command("daily")
assert len(w.command("list")) == 3
print("retention OK")
key = Path("session.key").read_bytes()
Path("session.key").write_bytes(b"not-the-original")
try:
    w.command("preview", str(file))
except Exception:
    pass
else:
    raise AssertionError("wrong key accepted")
Path("session.key").write_bytes(key)
w.command("preview", str(file))
w.command("confirm")
data = w.PENDING.read_bytes()
w.PENDING.write_bytes(data[:-1])
assert w.command("startup") == "failed"
assert Path("uploads/a").read_text() == "first"
print("corrupt rejected")
w.command("preview", str(file))
w.command("confirm")
Path("uploads/a").write_text("do not lose")
with connect() as db:
    db.execute("update demo set k='preserve'")
orig = Path.rename


def fail(self, target):
    if str(target) == str(Path.cwd() / "uploads") and self.name == "uploads":
        raise OSError("simulated failure")
    return orig(self, target)


Path.rename = fail
try:
    assert w.command("startup") == "failed"
finally:
    Path.rename = orig
assert Path("uploads/a").read_text() == "do not lose"
with connect() as db:
    assert db.execute("select k from demo").fetchone() == ("preserve",)
print("rollback OK")
