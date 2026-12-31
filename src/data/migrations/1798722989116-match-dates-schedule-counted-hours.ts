import { MigrationInterface, QueryRunner } from "typeorm";

export class MatchDatesScheduleCountedHours1798722989116
  implements MigrationInterface
{
  name = "MatchDatesScheduleCountedHours1798722989116";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "opportunity_volunteer_timeslot" ("id" SERIAL NOT NULL, "opportunity_volunteer_id" integer NOT NULL, "timeslot_id" integer NOT NULL, CONSTRAINT "UQ_111cf069c64e34163c9279cc77f" UNIQUE ("opportunity_volunteer_id", "timeslot_id"), CONSTRAINT "PK_03bf364d983947fe81967d82c0d" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."activity_log_source_enum" AS ENUM('schedule', 'manual')`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" ADD "source" "public"."activity_log_source_enum" NOT NULL DEFAULT 'manual'`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" ADD "skipped_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" ADD "created_by_id" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" ADD "updated_by_id" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" ADD "matched_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" ADD "started_on" date`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" ADD "ended_on" date`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."communication_communication_type_enum" RENAME TO "communication_communication_type_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."communication_communication_type_enum" AS ENUM('briefed', 'first-inquiry-sent', 'opportunity-list-sent', 'status-update', 'post-match-followup', 'accompanying-matched', 'matched', 'opportunity-confirmation', 'accompanying-not-found', 'opportunity-updated', 'cgc-application-email', 'check-in-1m', 'check-in-3m', 'check-in-6m')`,
    );
    await queryRunner.query(
      `ALTER TABLE "communication" ALTER COLUMN "communication_type" TYPE "public"."communication_communication_type_enum" USING "communication_type"::"text"::"public"."communication_communication_type_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."communication_communication_type_enum_old"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_c12d3f8df700f837816a54f6d7" ON "activity_log" ("opportunity_volunteer_id", "date") WHERE "source" = 'schedule'`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" ADD CONSTRAINT "FK_3245781b85cf0b5e018b2c6f118" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" ADD CONSTRAINT "FK_5a101d17c9a0829b55af4e1688c" FOREIGN KEY ("updated_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer_timeslot" ADD CONSTRAINT "FK_c71feb37abcaabd67e84e8aada9" FOREIGN KEY ("opportunity_volunteer_id") REFERENCES "opportunity_volunteer"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer_timeslot" ADD CONSTRAINT "FK_48a24e7d1c1401da10ad4499330" FOREIGN KEY ("timeslot_id") REFERENCES "timeslot"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer_timeslot" DROP CONSTRAINT "FK_48a24e7d1c1401da10ad4499330"`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer_timeslot" DROP CONSTRAINT "FK_c71feb37abcaabd67e84e8aada9"`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" DROP CONSTRAINT "FK_5a101d17c9a0829b55af4e1688c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" DROP CONSTRAINT "FK_3245781b85cf0b5e018b2c6f118"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_c12d3f8df700f837816a54f6d7"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."communication_communication_type_enum_old" AS ENUM('accompanying-matched', 'accompanying-not-found', 'briefed', 'cgc-application-email', 'first-inquiry-sent', 'matched', 'opportunity-confirmation', 'opportunity-list-sent', 'opportunity-updated', 'post-match-followup', 'status-update')`,
    );
    await queryRunner.query(
      `ALTER TABLE "communication" ALTER COLUMN "communication_type" TYPE "public"."communication_communication_type_enum_old" USING "communication_type"::"text"::"public"."communication_communication_type_enum_old"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."communication_communication_type_enum"`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."communication_communication_type_enum_old" RENAME TO "communication_communication_type_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" DROP COLUMN "ended_on"`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" DROP COLUMN "started_on"`,
    );
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" DROP COLUMN "matched_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" DROP COLUMN "updated_by_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" DROP COLUMN "created_by_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "activity_log" DROP COLUMN "skipped_at"`,
    );
    await queryRunner.query(`ALTER TABLE "activity_log" DROP COLUMN "source"`);
    await queryRunner.query(`DROP TYPE "public"."activity_log_source_enum"`);
    await queryRunner.query(`DROP TABLE "opportunity_volunteer_timeslot"`);
  }
}
