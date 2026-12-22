import { MigrationInterface, QueryRunner } from "typeorm";

export class AddCommunicationReminder1797898784860
  implements MigrationInterface
{
  name = "AddCommunicationReminder1797898784860";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "communication" ADD "remind_on" date`);
    await queryRunner.query(
      `ALTER TABLE "communication" ADD "reminder_sent_at" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "communication" DROP COLUMN "reminder_sent_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "communication" DROP COLUMN "remind_on"`,
    );
  }
}
