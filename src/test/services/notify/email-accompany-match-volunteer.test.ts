import { TranslatedIntoType } from "need4deed-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJsonFromUrl } from "../../../data/utils";
import {
  resetAccompanyMatchVolunteerTemplateCache,
  sendEmailAccompanyMatchVolunteer,
} from "../../../services/notify/events/email-accompany-match-volunteer";
import type { EmailTransport } from "../../../services/notify/types";

vi.mock("../../../data/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../data/utils")>();
  return { ...actual, fetchJsonFromUrl: vi.fn() };
});

const send = vi.fn();
const email: EmailTransport = { send };

beforeEach(() => {
  vi.clearAllMocks();
  resetAccompanyMatchVolunteerTemplateCache();
  vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
});

function buildOv(opportunityOver: Record<string, unknown> = {}) {
  return {
    id: 1,
    volunteerId: 1,
    volunteer: {
      person: { name: "Vera Volunteer", email: "vera@example.com" },
    },
    opportunity: {
      id: 1,
      title: "Hospital visit",
      accompanying: {
        address: "Main street 1",
        name: "Client",
        phone: "0123",
        languageToTranslate: TranslatedIntoType.ENGLISH_OK,
        postcode: { value: "10115" },
      },
      onetimer: { date: new Date("2026-03-05T13:30:00.000Z") },
      deal: {
        dealLanguage: [
          {
            language: { title: "Arabic", translation: "Arabisch" },
            purpose: "recipient",
          },
        ],
      },
      ...opportunityOver,
    },
  } as unknown as Parameters<typeof sendEmailAccompanyMatchVolunteer>[1];
}

describe("sendEmailAccompanyMatchVolunteer", () => {
  it("renders the accompanied person's language in the language of each part (be#1075)", async () => {
    await sendEmailAccompanyMatchVolunteer(email, buildOv());

    const msg = send.mock.calls[0][0];
    expect(msg.text).toContain("Languages: German/English-Arabic");
    expect(msg.text).toContain("Sprachen: Deutsch/Englisch-Arabisch");
    expect(msg.text).not.toContain("{{");
  });

  // be#1092: the appointment comment comes from infoConfidential, with
  // `info` only as a fallback for rows written before the hotfix.
  it("uses infoConfidential as the appointment comment", async () => {
    await sendEmailAccompanyMatchVolunteer(
      email,
      buildOv({ info: null, infoConfidential: "Confidential details" }),
    );

    expect(send.mock.calls[0][0].text).toContain("Confidential details");
  });

  it("prefers infoConfidential over info", async () => {
    await sendEmailAccompanyMatchVolunteer(
      email,
      buildOv({
        info: "Old public text",
        infoConfidential: "Confidential details",
      }),
    );

    const text = send.mock.calls[0][0].text;
    expect(text).toContain("Confidential details");
    expect(text).not.toContain("Old public text");
  });

  it("falls back to info for rows not yet migrated", async () => {
    await sendEmailAccompanyMatchVolunteer(
      email,
      buildOv({ info: "Legacy details", infoConfidential: null }),
    );

    expect(send.mock.calls[0][0].text).toContain("Legacy details");
  });

  it("adds the coordinator's note once, before the German signature", async () => {
    await sendEmailAccompanyMatchVolunteer(
      email,
      buildOv(),
      email,
      "Bitte 10 Minuten früher da sein.",
    );

    const text: string = send.mock.calls[0][0].text;
    expect(text.split("Bitte 10 Minuten früher da sein.")).toHaveLength(2);
    expect(text).toMatch(
      /Bitte 10 Minuten früher da sein\.\n\nDas Need4Deed-Team :\)$/,
    );
    expect(text).not.toContain("{{");
  });

  it("leaves no gap where the note would go when there is none", async () => {
    await sendEmailAccompanyMatchVolunteer(email, buildOv());

    const text: string = send.mock.calls[0][0].text;
    expect(text).toMatch(
      /Vielen Dank für dein Engagement\.\n\nDas Need4Deed-Team :\)$/,
    );
  });

  it("puts the note before the last paragraph of a CDN template with no slot", async () => {
    vi.mocked(fetchJsonFromUrl).mockResolvedValue({
      subject: "Deine Begleitung",
      text: "Dear {{ volunteerName }},\n\nThe Need4Deed Team :)\n\nHallo {{ volunteerName }},\n\nDas Need4Deed-Team :)",
    });

    await sendEmailAccompanyMatchVolunteer(
      email,
      buildOv(),
      email,
      "Bitte 10 Minuten früher da sein.",
    );

    expect(send.mock.calls[0][0].text).toBe(
      "Dear Vera Volunteer,\n\nThe Need4Deed Team :)\n\nHallo Vera Volunteer,\n\nBitte 10 Minuten früher da sein.\n\nDas Need4Deed-Team :)",
    );
  });
});
