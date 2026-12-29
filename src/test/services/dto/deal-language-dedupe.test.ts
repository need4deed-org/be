import {
  LangProficiency,
  LangPurpose,
  OpportunityLegacyFormData,
  OpportunityLegacyType,
  VolunteerFormData,
} from "need4deed-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import Language from "../../../data/entity/profile/language.entity";
import { dealParserOpportunity } from "../../../services/dto/parser-deal-opportunity";
import { dealParser } from "../../../services/dto/parser-deal-volunteer";
import {
  residentsLanguages,
  uniqueDealLanguages,
} from "../../../services/dto/utils";

const language = (id: number) => Object.assign(new Language(), { id });

describe("uniqueDealLanguages", () => {
  it("keeps one row per language and purpose", () => {
    const rows = [
      new DealLanguage({ language: language(1), purpose: LangPurpose.GENERAL }),
      new DealLanguage({ language: language(1), purpose: LangPurpose.GENERAL }),
      new DealLanguage({
        language: language(1),
        purpose: LangPurpose.TRANSLATION,
      }),
      new DealLanguage({ languageId: 2 }),
      new DealLanguage({ languageId: 2 }),
    ];

    expect(uniqueDealLanguages(rows)).toEqual([rows[0], rows[2], rows[3]]);
  });

  it("prefers the entry that has a proficiency", () => {
    const rows = [
      new DealLanguage({ language: language(4) }),
      new DealLanguage({
        language: language(4),
        proficiency: LangProficiency.NATIVE,
      }),
    ];

    expect(uniqueDealLanguages(rows)).toEqual([rows[1]]);
  });

  it("treats a missing purpose as general, the column default", () => {
    const rows = [
      new DealLanguage({ language: language(3) }),
      new DealLanguage({ language: language(3), purpose: LangPurpose.GENERAL }),
    ];

    expect(uniqueDealLanguages(rows)).toEqual([rows[0]]);
  });
});

describe("residentsLanguages", () => {
  it("keeps residents' purposes, one row per language", () => {
    const rows = [
      new DealLanguage({ language: language(1), purpose: LangPurpose.GENERAL }),
      new DealLanguage({
        language: language(2),
        purpose: LangPurpose.RECIPIENT,
      }),
      new DealLanguage({
        language: language(2),
        purpose: LangPurpose.TRANSLATION,
      }),
      new DealLanguage({
        language: language(3),
        purpose: LangPurpose.TRANSLATION,
      }),
    ];

    expect(residentsLanguages(rows)).toEqual([rows[1], rows[3]]);
  });

  it("keeps rows without a language id", () => {
    const rows = [
      new DealLanguage({ purpose: LangPurpose.RECIPIENT }),
      new DealLanguage({ purpose: LangPurpose.RECIPIENT }),
    ];

    expect(residentsLanguages(rows)).toEqual(rows);
  });
});

describe("legacy deal parsers", () => {
  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
  });

  it("saves a language listed twice on a volunteer form once", async () => {
    const deal = await dealParser({
      postcode: "10115",
      languages: [
        { title: "German", proficiency: LangProficiency.NATIVE },
        { title: "German", proficiency: LangProficiency.NATIVE },
      ],
    } as unknown as VolunteerFormData);

    expect(deal.dealLanguage).toHaveLength(1);
  });

  it.each([
    [OpportunityLegacyType.ACCOMPANYING, "de", LangPurpose.RECIPIENT],
    [OpportunityLegacyType.ACCOMPANYING, "ar", LangPurpose.RECIPIENT],
    [OpportunityLegacyType.VOLUNTEERING, "de", LangPurpose.GENERAL],
    [OpportunityLegacyType.VOLUNTEERING, "en", LangPurpose.GENERAL],
    [OpportunityLegacyType.VOLUNTEERING, "ar", LangPurpose.RECIPIENT],
  ])(
    "saves a legacy %s opportunity's language %s as %s",
    async (opportunityType, isoCode, purpose) => {
      const deal = await dealParserOpportunity(
        {
          opportunity_type: opportunityType,
          languages: [isoCode],
        } as unknown as OpportunityLegacyFormData,
        "10115",
      );

      expect(deal.dealLanguage.map((row) => row.purpose)).toEqual([purpose]);
    },
  );

  it("saves a language listed twice on an opportunity form once", async () => {
    const deal = await dealParserOpportunity(
      { languages: ["de", "de"] } as unknown as OpportunityLegacyFormData,
      "10115",
    );

    expect(deal.dealLanguage).toHaveLength(1);
  });
});
