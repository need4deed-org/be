import { MigrationInterface, QueryRunner } from "typeorm";

export class AddVolunteerGroup1795802576284 implements MigrationInterface {
  name = "AddVolunteerGroup1795802576284";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "volunteer_group" ("id" SERIAL NOT NULL, "title" character varying NOT NULL, "organization_id" integer, "agent_id" integer, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_853fb2333276b2e28a924471e6d" UNIQUE ("organization_id"), CONSTRAINT "UQ_1a44c6d67cff676ac34485030a5" UNIQUE ("agent_id"), CONSTRAINT "CHK_7ebac8712680f0153a05f943b6" CHECK (("organization_id" IS NULL) <> ("agent_id" IS NULL)), CONSTRAINT "PK_92fadf1aaeac1074ac591ba5d56" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer_group" ADD CONSTRAINT "FK_853fb2333276b2e28a924471e6d" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer_group" ADD CONSTRAINT "FK_1a44c6d67cff676ac34485030a5" FOREIGN KEY ("agent_id") REFERENCES "agent"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer_group" DROP CONSTRAINT "FK_1a44c6d67cff676ac34485030a5"`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer_group" DROP CONSTRAINT "FK_853fb2333276b2e28a924471e6d"`,
    );
    await queryRunner.query(`DROP TABLE "volunteer_group"`);
  }
}
