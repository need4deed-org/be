import { MigrationInterface, QueryRunner } from "typeorm";

export class AddOrganizationPerson1796317710789 implements MigrationInterface {
  name = "AddOrganizationPerson1796317710789";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."organization_person_role_enum" AS ENUM('social-worker', 'volunteer-coordinator', 'manager', 'project-coordinator', 'psychologist', 'project-staff', 'childcare-worker', 'other')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."organization_person_status_enum" AS ENUM('active', 'pending')`,
    );
    await queryRunner.query(
      `CREATE TABLE "organization_person" ("id" SERIAL NOT NULL, "role" "public"."organization_person_role_enum" NOT NULL DEFAULT 'other', "status" "public"."organization_person_status_enum" NOT NULL DEFAULT 'active', "organization_id" integer NOT NULL, "person_id" integer NOT NULL, CONSTRAINT "PK_e94553ff34338a3882ed305a74d" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_7485185b5cbc68c8af9128638e" ON "organization_person" ("organization_id", "person_id", "role") `,
    );
    await queryRunner.query(
      `ALTER TABLE "organization_person" ADD CONSTRAINT "FK_fcbf923cbee734049476169039e" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "organization_person" ADD CONSTRAINT "FK_376060736c7778255d21a950d07" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organization_person" DROP CONSTRAINT "FK_376060736c7778255d21a950d07"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organization_person" DROP CONSTRAINT "FK_fcbf923cbee734049476169039e"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_7485185b5cbc68c8af9128638e"`,
    );
    await queryRunner.query(`DROP TABLE "organization_person"`);
    await queryRunner.query(
      `DROP TYPE "public"."organization_person_status_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."organization_person_role_enum"`,
    );
  }
}
