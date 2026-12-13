import { LangProficiency, LangPurpose } from "need4deed-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import { UniqueDealLanguage1797164935116 } from "../../../data/migrations/1797164935116-unique-deal-language";

type Row = [
  id: number,
  languageId: number,
  purpose: LangPurpose | null,
  proficiency: LangProficiency | null,
];

describe("UniqueDealLanguage migration data cleanup", () => {
  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
  });

  it("backfills NULL purposes and keeps one row per deal, language and purpose, preferring one with a proficiency", async () => {
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const table = "deal_language_copy";
      await queryRunner.query(
        `CREATE TEMP TABLE ${table} (LIKE "public"."deal_language") ON COMMIT DROP`,
      );
      await queryRunner.query(
        `ALTER TABLE ${table} ALTER COLUMN "purpose" DROP NOT NULL`,
      );
      const rows: Row[] = [
        [1, 10, LangPurpose.GENERAL, LangProficiency.BEGINNER],
        [2, 10, LangPurpose.GENERAL, LangProficiency.NATIVE],
        [3, 10, LangPurpose.TRANSLATION, null],
        [4, 20, null, null],
        [5, 20, LangPurpose.GENERAL, LangProficiency.NATIVE],
        [6, 30, LangPurpose.GENERAL, null],
        [7, 30, LangPurpose.GENERAL, LangProficiency.ADVANCED],
      ];
      for (const [id, languageId, purpose, proficiency] of rows) {
        await queryRunner.query(
          `INSERT INTO ${table} (id, deal_id, language_id, purpose, proficiency) VALUES ($1, 1, $2, $3, $4)`,
          [id, languageId, purpose, proficiency],
        );
      }

      for (const sql of UniqueDealLanguage1797164935116.cleanupSql(table)) {
        await queryRunner.query(sql);
      }

      const kept: { id: number; purpose: string }[] = await queryRunner.query(
        `SELECT id, purpose FROM ${table} ORDER BY id`,
      );
      expect(kept).toEqual([
        { id: 1, purpose: LangPurpose.GENERAL },
        { id: 3, purpose: LangPurpose.TRANSLATION },
        { id: 5, purpose: LangPurpose.GENERAL },
        { id: 7, purpose: LangPurpose.GENERAL },
      ]);
    } finally {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
    }
  });
});
