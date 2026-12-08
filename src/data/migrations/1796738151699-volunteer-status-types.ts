import { MigrationInterface, QueryRunner } from "typeorm";

export class VolunteerStatusTypes1796738151699 implements MigrationInterface {
  name = "VolunteerStatusTypes1796738151699";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."volunteer_status_types_enum" AS ENUM('accompanying', 'regular', 'events')`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer" ADD "status_types" "public"."volunteer_status_types_enum" array NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `UPDATE "volunteer" SET "status_types" = CASE "status_type"
        WHEN 'regular-accompanying' THEN ARRAY['accompanying', 'regular']::"public"."volunteer_status_types_enum"[]
        ELSE ARRAY["status_type"::text]::"public"."volunteer_status_types_enum"[]
      END
      WHERE "status_type" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer" DROP COLUMN "status_type"`,
    );
    await queryRunner.query(`DROP TYPE "public"."volunteer_status_type_enum"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."volunteer_status_type_enum" AS ENUM('accompanying', 'regular', 'events', 'regular-accompanying')`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer" ADD "status_type" "public"."volunteer_status_type_enum"`,
    );
    await queryRunner.query(
      `UPDATE "volunteer" SET "status_type" = (CASE
        WHEN "status_types" @> ARRAY['regular', 'accompanying']::"public"."volunteer_status_types_enum"[] THEN 'regular-accompanying'
        WHEN 'accompanying' = ANY("status_types") THEN 'accompanying'
        WHEN 'regular' = ANY("status_types") THEN 'regular'
        ELSE 'events'
      END)::"public"."volunteer_status_type_enum"
      WHERE cardinality("status_types") > 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer" DROP COLUMN "status_types"`,
    );
    await queryRunner.query(`DROP TYPE "public"."volunteer_status_types_enum"`);
  }
}
