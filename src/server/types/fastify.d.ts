import { JWT } from "@fastify/jwt";
import "fastify";
import { onRequestHookHandler } from "fastify";
import { UserRole } from "need4deed-sdk";
import { Repository } from "typeorm";
import ApiKey from "../../data/entity/api-key.entity";
import Appreciation from "../../data/entity/appreciation.entity";
import Comment from "../../data/entity/comment.entity";
import Communication from "../../data/entity/communication.entity";
import Deal from "../../data/entity/deal.entity";
import Document from "../../data/entity/document.entity";
import EmailMessage from "../../data/entity/email-message.entity";
import EventN4DRegistration from "../../data/entity/event/event-n4d-registration.entity";
import EventN4D from "../../data/entity/event/event.entity";
import FieldTranslation from "../../data/entity/field_translation.entity";
import District from "../../data/entity/location/district.entity";
import Postcode from "../../data/entity/location/postcode.entity";
import ActivityLog from "../../data/entity/m2m/activity-log.entity";
import AgentPerson from "../../data/entity/m2m/agent-person";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import OrganizationPerson from "../../data/entity/m2m/organization-person";
import PostBookmark from "../../data/entity/m2m/post-bookmark";
import PostReaction from "../../data/entity/m2m/post-reaction";
import MailboxSyncState from "../../data/entity/mailbox-sync-state.entity";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import Agent from "../../data/entity/opportunity/agent.entity";
import Onetimer from "../../data/entity/opportunity/onetimer.entity";
import OpportunityAuditLog from "../../data/entity/opportunity/opportunity-audit-log.entity";
import OpportunityFeedback from "../../data/entity/opportunity/opportunity-feedback.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import Option from "../../data/entity/option.entity";
import Organization from "../../data/entity/organization.entity";
import Person from "../../data/entity/person.entity";
import Post from "../../data/entity/post.entity";
import Language from "../../data/entity/profile/language.entity";
import RefreshSession from "../../data/entity/refresh-session.entity";
import TrustedDomain from "../../data/entity/trusted-domain.entity";
import User from "../../data/entity/user.entity";
import VolunteerGroup from "../../data/entity/volunteer-group.entity";
import VolunteerAuditLog from "../../data/entity/volunteer/volunteer-audit-log.entity";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import { CallerOrganizationScope } from "../utils/data/get-caller-organization-scope";
import { GroupCoordinatorScope } from "../utils/data/group-scope";
import { OwnedVolunteerScope } from "../utils/data/owned-volunteer-scope";
import { CallerVisibility } from "../utils/pii/visible-persons";
import { AuthOptions, CoordinatorInvitePerson } from "./auth";

declare module "fastify" {
  interface FastifyInstance {
    db: {
      apiKeyRepository: Repository<ApiKey>;
      userRepository: Repository<User>;
      personRepository: Repository<Person>;
      volunteerRepository: Repository<Volunteer>;
      languageRepository: Repository<Language>;
      fieldTranslationRepository: Repository<FieldTranslation>;
      optionRepository: Repository<Option>;
      commentRepository: Repository<Comment>;
      documentRepository: Repository<Document>;
      eventRepository: Repository<EventN4D>;
      eventN4DRegistrationRepository: Repository<EventN4DRegistration>;
      communicationRepository: Repository<Communication>;
      emailMessageRepository: Repository<EmailMessage>;
      mailboxSyncStateRepository: Repository<MailboxSyncState>;
      activityLogRepository: Repository<ActivityLog>;
      appreciationRepository: Repository<Appreciation>;
      opportunityRepository: Repository<Opportunity>;
      opportunityAuditLogRepository: Repository<OpportunityAuditLog>;
      opportunityFeedbackRepository: Repository<OpportunityFeedback>;
      opportunityVolunteerRepository: Repository<OpportunityVolunteer>;
      dealRepository: Repository<Deal>;
      agentRepository: Repository<Agent>;
      agentPersonRepository: Repository<AgentPerson>;
      accompanyingRepository: Repository<Accompanying>;
      onetimerRepository: Repository<Onetimer>;
      organizationRepository: Repository<Organization>;
      organizationPersonRepository: Repository<OrganizationPerson>;
      volunteerGroupRepository: Repository<VolunteerGroup>;
      postcodeRepository: Repository<Postcode>;
      postRepository: Repository<Post>;
      postReactionRepository: Repository<PostReaction>;
      postBookmarkRepository: Repository<PostBookmark>;
      refreshSessionRepository: Repository<RefreshSession>;
      trustedDomainRepository: Repository<TrustedDomain>;
      volunteerAuditLogRepository: Repository<VolunteerAuditLog>;
      districtRepository: Repository<District>;
    };
    jwt: JWT;
    authenticate(opts?: AuthOptions): onRequestHookHandler;
    tryAuthenticate(): onRequestHookHandler;
  }
  interface FastifyRequest {
    personId?: number;
    agents?: Agent[];
    registrant?: User;
    coordinatorInvite?: { email: string; person: CoordinatorInvitePerson };
    authUser?: User;
    callerAgentIds?: number[];
    callerOrganizationScope?: CallerOrganizationScope;
    callerVisibility?: CallerVisibility | null;
    ngoOwnerAgentId?: number;
    ownedVolunteerScope?: OwnedVolunteerScope | null;
    groupCoordinatorScope?: GroupCoordinatorScope | null;
  }
  interface FastifyContextConfig {
    allowPastMatchVisibility?: boolean;
  }
}

declare module "@fastify/jwt" {
  type TokenType =
    | "access"
    | "refresh"
    | "verify"
    | "reset"
    | "coordinator-invite"
    | "ngo-registration";
  interface FastifyJWT {
    payload:
      | {
          id: number;
          email: string;
          role: UserRole;
          type: "access";
          ts?: number;
        }
      | {
          id: number;
          email: string;
          role: UserRole;
          type: "refresh";
          sid: string;
          jti: string;
          ts?: number;
        }
      | {
          id: number;
          email: string;
          type: "verify" | "reset";
          ownerAgentId?: number;
          pwd?: string;
        }
      | {
          agentId: number;
          type: "ngo-registration";
        }
      | {
          email: string;
          type: "coordinator-invite";
          person: CoordinatorInvitePerson;
        };
    user: {
      id: number;
      email: string;
      role: UserRole;
      iat: number;
      exp: number;
      ts?: number;
    };
  }
}
