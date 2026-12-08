import { MigrationInterface, QueryRunner } from "typeorm";

export class MarkBriefedVolunteers1796724401548 implements MigrationInterface {
  name = "MarkBriefedVolunteers1796724401548";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "public"."volunteer" v SET "status_communication" = 'briefed' WHERE EXISTS (SELECT 1 FROM "public"."communication" c WHERE c."volunteer_id" = v."id" AND c."communication_type" = 'briefed') AND v."status_communication" IS DISTINCT FROM 'briefed'`,
    );
  }

  public async down(): Promise<void> {}
}
