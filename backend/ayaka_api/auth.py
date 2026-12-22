"""Bot check (Cloudflare Turnstile), then a signed pass that lasts an hour."""

import secrets
import time

import httpx
import jwt

SESSION_SECONDS = 3600
AUDIENCE = "ayaka-chat"
SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


def create_pass(secret: str) -> str:
    now = int(time.time())
    claims = {"jti": secrets.token_urlsafe(12), "aud": AUDIENCE, "iat": now, "exp": now + SESSION_SECONDS}
    return jwt.encode(claims, secret, algorithm="HS256")


def read_pass(token: str, secret: str) -> str | None:
    """The visitor's random session id, or None if the pass is forged or expired."""
    try:
        claims = jwt.decode(token, secret, algorithms=["HS256"], audience=AUDIENCE,
                            options={"require": ["exp", "jti", "aud"]})
    except jwt.InvalidTokenError:
        return None
    return claims["jti"]


async def passes_turnstile(token: str, secret: str, hostnames: set[str]) -> bool:
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.post(SITEVERIFY, json={"secret": secret, "response": token})
    result = response.json()
    if not result.get("success"):
        return False
    # Cloudflare's published test secrets start with "1x" and don't report the real hostname.
    return secret.startswith("1x") or result.get("hostname") in hostnames
