import { MigrationInterface, QueryRunner } from "typeorm";

export class AddAgentPersonSource1796034866323 implements MigrationInterface {
  name = "AddAgentPersonSource1796034866323";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."agent_person_source_enum" AS ENUM('public-form')`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_person" ADD "source" "public"."agent_person_source_enum"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agent_person" DROP COLUMN "source"`);
    await queryRunner.query(`DROP TYPE "public"."agent_person_source_enum"`);
  }
}
