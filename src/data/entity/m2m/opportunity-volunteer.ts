import { IsEnum } from "class-validator";
import { BerlinDate, OpportunityVolunteerStatusType } from "need4deed-sdk";
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from "typeorm";
import Opportunity from "../opportunity/opportunity.entity";
import Volunteer from "../volunteer/volunteer.entity";
import ActivityLog from "./activity-log.entity";
import OpportunityVolunteerTimeslot from "./opportunity-volunteer-timeslot";

@Entity()
@Unique(["opportunityId", "volunteerId"])
export default class OpportunityVolunteer {
  constructor(opportunityVolunteer?: Partial<OpportunityVolunteer>) {
    if (opportunityVolunteer) {
      Object.assign(this, opportunityVolunteer);
    }
  }

  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    type: "enum",
    enum: OpportunityVolunteerStatusType,
  })
  @IsEnum(OpportunityVolunteerStatusType)
  status: OpportunityVolunteerStatusType;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;

  @Column({ type: "timestamptz", nullable: true })
  matchedAt: Date | null;

  @Column({ type: "date", nullable: true })
  startedOn: BerlinDate | null;

  @Column({ type: "date", nullable: true })
  endedOn: BerlinDate | null;

  @Column({ type: "date", nullable: true })
  countedThrough: BerlinDate | null;

  @ManyToOne(
    () => Opportunity,
    (opportunity) => opportunity.opportunityVolunteer,
    {
      onDelete: "CASCADE",
      orphanedRowAction: "disable",
    },
  )
  @JoinColumn({ name: "opportunity_id" })
  opportunity: Opportunity;

  @Column()
  opportunityId: number;

  @ManyToOne(() => Volunteer, (volunteer) => volunteer.opportunityVolunteer, {
    onDelete: "CASCADE",
    orphanedRowAction: "disable",
  })
  @JoinColumn({ name: "volunteer_id" })
  volunteer: Volunteer;

  @Column()
  volunteerId: number;

  @OneToMany(() => ActivityLog, (log) => log.opportunityVolunteer)
  activityLogs: ActivityLog[];

  @OneToMany(
    () => OpportunityVolunteerTimeslot,
    (link) => link.opportunityVolunteer,
  )
  timeslots: OpportunityVolunteerTimeslot[];
}
