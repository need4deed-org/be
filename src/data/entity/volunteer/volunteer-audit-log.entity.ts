import {
  ApiVolunteerAuditLogMatch,
  VolunteerAuditLogType as SdkVolunteerAuditLogType,
} from "need4deed-sdk";
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import { AssertSameStringValues } from "../../lib/assert-same-string-values";
import Opportunity from "../opportunity/opportunity.entity";
import User from "../user.entity";
import Volunteer from "./volunteer.entity";

export const VOLUNTEER_AUDIT_LOG_TYPES = [
  "contact_details_changed",
  "availability_changed",
  "opportunity_status_changed",
  "owner_changed",
  "agent_linked",
  "agent_unlinked",
] as const;
export type VolunteerAuditLogType = (typeof VOLUNTEER_AUDIT_LOG_TYPES)[number];

type _AuditLogTypeInSyncWithSdk = AssertSameStringValues<
  VolunteerAuditLogType,
  `${SdkVolunteerAuditLogType}`
>;

@Entity()
export default class VolunteerAuditLog {
  constructor(partial?: Partial<VolunteerAuditLog>) {
    if (partial) {
      Object.assign(this, partial);
    }
  }

  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Volunteer, {
    nullable: false,
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "volunteer_id" })
  volunteer: Volunteer;

  @Index()
  @Column()
  volunteerId: number;

  @Column({ type: "varchar" })
  type: VolunteerAuditLogType;

  @Column({ type: "text" })
  detail: string;

  @Column({ type: "jsonb", nullable: true })
  match?: ApiVolunteerAuditLogMatch | null;

  @ManyToOne(() => User, {
    nullable: true,
    onDelete: "SET NULL",
  })
  @JoinColumn({ name: "actor_user_id" })
  actorUser?: User;

  @Column({ nullable: true })
  actorUserId?: number;

  @ManyToOne(() => Opportunity, {
    nullable: true,
    onDelete: "SET NULL",
  })
  @JoinColumn({ name: "opportunity_id" })
  opportunity?: Opportunity;

  @Index()
  @Column({ type: "integer", nullable: true })
  opportunityId?: number | null;

  @Column({ type: "timestamptz" })
  occurredAt: Date;
}
