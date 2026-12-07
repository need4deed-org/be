import { describe, expect, it, vi } from "vitest";
import logger from "../../../logger";
import {
  SuspendedEmailError,
  ValidatingEmailTransport,
} from "../../../services/notify/transports/validating";
import type { EmailTransport } from "../../../services/notify/types";

function buildTransports(rejectSuspended = false) {
  const deliverable: EmailTransport = { send: vi.fn() };
  const errorTransport: EmailTransport = { send: vi.fn() };
  const transport = new ValidatingEmailTransport(
    deliverable,
    errorTransport,
    "dev@need4deed.org",
    rejectSuspended,
  );
  return { deliverable, errorTransport, transport };
}

describe("ValidatingEmailTransport", () => {
  it("passes a valid message through to the deliverable transport unchanged", async () => {
    const { deliverable, errorTransport, transport } = buildTransports();
    const msg = {
      to: "person@example.com",
      subject: "Hello",
      text: "A valid body.",
    };

    await transport.send(msg);

    expect(deliverable.send).toHaveBeenCalledWith(msg);
    expect(errorTransport.send).not.toHaveBeenCalled();
  });

  it("leaves an NGO-owned volunteer's recipients, subject and text out of the report", async () => {
    const { deliverable, errorTransport, transport } = buildTransports();

    await transport.send({
      to: "volunteer@example.com",
      cc: "ngo@example.com",
      from: "notify@need4deed.org",
      subject: "Hello Anna {{ name }}",
      text: "Hello Anna, see you Monday.",
      redactReport: true,
    });

    expect(deliverable.send).not.toHaveBeenCalled();
    const report = vi.mocked(errorTransport.send).mock.calls[0][0];
    expect(report.subject).toBe(
      "[Suspended invalid email] NGO-owned volunteer",
    );
    expect(report.text).toContain("subject has an unresolved placeholder");
    expect(report.text).not.toContain("volunteer@example.com");
    expect(report.text).not.toContain("ngo@example.com");
    expect(report.text).not.toContain("Anna");
  });

  it("never passes the redaction flag on to the real transport", async () => {
    const { deliverable, transport } = buildTransports();

    await transport.send({
      to: "volunteer@example.com",
      subject: "Hello",
      text: "A valid body.",
      redactReport: true,
    });

    expect(deliverable.send).toHaveBeenCalledWith({
      to: "volunteer@example.com",
      subject: "Hello",
      text: "A valid body.",
    });
  });

  it("suspends an invalid message and reports it to the error recipient instead", async () => {
    const { deliverable, errorTransport, transport } = buildTransports();
    const msg = {
      to: "person@example.com",
      cc: "cc@example.com",
      from: "notify@need4deed.org",
      subject: "Date: {{ date }}",
      text: "some body",
    };

    await transport.send(msg);

    expect(deliverable.send).not.toHaveBeenCalled();
    expect(errorTransport.send).toHaveBeenCalledTimes(1);

    const report = vi.mocked(errorTransport.send).mock.calls[0][0];
    expect(report.to).toBe("dev@need4deed.org");
    expect(report.from).toBe("notify@need4deed.org");
    expect(report.subject).toBe("[Suspended invalid email] Date: {{ date }}");
    expect(report.text).toContain("subject has an unresolved placeholder");
    expect(report.text).toContain("Subject: Date: {{ date }}");
    expect(report.text).toContain("To: person@example.com");
    expect(report.text).toContain("Cc: cc@example.com");
    expect(report.text).toContain("some body");
  });

  it("reports reply-to and attachment names", async () => {
    const { errorTransport, transport } = buildTransports();

    await transport.send({
      to: "person@example.com",
      replyTo: ["cora@example.com", "team@example.com"],
      subject: "",
      text: "x",
      attachments: [
        {
          filename: "form.pdf",
          content: Buffer.from("%PDF"),
          contentType: "application/pdf",
        },
      ],
    });

    const report = vi.mocked(errorTransport.send).mock.calls[0][0];
    expect(report.text).toContain(
      "Reply-To: cora@example.com, team@example.com",
    );
    expect(report.text).toContain("Attachments: form.pdf");
  });

  it("still rejects with the problems when the report itself fails", async () => {
    const { errorTransport, transport } = buildTransports(true);
    vi.mocked(errorTransport.send).mockRejectedValue(new Error("smtp down"));

    await expect(
      transport.send({ to: "person@example.com", subject: "", text: "x" }),
    ).rejects.toBeInstanceOf(SuspendedEmailError);
  });

  it("reports a blank subject with a placeholder fallback in the report subject line", async () => {
    const { errorTransport, transport } = buildTransports();

    await transport.send({ to: "person@example.com", subject: "", text: "x" });

    const report = vi.mocked(errorTransport.send).mock.calls[0][0];
    expect(report.subject).toBe("[Suspended invalid email] (no subject)");
    expect(report.text).toContain("subject is blank");
  });

  // be#1102: the log names the problems, not the recipient or the subject;
  // the report to the error inbox carries those.
  it("logs a suspended email without its address or subject", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => logger);
    try {
      const { transport } = buildTransports();

      await transport.send({
        to: "vera-at-example.com",
        subject: "Begleitung für {{ clientName }}",
        text: "x",
      });

      const logged = JSON.stringify(error.mock.calls);
      expect(logged).toContain("doesn't look like an email address");
      expect(logged).toContain("subject has an unresolved placeholder");
      expect(logged).not.toContain("vera-at-example.com");
      expect(logged).not.toContain("Begleitung");
    } finally {
      error.mockRestore();
    }
  });

  it("with rejectSuspended, reports and then throws a SuspendedEmailError", async () => {
    const { deliverable, errorTransport, transport } = buildTransports(true);
    const error = vi.spyOn(logger, "error").mockImplementation(() => logger);
    try {
      const sent = transport.send({
        to: "not-an-address",
        subject: "Hello",
        text: "A valid body.",
      });

      await expect(sent).rejects.toBeInstanceOf(SuspendedEmailError);
      expect(errorTransport.send).toHaveBeenCalledTimes(1);
      expect(deliverable.send).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
