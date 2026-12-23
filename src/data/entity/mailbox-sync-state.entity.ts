import { Column, Entity, PrimaryGeneratedColumn, Unique } from "typeorm";

@Entity()
@Unique(["mailbox", "folder"])
export default class MailboxSyncState {
  constructor(state?: Partial<MailboxSyncState>) {
    if (state) {
      Object.assign(this, state);
    }
  }

  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  mailbox: string;

  @Column()
  folder: string;

  @Column()
  uidValidity: string;

  @Column({ type: "integer" })
  lastUid: number;

  @Column({ type: "timestamptz" })
  syncedAt: Date;
}
