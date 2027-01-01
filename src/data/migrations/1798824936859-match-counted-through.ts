import { MigrationInterface, QueryRunner } from "typeorm";

export class MatchCountedThrough1798824936859 implements MigrationInterface {
  name = "MatchCountedThrough1798824936859";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" ADD "counted_through" date`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "opportunity_volunteer" DROP COLUMN "counted_through"`,
    );
  }
}
