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

// each attempt holds a slot until it turns out not to be a failed login, so parallel guesses can't slip past
export function createLoginAccountCap() {
  type Window = { count: number; startedAt: number };
  const attempts = new Map<string, Window>();
  const counted = new WeakMap<
    FastifyRequest,
    { key: string; window: Window }
  >();

  // an attacker flooding junk emails must pay as many attempts per junk window as the target has, so evict the fewest-attempts window
  const makeRoom = (now: number) => {
    let victim: string | undefined;
    let fewest = Infinity;
    for (const [key, window] of attempts) {
      if (now - window.startedAt >= LOGIN_ACCOUNT_WINDOW_MS) {
        victim = key;
        break;
      }
      if (window.count < fewest) {
        victim = key;
        fewest = window.count;
        if (fewest <= 1) {
          break;
        }
      }
    }
    attempts.delete(victim!);
  };

  const touch = (key: string, now: number): Window => {
    const window = attempts.get(key);
    attempts.delete(key);
    if (window && now - window.startedAt < LOGIN_ACCOUNT_WINDOW_MS) {
      attempts.set(key, window);
      return window;
    }
    if (attempts.size >= LOGIN_MAX_TRACKED) {
      makeRoom(now);
    }
    const fresh = { count: 0, startedAt: now };
    attempts.set(key, fresh);
    return fresh;
  };

  async function check(request: FastifyRequest, reply: FastifyReply) {
    const key = loginEmail(request);
    if (key === undefined) {
      return;
    }
    const now = Date.now();
    const window = touch(key, now);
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
    counted.set(request, { key, window });
  }

  function release(request: FastifyRequest): void {
    const slot = counted.get(request);
    if (!slot) {
      return;
    }
    counted.delete(request);
    slot.window.count -= 1;
    if (slot.window.count <= 0 && attempts.get(slot.key) === slot.window) {
      attempts.delete(slot.key);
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
