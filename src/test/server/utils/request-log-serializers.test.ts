import { Writable } from "stream";
import Fastify from "fastify";
import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  notFoundHandler,
  redactUrlSecrets,
  withRequestLogSerializers,
} from "../../../server/utils/request-log-serializers";

describe("request log serializers", () => {
  it.each([
    [
      "/user/register-with-invite?token=abc.def",
      "/user/register-with-invite?token=[redacted]",
    ],
    [
      "/agent/register/status?x=1&token=abc&y=2",
      "/agent/register/status?x=1&token=[redacted]&y=2",
    ],
    ["/reset-password?resetToken=abc", "/reset-password?resetToken=[redacted]"],
    ["/volunteer/12", "/volunteer/12"],
  ])("redacts %s", (url, expected) => {
    expect(redactUrlSecrets(url)).toBe(expected);
  });

  it("keeps tokens out of a request's log lines", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const app = Fastify({
      loggerInstance: withRequestLogSerializers(pino(stream)),
    });
    app.setNotFoundHandler(notFoundHandler);
    app.get("/register", async () => ({ ok: true }));
    await app.ready();

    await app.inject({ url: "/register?token=secret-token-value" });
    await app.inject({ url: "/no-such-route?token=other-secret-value" });
    await app.close();

    const output = lines.join("");
    expect(output).toContain("/register?token=[redacted]");
    expect(output).toContain("/no-such-route?token=[redacted]");
    expect(output).not.toContain("secret-token-value");
    expect(output).not.toContain("other-secret-value");
  });
});
