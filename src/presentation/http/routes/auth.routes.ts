import cookieParser from "cookie-parser";
import { Router } from "express";

import {
  agentLogin,
  approveRegistration,
  changePassword,
  getMe,
  login,
  logout,
  patchMe,
  refresh,
  register,
  registrationReviewPage,
  registrationStatus,
  rejectRegistration,
  retryRegistration,
} from "../controllers/auth.controller";
import { asyncHandler } from "../middlewares/async_handler";
import { requireAuthAndActiveAccount } from "../middlewares/auth.middleware";
import {
  credentialAuthRateLimit,
  loginRateLimit,
  tokenRefreshRateLimit,
} from "../middlewares/rate_limit.middleware";
import { validateRequest } from "../middlewares/validate.middleware";
import {
  agentLoginBodySchema,
  changePasswordBodySchema,
  loginBodySchema,
  logoutBodySchema,
  patchMeBodySchema,
  refreshBodySchema,
  registerBodySchema,
  registrationApproveBodySchema,
  registrationRejectBodySchema,
  registrationRetryBodySchema,
  registrationTokenQuerySchema,
} from "../validators/auth.validator";

export const authRouter = Router();

/**
 * Only `/auth/refresh` and `/auth/logout` consume `req.cookies.refresh_token`.
 * Mounting `cookieParser` per router keeps the parser off the global hot path
 * (`/agents/commands`, `/client/me/socket-events`, etc.) where cookies are
 * never read.
 */
authRouter.use(cookieParser());

/**
 * @openapi
 * /auth/register:
 *   post:
 *     summary: Register a new user
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [password]
 *             anyOf:
 *               - required: [email]
 *               - required: [username]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               username:
 *                 type: string
 *               password:
 *                 type: string
 *                 minLength: 8
 *               celular:
 *                 type: string
 *                 description: Optional Brazilian mobile only; normalized to E.164 on success. Must be unique among users when set.
 *     responses:
 *       201:
 *         description: Registration submitted; admin must approve before login
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [message, user]
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Registration pending approval
 *                 user:
 *                   type: object
 *                   required: [id, email, role, status]
 *                   properties:
 *                     id:
 *                       type: string
 *                       format: uuid
 *                     email:
 *                       type: string
 *                       format: email
 *                     celular:
 *                       type: string
 *                       example: "+5511987654321"
 *                     role:
 *                       type: string
 *                     status:
 *                       type: string
 *                       example: pending
 *                 approvalToken:
 *                   type: string
 *                   description: Present only in non-production (local automation); opaque approval token
 *       409:
 *         description: Email or phone number already in use
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 */
authRouter.post(
  "/register",
  credentialAuthRateLimit,
  validateRequest({ body: registerBodySchema }),
  asyncHandler(register),
);

/**
 * @openapi
 * /auth/registration/review:
 *   get:
 *     summary: Admin review page (HTML) for pending registration
 *     description: Read-only page with POST forms to approve or reject. Does not mutate state on GET.
 *     tags: [Auth]
 *     parameters:
 *       - in: query
 *         name: token
 *         required: true
 *         schema:
 *           type: string
 *           minLength: 32
 *           maxLength: 128
 *           pattern: '^[A-Za-z0-9_-]+$'
 *     responses:
 *       200:
 *         description: HTML document with approve/reject forms
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 */
authRouter.get(
  "/registration/review",
  credentialAuthRateLimit,
  validateRequest({ query: registrationTokenQuerySchema }),
  asyncHandler(registrationReviewPage),
);

/**
 * @openapi
 * /auth/registration/status:
 *   get:
 *     summary: Poll registration approval token state
 *     tags: [Auth]
 *     parameters:
 *       - in: query
 *         name: token
 *         required: true
 *         schema:
 *           type: string
 *           minLength: 32
 *           maxLength: 128
 *           pattern: '^[A-Za-z0-9_-]+$'
 *     responses:
 *       200:
 *         description: Token is still valid (pending) or past expiry (expired)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [status]
 *               properties:
 *                 status:
 *                   type: string
 *                   enum: [pending, expired]
 *       404:
 *         description: Invalid token or already consumed
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 */
authRouter.get(
  "/registration/status",
  credentialAuthRateLimit,
  validateRequest({ query: registrationTokenQuerySchema }),
  asyncHandler(registrationStatus),
);

/**
 * @openapi
 * /auth/registration/retry:
 *   post:
 *     summary: Retry a rejected user registration approval request
 *     description: Always returns a generic 202 response; when eligible, reopens the registration and emails a new approval link.
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               password:
 *                 type: string
 *                 minLength: 1
 *     responses:
 *       202:
 *         description: Retry accepted generically
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [message]
 *               properties:
 *                 message:
 *                   type: string
 *                   example: If eligible, a new approval request will be sent.
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.post(
  "/registration/retry",
  credentialAuthRateLimit,
  validateRequest({ body: registrationRetryBodySchema }),
  asyncHandler(retryRegistration),
);

/**
 * @openapi
 * /auth/registration/approve:
 *   post:
 *     summary: Approve a pending registration (activates the user)
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token]
 *             properties:
 *               token:
 *                 type: string
 *                 minLength: 32
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9_-]+$'
 *         application/x-www-form-urlencoded:
 *           schema:
 *             type: object
 *             required: [token]
 *             properties:
 *               token:
 *                 type: string
 *     responses:
 *       200:
 *         description: Decision confirmation (HTML)
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       404:
 *         description: Invalid or unknown token
 *       409:
 *         description: Registration already processed
 *       410:
 *         description: Approval link expired
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 */
authRouter.post(
  "/registration/approve",
  credentialAuthRateLimit,
  validateRequest({ body: registrationApproveBodySchema }),
  asyncHandler(approveRegistration),
);

/**
 * @openapi
 * /auth/registration/reject:
 *   post:
 *     summary: Reject a pending registration
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token]
 *             properties:
 *               token:
 *                 type: string
 *                 minLength: 32
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9_-]+$'
 *               reason:
 *                 type: string
 *                 maxLength: 500
 *                 description: Optional message emailed to the user
 *         application/x-www-form-urlencoded:
 *           schema:
 *             type: object
 *             required: [token]
 *             properties:
 *               token:
 *                 type: string
 *               reason:
 *                 type: string
 *                 maxLength: 500
 *     responses:
 *       200:
 *         description: Decision confirmation (HTML)
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       404:
 *         description: Invalid or unknown token
 *       409:
 *         description: Registration already processed
 *       410:
 *         description: Link expired
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 */
authRouter.post(
  "/registration/reject",
  credentialAuthRateLimit,
  validateRequest({ body: registrationRejectBodySchema }),
  asyncHandler(rejectRegistration),
);

/**
 * @openapi
 * /auth/login:
 *   post:
 *     summary: Login with email and password
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               password:
 *                 type: string
 *     responses:
 *       200:
 *         description: Login successful
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthResponse'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
authRouter.post(
  "/login",
  loginRateLimit,
  validateRequest({ body: loginBodySchema }),
  asyncHandler(login),
);

/**
 * @openapi
 * /auth/agent-login:
 *   post:
 *     summary: Login for agents (Socket.IO namespace /agents)
 *     description: >
 *       Issues access/refresh tokens scoped to `agentId` for connecting to `/agents`.
 *       Ownership is not created here: the official bind happens only when the agent
 *       completes `agent:register`. If the catalog row does not exist yet, the server
 *       will create/update it from `agent.getProfile` during the registration sync.
 *       If the `agentId` already belongs to another user, login is rejected.
 *       After recovery both installation credentials are required on every agent login.
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [password, agentId]
 *             anyOf:
 *               - required: [email]
 *               - required: [username]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               username:
 *                 type: string
 *               password:
 *                 type: string
 *               agentId:
 *                 type: string
 *                 format: uuid
 *               installationId: {type: string, format: uuid}
 *               provisionalSecret: {type: string, pattern: '^[a-f0-9]{64}$', writeOnly: true, description: Optional creation proof for a fresh provisional UUID}
 *               installationSecret: {type: string, pattern: '^[a-f0-9]{64}$', writeOnly: true}
 *     responses:
 *       200:
 *         description: Agent login successful
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AgentAuthResponse'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         description: >
 *           Forbidden — e.g. inactive agent.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       409:
 *         description: Agent already linked to another user
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
authRouter.post(
  "/agent-login",
  loginRateLimit,
  validateRequest({ body: agentLoginBodySchema }),
  asyncHandler(agentLogin),
);

/**
 * @openapi
 * /auth/refresh:
 *   post:
 *     summary: Rotate refresh token and issue new access token
 *     description: >
 *       Rate-limited separately from password login (`REST_TOKEN_REFRESH_RATE_LIMIT_*`),
 *       not the stricter credential-auth limiter used on `/auth/login` and `/auth/agent-login`.
 *       Refresh token transport follows `RefreshTokenTransport`: JSON body and/or HttpOnly
 *       `refresh_token` cookie. When both are sent, **body > cookie** (non-empty body wins).
 *     tags: [Auth]
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RefreshTokenTransport'
 *     responses:
 *       200:
 *         description: New tokens issued
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthTokens'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
authRouter.post(
  "/refresh",
  tokenRefreshRateLimit,
  validateRequest({ body: refreshBodySchema }),
  asyncHandler(refresh),
);

/**
 * @openapi
 * /auth/logout:
 *   post:
 *     summary: Revoke the refresh token
 *     description: >
 *       Accepts the refresh token via JSON body and/or HttpOnly `refresh_token` cookie.
 *       When both are sent, **body > cookie** (non-empty body wins). The cookie is always
 *       cleared in the response even when revocation fails or no token is supplied.
 *     tags: [Auth]
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RefreshTokenTransport'
 *     responses:
 *       204:
 *         description: Logged out successfully
 */
authRouter.post(
  "/logout",
  credentialAuthRateLimit,
  validateRequest({ body: logoutBodySchema }),
  asyncHandler(logout),
);

/**
 * @openapi
 * /auth/me:
 *   get:
 *     summary: Get current authenticated user
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Profile from database (id, email, status, celular) plus JWT context (role, agentId)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 user:
 *                   type: object
 *                   properties:
 *                     id: { type: string, format: uuid }
 *                     sub: { type: string, description: Same as id (JWT compat) }
 *                     email: { type: string, format: email }
 *                     role: { type: string }
 *                     status: { type: string, enum: [pending, active, rejected, blocked] }
 *                     celular: { type: string, example: "+5511987654321" }
 *                     agentId: { type: string, format: uuid }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         description: Account is blocked (or insufficient role on other routes using active-account check)
 *       404:
 *         description: User no longer exists
 */
authRouter.get("/me", ...requireAuthAndActiveAccount, asyncHandler(getMe));

/**
 * @openapi
 * /auth/me:
 *   patch:
 *     summary: Update current user profile (mobile number)
 *     description: >
 *       Set `celular` to a valid Brazilian mobile (normalized to E.164) or `null` to remove it.
 *       The number must be unique among users when set.
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [celular]
 *             properties:
 *               celular:
 *                 oneOf:
 *                   - { type: string, description: Brazilian mobile, stored as E.164 }
 *                   - { type: "null", description: Remove stored mobile }
 *     responses:
 *       200:
 *         description: Updated profile (same shape as GET /auth/me)
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         description: Account is blocked
 *       404:
 *         description: User no longer exists
 *       409:
 *         description: Phone number already in use
 */
authRouter.patch(
  "/me",
  ...requireAuthAndActiveAccount,
  validateRequest({ body: patchMeBodySchema }),
  asyncHandler(patchMe),
);

/**
 * @openapi
 * /auth/password:
 *   patch:
 *     summary: Change password for authenticated user
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AuthChangePasswordRequest'
 *     responses:
 *       204:
 *         description: Password changed successfully (previous access and refresh sessions are invalidated)
 *       403:
 *         description: Account is blocked
 *       404:
 *         description: User no longer exists
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 */
authRouter.patch(
  "/password",
  ...requireAuthAndActiveAccount,
  validateRequest({ body: changePasswordBodySchema }),
  asyncHandler(changePassword),
);
