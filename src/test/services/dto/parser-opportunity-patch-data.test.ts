import {
  ApiOpportunityPatch,
  LangPurpose,
  OpportunityType,
  TranslatedIntoType,
} from "need4deed-sdk";
import { Repository } from "typeorm";
import { describe, expect, it, vi } from "vitest";
import { BadRequestError } from "../../../config";
import Language from "../../../data/entity/profile/language.entity";
import {
  assertValidMainCommunicationLanguages,
  parseOpportunity,
} from "../../../services/dto/parser-opportunity-patch-data";

describe("parseOpportunity", () => {
  it("throws BadRequestError when body is falsy", () => {
    expect(() =>
      parseOpportunity(undefined as unknown as ApiOpportunityPatch),
    ).toThrow(BadRequestError);
  });

  it("returns null for accompanying when no accompanyingDetails sent", () => {
    const result = parseOpportunity({});
    expect(result.accompanying).toBeNull();
  });

  it("maps base accompanying fields", () => {
    const result = parseOpportunity({
      accompanyingDetails: {
        appointmentAddress: "Musterstraße 1",
        refugeeName: "Jane Doe",
        refugeeNumber: "030123456",
        appointmentLanguage: TranslatedIntoType.DEUTSCHE,
      },
    });

    expect(result.accompanying).toMatchObject({
      address: "Musterstraße 1",
      name: "Jane Doe",
      phone: "030123456",
      languageToTranslate: TranslatedIntoType.DEUTSCHE,
    });
  });

  it("composes onetimerDate from appointmentDate + appointmentTime", () => {
    const result = parseOpportunity({
      accompanyingDetails: {
        appointmentDate: "2026-06-01",
        appointmentTime: "10:30",
      },
    });

    expect(result.onetimerDate).toBeInstanceOf(Date);
  });

  it("leaves onetimerDate undefined when no appointmentDate is sent", () => {
    const result = parseOpportunity({
      accompanyingDetails: {
        appointmentAddress: "Musterstraße 1",
      },
    });

    expect(result.onetimerDate).toBeUndefined();
  });

  it("does not set accompanying.postcode (resolved in route handler instead)", () => {
    const result = parseOpportunity({
      accompanyingDetails: {
        appointmentPostcode: "10115",
      },
    });

    expect(result.accompanying).not.toHaveProperty("postcode");
  });

  it("returns null for languages when no source arrays provided", () => {
    const result = parseOpportunity({});
    expect(result.languages).toBeNull();
  });

  it("maps refugeeLanguage to languages with RECIPIENT purpose", () => {
    const result = parseOpportunity({
      accompanyingDetails: {
        refugeeLanguage: [{ id: 5 }, { id: 6 }],
      },
    });

    expect(result.languages).toEqual({
      purposes: [LangPurpose.RECIPIENT, LangPurpose.TRANSLATION],
      items: [
        { id: 5, purpose: LangPurpose.RECIPIENT },
        { id: 6, purpose: LangPurpose.RECIPIENT },
      ],
    });
  });

  it("deduplicates refugeeLanguage against languagesResidents (same purpose, same id)", () => {
    const result = parseOpportunity({
      languagesResidents: [{ id: 5, title: "German" }],
      accompanyingDetails: {
        refugeeLanguage: [{ id: 5 }, { id: 7 }],
      },
    });

    expect(result.languages?.items).toEqual([
      { id: 5, purpose: LangPurpose.RECIPIENT },
      { id: 7, purpose: LangPurpose.RECIPIENT },
    ]);
  });

  it("keeps same id under different purposes (GENERAL + RECIPIENT)", () => {
    const result = parseOpportunity({
      languagesMain: [{ id: 5, title: "German" }],
      accompanyingDetails: {
        refugeeLanguage: [{ id: 5 }],
      },
    });

    expect(result.languages).toEqual({
      purposes: [
        LangPurpose.GENERAL,
        LangPurpose.RECIPIENT,
        LangPurpose.TRANSLATION,
      ],
      items: [
        { id: 5, purpose: LangPurpose.GENERAL },
        { id: 5, purpose: LangPurpose.RECIPIENT },
      ],
    });
  });

  it("replaces only the main languages when only languagesMain is sent", () => {
    const result = parseOpportunity({
      languagesMain: [{ id: 5, title: "German" }],
    });

    expect(result.languages).toEqual({
      purposes: [LangPurpose.GENERAL],
      items: [{ id: 5, purpose: LangPurpose.GENERAL }],
    });
  });

  it("clears the residents' languages when languagesResidents is sent empty", () => {
    const result = parseOpportunity({ languagesResidents: [] });

    expect(result.languages).toEqual({
      purposes: [LangPurpose.RECIPIENT, LangPurpose.TRANSLATION],
      items: [],
    });
  });

  it("clears the main languages when languagesMain is sent empty", () => {
    const result = parseOpportunity({ languagesMain: [] });

    expect(result.languages).toEqual({
      purposes: [LangPurpose.GENERAL],
      items: [],
    });
  });

  it.each([undefined, OpportunityType.ACCOMPANYING])(
    "clears an accompanying opportunity's residents' languages when refugeeLanguage is sent empty (opportunity_type %s)",
    (opportunityType) => {
      const result = parseOpportunity(
        {
          opportunity_type: opportunityType,
          accompanyingDetails: { refugeeLanguage: [] },
        },
        OpportunityType.ACCOMPANYING,
      );

      expect(result.languages).toEqual({
        purposes: [LangPurpose.RECIPIENT, LangPurpose.TRANSLATION],
        items: [],
      });
    },
  );

  it.each([
    [undefined, undefined],
    [undefined, OpportunityType.REGULAR],
    [OpportunityType.ACCOMPANYING, OpportunityType.REGULAR],
    [OpportunityType.REGULAR, OpportunityType.ACCOMPANYING],
  ])(
    "leaves languages alone when refugeeLanguage is sent empty with opportunity_type %s on a %s opportunity",
    (opportunityType, currentType) => {
      const result = parseOpportunity(
        {
          opportunity_type: opportunityType,
          accompanyingDetails: { refugeeLanguage: [] },
        },
        currentType,
      );

      expect(result.languages).toBeNull();
    },
  );

  it("skips in-place agent edit when agent.id is sent (relink intent)", () => {
    const result = parseOpportunity({
      agent: { id: 42 },
    });

    expect(result.agent).toBeNull();
  });

  it("keeps existing in-place agent edit when no agent.id is sent", () => {
    const result = parseOpportunity({
      agent: { name: "RAC Tegel" },
    });

    expect(result.agent).toMatchObject({ title: "RAC Tegel" });
  });

  it("skips in-place agent edit when agent.id is sent even with other fields", () => {
    const result = parseOpportunity({
      agent: {
        id: 7,
        name: "ignored",
      },
    });

    expect(result.agent).toBeNull();
  });
});

describe("assertValidMainCommunicationLanguages", () => {
  const findBy = vi.fn();
  const languageRepository = { findBy } as unknown as Repository<Language>;

  function mockLanguages(rows: { id: number; isoCode: string }[]) {
    findBy.mockResolvedValueOnce(rows);
  }

  it("resolves without querying when languagesMain is undefined", async () => {
    await expect(
      assertValidMainCommunicationLanguages(undefined, languageRepository),
    ).resolves.toBeUndefined();
    expect(findBy).not.toHaveBeenCalled();
  });

  it("resolves without querying when languagesMain is empty", async () => {
    await expect(
      assertValidMainCommunicationLanguages([], languageRepository),
    ).resolves.toBeUndefined();
    expect(findBy).not.toHaveBeenCalled();
  });

  it("resolves when the selection is German only", async () => {
    mockLanguages([{ id: 1, isoCode: "de" }]);
    await expect(
      assertValidMainCommunicationLanguages([{ id: 1 }], languageRepository),
    ).resolves.toBeUndefined();
  });

  it("resolves when the selection is German and English", async () => {
    mockLanguages([
      { id: 1, isoCode: "de" },
      { id: 2, isoCode: "en" },
    ]);
    await expect(
      assertValidMainCommunicationLanguages(
        [{ id: 1 }, { id: 2 }],
        languageRepository,
      ),
    ).resolves.toBeUndefined();
  });

  it("resolves when the selection is English only", async () => {
    mockLanguages([{ id: 2, isoCode: "en" }]);
    await expect(
      assertValidMainCommunicationLanguages([{ id: 2 }], languageRepository),
    ).resolves.toBeUndefined();
  });

  it("rejects a language other than German/English", async () => {
    mockLanguages([{ id: 3, isoCode: "fr" }]);
    await expect(
      assertValidMainCommunicationLanguages([{ id: 3 }], languageRepository),
    ).rejects.toThrow(BadRequestError);
  });

  it("rejects when one of the ids doesn't resolve to any language row", async () => {
    // Only 1 of the 2 requested ids came back — the other is stale/bogus and
    // must not be silently dropped from the check.
    mockLanguages([{ id: 1, isoCode: "de" }]);
    await expect(
      assertValidMainCommunicationLanguages(
        [{ id: 1 }, { id: 999999 }],
        languageRepository,
      ),
    ).rejects.toThrow(BadRequestError);
  });

  it("dedupes repeated/string-vs-number ids before checking resolution", async () => {
    // If ids weren't deduped first, findBy returning a single row for a
    // 3-times-repeated id would look like 2 unresolved ids and wrongly reject.
    mockLanguages([{ id: 1, isoCode: "de" }]);
    await expect(
      assertValidMainCommunicationLanguages(
        [{ id: 1 }, { id: 1 }, { id: "1" }],
        languageRepository,
      ),
    ).resolves.toBeUndefined();
  });
});
