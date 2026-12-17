"""Connect JSON calls against a running backend, timed per method like a browser tab makes them."""

import asyncio
import struct
import time
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

import aiohttp

from uniffy.core.json_codec import dumps_bytes, loads

_END_STREAM = 0x02
_SAMPLE_CAP = 200_000


@dataclass
class Recorder:
    """Latency samples and outcomes per method; counts stay exact past the sample cap."""

    seconds: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))
    outcomes: dict[str, dict[str, int]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(int))
    )
    actions: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))

    def record(self, method: str, seconds: float, outcome: str) -> None:
        samples = self.seconds[method]
        if len(samples) < _SAMPLE_CAP:
            samples.append(seconds)
        self.outcomes[method][outcome] += 1

    def record_action(self, action: str, seconds: float) -> None:
        self.actions[action].append(seconds)


class RpcError(Exception):
    def __init__(self, method: str, outcome: str) -> None:
        super().__init__(f"{method} failed: {outcome}")
        self.outcome = outcome


class ConnectClient:
    def __init__(
        self, http: aiohttp.ClientSession, base_url: str, token: str, recorder: Recorder
    ) -> None:
        self._http = http
        self._base = base_url.rstrip("/")
        self._recorder = recorder
        self._headers = {
            "Authorization": f"Bearer {token}",
            "Connect-Protocol-Version": "1",
            "User-Agent": "org-scale-simulator",
        }

    async def call(self, method: str, body: dict[str, Any]) -> dict[str, Any]:
        started = time.perf_counter()
        outcome = "exception"
        try:
            async with self._http.post(
                f"{self._base}/api/{method}",
                data=dumps_bytes(body),
                headers={**self._headers, "Content-Type": "application/json"},
            ) as response:
                payload = await response.read()
                if response.status == 200:  # noqa: PLR2004 - HTTP status
                    outcome = "ok"
                    return loads(payload) if payload else {}
                outcome = _connect_code(response.status, payload)
                raise RpcError(method, outcome)
        except (aiohttp.ClientError, TimeoutError) as exc:
            outcome = type(exc).__name__
            raise RpcError(method, outcome) from exc
        finally:
            self._recorder.record(method, time.perf_counter() - started, outcome)

    async def hold_stream(self, method: str, body: dict[str, Any]) -> None:
        """Keep one server stream open the way a tab does, reconnecting after a second."""
        data = dumps_bytes(body)
        envelope = struct.pack(">BI", 0, len(data)) + data
        while True:
            started = time.perf_counter()
            outcome = "closed"
            try:
                async with self._http.post(
                    f"{self._base}/api/{method}",
                    data=envelope,
                    headers={**self._headers, "Content-Type": "application/connect+json"},
                    timeout=aiohttp.ClientTimeout(total=None, sock_read=None),
                ) as response:
                    if response.status != 200:  # noqa: PLR2004 - HTTP status
                        outcome = f"http_{response.status}"
                    else:
                        outcome = await _drain(response)
            except asyncio.CancelledError:
                raise
            except (aiohttp.ClientError, TimeoutError) as exc:
                outcome = type(exc).__name__
            self._recorder.record(f"{method} (stream)", time.perf_counter() - started, outcome)
            await asyncio.sleep(1)


async def _drain(response: aiohttp.ClientResponse) -> str:
    while True:
        header = await response.content.readexactly(5)
        flags, length = struct.unpack(">BI", header)
        payload = await response.content.readexactly(length)
        if flags & _END_STREAM:
            error = loads(payload).get("error") if payload else None
            return f"end_{error.get('code')}" if error else "end_ok"


def _connect_code(status: int, payload: bytes) -> str:
    try:
        code = loads(payload).get("code")
    except Exception:  # noqa: BLE001 - any unreadable error body reports the status alone
        code = None
    return f"{status}:{code}" if code else str(status)
