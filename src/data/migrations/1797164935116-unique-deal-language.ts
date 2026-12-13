import { MigrationInterface, QueryRunner } from "typeorm";

export class UniqueDealLanguage1797164935116 implements MigrationInterface {
  name = "UniqueDealLanguage1797164935116";

  static cleanupSql(table = `"public"."deal_language"`): string[] {
    return [
      `UPDATE ${table} SET "purpose" = 'general' WHERE "purpose" IS NULL`,
      `DELETE FROM ${table} WHERE "id" IN (SELECT "id" FROM (SELECT "id", ROW_NUMBER() OVER (PARTITION BY "deal_id", "language_id", "purpose" ORDER BY "proficiency" IS NULL, "id") AS "rank" FROM ${table}) ranked WHERE "rank" > 1)`,
    ];
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Blocks the old pod's writes between the cleanup and the constraint during a rolling deploy.
    await queryRunner.query(
      `LOCK TABLE "public"."deal_language" IN ACCESS EXCLUSIVE MODE`,
    );
    for (const sql of UniqueDealLanguage1797164935116.cleanupSql()) {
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
