import { MigrationInterface, QueryRunner } from "typeorm";
import { dedupeDealLanguageSql } from "../utils/dedupe-deal-language";

export class UniqueDealLanguage1797164935116 implements MigrationInterface {
  name = "UniqueDealLanguage1797164935116";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // The old pod keeps writing during a rolling deploy: hold writes until the constraint exists.
    await queryRunner.query(
      `LOCK TABLE "public"."deal_language" IN ACCESS EXCLUSIVE MODE`,
    );
    for (const sql of dedupeDealLanguageSql()) {
      await queryRunner.query(sql);
    }
    await queryRunner.query(
      `DROP INDEX "public"."IDX_05b9d65ca1e8660a59fd05da9d"`,
    );
    await queryRunner.query(
      `ALTER TABLE "deal_language" ALTER COLUMN "purpose" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "deal_language" ADD CONSTRAINT "UQ_8a74f34b88c51225bf38cde761e" UNIQUE ("deal_id", "language_id", "purpose")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "deal_language" DROP CONSTRAINT "UQ_8a74f34b88c51225bf38cde761e"`,
    );
    await queryRunner.query(
      `ALTER TABLE "deal_language" ALTER COLUMN "purpose" DROP NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_05b9d65ca1e8660a59fd05da9d" ON "deal_language" ("deal_id", "language_id") `,
    );
  }
}
