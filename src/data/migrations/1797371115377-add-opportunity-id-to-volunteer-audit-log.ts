import { MigrationInterface, QueryRunner } from "typeorm";

export class AddOpportunityIdToVolunteerAuditLog1797371115377
  implements MigrationInterface
{
  name = "AddOpportunityIdToVolunteerAuditLog1797371115377";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" ADD "opportunity_id" integer`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_40e8eeab2757a79e41bdce558a" ON "volunteer_audit_log" ("opportunity_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" ADD CONSTRAINT "FK_40e8eeab2757a79e41bdce558a6" FOREIGN KEY ("opportunity_id") REFERENCES "opportunity"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" DROP CONSTRAINT "FK_40e8eeab2757a79e41bdce558a6"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_40e8eeab2757a79e41bdce558a"`,
    );
    await queryRunner.query(
      `ALTER TABLE "volunteer_audit_log" DROP COLUMN "opportunity_id"`,
    );
  }
}
