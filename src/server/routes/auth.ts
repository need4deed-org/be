import { FastifyInstance, FastifyPluginOptions, FastifyReply } from "fastify";
import fp from "fastify-plugin";
import { ApiAuthRefreshPost, ApiAuthRefreshResponse } from "need4deed-sdk";
import { AccountDeactivatedError, BadRequestError } from "../../config";
import {
  ACCESS_LIFESPAN_MS,
  accessCookieName,
  cookieOptions,
  REFRESH_LIFESPAN_MS,
  refreshCookieName,
} from "../../config/constants";
import User from "../../data/entity/user.entity";
import {
  getDummyPasswordHash,
  hashPassword,
  verifyPassword,
} from "../../data/utils";
import logger from "../../logger";
import { passwordFingerprint } from "../../services/notify";
import { responseSchema } from "../schema";
import { responseErrors } from "../schema/responseErrors";
import {
  changePasswordSchema,
  messageResponseSchema,
  refreshAccessResponseSchema,
  refreshAccessSchema,
  requestResetSchema,
  resetPasswordSchema,
  userLoginResponseSchema,
  userLoginSchema,
} from "../schema/user.schema";
import { ReplyMessage, RoutePrefix } from "../types";
import {
  isIssuedBeforeCutoff,
  isSessionIssuedBeforeCutoff,
} from "../utils/credentials-cutoff";
import {
  createRefreshSession,
  revokeRefreshSession,
  revokeUserRefreshSessions,
  rotateRefreshSession,
} from "../utils/data/refresh-session";
import { signAccessToken } from "../utils/data/sign-access-token";
import { signRefreshToken } from "../utils/data/sign-refresh-token";
import {
  createLoginAccountCap,
  createLoginIpCap,
  loginRateLimitKey,
} from "../utils/login-rate-limit";
import {
  getRefreshPayload,
  getRefreshToken,
  refreshRateLimitKey,
} from "../utils/refresh-token";

function clearAuthCookies(reply: FastifyReply) {
  reply.clearCookie(accessCookieName, cookieOptions);
  reply.clearCookie(refreshCookieName, cookieOptions);
}

async function authRoutes(
  fastify: FastifyInstance,
  options: FastifyPluginOptions,
) {
  const prefixedPath = options.prefix || RoutePrefix.AUTH;
  const loginAccountCap = createLoginAccountCap();
  await getDummyPasswordHash();

  async function issueSessionTokens(
    user: User,
    reply: FastifyReply,
  ): Promise<{ access: string; refresh: string }> {
    const access = signAccessToken(fastify, user);
    if (!access) {
      throw new Error("No token generated.");
    }
    const session = await createRefreshSession(
      fastify.db.refreshSessionRepository.manager,
      user.id,
    );
    const refresh = signRefreshToken(fastify, user, session);
    if (!refresh) {
      throw new Error("No token generated.");
    }
    reply.setCookie(accessCookieName, access, {
      ...cookieOptions,
      expires: new Date(Date.now() + ACCESS_LIFESPAN_MS),
    });
    reply.setCookie(refreshCookieName, refresh, {
      ...cookieOptions,
      expires: new Date(Date.now() + REFRESH_LIFESPAN_MS),
    });
    return { access, refresh };
  }

  fastify.post<{
    Body: {
      email: string;
      password: string;
    };
    Reply: {
      message: string;
      error?: string;
      data?: { access: string; refresh: string };
    };
  }>(
    prefixedPath + RoutePrefix.LOGIN,
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: "1 minute",
          hook: "preValidation",
          keyGenerator: loginRateLimitKey,
          onExceeded: () => logger.warn("Login failed: rate-limited-email-ip"),
        },
      },
      preHandler: [createLoginIpCap(), loginAccountCap.check],
      schema: {
        body: userLoginSchema,
        response: {
          200: userLoginResponseSchema,
          ...responseErrors,
        },
      },
    },
    async (request, reply) => {
      clearAuthCookies(reply);

      const { email, password } = request.body;

      if (!email || !password) {
        logger.warn("Login failed: empty-field");
        return reply
          .status(400)
          .send({ message: "Email and password are required." });
      }

      try {
        const userRepository = fastify.db.userRepository;
        if (!userRepository) {
          throw new Error("User repository is not initialized.");
        }

        const user = await userRepository.findOne({
          where: { email },
        });
        if (!user) {
          // same work and answer as a wrong password, so the reply doesn't reveal which emails exist
          await verifyPassword(password, await getDummyPasswordHash());
          loginAccountCap.release(request);
          logger.warn("Login failed: unknown-email");
          return reply.status(401).send({ message: "Bad credentials." });
        }

        const passwordMatches = user.password
          ? await user.checkPassword(password)
          : await verifyPassword(password, await getDummyPasswordHash()).then(
              () => false,
            );
        if (!passwordMatches) {
          logger.warn(`Login failed for user ${user.id}: wrong-password`);
          return reply.status(401).send({ message: "Bad credentials." });
        }
        loginAccountCap.release(request);

        if (!user.isActive && !user.deactivatedAt) {
          logger.warn(`Login failed for user ${user.id}: inactive`);
          return reply.status(403).send({ message: "User is not active." });
        }

        if (user.deactivatedAt) {
          logger.warn(`Login failed for user ${user.id}: deactivated`);
          const deactivated = new AccountDeactivatedError();
          return reply.status(deactivated.statusCode).send({
            error: AccountDeactivatedError.name,
            message: deactivated.message,
          });
        }

        const previous = getRefreshPayload(request);
        if (previous) {
          await revokeRefreshSession(
            fastify.db.refreshSessionRepository.manager,
            user.id,
            previous.sid,
          );
        }
        const { access, refresh } = await issueSessionTokens(user, reply);

        return reply.status(200).send({
          message: "Login successful.",
          data: { access, refresh },
        });
      } catch (error) {
        logger.error(`Login failed: server-error: ${error.message}`);
        return reply.status(500).send({ message: "Internal server error." });
      }
    },
  );

  fastify.post<{
    Body: ApiAuthRefreshPost;
    Reply: ApiAuthRefreshResponse | { message: string };
  }>(
    prefixedPath + RoutePrefix.REFRESH,
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: "1 minute",
          keyGenerator: refreshRateLimitKey,
        },
      },
      schema: {
        body: refreshAccessSchema,
        response: {
          200: refreshAccessResponseSchema,
          ...responseErrors,
        },
      },
    },
    async (request, reply) => {
      // verify if refresh token is provided and valid
      if (!getRefreshToken(request)) {
        throw new BadRequestError("Refresh token is required.");
      }
      const decoded = getRefreshPayload(request);
      if (!decoded) {
        clearAuthCookies(reply);
        throw new BadRequestError("Invalid refresh token.");
      }
      const id = decoded.id;

      const user = await fastify.db.userRepository.findOne({
        where: { id },
      });
      if (!user) {
        clearAuthCookies(reply);
        return reply.status(404).send({ message: "User not found." });
      }

      if (!user.isActive) {
        clearAuthCookies(reply);
        return reply.status(403).send({ message: "User is not active." });
      }
      if (isSessionIssuedBeforeCutoff(user, decoded.iat, decoded.ts)) {
        clearAuthCookies(reply);
        throw new BadRequestError("Invalid refresh token.");
      }

      const rotation = await rotateRefreshSession(
        fastify.db.refreshSessionRepository.manager,
        id,
        decoded,
      );
      if (rotation.kind === "reuse") {
        logger.warn(
          `Refresh token reuse for user ${id}, session ${decoded.sid} revoked`,
        );
      }
      if (rotation.kind === "grace") {
        const secondsSinceRotation = Math.round(
          (Date.now() - rotation.rotatedAt.getTime()) / 1000,
        );
        logger.info(
          `Refresh grace for user ${id}, session ${decoded.sid}, ${secondsSinceRotation}s after rotation`,
        );
      }
      if (rotation.kind === "reuse" || rotation.kind === "invalid") {
        clearAuthCookies(reply);
        throw new BadRequestError("Invalid refresh token.");
      }

      try {
        const access = signAccessToken(fastify, user);

        if (!access) {
          throw new Error("No token generated.");
        }

        const refresh = signRefreshToken(fastify, user, rotation.ids);

        if (!refresh) {
          throw new Error("No token generated.");
        }

        reply.setCookie(accessCookieName, access, {
          ...cookieOptions,
          expires: new Date(Date.now() + ACCESS_LIFESPAN_MS),
        });

        reply.setCookie(refreshCookieName, refresh, {
          ...cookieOptions,
          expires: new Date(Date.now() + REFRESH_LIFESPAN_MS),
        });

        return reply.status(200).send({ access, refresh });
      } catch (error) {
        logger.error(`Authentication error: ${error.message}`);
        return reply.status(500).send({ message: "Internal server error." });
      }
    },
  );

  fastify.post<{ Reply: { message: string } }>(
    prefixedPath + RoutePrefix.LOGOUT,
    {
      schema: {
        response: {
          200: messageResponseSchema,
          ...responseErrors,
        },
      },
    },
    async (request, reply) => {
      clearAuthCookies(reply);

      const refresh = getRefreshPayload(request);
      if (refresh) {
        await revokeRefreshSession(
          fastify.db.refreshSessionRepository.manager,
          refresh.id,
          refresh.sid,
        ).catch((err) => {
          logger.error(
            `Failed to revoke refresh session on logout for user ${refresh.id}: ${err instanceof Error ? err.message : err}`,
          );
        });
      }

      return reply.status(200).send({ message: "Logout successful." });
    },
  );

  fastify.post<{
    Body: { email: string };
    Reply: ReplyMessage;
  }>(
    prefixedPath + RoutePrefix.REQUEST_RESET,
    {
      config: { rateLimit: { max: 3, timeWindow: "5 minutes" } },
      schema: {
        body: requestResetSchema,
        response: responseSchema(""),
      },
    },
    async (request, reply) => {
      const { email } = request.body;

      const user = await fastify.db.userRepository.findOne({
        where: { email },
      });

      if (user?.isActive) {
        fastify.notify.passwordReset(user).catch((err) => {
          logger.error(
            `Failed to send password reset for user ${user.id}: ${err instanceof Error ? err.message : err}`,
          );
        });
      }

      return reply.status(200).send({
        message:
          "If an account with that email exists, a reset link has been sent.",
      });
    },
  );

  fastify.post<{
    Body: { token: string; newPassword: string };
    Reply: ReplyMessage;
  }>(
    prefixedPath + RoutePrefix.RESET_PASSWORD,
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: resetPasswordSchema,
        response: responseSchema(""),
      },
    },
    async (request, reply) => {
      const { token, newPassword } = request.body;
      const TOKEN_ERROR_MESSAGE = "Invalid reset token.";

      let payload: {
        id: number;
        email: string;
        type?: string;
        iat?: number;
        pwd?: string;
      };
      try {
        payload = await fastify.jwt.verify(token);
      } catch {
        return reply.status(400).send({ message: TOKEN_ERROR_MESSAGE });
      }

      if (payload.type !== "reset") {
        return reply.status(400).send({ message: TOKEN_ERROR_MESSAGE });
      }

      const user = await fastify.db.userRepository.findOne({
        where: { id: payload.id },
      });
      if (
        !user ||
        user.email !== payload.email ||
        user.deactivatedAt ||
        isIssuedBeforeCutoff(user, payload.iat) ||
        !user.password ||
        payload.pwd !== passwordFingerprint(user.password)
      ) {
        return reply.status(400).send({ message: TOKEN_ERROR_MESSAGE });
      }

      const hashed = await hashPassword(newPassword);
      const updated = await fastify.db.userRepository.manager.transaction(
        async (tx) => {
          const { affected } = await tx.update(
            User,
            { id: user.id, password: user.password },
            { password: hashed, sessionsValidAfter: new Date() },
          );
          if (!affected) {
            return false;
          }
          await revokeUserRefreshSessions(tx, user.id);
          return true;
        },
      );
      if (!updated) {
        return reply.status(400).send({ message: TOKEN_ERROR_MESSAGE });
      }
      logger.info(`Password set for user ${user.id} via reset-password`);

      return reply.status(200).send({
        message: "Password has been reset.",
      });
    },
  );

  fastify.post<{
    Body: { password: string; newPassword: string };
    Reply: ReplyMessage;
  }>(
    prefixedPath + RoutePrefix.CHANGE_PASSWORD,
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: "1 minute",
          hook: "preHandler",
          keyGenerator: (request) =>
            `password-change-user:${request.authUser!.id}`,
        },
      },
      onRequest: [fastify.authenticate()],
      schema: {
        body: changePasswordSchema,
        response: responseSchema(""),
      },
    },
    async (request, reply) => {
      const { password, newPassword } = request.body;
      const authUser = request.authUser!;

      if (!(await authUser.checkPassword(password))) {
        return reply
          .status(400)
          .send({ message: "Current password is incorrect." });
      }

      const hashed = await hashPassword(newPassword);
      const cutoff = new Date();
      await fastify.db.userRepository.manager.transaction(async (tx) => {
        await tx.update(
          User,
          { id: authUser.id },
          { password: hashed, sessionsValidAfter: cutoff },
        );
        await revokeUserRefreshSessions(tx, authUser.id);
      });
      authUser.sessionsValidAfter = cutoff;
      logger.info(`Password set for user ${authUser.id} via change-password`);
      try {
        await issueSessionTokens(authUser, reply);
      } catch (err) {
        logger.error(
          `change-password: new session for user ${authUser.id} failed: ${err instanceof Error ? err.message : err}`,
        );
        clearAuthCookies(reply);
        return reply.status(200).send({
          message: "Password has been changed. Please log in again.",
        });
      }

      return reply.status(200).send({
        message: "Password has been changed.",
      });
    },
  );
}

export default fp(authRoutes, {
  name: "auth-routes",
  dependencies: ["typeorm-plugin"],
});
