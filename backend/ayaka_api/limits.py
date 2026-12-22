"""Rate limits kept in memory.

That works because the API runs in a single container (max_containers=1 in modal_app.py).
Counts reset when it goes idle. Modal's workspace budget is the hard stop on spending.
"""

import ipaddress
import time
from collections import defaultdict, deque

MINUTE, HOUR = 60, 3600


class RateLimiter:
    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._windows: dict[str, int] = {}
        self._last_sweep = clock()

    def allow(self, key: str, limit: int, window: int) -> bool:
        """Count one hit on `key`. False if it already had `limit` hits in the last `window` seconds."""
        now = self._clock()
        self._sweep(now)
        hits = self._hits[key]
        self._windows[key] = window
        while hits and hits[0] <= now - window:
            hits.popleft()
        if len(hits) >= limit:
            return False
        hits.append(now)
        return True

    def _sweep(self, now: float) -> None:
        """Forget visitors who left, so memory doesn't grow forever."""
        if now - self._last_sweep < MINUTE:
            return
        self._last_sweep = now
        for key in [k for k, hits in self._hits.items() if not hits or hits[-1] <= now - self._windows[k]]:
            del self._hits[key], self._windows[key]


def ip_key(host: str | None) -> str:
    """One IPv6 user controls a whole /64, so count that as one address."""
    try:
        ip = ipaddress.ip_address(host or "")
    except ValueError:
        return "unknown"
    if ip.version == 6 and ip.ipv4_mapped is None:
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip)
