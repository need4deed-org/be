import "reflect-metadata";
import { DataSource } from "typeorm";
import { isTest } from "../config";
import ApiKey from "./entity/api-key.entity";
import Comment from "./entity/comment.entity";
import Communication from "./entity/communication.entity";
import Config from "./entity/config.entity";
import Deal from "./entity/deal.entity";
import Document from "./entity/document.entity";
import EmailMessage from "./entity/email-message.entity";
import EventTranslation from "./entity/event/event_translation.entity";
import EventN4DRegistration from "./entity/event/event-n4d-registration.entity";
import EventN4D from "./entity/event/event.entity";
import FieldTranslation from "./entity/field_translation.entity";
import LeadFrom from "./entity/lead.entity";
import Address from "./entity/location/address.entity";
import District from "./entity/location/district.entity";
import PostcodeCommute from "./entity/location/postcode-commute.entity";
import Postcode from "./entity/location/postcode.entity";
import ActivityLog from "./entity/m2m/activity-log.entity";
import AgentLanguage from "./entity/m2m/agent-language";
import AgentPerson from "./entity/m2m/agent-person";
import AgentPostcode from "./entity/m2m/agent-postcode";
import AgentService from "./entity/m2m/agent-service";
import CommentPerson from "./entity/m2m/comment-person";
import DealActivity from "./entity/m2m/deal-activity";
import DealDistrict from "./entity/m2m/deal-district";
import DealLanguage from "./entity/m2m/deal-language";
import DealSkill from "./entity/m2m/deal-skill";
import DealTimeslot from "./entity/m2m/deal-timeslot";
import DistrictPostcode from "./entity/m2m/district-postcode";
import OpportunityVolunteer from "./entity/m2m/opportunity-volunteer";
import OpportunityVolunteerTimeslot from "./entity/m2m/opportunity-volunteer-timeslot";
import OrganizationPerson from "./entity/m2m/organization-person";
import PostBookmark from "./entity/m2m/post-bookmark";
import PostReaction from "./entity/m2m/post-reaction";
import MailboxSyncState from "./entity/mailbox-sync-state.entity";
import NotionRelation from "./entity/notion-relation.entity";
import Accompanying from "./entity/opportunity/accompanying.entity";
import Agent from "./entity/opportunity/agent.entity";
import Onetimer from "./entity/opportunity/onetimer.entity";
import OpportunityAuditLog from "./entity/opportunity/opportunity-audit-log.entity";
import OpportunityFeedback from "./entity/opportunity/opportunity-feedback.entity";
import Opportunity from "./entity/opportunity/opportunity.entity";
import Option from "./entity/option.entity";
import Organization from "./entity/organization.entity";
import Person from "./entity/person.entity";
import Post from "./entity/post.entity";
import Activity from "./entity/profile/activity.entity";
import AgentType from "./entity/profile/agent-type.entity";
import Category from "./entity/profile/category.entity";
import Language from "./entity/profile/language.entity";
import Service from "./entity/profile/service.entity";
import Skill from "./entity/profile/skill.entity";
import RefreshSession from "./entity/refresh-session.entity";
import StatisticsEvent from "./entity/statistics-event.entity";
import Testimonial from "./entity/testimonial.entity";
import Timeslot from "./entity/time/timeslot.entity";
import Timeline from "./entity/timeline.entity";
import TrustedDomain from "./entity/trusted-domain.entity";
import User from "./entity/user.entity";
import VolunteerGroup from "./entity/volunteer-group.entity";
import Appreciation from "./entity/volunteer/appreciation.entity";
import VolunteerAgentLink from "./entity/volunteer/volunteer-agent-link.entity";
import VolunteerAuditLog from "./entity/volunteer/volunteer-audit-log.entity";
import VolunteerLeadFrom from "./entity/volunteer/volunteer-lead-from.entity";
import Volunteer from "./entity/volunteer/volunteer.entity";
import SnakeCaseNamingStrategy from "./lib/snake-case";
import { OpportunityVolunteerSubscriber } from "./subscribers/opportunity-volunteer.subscriber";
import { getLoggingForDataSource, getSslForDataSource } from "./utils";

export const dataSource = new DataSource({
  type: "postgres",
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT) || 5432,
  username: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD || "postgres",
  database: process.env.DB_NAME || "postgres",
  schema: process.env.DB_SCHEMA || "public",
  synchronize: false,
  migrationsRun: false,
  migrationsTransactionMode: "each",
  entities: [
    Accompanying,
    Activity,
    ActivityLog,
    Address,
    Agent,
    AgentLanguage,
    AgentPerson,
    AgentPostcode,
    AgentService,
    AgentType,
    ApiKey,
    Appreciation,
    Category,
    Comment,
    CommentPerson,
    Communication,
    EmailMessage,
    MailboxSyncState,
    Config,
    Deal,
    DealActivity,
    DealDistrict,
    DealLanguage,
    DealSkill,
    DealTimeslot,
    OpportunityVolunteerTimeslot,
    District,
    DistrictPostcode,
    Document,
    EventN4D,
    EventTranslation,
    FieldTranslation,
    Language,
    LeadFrom,
    NotionRelation,
    Onetimer,
    Opportunity,
    EventN4DRegistration,
    OpportunityVolunteer,
    Organization,
    OrganizationPerson,
    Person,
    Post,
    Postcode,
    PostcodeCommute,
    PostBookmark,
    PostReaction,
    Option,
    RefreshSession,
    Service,
    Skill,
    Testimonial,
    Timeline,
    Timeslot,
    TrustedDomain,
    User,
    Volunteer,
    VolunteerGroup,
    VolunteerAuditLog,
    VolunteerLeadFrom,
    VolunteerAgentLink,
    OpportunityAuditLog,
    OpportunityFeedback,
    StatisticsEvent,
  ],
  ssl: getSslForDataSource(process.env.NODE_ENV, process.env.DB_SSL_CA_PATH),
  migrations: isTest ? [] : [__dirname + "/migrations/**/*{.ts,.js}"],
  migrationsTableName: "be_migrations",
  subscribers: [OpportunityVolunteerSubscriber],
  namingStrategy: new SnakeCaseNamingStrategy(),
  logging: getLoggingForDataSource(process.env.NODE_ENV),
  logger: "advanced-console",
});
