"""ConnectRPC authentication boundary for every method shape."""

from __future__ import annotations

from contextvars import Token
from uuid import UUID

from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.method import StreamType
from connectrpc.request import RequestContext

from uniffy.core.auth.principal import (
    AuthenticatedPrincipal,
    principal_from_access_token,
    reset_current_principal,
    set_current_principal,
)
from uniffy.core.auth.revocation import (
    RevocationUnavailableError,
    recent_token_revocation,
    token_revocation,
)
from uniffy.core.auth.tokens import decode_token_unsafe

PUBLIC_METHODS: frozenset[str] = frozenset({
    "auth.v1.AuthService/Register",
    "auth.v1.AuthService/Login",
    "auth.v1.AuthService/RefreshToken",
    "auth.v1.AuthService/GetAuthConfig",
    "auth.v1.AuthService/SetupDeployment",
    "auth.v1.AuthService/GetInvitation",
    "auth.v1.AuthService/AcceptInvitation",
    "auth.v1.AuthService/SendPasswordReset",
    "auth.v1.AuthService/VerifyPasswordResetToken",
    "auth.v1.AuthService/ResetPassword",
    "auth.v1.AuthService/RestoreAccount",
    "auth.v1.MfaService/BeginEnrollment",
    "auth.v1.MfaService/ConfirmEnrollment",
    "auth.v1.MfaService/GetMfaStatus",
    "auth.v1.MfaService/VerifyMfa",
    "notifications.v1.NotificationsService/GetVapidPublicKey",
})

# Credentials, sessions and recovery codes are minted or changed here, and a stream lives past
# any reuse window, so these never accept a reused not-revoked answer.
_FRESH_REVOCATION_SERVICES: frozenset[str] = frozenset({
    "auth.v1.AuthService",
    "auth.v1.MfaService",
})


def _needs_fresh_revocation(ctx: RequestContext, is_public: bool) -> bool:
    return (
        is_public
        or ctx.method.service_name in _FRESH_REVOCATION_SERVICES
        or ctx.method.stream_type != StreamType.UNARY
    )


class AuthenticationInterceptor:
    """Authenticate private RPCs and publish one principal for the request."""

    async def on_start(
        self,
        ctx: RequestContext,
    ) -> Token[AuthenticatedPrincipal | None] | None:
        authorization = ctx.request_headers.get("authorization", "")
        is_public = f"{ctx.method.service_name}/{ctx.method.name}" in PUBLIC_METHODS

        if not authorization.startswith("Bearer "):
            if is_public:
                return None
            raise ConnectError(Code.UNAUTHENTICATED, "Missing or invalid authorization header")

        bearer = authorization[7:]
        fresh = _needs_fresh_revocation(ctx, is_public)
        if is_public:
            try:
                principal = principal_from_access_token(bearer)
            except ConnectError:
                await self._enforce_public_token_revocation(bearer)
                return None
            await self._enforce_principal_revocation(principal, fresh=fresh)
            return set_current_principal(principal)

        principal = principal_from_access_token(bearer)
        await self._enforce_principal_revocation(principal, fresh=fresh)
        return set_current_principal(principal)

    async def on_end(
        self,
        token: Token[AuthenticatedPrincipal | None] | None,
        _ctx: RequestContext,
        _error: Exception | None,
    ) -> None:
        if token is not None:
            reset_current_principal(token)

    @staticmethod
    async def _enforce_principal_revocation(
        principal: AuthenticatedPrincipal, *, fresh: bool
    ) -> None:
        await AuthenticationInterceptor._enforce_revocation(
            principal.user_id, principal.token_version, principal.session_id, fresh=fresh
        )

    @staticmethod
    async def _enforce_revocation(
        user_id: UUID, token_version: int | None, session_id: UUID | None, *, fresh: bool
    ) -> None:
        check = token_revocation if fresh else recent_token_revocation
        try:
            revoked = await check(user_id, token_version, session_id)
        except RevocationUnavailableError as exc:
            raise ConnectError(Code.UNAVAILABLE, "Authentication temporarily unavailable") from exc
        if revoked is not None:
            raise ConnectError(Code.UNAUTHENTICATED, "Credentials have been revoked")

    @staticmethod
    async def _enforce_public_token_revocation(token: str) -> None:
        try:
            claims = decode_token_unsafe(token)
            user_id = UUID(str(claims["sub"]))
        except Exception:
            return

        try:
            session_id = UUID(str(claims["sid"])) if claims.get("sid") is not None else None
        except ValueError as exc:
            raise ConnectError(Code.UNAUTHENTICATED, "Invalid session") from exc
        await AuthenticationInterceptor._enforce_revocation(
            user_id, claims.get("tkv"), session_id, fresh=True
        )


__all__ = ["AuthenticationInterceptor", "PUBLIC_METHODS"]
