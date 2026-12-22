import { EmailDirection } from "need4deed-sdk";
import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import Communication from "./communication.entity";

export const EMAIL_DIRECTIONS: EmailDirection[] = ["sent", "received"];

@Entity()
export default class EmailMessage {
  constructor(emailMessage?: Partial<EmailMessage>) {
    if (emailMessage) {
      Object.assign(this, emailMessage);
    }
  }

  @PrimaryGeneratedColumn()
  id: number;

  @OneToOne(() => Communication, (communication) => communication.email, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "communication_id" })
  communication?: Communication;

  @Column()
  communicationId: number;

  @Column({ type: "enum", enum: EMAIL_DIRECTIONS })
  direction: EmailDirection;

  @Column({ unique: true })
  messageId: string;

  @Column({ type: "varchar", nullable: true })
  inReplyTo?: string | null;

  @Column({ type: "text" })
  subject: string;

  @Column({ type: "text" })
  text: string;

  @Column()
  fromAddress: string;

  @Column({ type: "text", array: true, default: () => "'{}'" })
  toAddresses: string[];

  @Column({ type: "text", array: true, default: () => "'{}'" })
  ccAddresses: string[];

  @Column()
  mailbox: string;

  @Column({ type: "timestamptz" })
  sentAt: Date;
}
