import { MigrationInterface, QueryRunner } from "typeorm";

export class AddAgentPersonSource1796034420679 implements MigrationInterface {
  name = "AddAgentPersonSource1796034420679";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_person" ADD "source" character varying`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agent_person" DROP COLUMN "source"`);
  }
}
