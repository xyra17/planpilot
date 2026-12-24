"""Supervise the bundled services. Electron owns stdin and receives one session via stdout."""
import asyncio
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parent
DATA = Path.cwd()
API = ROOT / "api"
PY = ROOT / "python/bin/python"
PG = ROOT / "native/bin"
WEB = "http://127.0.0.1:38472"
children = []
stop = threading.Event()
os.umask(0o077)


def watch_parent():
    # Do not hold Python’s buffered stdin lock while the supervisor shuts down.
    os.read(sys.stdin.fileno(), 1)
    stop.set()


def start(command, **kwargs):
    child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=sys.stderr, **kwargs)
    children.append(child)
    return child


def check():
    if stop.is_set():
        raise SystemExit()
    for child in children:
        if child.poll() is not None:
            raise RuntimeError(f"{Path(child.args[0]).name} exited ({child.returncode})")


def wait_for(probe, seconds=60):
    deadline = time.monotonic() + seconds
    while True:
        check()
        try:
            if probe():
                return
        except (OSError, TimeoutError):
            pass
        if time.monotonic() >= deadline:
            raise TimeoutError("Local service startup timed out")
        stop.wait(0.15)


def key(name):
    file = DATA / name
    if not file.exists():
        with file.open("x") as output:
            output.write(secrets.token_hex(32) + "\n")
    return file.read_text().strip()


async def local_session():
    from src.database import AsyncSessionLocal, engine
    from src.models import User
    from src.services.workspace_service import ensure_default_workspace
    from src.services.auth_session_service import issue_session
    from passlib.hash import bcrypt
    async with AsyncSessionLocal() as db:
        user = await db.get(User, "00000000-0000-4000-8000-000000000001")
        if user is None:
            user = User(id="00000000-0000-4000-8000-000000000001", username="本机用户",
                        email="local@planpilot.example", email_verified=True, is_admin=True,
                        onboarding_completed=True, hashed_password=bcrypt.hash(secrets.token_hex(32)))
            db.add(user)
            await db.flush()
            await ensure_default_workspace(user, db)
        issued = await issue_session(db, user, remember_me=False)
        await db.commit()
    await engine.dispose()
    return dict(pp_access=issued.access_token, pp_refresh=issued.refresh_token, pp_csrf=issued.csrf_token)


def start_local_models():
    """Wake an installed Ollama only for the configured local endpoint."""
    try:
        from src.services.runtime_model_config import get_runtime_model_config
        config = get_runtime_model_config()
        urls = [config.local_base_url if config.local_enabled else "",
                config.embedding_base_url if config.embedding_enabled else ""]
        if not any(url.rstrip("/") in ("http://127.0.0.1:11434/v1", "http://localhost:11434/v1") for url in urls):
            return
        app = Path("/Applications/Ollama.app")
        if app.is_dir():
            try:
                with socket.create_connection(("127.0.0.1", 11434), timeout=0.5):
                    return
            except OSError:
                subprocess.run(["/usr/bin/open", "-gja", str(app)], timeout=10,
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    except Exception as exc:
        print("Local model startup:", type(exc).__name__, file=sys.stderr)


def main():
    threading.Thread(target=watch_parent, daemon=True).start()
    for port in (38472, 38473, 38474, 38475):
        with socket.socket() as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind(("127.0.0.1", port))
    pgpass = key("pg.key")
    redispass = key("redis.key")
    token = secrets.token_hex(32)
    os.environ.update(
        PATH=str(ROOT / "media") + os.pathsep + os.environ["PATH"],
        PYTHONPATH=os.pathsep.join(map(str, [ROOT, API])), PYTHONDONTWRITEBYTECODE="1",
        DATABASE_URL=f"postgresql+asyncpg://localdb:{pgpass}@127.0.0.1:38474/postgres",
        SECRET_KEY=key("session.key"), REDIS_URL=f"redis://:{redispass}@127.0.0.1:38475/0",
        FRONTEND_URL=WEB, CORS_ORIGINS=WEB, LOCAL_CAPABILITY=token, STORAGE_BACKEND="local",
        OPENAI_BASE_URL="http://127.0.0.1:11434/v1", MODEL_NAME="qwen3:14b",
        EMBEDDING_BASE_URL="http://127.0.0.1:11434/v1", EMBEDDING_MODEL_NAME="qwen3-embedding:0.6b",
    )
    sys.path[:0] = [str(ROOT), str(API)]
    if not (DATA / "database").exists():
        import tempfile
        with tempfile.TemporaryDirectory(dir=DATA) as tmp:
            subprocess.run([PG / "initdb", "-D", Path(tmp) / "db", "-U", "localdb",
                            "--pwfile=pg.key", "-A", "scram-sha-256", "--locale=C", "-E", "UTF8"],
                           check=True, stdout=sys.stderr, stdin=subprocess.DEVNULL, timeout=60)
            (Path(tmp) / "db").rename(DATA / "database")
    start([PG / "postgres", "-D", "database", "-h", "127.0.0.1", "-p", "38474", "-k", ""])
    Path("redis.conf").write_text(f"bind 127.0.0.1\nport 38475\nrequirepass {redispass}\nappendonly yes\n")
    start([ROOT / "redis-server", "redis.conf"])
    import psycopg
    import redis

    def dependencies():
        try:
            with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", ""), connect_timeout=2):
                return redis.Redis.from_url(os.environ["REDIS_URL"]).ping()
        except (psycopg.OperationalError, redis.ConnectionError):
            return False

    wait_for(dependencies)
    subprocess.run([PY, "-m", "alembic", "-c", API / "alembic.ini", "upgrade", "head"],
                   check=True, stdout=sys.stderr, stdin=subprocess.DEVNULL, timeout=120)
    check()
    from workspace_backup import command
    restored = command("startup")
    if restored == "restored":
        redis.Redis.from_url(os.environ["REDIS_URL"]).flushdb()
    cookies = asyncio.run(local_session())
    threading.Thread(target=start_local_models, daemon=True).start()
    start([PY, "-m", "uvicorn", "local_api:app", "--host", "127.0.0.1", "--port", "38473", "--no-access-log"])
    start([PY, "-m", "celery", "-A", "src.celery_app.celery_app", "worker", "--pool=solo", "-c", "1", "-l", "WARNING"])
    start([PY, "-m", "celery", "-A", "src.celery_app.celery_app", "beat", "-l", "WARNING"])
    start([ROOT / "node", ROOT / "web/server.js"], env=dict(
        NODE_ENV="production", NEXT_TELEMETRY_DISABLED="1",
        HOSTNAME="127.0.0.1", PORT="38472", HOME=os.environ["HOME"], PATH=os.environ["PATH"]))
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def ready():
        with socket.create_connection(("127.0.0.1", 38473), timeout=1):
            pass
        req = urllib.request.Request(WEB + "/api/backend/ready", headers={"x-planpilot-local": token})
        with opener.open(req, timeout=2) as result:
            return json.load(result)["status"] == "ready"

    wait_for(ready, 100)
    print(json.dumps(dict(url=WEB + "/studio/work", cookies=cookies, token=token, restored=restored)), flush=True)
    while not stop.wait(0.5):
        check()


def shutdown():
    for child in reversed(children):
        if child.poll() is None:
            child.send_signal(signal.SIGINT if child.args[0] == PG / "postgres" else signal.SIGTERM)
            try:
                child.wait(timeout=8)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    try:
        main()
    finally:
        shutdown()
