import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from "typeorm";
import Timeslot from "../time/timeslot.entity";
import OpportunityVolunteer from "./opportunity-volunteer";

@Entity()
@Unique(["opportunityVolunteerId", "timeslotId"])
export default class OpportunityVolunteerTimeslot {
  constructor(link?: Partial<OpportunityVolunteerTimeslot>) {
    if (link) {
      Object.assign(this, link);
    }
  }

  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => OpportunityVolunteer, (ov) => ov.timeslots, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "opportunity_volunteer_id" })
  opportunityVolunteer: OpportunityVolunteer;

  @Column()
  opportunityVolunteerId: number;

  @ManyToOne(() => Timeslot, { onDelete: "CASCADE" })
  @JoinColumn({ name: "timeslot_id" })
  timeslot: Timeslot;

  @Column()
  timeslotId: number;
}
