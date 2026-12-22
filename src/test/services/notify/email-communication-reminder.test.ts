import { ContactType } from "need4deed-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { urlApp } from "../../../config/constants";
import { fetchJsonFromUrl } from "../../../data/utils";
import {
  resetCommunicationReminderTemplateCache,
  sendEmailCommunicationReminder,
  type EmailCommunicationReminderInput,
} from "../../../services/notify/events/email-communication-reminder";
import type { EmailTransport } from "../../../services/notify/types";
import { validateEmailMessage } from "../../../services/notify/validate-email-message";

vi.mock("../../../data/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../data/utils")>();
  return { ...actual, fetchJsonFromUrl: vi.fn() };
});

const send = vi.fn();
const email: EmailTransport = { send };

beforeEach(() => {
  vi.clearAllMocks();
  resetCommunicationReminderTemplateCache();
  vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
});

function input(
  over: Partial<EmailCommunicationReminderInput> = {},
): EmailCommunicationReminderInput {
  return {
    recipient: { email: "cora@example.com", name: "Cora", language: "en" },
    volunteerId: 7,
    volunteerName: "Vera Volunteer",
    contactType: ContactType.CALL,
    ...over,
  };
}

const sent = () => send.mock.calls[0][0];

describe("sendEmailCommunicationReminder", () => {
  it("reminds the planner in English with the volunteer and a profile link", async () => {
    await sendEmailCommunicationReminder(email, input());

    const message = sent();
    expect(message.to).toBe("cora@example.com");
    expect(message.subject).toBe(
      "Reminder: a call with Vera Volunteer today — Need4Deed",
    );
    expect(message.text).toContain("Hi Cora,");
    expect(message.text).toContain("you planned a call with Vera Volunteer");
    expect(message.text).toContain(`${urlApp}/en/dashboard/volunteers/7`);
    expect(validateEmailMessage(message)).toEqual([]);
  });

  it("writes German for a German recipient and names the planned contact", async () => {
    await sendEmailCommunicationReminder(
      email,
      input({
        recipient: { email: "cora@example.com", language: "de" },
        contactType: ContactType.TEXT_EMAIL,
      }),
    );

    const message = sent();
    expect(message.subject).toBe(
      "Erinnerung: eine Nachricht mit Vera Volunteer heute — Need4Deed",
    );
    expect(message.text).toContain("Hallo zusammen,");
    expect(message.text).toContain(`${urlApp}/de/dashboard/volunteers/7`);
  });

  it("keeps template braces in a name from being filled", async () => {
    await sendEmailCommunicationReminder(
      email,
      input({ volunteerName: "{{ link }}" }),
    );
    expect(sent().subject).not.toContain(urlApp);
  });
});
