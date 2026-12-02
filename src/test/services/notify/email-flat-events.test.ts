import { AgentMembershipStatus, AgentRoleType } from "need4deed-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorEmailRecipient } from "../../../config/constants";
import Agent from "../../../data/entity/opportunity/agent.entity";
import { fetchJsonFromUrl } from "../../../data/utils";
import logger from "../../../logger";
import {
  ACCOMPANY_MATCH_BUILTIN,
  ACCOMPANY_NOT_FOUND_BUILTIN,
  INTRODUCTION_BUILTIN,
  NEW_REGULAR_BUILTIN,
  POST_MATCH_CHECKUP_BUILTIN,
  REGULAR_UPDATE_BUILTIN,
  STALE_BUILTIN,
  SUGGESTION_BUILTIN,
} from "../../../services/notify/builtin-content";
import {
  resetAccompanyMatchTemplateCache,
  sendEmailAccompanyMatch,
} from "../../../services/notify/events/email-accompany-match";
import {
  resetAccompanyNotFoundTemplateCache,
  sendEmailAccompanyNotFound,
} from "../../../services/notify/events/email-accompany-not-found";
import {
  resetIntroductionTemplateCache,
  sendEmailIntroduction,
} from "../../../services/notify/events/email-introduction";
import {
  resetNewRegularTemplateCache,
  sendEmailNewRegular,
} from "../../../services/notify/events/email-new-regular";
import {
  resetPostMatchCheckupTemplateCache,
  sendEmailPostMatchCheckup,
} from "../../../services/notify/events/email-post-match-checkup";
import {
  resetRegularUpdateTemplateCache,
  sendEmailRegularUpdate,
} from "../../../services/notify/events/email-regular-update";
import {
  resetStaleTemplateCache,
  sendEmailStale,
} from "../../../services/notify/events/email-stale";
import {
  resetSuggestionTemplateCache,
  sendEmailSuggestion,
} from "../../../services/notify/events/email-suggestion";
import type { EmailTransport } from "../../../services/notify/types";

// Covers the 8 flat-content senders that (unlike email-verification and
// email-new-accompanying) had no dedicated test at all — each only ever ran
// through job tests with fastify.notify.* mocked out, so nothing exercised
// resolveFlatContent()'s actual manifest-vs-builtin selection for them. See
// be#838/be#839 review.
vi.mock("../../../data/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../data/utils")>();
  return { ...actual, fetchJsonFromUrl: vi.fn() };
});

const send = vi.fn();
const email: EmailTransport = { send };

function person(over: Record<string, unknown> = {}) {
  // A plain object literal, not a `Person` instance, so `.name` (a getter on
  // the real class computed from firstName/middleName/lastName) must be set
  // explicitly here — otherwise it silently resolves to `undefined` instead
  // of throwing, which a naive "no unresolved {{ }}" check wouldn't catch.
  return {
    firstName: "Test",
    lastName: "Person",
    name: "Test Person",
    email: "person@example.com",
    phone: "0301234567",
    users: [],
    ...over,
  };
}

function volunteer(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    person: person({
      firstName: "Vera",
      lastName: "Volunteer",
      name: "Vera Volunteer",
      email: "vera@example.com",
    }),
    deal: {
      postcode: { value: "10115" },
      dealLanguage: [],
      dealSkill: [],
      dealTimeslot: [],
    },
    statusCGC: "no",
    statusCgcProcess: "missing",
    statusVaccination: "no",
    shareContact: true,
    ...over,
  };
}

function opportunity(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    title: "Opportunity title",
    info: "some info",
    translationType: "Arabic",
    contactPerson: person({
      firstName: "Con",
      lastName: "Tact",
      name: "Con Tact",
      email: "contact@example.com",
    }),
    district: { title: "Mitte" },
    accompanying: {
      name: "Client",
      address: "Main street 1",
      phone: "0309876543",
      languageToTranslate: "Arabic",
      postcode: { value: "10115" },
    },
    onetimer: { date: new Date("2026-03-05T13:30:00.000Z") },
    ...over,
  };
}

function ov(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    volunteerId: 1,
    opportunityId: 1,
    volunteer: volunteer(),
    opportunity: opportunity(),
    ...over,
  };
}

const UNRESOLVED_PLACEHOLDER_RE = /\{\{\s*\w+\s*\}\}/;

const CASES = [
  {
    name: "sendEmailStale",
    builtin: STALE_BUILTIN,
    resetCache: resetStaleTemplateCache,
    send: () =>
      sendEmailStale(
        email,
        ov() as unknown as Parameters<typeof sendEmailStale>[1],
      ),
  },
  {
    name: "sendEmailPostMatchCheckup",
    builtin: POST_MATCH_CHECKUP_BUILTIN,
    resetCache: resetPostMatchCheckupTemplateCache,
    send: () =>
      sendEmailPostMatchCheckup(
        email,
        ov() as unknown as Parameters<typeof sendEmailPostMatchCheckup>[1],
      ),
  },
  {
    name: "sendEmailSuggestion",
    builtin: SUGGESTION_BUILTIN,
    resetCache: resetSuggestionTemplateCache,
    send: () =>
      sendEmailSuggestion(
        email,
        ov() as unknown as Parameters<typeof sendEmailSuggestion>[1],
      ),
  },
  {
    name: "sendEmailIntroduction",
    builtin: INTRODUCTION_BUILTIN,
    resetCache: resetIntroductionTemplateCache,
    send: () =>
      sendEmailIntroduction(
        email,
        ov() as unknown as Parameters<typeof sendEmailIntroduction>[1],
      ),
  },
  {
    name: "sendEmailAccompanyMatch",
    builtin: ACCOMPANY_MATCH_BUILTIN,
    resetCache: resetAccompanyMatchTemplateCache,
    send: () =>
      sendEmailAccompanyMatch(
        email,
        ov() as unknown as Parameters<typeof sendEmailAccompanyMatch>[1],
      ),
  },
  {
    name: "sendEmailAccompanyNotFound",
    builtin: ACCOMPANY_NOT_FOUND_BUILTIN,
    resetCache: resetAccompanyNotFoundTemplateCache,
    send: () =>
      sendEmailAccompanyNotFound(
        email,
        opportunity() as unknown as Parameters<
          typeof sendEmailAccompanyNotFound
        >[1],
      ),
  },
  {
    name: "sendEmailRegularUpdate",
    builtin: REGULAR_UPDATE_BUILTIN,
    resetCache: resetRegularUpdateTemplateCache,
    send: () =>
      sendEmailRegularUpdate(
        email,
        opportunity() as unknown as Parameters<
          typeof sendEmailRegularUpdate
        >[1],
      ),
  },
  {
    name: "sendEmailNewRegular",
    builtin: NEW_REGULAR_BUILTIN,
    resetCache: resetNewRegularTemplateCache,
    send: () =>
      sendEmailNewRegular(
        email,
        opportunity() as unknown as Parameters<typeof sendEmailNewRegular>[1],
      ),
  },
];

describe.each(CASES)("$name", ({ resetCache, send: doSend }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCache();
  });

  it("falls back to the real BUILTIN content with no unresolved placeholders", async () => {
    vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));

    await doSend();

    const msg = send.mock.calls[0][0];
    // builtin.subject/text may themselves contain {{ placeholders }} (e.g.
    // accompanymatch's subject) — check the *sent* message resolved them,
    // rather than exact-matching the raw, unfilled builtin content.
    expect(msg.subject).not.toMatch(UNRESOLVED_PLACEHOLDER_RE);
    expect(msg.subject).not.toContain("undefined");
    expect(msg.text ?? "").not.toMatch(UNRESOLVED_PLACEHOLDER_RE);
    expect(msg.text ?? "").not.toContain("undefined");
    expect(msg.html ?? "").not.toMatch(UNRESOLVED_PLACEHOLDER_RE);
  });

  // be#961: emails carry personal data, so nothing of a rendered email may
  // reach the logs, at any level.
  it("logs nothing from the rendered email", async () => {
    vi.mocked(fetchJsonFromUrl).mockResolvedValue({
      subject: "LOGCHECK SUBJECT",
      text: "LOGCHECK BODY",
      html: "<p>LOGCHECK HTML</p>",
    });
    const spies = (["debug", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => logger),
    );

    try {
      await doSend();

      expect(send).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(spies.map((spy) => spy.mock.calls));
      expect(logged).not.toContain("LOGCHECK");
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it("prefers a valid flat CDN manifest over the builtin fallback", async () => {
    vi.mocked(fetchJsonFromUrl).mockResolvedValue({
      subject: "MANIFEST SUBJECT MARKER",
      text: "manifest body, no placeholders",
    });

    await doSend();

    const msg = send.mock.calls[0][0];
    expect(msg.subject).toBe("MANIFEST SUBJECT MARKER");
  });
});

describe.each([
  ["sendEmailRegularUpdate", sendEmailRegularUpdate],
  ["sendEmailAccompanyNotFound", sendEmailAccompanyNotFound],
] as const)("%s without a contact email", (_, sendEmail) => {
  const member = (name: string, email?: string) => ({
    role: AgentRoleType.VOLUNTEER_COORDINATOR,
    status: AgentMembershipStatus.ACTIVE,
    person: person({ name, email }),
  });
  const ngo = (...agentPerson: ReturnType<typeof member>[]) =>
    new Agent({ agentPerson } as unknown as Partial<Agent>);
  const withoutContactEmail = (over: Record<string, unknown> = {}) =>
    opportunity({
      contactPerson: person({ email: null }),
      agent: ngo(member("Rita Rep", "rep@example.com")),
      ...over,
    }) as unknown as Parameters<typeof sendEmail>[1];

  beforeEach(() => {
    vi.clearAllMocks();
    resetRegularUpdateTemplateCache();
    resetAccompanyNotFoundTemplateCache();
    vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
  });

  it("writes to the NGO's representative", async () => {
    await sendEmail(email, withoutContactEmail());

    expect(send.mock.calls[0][0].to).toBe("rep@example.com");
    expect(send.mock.calls[0][0].text).toContain("Rita Rep");
  });

  it("writes to another NGO member when the representative has no email", async () => {
    await sendEmail(
      email,
      withoutContactEmail({
        agent: ngo(member("Rita Rep"), member("Mo Member", "mo@example.com")),
      }),
    );

    expect(send.mock.calls[0][0].to).toBe("mo@example.com");
  });

  it("never writes to the submitter, who may be our own staff", async () => {
    await sendEmail(
      email,
      withoutContactEmail({
        submittedByPerson: person({ email: "coordinator@need4deed.org" }),
      }),
    );

    expect(send.mock.calls[0][0].to).toBe("rep@example.com");
  });

  it("throws when neither the contact person nor the NGO has an email", async () => {
    await expect(
      sendEmail(email, withoutContactEmail({ agent: ngo(member("Rita Rep")) })),
    ).rejects.toThrow("no email for the contact person or NGO");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("schedule fallback for malformed Timeslot data (be#932)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetIntroductionTemplateCache();
    resetSuggestionTemplateCache();
    vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
  });

  const malformedDealTimeslot = [
    { timeslot: { id: 1, info: "only info set" } },
  ];

  it("sendEmailIntroduction still sends, with a fallback schedule and an alert to ERROR_EMAIL", async () => {
    await sendEmailIntroduction(
      email,
      ov({
        volunteer: volunteer({
          deal: { dealTimeslot: malformedDealTimeslot },
        }),
      }) as unknown as Parameters<typeof sendEmailIntroduction>[1],
    );

    expect(send).toHaveBeenCalledTimes(2);
    const [alert, message] = send.mock.calls.map(([msg]) => msg);
    expect(alert.to).toBe(errorEmailRecipient);
    expect(alert.subject).toContain("sendEmailIntroduction");
    expect(message.text ?? "").toContain("wird noch abgestimmt");
    expect(message.text ?? "").not.toContain("undefined");
  });

  it("sendEmailSuggestion still sends, with a per-language fallback schedule and an alert to ERROR_EMAIL", async () => {
    await sendEmailSuggestion(
      email,
      ov({
        // The opportunity's own dealTimeslot, not the volunteer's — fixed
        // in be#1042 to read the opportunity's schedule instead.
        opportunity: opportunity({
          deal: { dealTimeslot: malformedDealTimeslot },
        }),
      }) as unknown as Parameters<typeof sendEmailSuggestion>[1],
    );

    expect(send).toHaveBeenCalledTimes(2);
    const [alert, message] = send.mock.calls.map(([msg]) => msg);
    expect(alert.to).toBe(errorEmailRecipient);
    expect(alert.subject).toContain("sendEmailSuggestion");
    expect(message.text ?? "").toContain("When: to be confirmed.");
    expect(message.text ?? "").toContain("Wann: wird noch abgestimmt.");
    expect(message.text ?? "").not.toContain("undefined");
    expect(alert.text).toContain('"en":"to be confirmed"');
  });

  it("sends the alert through errorTransport (not email) when the two differ", async () => {
    const errorSend = vi.fn();
    const errorTransport: EmailTransport = { send: errorSend };

    await sendEmailIntroduction(
      email,
      ov({
        volunteer: volunteer({
          deal: { dealTimeslot: malformedDealTimeslot },
        }),
      }) as unknown as Parameters<typeof sendEmailIntroduction>[1],
      errorTransport,
    );

    // The real introduction email went out through `email`, exactly once —
    // no alert mixed in.
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].to).not.toBe(errorEmailRecipient);
    // The alert went through `errorTransport`, not `email`.
    expect(errorSend).toHaveBeenCalledTimes(1);
    expect(errorSend.mock.calls[0][0].to).toBe(errorEmailRecipient);
  });
});

describe("sendEmailSuggestion one-of-these-times note", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSuggestionTemplateCache();
    vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
  });

  const weekly = (byDay: string, day: string) => ({
    timeslot: {
      id: 1,
      rrule: `FREQ=WEEKLY;BYDAY=${byDay};`,
      start: new Date(`2026-01-${day}T14:00:00`),
      end: new Date(`2026-01-${day}T17:00:00`),
    },
  });

  const sendWith = async (dealTimeslot: unknown[]) => {
    await sendEmailSuggestion(
      email,
      ov({
        opportunity: opportunity({ deal: { dealTimeslot } }),
      }) as unknown as Parameters<typeof sendEmailSuggestion>[1],
    );
    return send.mock.calls.at(-1)?.[0].text ?? "";
  };

  it("is added when the opportunity has several times", async () => {
    const text = await sendWith([weekly("MO", "05"), weekly("TU", "06")]);

    expect(text).toContain(
      "When: Monday, 14:00–17:00, Tuesday, 14:00–17:00 (you only need to be available at one of these times).",
    );
    expect(text).toContain(
      "Wann: Montag, 14:00–17:00, Dienstag, 14:00–17:00 (du musst nur zu einer dieser Zeiten verfügbar sein).",
    );
  });

  it("is left out when the opportunity has a single time", async () => {
    const text = await sendWith([weekly("MO", "05")]);

    expect(text).toContain("When: Monday, 14:00–17:00. If");
    expect(text).toContain("Wann: Montag, 14:00–17:00.\n");
  });

  it("is left out when the schedule falls back", async () => {
    const text = await sendWith([
      { timeslot: { id: 1, info: "only info set" } },
      { timeslot: { id: 2, info: "only info set" } },
    ]);

    expect(text).toContain("When: to be confirmed. If");
    expect(text).toContain("Wann: wird noch abgestimmt.\n");
  });
});

describe("sendEmailSuggestion location", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSuggestionTemplateCache();
    vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
  });

  const sendWith = async (over: Record<string, unknown>) => {
    await sendEmailSuggestion(
      email,
      ov({
        opportunity: opportunity({
          type: "regular",
          deal: { postcode: { value: "10115" }, dealTimeslot: [] },
          ...over,
        }),
      }) as unknown as Parameters<typeof sendEmailSuggestion>[1],
    );
    return send.mock.calls.at(-1)?.[0].text ?? "";
  };

  it("gives the NGO's PLZ when the opportunity has no own address", async () => {
    const text = await sendWith({ address: null });

    expect(text).toContain("in Berlin 10115.");
  });

  it("gives the own address's PLZ when the opportunity has one", async () => {
    const text = await sendWith({
      address: {
        street: "Weg 1",
        city: "Berlin",
        postcode: { value: "10247" },
      },
    });

    expect(text).toContain("in Berlin 10247.");
    expect(text).not.toContain("10115");
    expect(text).not.toContain("Weg 1");
  });
});

describe("sendEmailIntroduction location", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetIntroductionTemplateCache();
    vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
  });

  const ownAddress = {
    street: "Weg 1",
    city: "Berlin",
    postcode: { value: "10247" },
  };
  const sendWith = async (over: Record<string, unknown>) => {
    await sendEmailIntroduction(
      email,
      ov({ opportunity: opportunity(over) }) as unknown as Parameters<
        typeof sendEmailIntroduction
      >[1],
    );
    return send.mock.calls.at(-1)?.[0].text ?? "";
  };

  it("adds an Einsatzort line after the introduction for an opportunity with its own address", async () => {
    const text = await sendWith({ type: "regular", address: ownAddress });

    expect(text).toContain(
      "einander vorstellen.\nEinsatzort: Weg 1, 10247 Berlin\n \n",
    );
  });

  it("leaves out the skills sentence when the volunteer has no skills", async () => {
    const text = await sendWith({ type: "regular", address: null });

    expect(text).not.toContain("Fähigkeiten");
  });

  it("leaves the text as it was without an own address", async () => {
    const text = await sendWith({ type: "regular", address: null });

    expect(text).toContain("einander vorstellen.\n \n");
    expect(text).not.toContain("Einsatzort");
  });

  const sendAt = (own: Record<string, unknown>, ngo: Record<string, unknown>) =>
    sendWith({
      type: "regular",
      address: { postcode: { value: "10247" }, ...own },
      agent: {
        title: "NGO",
        address: { postcode: { value: "10247" }, ...ngo },
      },
    });

  it.each([
    ["case in the city", { city: "berlin" }],
    ["case in the street", { street: "WEG 1" }],
    ["a trailing space on the street", { street: "Weg 1 " }],
    [
      "leading, doubled and trailing spaces",
      { street: " Weg  1", city: "Berlin " },
    ],
  ])(
    "leaves the line out when the own address differs from the NGO's only in %s",
    async (_, ngo) => {
      const text = await sendAt(
        { street: "Weg 1", city: "Berlin" },
        { street: "Weg 1", city: "Berlin", ...ngo },
      );

      expect(text).not.toContain("Einsatzort");
    },
  );

  it("treats ß and ss as the same letter", async () => {
    const text = await sendAt(
      { street: "Hauptstrasse 5", city: "Berlin" },
      { street: "Hauptstraße 5", city: "Berlin" },
    );

    expect(text).not.toContain("Einsatzort");
  });

  it("treats a composed and a decomposed umlaut as the same street", async () => {
    const text = await sendAt(
      { street: "Müllerstr. 3", city: "Berlin" },
      { street: "Mu\u0308llerstr. 3", city: "Berlin" },
    );

    expect(text).not.toContain("Einsatzort");
  });

  it("treats a blank street like a missing one", async () => {
    const text = await sendAt(
      { street: "  ", city: "Berlin" },
      { street: null, city: "Berlin" },
    );

    expect(text).not.toContain("Einsatzort");
  });

  it("keeps the line, with tidied spacing, when the own address is somewhere else", async () => {
    const text = await sendAt(
      { street: " Hauptstr.  5", city: "Berlin" },
      { street: "Weg 1", city: "Berlin" },
    );

    expect(text).toContain("Einsatzort: Hauptstr. 5, 10247 Berlin\n");
  });

  it("leaves the line out when the own address is the NGO's address", async () => {
    const text = await sendWith({
      type: "regular",
      address: ownAddress,
      agent: { title: "NGO", address: { ...ownAddress } },
    });

    expect(text).not.toContain("Einsatzort");
    expect(text).toContain("Weg 1, 10247 Berlin");
  });
});

describe("coordinator's email note", () => {
  const NOTE = "Please bring <your> ID & arrive early.";

  beforeEach(() => {
    vi.clearAllMocks();
    resetSuggestionTemplateCache();
    resetIntroductionTemplateCache();
    resetAccompanyMatchTemplateCache();
    vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
  });

  it.each([
    {
      name: "sendEmailSuggestion",
      closing: "Das Need4Deed-Team :)\nvolunteer@need4deed.org",
      sendWith: (note?: string) =>
        sendEmailSuggestion(
          email,
          ov() as unknown as Parameters<typeof sendEmailSuggestion>[1],
          email,
          note,
        ),
    },
    {
      name: "sendEmailIntroduction",
      closing: "Viele Grüße\nNeed4Deed\ncontact@need4deed.org",
      sendWith: (note?: string) =>
        sendEmailIntroduction(
          email,
          ov() as unknown as Parameters<typeof sendEmailIntroduction>[1],
          email,
          note,
        ),
    },
    {
      name: "sendEmailAccompanyMatch",
      closing: "Viele Grüße\nNeed4Deed",
      sendWith: (note?: string) =>
        sendEmailAccompanyMatch(
          email,
          ov() as unknown as Parameters<typeof sendEmailAccompanyMatch>[1],
          email,
          note,
        ),
    },
  ])("$name puts the note above the closing", async ({ closing, sendWith }) => {
    await sendWith();
    await sendWith(NOTE);

    const [without, withNote] = send.mock.calls.map(([msg]) => msg.text);
    expect(without).not.toContain(NOTE);
    expect(without.endsWith(closing)).toBe(true);
    const beforeClosing = without.slice(0, -closing.length);
    const [separator] = beforeClosing.match(/\n[ ]?\n$/) ?? [""];
    expect(withNote).toBe(`${beforeClosing}${NOTE}${separator}${closing}`);
  });
});

describe("language/skill fallback for malformed dealLanguage/dealSkill data (be#942)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetIntroductionTemplateCache();
    resetAccompanyMatchTemplateCache();
    vi.mocked(fetchJsonFromUrl).mockRejectedValue(new Error("no CDN in tests"));
  });

  // An orphaned FK (the language/skill relation is null) is exactly what
  // getLanguages/getOptionItems throw on — see be#942.
  const malformedDealLanguage = [{ language: null }];
  const malformedDealSkill = [{ skill: null }];

  it("sendEmailIntroduction still sends, with a fallback language and an alert to ERROR_EMAIL", async () => {
    await sendEmailIntroduction(
      email,
      ov({
        volunteer: volunteer({
          deal: { dealLanguage: malformedDealLanguage },
        }),
      }) as unknown as Parameters<typeof sendEmailIntroduction>[1],
    );

    expect(send).toHaveBeenCalledTimes(2);
    const [alert, message] = send.mock.calls.map(([msg]) => msg);
    expect(alert.to).toBe(errorEmailRecipient);
    expect(alert.subject).toContain("sendEmailIntroduction");
    expect(alert.subject).toContain("dealLanguage data");
    expect(message.text ?? "").not.toContain("undefined");
    expect(message.text ?? "").not.toMatch(UNRESOLVED_PLACEHOLDER_RE);
  });

  it("sendEmailIntroduction still sends, with a fallback skills list and an alert to ERROR_EMAIL", async () => {
    await sendEmailIntroduction(
      email,
      ov({
        volunteer: volunteer({
          deal: { dealSkill: malformedDealSkill },
        }),
      }) as unknown as Parameters<typeof sendEmailIntroduction>[1],
    );

    expect(send).toHaveBeenCalledTimes(2);
    const [alert, message] = send.mock.calls.map(([msg]) => msg);
    expect(alert.to).toBe(errorEmailRecipient);
    expect(alert.subject).toContain("sendEmailIntroduction");
    expect(alert.subject).toContain("dealSkill data");
    expect(message.text ?? "").not.toContain("undefined");
    expect(message.text ?? "").not.toMatch(UNRESOLVED_PLACEHOLDER_RE);
  });

  it("sendEmailAccompanyMatch still sends, with a fallback language and an alert to ERROR_EMAIL", async () => {
    await sendEmailAccompanyMatch(
      email,
      ov({
        volunteer: volunteer({
          deal: { dealLanguage: malformedDealLanguage },
        }),
      }) as unknown as Parameters<typeof sendEmailAccompanyMatch>[1],
    );

    expect(send).toHaveBeenCalledTimes(2);
    const [alert, message] = send.mock.calls.map(([msg]) => msg);
    expect(alert.to).toBe(errorEmailRecipient);
    expect(alert.subject).toContain("sendEmailAccompanyMatch");
    expect(alert.subject).toContain("dealLanguage data");
    expect(message.text ?? "").not.toContain("undefined");
    expect(message.text ?? "").not.toMatch(UNRESOLVED_PLACEHOLDER_RE);
  });
});
