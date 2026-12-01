import { normalizeIP } from "@fastify/rate-limit";
import { FastifyReply, FastifyRequest } from "fastify";
import logger from "../../logger";

const LOGIN_IP_MAX = 30;
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_ACCOUNT_FAILURES_MAX = 20;
const LOGIN_ACCOUNT_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_TRACKED = 5000;

const clientIp = (request: FastifyRequest) => normalizeIP(request.ip, 56);

function loginEmail(request: FastifyRequest): string | undefined {
  const email = (request.body as { email?: unknown } | undefined)?.email;
  return typeof email === "string" && email.trim()
    ? email.trim().toLowerCase()
    : undefined;
}

export function loginRateLimitKey(request: FastifyRequest): string {
  const email = loginEmail(request);
  const ip = clientIp(request);
  return email ? `login-email-ip:${email}:${ip}` : `login-ip:${ip}`;
}

// @fastify/rate-limit runs only one limiter per request, so these caps count separately.
function createLoginCap(
  max: number,
  windowMs: number,
  keyOf: (request: FastifyRequest) => string | undefined,
  reason: string,
) {
  const windows = new Map<string, { count: number; startedAt: number }>();

  return async function loginCap(request: FastifyRequest, reply: FastifyReply) {
    const key = keyOf(request);
    if (key === undefined) {
      return;
    }
    const now = Date.now();
    const window = windows.get(key);
    if (!window || now - window.startedAt >= windowMs) {
      windows.delete(key);
      if (windows.size >= LOGIN_MAX_TRACKED) {
        windows.delete(windows.keys().next().value!);
      }
      windows.set(key, { count: 1, startedAt: now });
      return;
    }
    windows.delete(key);
    windows.set(key, window);
    window.count += 1;
    if (window.count > max) {
      logger.warn(`Login failed: ${reason}`);
      const retryAfterMs = window.startedAt + windowMs - now;
      return reply
        .header("retry-after", Math.ceil(retryAfterMs / 1000))
        .status(429)
        .send({
          statusCode: 429,
          error: "Too Many Requests",
          message: "Rate limit exceeded",
        });
    }
  };
}

export const createLoginIpCap = () =>
  createLoginCap(LOGIN_IP_MAX, LOGIN_WINDOW_MS, clientIp, "rate-limited-ip");

// each attempt holds a slot until it turns out not to be a wrong password, so parallel guesses can't slip past
export function createLoginAccountCap() {
  const attempts = new Map<string, { count: number; startedAt: number }>();

  const current = (key: string, now: number) => {
    const window = attempts.get(key);
    if (window && now - window.startedAt < LOGIN_ACCOUNT_WINDOW_MS) {
      return window;
    }
    attempts.delete(key);
    return undefined;
  };

  const dropExpired = (now: number) => {
    for (const [key, window] of attempts) {
      if (now - window.startedAt >= LOGIN_ACCOUNT_WINDOW_MS) {
        attempts.delete(key);
      }
    }
  };

  async function check(request: FastifyRequest, reply: FastifyReply) {
    const key = loginEmail(request);
    if (key === undefined) {
      return;
    }
    const now = Date.now();
    let window = current(key, now);
    if (!window) {
      if (attempts.size >= LOGIN_MAX_TRACKED) {
        dropExpired(now);
      }
      if (attempts.size >= LOGIN_MAX_TRACKED) {
        return;
      }
      window = { count: 0, startedAt: now };
      attempts.set(key, window);
    }
    if (window.count >= LOGIN_ACCOUNT_FAILURES_MAX) {
      logger.warn("Login failed: rate-limited-account");
      return reply
        .header(
          "retry-after",
          Math.ceil((window.startedAt + LOGIN_ACCOUNT_WINDOW_MS - now) / 1000),
        )
        .status(429)
        .send({
          statusCode: 429,
          error: "Too Many Requests",
          message: "Rate limit exceeded",
        });
    }
    window.count += 1;
  }

  function release(request: FastifyRequest): void {
    const key = loginEmail(request);
    const window = key === undefined ? undefined : current(key, Date.now());
    if (window && window.count > 0) {
      window.count -= 1;
    }
  }

  return { check, release };
}

export const REGISTER_IP_RATE_LIMIT = {
  max: 20,
  timeWindow: 15 * 60 * 1000,
  keyGenerator: (request: FastifyRequest) => `register-ip:${clientIp(request)}`,
  onExceeded: () => logger.warn("Register failed: rate-limited-ip"),
};

export const publicFormRateLimit = (form: string) => ({
  max: 60,
  timeWindow: 15 * 60 * 1000,
  keyGenerator: (request: FastifyRequest) => `${form}-ip:${clientIp(request)}`,
  onExceeded: () => logger.warn(`Public form ${form}: rate-limited-ip`),
});
