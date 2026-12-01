import { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../../../server";

describe("Login per-account cap", () => {
  let fastify: FastifyInstance;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.close();
  });

  it("POST /auth/login blocks an account after 20 failed logins across IPs", async () => {
    const login = (email: string, i: number) =>
      fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: "whatever" },
        remoteAddress: `198.51.100.${i}`,
      });

    for (let i = 0; i < 20; i++) {
      expect((await login("distributed@example.com", i)).statusCode).not.toBe(
        429,
      );
    }
    const response = await login("distributed@example.com", 20);
    expect(response.statusCode).toBe(429);
    expect(response.json().message).toBe("Rate limit exceeded");
    expect((await login("other@example.com", 20)).statusCode).not.toBe(429);
  });

  it("POST /auth/login doesn't count logins rejected per email and IP toward the account", async () => {
    const attempt = (remoteAddress: string) =>
      fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: "victim@example.com", password: "whatever" },
        remoteAddress,
      });

    for (let i = 0; i < 30; i++) {
      await attempt("192.0.2.1");
    }
    expect((await attempt("192.0.2.1")).statusCode).toBe(429);
    expect((await attempt("192.0.2.3")).statusCode).not.toBe(429);
  });
});
