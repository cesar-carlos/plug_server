import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";

import { env } from "../config/env";
import { invalidToken } from "../errors/http_errors";
import type { Result } from "../errors/result";
import { tryCatch } from "../errors/try_catch";
import { TtlCache } from "./ttl_cache";

// ─── Access token ─────────────────────────────────────────────────────────────

export interface JwtAccessPayload {
  readonly sub: string;
  readonly email?: string;
  readonly role?: string;
  readonly principal_type?: "user" | "client";
  readonly agent_id?: string;
  readonly installation_version?: number;
  readonly provisional_hash?: string;
  readonly credentials_version?: number;
  readonly authority_version?: number;
  readonly iat?: number;
  /** JWT standard expiration (unix seconds). Always present in tokens we sign. */
  readonly exp?: number;
  readonly tokenType: "access";
}

export const signAccessToken = (payload: JwtAccessPayload): string => {
  const options: SignOptions = {
    expiresIn: env.jwtAccessExpiresIn as NonNullable<SignOptions["expiresIn"]>,
    issuer: env.jwtIssuer,
    audience: env.jwtAudience,
  };
  return jwt.sign(payload, env.jwtAccessSecret, options);
};

/**
 * Short-lived cache for `verifyAccessToken` results. Keys are the raw bearer
 * token; values are the decoded payload (only inserted on success). Cache hits
 * re-check the JWT `exp` claim before returning so an expired token is never
 * served from cache. `JWT_VERIFY_CACHE_TTL_MS=0` disables the cache entirely.
 *
 * Sized via `JWT_VERIFY_CACHE_MAX_SIZE` (default 2000) to bound RSS in
 * scenarios with many distinct sockets per replica.
 */
const verifyAccessTokenCache = new TtlCache<string, JwtAccessPayload>(
  env.jwtVerifyCacheTtlMs,
  env.jwtVerifyCacheMaxSize,
);

const isStillUnexpired = (payload: JwtAccessPayload, nowSeconds: number): boolean => {
  if (typeof payload.exp !== "number") {
    return true;
  }
  return payload.exp > nowSeconds;
};

const verifyAccessTokenUncached = (token: string): Result<JwtAccessPayload> => {
  return tryCatch(
    () => {
      const decoded = jwt.verify(token, env.jwtAccessSecret, {
        issuer: env.jwtIssuer,
        audience: env.jwtAudience,
      });
      if (
        typeof decoded !== "object" ||
        decoded === null ||
        !("sub" in decoded) ||
        decoded.tokenType !== "access"
      ) {
        throw invalidToken("Invalid access token payload");
      }
      return decoded as JwtAccessPayload;
    },
    "Invalid or expired access token",
    { statusCode: 401, code: "INVALID_TOKEN" },
  );
};

export const verifyAccessToken = (token: string): Result<JwtAccessPayload> => {
  if (env.jwtVerifyCacheTtlMs > 0) {
    const cached = verifyAccessTokenCache.get(token);
    if (cached !== undefined) {
      if (isStillUnexpired(cached, Math.floor(Date.now() / 1000))) {
        return { ok: true, value: cached };
      }
      verifyAccessTokenCache.delete(token);
    }
  }

  const result = verifyAccessTokenUncached(token);
  if (result.ok && env.jwtVerifyCacheTtlMs > 0) {
    verifyAccessTokenCache.set(token, result.value);
  }
  return result;
};

/**
 * Test-only: clears the in-memory access-token verification cache so unit and
 * integration suites can flip secrets / token shapes without coalescing on a
 * cached payload.
 */
export const _resetAccessTokenVerifyCacheForTests = (): void => {
  verifyAccessTokenCache.clear();
};

// ─── Refresh token ────────────────────────────────────────────────────────────

export interface JwtRefreshPayload {
  readonly sub: string;
  readonly jti: string;
  readonly tokenType: "refresh";
  readonly principal_type?: "user" | "client";
  readonly agent_id?: string;
  readonly installation_version?: number;
  readonly provisional_hash?: string;
}

export const signRefreshToken = (payload: JwtRefreshPayload): string => {
  const options: SignOptions = {
    expiresIn: env.jwtRefreshExpiresIn as NonNullable<SignOptions["expiresIn"]>,
    jwtid: payload.jti,
    issuer: env.jwtIssuer,
    audience: env.jwtAudience,
  };
  const tokenPayload: Record<string, unknown> = {
    sub: payload.sub,
    tokenType: "refresh",
    ...(payload.principal_type !== undefined ? { principal_type: payload.principal_type } : {}),
  };
  if (typeof payload.agent_id === "string" && payload.agent_id.trim() !== "") {
    tokenPayload.agent_id = payload.agent_id;
    if (payload.provisional_hash) tokenPayload.provisional_hash = payload.provisional_hash;
  }
  if (payload.installation_version !== undefined)
    tokenPayload.installation_version = payload.installation_version;
  return jwt.sign(tokenPayload, env.jwtRefreshSecret, options);
};

export const verifyRefreshToken = (token: string): Result<JwtRefreshPayload> => {
  return tryCatch(
    () => {
      const decoded = jwt.verify(token, env.jwtRefreshSecret, {
        issuer: env.jwtIssuer,
        audience: env.jwtAudience,
      });
      if (
        typeof decoded !== "object" ||
        decoded === null ||
        !("sub" in decoded) ||
        !("jti" in decoded) ||
        decoded.tokenType !== "refresh"
      ) {
        throw invalidToken("Invalid refresh token payload");
      }
      const payload = decoded as Record<string, unknown>;
      const agent_id =
        typeof payload.agent_id === "string" && payload.agent_id.trim() !== ""
          ? payload.agent_id
          : undefined;
      const principal_type =
        payload.principal_type === "user" || payload.principal_type === "client"
          ? payload.principal_type
          : undefined;
      return { ...decoded, agent_id, principal_type } as JwtRefreshPayload;
    },
    "Invalid or expired refresh token",
    { statusCode: 401, code: "INVALID_TOKEN" },
  );
};
