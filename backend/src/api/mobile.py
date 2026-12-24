"""Opt-in LAN companion. Only the encrypted exchange endpoint is reachable on the LAN."""

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import socket
import time
from contextlib import contextmanager

import uvicorn
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from src import database
from src.config import settings
from src.core.time import utc_now
from src.deps import get_current_user
from src.models import CoachPreference, Device, User
from src.services.mobile_sync import Change, apply, pull
from src.services.runtime_model_config import _decrypt, _encrypt, config_path

router = APIRouter(prefix="/api/v1/mobile")
lan = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
lan.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost", "https://localhost", "capacitor://localhost"],
    allow_origin_regex=r"http://(127\.0\.0\.1|localhost):\d+",
    allow_methods=["POST"],
    allow_headers=["content-type"],
)
PORT = 38476
pair = None
server = None
worker = None
seen = {}
lock = asyncio.Lock()


def addresses() -> list[str]:
    """Return usable private IPv4 addresses in stable, local-first order.

    A laptop can have Wi-Fi, Ethernet, a USB adapter and VPN interfaces at the
    same time.  The old implementation returned whichever route the kernel
    selected for a reserved address.  That address is not necessarily the one
    reachable from the phone, which made an otherwise valid QR code fail.
    """
    found: list[str] = []

    def add(value: str) -> None:
        try:
            parsed = ipaddress.ip_address(value)
        except ValueError:
            return
        # `ipaddress.is_private` also includes benchmarking (198.18/15),
        # link-local (169.254/16) and other non-routable ranges.  Phones on a
        # normal LAN can only reach RFC1918 addresses here.  In particular,
        # VPN clients commonly install 198.18.0.1 and that address must never
        # be printed into a pairing QR code.
        rfc1918 = (
            parsed in ipaddress.ip_network("10.0.0.0/8")
            or parsed in ipaddress.ip_network("172.16.0.0/12")
            or parsed in ipaddress.ip_network("192.168.0.0/16")
        )
        if parsed.version == 4 and rfc1918:
            if value not in found:
                found.append(value)

    # Prefer the address used by the default route.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            sock.connect(("192.0.2.1", 9))
            add(sock.getsockname()[0])
        except OSError:
            pass

    # Include addresses advertised by the host name as a fallback.  This also
    # covers machines where the default route points to a VPN interface.
    try:
        for family, _kind, _proto, _canon, sockaddr in socket.getaddrinfo(
            socket.gethostname(), None, socket.AF_INET, socket.SOCK_STREAM
        ):
            if family == socket.AF_INET:
                add(sockaddr[0])
    except OSError:
        pass
    return found


def address():
    return (addresses() or [""])[0]


def read():
    path = config_path().with_name("mobile-link.enc")
    return (
        json.loads(_decrypt(path.read_text())) if path.exists() else {"enabled": False, "links": {}}
    )


def save(data):
    path = config_path().with_name("mobile-link.enc")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(_encrypt(json.dumps(data)))
    tmp.chmod(0o600)
    tmp.replace(path)


def desktop(user):
    if not os.getenv("LOCAL_CAPABILITY") or not user.is_admin:
        raise HTTPException(403, "仅本机工作台可管理配对")


class Listener(uvicorn.Server):
    @contextmanager
    def capture_signals(self):
        yield


async def start():
    global server, worker
    if worker and not worker.done():
        return
    if not os.getenv("LOCAL_CAPABILITY") or not read()["enabled"]:
        return
    # Pre-bind so a busy port cannot cause uvicorn to exit the main application.
    sock = socket.socket()
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("0.0.0.0", PORT))
        sock.listen(32)
        sock.setblocking(False)
    except OSError:
        sock.close()
        raise
    server = Listener(
        uvicorn.Config(
            lan,
            log_config=None,
            access_log=False,
            lifespan="off",
            proxy_headers=False,
            limit_concurrency=12,
            timeout_keep_alive=4,
        )
    )
    worker = asyncio.create_task(server.serve(sockets=[sock]))


async def stop():
    global pair
    pair = None
    if server and worker and not worker.done():
        server.should_exit = True
        await worker


@lan.get('/status')
async def lan_status():
    return {'enabled': bool(worker and not worker.done())}


@router.get("/status")
async def status(user: User = Depends(get_current_user)):
    desktop(user)
    return {
        "enabled": bool(worker and not worker.done()),
        "address": address(),
        "addresses": addresses(),
        "pairing": bool(pair and pair[2] > time.time()),
    }


@router.post("/pair")
async def begin(user: User = Depends(get_current_user)):
    global pair
    desktop(user)
    host = address()
    if not host:
        raise HTTPException(409, "请将电脑连接到局域网后重试")
    async with lock:
        data = read()
        await enable_listener(data)
        pair = (user.id, secrets.token_hex(16), time.time() + 180)
        return {
            "address": host,
            "addresses": addresses(),
            "code": pair[1],
            "expires": int(pair[2]),
        }


@router.post("/disable")
async def disable(user: User = Depends(get_current_user)):
    desktop(user)
    async with lock:
        data = read()
        data["enabled"] = False
        save(data)
    await stop()
    return {"enabled": False}


async def enable_listener(data):
    previous = data["enabled"]
    data["enabled"] = True
    save(data)
    try:
        await start()
    except OSError:
        data["enabled"] = previous
        save(data)
        raise HTTPException(409, "同步端口不可用") from None


@router.post("/enable")
async def enable(user: User = Depends(get_current_user)):
    desktop(user)
    async with lock:
        await enable_listener(read())
    return await status(user)


def cipher(key):
    return AESGCM(hashlib.sha256(("planpilot-v1:" + key).encode()).digest())


async def handle(data, device_id, payload):
    global pair
    if device_id == "pair":
        if not pair or payload.get("type") != "pair" or pair[2] <= time.time():
            raise ValueError()
        uid = pair[0]
        # Desktop installations share a local user ID. Bind phones to the
        # installation as well, without sending its secret to the client.
        workspace = hmac.new(
            settings.secret_key.encode(), ("phone:" + uid).encode(), hashlib.sha256
        ).hexdigest()
        if payload.get("workspace") and payload["workspace"] != workspace:
            return {"error": "wrong_workspace"}
        async with database.AsyncSessionLocal() as db:
            device = Device(
                user_id=uid,
                installation_id="mobile-" + secrets.token_hex(16),
                name="PlanPilot · " + str(payload.get("platform", "手机"))[:20],
                platform="mobile",
                app_version="1.0",
                last_seen_at=utc_now(),
            )
            db.add(device)
            await db.commit()
            key = secrets.token_hex(32)
            data["links"][device.id] = [uid, key]
            save(data)
            pair = None
            return {"id": device.id, "key": key, "workspace": workspace}
    uid = data["links"][device_id][0]
    async with database.AsyncSessionLocal() as db:
        device = await db.get(Device, device_id)
        user = await db.get(User, uid)
        if (
            not device
            or device.user_id != uid
            or device.revoked_at
            or not user
            or not user.is_active
        ):
            return {"error": "revoked"}
        if (utc_now() - device.last_seen_at).total_seconds() > 60:
            device.last_seen_at = utc_now()
            await db.commit()
        if payload.get("type") in ("ask", "pilo", "pull"):
            saved = await db.get(CoachPreference, uid)
            local_required = bool(saved and (saved.preferences or {}).get("model") == "local")
        if payload.get("type") == "pull":
            result = await pull(db, uid, payload.get("known", {}))
            result["timezone"] = user.timezone
            result["piloLocalOnly"] = local_required
            return result
    if payload.get("type") == "write":
        try:
            return await apply(
                database.engine, uid, device_id, Change.model_validate(payload["change"])
            )
        except (HTTPException, ValueError):
            return {"error": "内容不符合工作台要求，请检查日期、所属项目和正文。"}
    if payload.get("type") in ("ask", "pilo"):
        from src.services.mobile_pilo import answer_phone

        # Legacy clients only offered local chat and never requested cloud processing.
        request = (
            {"route": "local", "question": payload.get("question")}
            if payload["type"] == "ask"
            else payload.get("request")
        )
        return await answer_phone(request, local_required=local_required)
    raise ValueError()


@lan.post("/exchange")
async def exchange(request: Request):
    global seen
    try:
        if not ipaddress.ip_address(request.client.host).is_private:
            return Response(status_code=403)
        raw = bytearray()
        async with asyncio.timeout(10):
            async for part in request.stream():
                raw.extend(part)
                if len(raw) > 4_000_000:
                    return Response(status_code=413)
        frame = json.loads(raw)
        device_id = frame["id"]
        blob = base64.b64decode(frame["box"], validate=True)
        async with lock:
            data = read()
            if not data["enabled"]:
                raise ValueError()
            if device_id == "pair":
                if not pair or pair[2] < time.time():
                    raise ValueError()
                key = pair[1]
            else:
                key = data["links"][device_id][1]
            aes = cipher(key)
            body = json.loads(aes.decrypt(blob[:12], blob[12:], ("request:" + device_id).encode()))
            now = time.time()
            if (
                not isinstance(body, dict)
                or not isinstance(body.get("nonce"), str)
                or not 12 <= len(body["nonce"]) <= 80
            ):
                raise ValueError()
            if (
                not isinstance(body.get("time"), (float, int))
                or not now - 120 <= body["time"] <= now + 120
            ):
                raise ValueError()
            seen = {i: t for i, t in seen.items() if now - t < 245}
            if body["nonce"] in seen:
                raise ValueError()
            seen[body["nonce"]] = now
            if body.get("type") not in ("ask", "pilo"):
                result = await handle(data, device_id, body)
            elif device_id == "pair":
                raise ValueError()
        if body.get("type") in ("ask", "pilo"):
            result = await handle(data, device_id, body)
        iv = secrets.token_bytes(12)
        encrypted = aes.encrypt(
            iv,
            json.dumps(result, ensure_ascii=False).encode(),
            ("response:" + body["nonce"]).encode(),
        )
        return {"box": base64.b64encode(iv + encrypted).decode()}
    except (ValueError, KeyError, TypeError, TimeoutError, IndexError, AttributeError):
        return Response(status_code=403)
    except Exception as exc:
        from cryptography.exceptions import InvalidTag

        if isinstance(exc, InvalidTag):
            return Response(status_code=403)
        import logging

        logging.getLogger(__name__).warning("mobile_exchange_failed type=%s", type(exc).__name__)
        return Response(status_code=503)
