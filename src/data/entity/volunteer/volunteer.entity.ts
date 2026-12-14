import { IsEnum, IsOptional, IsString } from "class-validator";
import {
  DocumentStatusType,
  OpportunityType,
  VolunteerCommunicationType,
  VolunteerStateAppreciationType,
  VolunteerStateCGCType,
  VolunteerStateCommunicationType,
  VolunteerStateEngagementType,
  VolunteerStateMatchType,
  VolunteerType,
} from "need4deed-sdk";
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import Communication from "../communication.entity";
import Deal from "../deal.entity";
import Document from "../document.entity";
import OpportunityVolunteer from "../m2m/opportunity-volunteer";
import Agent from "../opportunity/agent.entity";
import Person from "../person.entity";
import Appreciation from "./appreciation.entity";

@Entity()
export default class Volunteer {
  constructor(volunteer?: Partial<Volunteer>) {
    if (volunteer) {
      Object.assign(this, volunteer);
    }
  }

  @PrimaryGeneratedColumn()
  id: number;

  @Column({ default: false })
  isLeadFromStatisticsEligible: boolean;

  @Column({ type: "varchar", nullable: true })
  @IsOptional()
  @IsString()
  infoAbout: string | null;

  @Column({ type: "varchar", nullable: true })
  @IsOptional()
  @IsString()
  infoExperience: string | null;

  @Column({
    type: "enum",
    enum: VolunteerStateEngagementType,
    default: VolunteerStateEngagementType.NEW,
  })
  @IsEnum(VolunteerStateEngagementType)
  statusEngagement: VolunteerStateEngagementType;

  @Column({
    type: "enum",
    enum: VolunteerStateCommunicationType,
    nullable: true,
  })
  @IsEnum(VolunteerStateCommunicationType)
  statusCommunication: VolunteerStateCommunicationType;

  @Column({
    type: "enum",
    enum: VolunteerStateAppreciationType,
    nullable: true,
  })
  @IsEnum(VolunteerStateAppreciationType)
  statusAppreciation: VolunteerStateAppreciationType;

  @Column({
    type: "enum",
    enum: OpportunityType,
    array: true,
    default: [],
  })
  @IsEnum(OpportunityType, { each: true })
  statusTypes: VolunteerType[];

  @Column({
    type: "enum",
    enum: VolunteerStateMatchType,
    default: VolunteerStateMatchType.NO_MATCHES,
  })
  @IsEnum(VolunteerStateMatchType)
  statusMatch: VolunteerStateMatchType;

  @Column({
    type: "enum",
    enum: VolunteerStateCGCType,
    nullable: true,
  })
  @IsEnum(VolunteerStateCGCType)
  statusCgcProcess: VolunteerStateCGCType;

  @Column({
    type: "enum",
    enum: DocumentStatusType,
    default: DocumentStatusType.UNDEFINED,
  })
  @IsEnum(DocumentStatusType)
  statusVaccination: DocumentStatusType;

  @Column({
    type: "enum",
    enum: DocumentStatusType,
    default: DocumentStatusType.UNDEFINED,
  })
  @IsEnum(DocumentStatusType)
  statusCGC: DocumentStatusType;

  @Column({
    type: "text",
    array: true,
    default: () => "'{mobilePhone}'",
    transformer: {
      to: (value: VolunteerCommunicationType[]) => value,
      from: (value: unknown) => value as VolunteerCommunicationType[],
    },
  })
  preferredCommunicationType: VolunteerCommunicationType[];

  @Column({ nullable: true, type: "timestamptz" })
  @IsOptional()
  statusVaccinationDate: Date | null;

  @Column({ nullable: true, type: "timestamptz" })
  @IsOptional()
  statusCGCApplicationDate: Date | null;

  @Column({ nullable: true, type: "timestamptz" })
  @IsOptional()
  statusCGCDate: Date | null;

  @Column({ nullable: true, type: "timestamptz" })
  @IsOptional()
  dateReturn: Date;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;

  @ManyToOne(() => Deal)
  @JoinColumn({ name: "deal_id" })
  deal: Deal;

  @Column({ nullable: true })
  dealId: number;

  @ManyToOne(() => Person)
  @JoinColumn({ name: "person_id" })
  person: Person;

  @Column({ nullable: true, unique: true })
  personId: number;

  @ManyToOne(() => Agent, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "owner_agent_id" })
  ownerAgent: Agent | null;

  @Index("IDX_volunteer_owner_agent")
  @Column({ type: "integer", nullable: true })
  ownerAgentId: number | null;

  @OneToMany(
    () => OpportunityVolunteer,
    (opportunityVolunteer) => opportunityVolunteer.volunteer,
  )
  opportunityVolunteer: OpportunityVolunteer[];

  @OneToMany(() => Document, (document) => document.volunteer)
  documents: Document[];

  @OneToMany(() => Communication, (communication) => communication.volunteer)
  communications: Communication[];

  @OneToMany(() => Appreciation, (appreciation) => appreciation.volunteer)
  appreciations: Appreciation[];

  @Column({ default: true })
  shareContact: boolean;

  @Column({ nullable: true })
  @IsOptional()
  @IsString()
  nid?: string;
}
