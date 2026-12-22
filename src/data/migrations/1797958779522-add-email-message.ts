import { MigrationInterface, QueryRunner } from "typeorm";

export class AddEmailMessage1797958779522 implements MigrationInterface {
  name = "AddEmailMessage1797958779522";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."email_message_direction_enum" AS ENUM('sent', 'received')`,
    );
    await queryRunner.query(
      `CREATE TABLE "email_message" ("id" SERIAL NOT NULL, "communication_id" integer NOT NULL, "direction" "public"."email_message_direction_enum" NOT NULL, "message_id" character varying NOT NULL, "in_reply_to" character varying, "subject" text NOT NULL, "text" text NOT NULL, "from_address" character varying NOT NULL, "to_addresses" text array NOT NULL DEFAULT '{}', "cc_addresses" text array NOT NULL DEFAULT '{}', "mailbox" character varying NOT NULL, "sent_at" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "UQ_83dbb6074dc0e2fed883bbbf655" UNIQUE ("message_id"), CONSTRAINT "REL_afef5664cb765fab4227bb1cc4" UNIQUE ("communication_id"), CONSTRAINT "PK_9fe3a0a31f2ffe66dd976851792" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "email_message" ADD CONSTRAINT "FK_afef5664cb765fab4227bb1cc43" FOREIGN KEY ("communication_id") REFERENCES "communication"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "email_message" DROP CONSTRAINT "FK_afef5664cb765fab4227bb1cc43"`,
    );
    await queryRunner.query(`DROP TABLE "email_message"`);
    await queryRunner.query(
      `DROP TYPE "public"."email_message_direction_enum"`,
    );
  }
}
