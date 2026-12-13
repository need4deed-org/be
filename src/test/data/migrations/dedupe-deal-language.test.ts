import { LangPurpose } from "need4deed-sdk";
import { QueryRunner } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import Language from "../../../data/entity/profile/language.entity";
import { DedupeDealLanguage1797164488236 } from "../../../data/migrations/1797164488236-dedupe-deal-language";
import { DealType } from "../../../data/types";

describe("DedupeDealLanguage migration", () => {
  let queryRunner: QueryRunner;
  let deal: Deal;
  let german: Language;
  let english: Language;

  const rows = () =>
    queryRunner.manager.find(DealLanguage, {
      where: { dealId: deal.id },
      order: { id: "ASC" },
    });

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    const manager = queryRunner.manager;

    const uniqueKey = await manager.query(
      `SELECT conname FROM pg_constraint WHERE conrelid = '"public"."deal_language"'::regclass AND contype = 'u'`,
    );
    for (const { conname } of uniqueKey) {
      await manager.query(
        `ALTER TABLE "public"."deal_language" DROP CONSTRAINT "${conname}"`,
      );
    }

    const postcode = await manager.findOneByOrFail(Postcode, {
      value: "10115",
    });
    deal = await manager.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    german = await manager.findOneByOrFail(Language, { isoCode: "de" });
    english = await manager.findOneByOrFail(Language, { isoCode: "en" });

    const add = (languageId: number, purpose: LangPurpose | null) =>
      manager.query(
        `INSERT INTO "public"."deal_language" (deal_id, language_id, purpose) VALUES ($1, $2, $3)`,
        [deal.id, languageId, purpose],
      );
    await add(german.id, LangPurpose.GENERAL);
    await add(german.id, LangPurpose.GENERAL);
    await add(german.id, LangPurpose.TRANSLATION);
    await add(english.id, null);
    await add(english.id, null);

    await new DedupeDealLanguage1797164488236().up(queryRunner);
  });

  afterAll(async () => {
    await queryRunner.rollbackTransaction();
    await queryRunner.release();
  });

  it("keeps the first row per deal, language and purpose, NULL purposes included", async () => {
    expect(
      (await rows()).map(({ languageId, purpose }) => [languageId, purpose]),
    ).toEqual([
      [german.id, LangPurpose.GENERAL],
      [german.id, LangPurpose.TRANSLATION],
      [english.id, null],
    ]);
  });
});
