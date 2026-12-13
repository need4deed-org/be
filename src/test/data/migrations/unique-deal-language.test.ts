import { LangPurpose } from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import Language from "../../../data/entity/profile/language.entity";
import { dedupeDealLanguageSql } from "../../../data/migrations/1797164935116-unique-deal-language";
import { DealType } from "../../../data/types";

describe("UniqueDealLanguage migration data cleanup", () => {
  let deal: Deal | undefined;
  let german: Language;
  let english: Language;

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    const postcode = await dataSource.manager.findOneByOrFail(Postcode, {
      value: "10115",
    });
    deal = await dataSource.manager.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    german = await dataSource.manager.findOneByOrFail(Language, {
      isoCode: "de",
    });
    english = await dataSource.manager.findOneByOrFail(Language, {
      isoCode: "en",
    });
  });

  afterAll(async () => {
    if (deal) {
      await dataSource.manager.delete(Deal, { id: deal.id });
    }
  });

  it("backfills NULL purposes and keeps the first row per deal, language and purpose", async () => {
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const manager = queryRunner.manager;
      const constraints: { conname: string }[] = await manager.query(
        `SELECT conname FROM pg_constraint WHERE conrelid = '"public"."deal_language"'::regclass AND contype = 'u'`,
      );
      for (const { conname } of constraints) {
        await manager.query(
          `ALTER TABLE "public"."deal_language" DROP CONSTRAINT "${conname}"`,
        );
      }
      await manager.query(
        `ALTER TABLE "public"."deal_language" ALTER COLUMN "purpose" DROP NOT NULL`,
      );

      const add = (languageId: number, purpose: LangPurpose | null) =>
        manager.query(
          `INSERT INTO "public"."deal_language" (deal_id, language_id, purpose) VALUES ($1, $2, $3)`,
          [deal!.id, languageId, purpose],
        );
      await add(german.id, LangPurpose.GENERAL);
      await add(german.id, LangPurpose.GENERAL);
      await add(german.id, LangPurpose.TRANSLATION);
      await add(english.id, null);
      await add(english.id, LangPurpose.GENERAL);

      for (const sql of dedupeDealLanguageSql) {
        await manager.query(sql);
      }

      const rows: { language_id: number; purpose: string }[] =
        await manager.query(
          `SELECT language_id, purpose FROM "public"."deal_language" WHERE deal_id = $1 ORDER BY id`,
          [deal!.id],
        );
      expect(rows.map((row) => [row.language_id, row.purpose])).toEqual([
        [german.id, LangPurpose.GENERAL],
        [german.id, LangPurpose.TRANSLATION],
        [english.id, LangPurpose.GENERAL],
      ]);
    } finally {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
    }
  });
});
