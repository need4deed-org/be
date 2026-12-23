import { MigrationInterface, QueryRunner } from "typeorm";

export class AddMailboxSyncState1797959535132 implements MigrationInterface {
  name = "AddMailboxSyncState1797959535132";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "mailbox_sync_state" ("id" SERIAL NOT NULL, "mailbox" character varying NOT NULL, "folder" character varying NOT NULL, "uid_validity" character varying NOT NULL, "last_uid" integer NOT NULL, "synced_at" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "UQ_c553c188b024250e178c45551f1" UNIQUE ("mailbox", "folder"), CONSTRAINT "PK_83f78369ce18b22d1485d58cabc" PRIMARY KEY ("id"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "mailbox_sync_state"`);
  }
}
