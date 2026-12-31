import { ActivityLogSource } from "need4deed-sdk";
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { numericTransformer } from "../../lib/numeric-transformer";
import User from "../user.entity";
import OpportunityVolunteer from "./opportunity-volunteer";

// Hours worked per match and date, not an audit journal: rows back the hour milestones, so skip them rather than delete.
@Entity()
@Index(["opportunityVolunteerId", "date"], {
  unique: true,
  where: `"source" = 'schedule'`,
})
export default class ActivityLog {
  constructor(partial?: Partial<ActivityLog>) {
    if (partial) {
      Object.assign(this, partial);
    }
  }

  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: "date" })
  date: Date;

  @Column({
    type: "decimal",
    precision: 5,
    scale: 2,
    transformer: numericTransformer,
  })
  hours: number;

  @ManyToOne(() => OpportunityVolunteer, (ov) => ov.activityLogs, {
    nullable: false,
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "opportunity_volunteer_id" })
  opportunityVolunteer: OpportunityVolunteer;

  @Column()
  opportunityVolunteerId: number;

  @Column({
    type: "enum",
    enum: ActivityLogSource,
    default: ActivityLogSource.MANUAL,
  })
  source: ActivityLogSource;

  @Column({ type: "timestamptz", nullable: true })
  skippedAt: Date | null;

  @ManyToOne(() => User, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "created_by_id" })
  createdBy: User | null;

  @Column({ nullable: true })
  createdById: number | null;

  @ManyToOne(() => User, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "updated_by_id" })
  updatedBy: User | null;

  @Column({ nullable: true })
  updatedById: number | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
