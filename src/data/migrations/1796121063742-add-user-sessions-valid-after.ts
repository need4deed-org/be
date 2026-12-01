import { MigrationInterface, QueryRunner } from "typeorm";

export class AddUserSessionsValidAfter1796121063742
  implements MigrationInterface
{
  name = "AddUserSessionsValidAfter1796121063742";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" ADD "sessions_valid_after" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" DROP COLUMN "sessions_valid_after"`,
    );
  }
}
