import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import District from "./location/district.entity";

export const LEAD_FROM_METRIC = "lead-from";

export const MATCH_METRIC = "match";

// Lead-source events lose their association with a volunteer when the profile link is deleted.
@Entity()
@Index(["metric", "occurredAt"])
@Index(["metric", "valueKey"])
export default class StatisticsEvent {
  constructor(event?: Partial<StatisticsEvent>) {
    if (event) {
      Object.assign(this, event);
    }
  }

  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: "varchar" })
  metric: string;

  @CreateDateColumn({ type: "timestamptz" })
  occurredAt: Date;

  @Column({ type: "varchar" })
  valueKey: string;

  @ManyToOne(() => District, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "district_id" })
  district?: District;

  @Index()
  @Column({ nullable: true })
  districtId?: number;

  @Column({ type: "varchar", nullable: true })
  opportunityType?: string;
}
