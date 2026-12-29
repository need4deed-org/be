import { MigrationInterface, QueryRunner } from "typeorm";

export class AddCommunicationNote1798484883838 implements MigrationInterface {
  name = "AddCommunicationNote1798484883838";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "communication" ADD "note" text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "communication" DROP COLUMN "note"`);
  }
}
