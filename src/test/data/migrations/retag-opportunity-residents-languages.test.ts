import { LangProficiency, LangPurpose } from "need4deed-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import Language from "../../../data/entity/profile/language.entity";
import { RetagOpportunityResidentsLanguages1798570146355 } from "../../../data/migrations/1798570146355-retag-opportunity-residents-languages";
import { DealType } from "../../../data/types";
import { firstSeeded } from "../../seeded";

describe("RetagOpportunityResidentsLanguages migration", () => {
  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
  });

  it("re-tags residents' languages as recipient and drops the duplicates it would create", async () => {
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const manager = queryRunner.manager;
      const languages = await manager.find(Language, {
        where: ["de", "en", "ar", "fa", "ru", "uk", "tr"].map((isoCode) => ({
          isoCode,
        })),
      });
      const lang = (isoCode: string) =>
        languages.find((language) => language.isoCode === isoCode)!.id;
      const postcode = await firstSeeded(manager.getRepository(Postcode));
      const [deal, outOfScope] = await manager.save([
        new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
        new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
      ]);

      const rows: [Deal, string, LangPurpose, LangProficiency?][] = [
        [deal, "de", LangPurpose.GENERAL],
        [deal, "en", LangPurpose.GENERAL],
        [deal, "ar", LangPurpose.GENERAL],
        [deal, "fa", LangPurpose.GENERAL, LangProficiency.NATIVE],
        [deal, "fa", LangPurpose.RECIPIENT, null as unknown as LangProficiency],
        [deal, "ru", LangPurpose.GENERAL],
        [deal, "ru", LangPurpose.TRANSLATION],
        [deal, "uk", LangPurpose.TRANSLATION],
        [deal, "uk", LangPurpose.GENERAL, LangProficiency.NATIVE],
        [deal, "tr", LangPurpose.GENERAL],
        [deal, "tr", LangPurpose.TRANSLATION],
        [deal, "tr", LangPurpose.RECIPIENT],
        [outOfScope, "ar", LangPurpose.GENERAL],
        [outOfScope, "uk", LangPurpose.TRANSLATION],
      ];
      await manager.save(
        rows.map(
          ([{ id: dealId }, isoCode, purpose, proficiency]) =>
            new DealLanguage({
              dealId,
              languageId: lang(isoCode),
              purpose,
              proficiency,
            }),
        ),
      );

      for (const sql of RetagOpportunityResidentsLanguages1798570146355.retagSql(
        String(deal.id),
      )) {
        await queryRunner.query(sql);
      }

      const kept = async (dealId: number) =>
        (
          await manager.find(DealLanguage, {
            where: { dealId },
            relations: { language: true },
          })
        )
          .map(
            ({ language, purpose, proficiency }) =>
              `${language.isoCode}:${purpose}:${proficiency}`,
          )
          .sort();

      expect(await kept(deal.id)).toEqual([
        "ar:recipient:advanced",
        "de:general:advanced",
        "en:general:advanced",
        "fa:recipient:native",
        "ru:recipient:advanced",
        "tr:recipient:advanced",
        "uk:recipient:native",
      ]);
      expect(await kept(outOfScope.id)).toEqual([
        "ar:general:advanced",
        "uk:translation:advanced",
      ]);
    } finally {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
    }
  });
});
