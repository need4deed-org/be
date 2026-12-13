import { MigrationInterface, QueryRunner } from "typeorm";

export class DedupeDealLanguage1797164488236 implements MigrationInterface {
  name = "DedupeDealLanguage1797164488236";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "public"."deal_language" d USING "public"."deal_language" k WHERE k."deal_id" = d."deal_id" AND k."language_id" = d."language_id" AND k."purpose" IS NOT DISTINCT FROM d."purpose" AND k."id" < d."id"`,
    );
  }

  public async down(): Promise<void> {}
}
