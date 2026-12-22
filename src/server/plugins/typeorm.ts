import { FastifyPluginAsync } from "fastify";
import fp from "fastify-plugin";
import { initDatabase } from "../../data";
import { dataSource } from "../../data/data-source";
import ApiKey from "../../data/entity/api-key.entity";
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
import Appreciation from "../../data/entity/volunteer/appreciation.entity";
import VolunteerAuditLog from "../../data/entity/volunteer/volunteer-audit-log.entity";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import logger from "../../logger";

const typeormPlugin: FastifyPluginAsync = async (fastify) => {
  try {
    if (!dataSource.isInitialized) {
      logger.info("Initializing TypeORM Data Source...");
      await initDatabase();
    }
    logger.info("TypeORM Data Source has been initialized!");

    fastify.decorate("db", {
      apiKeyRepository: dataSource.getRepository(ApiKey),
      userRepository: dataSource.getRepository(User),
      personRepository: dataSource.getRepository(Person),
      volunteerRepository: dataSource.getRepository(Volunteer),
      languageRepository: dataSource.getRepository(Language),
      fieldTranslationRepository: dataSource.getRepository(FieldTranslation),
      optionRepository: dataSource.getRepository(Option),
      commentRepository: dataSource.getRepository(Comment),
      documentRepository: dataSource.getRepository(Document),
      eventRepository: dataSource.getRepository(EventN4D),
      eventN4DRegistrationRepository:
        dataSource.getRepository(EventN4DRegistration),
      communicationRepository: dataSource.getRepository(Communication),
      emailMessageRepository: dataSource.getRepository(EmailMessage),
      mailboxSyncStateRepository: dataSource.getRepository(MailboxSyncState),
      activityLogRepository: dataSource.getRepository(ActivityLog),
      appreciationRepository: dataSource.getRepository(Appreciation),
      opportunityVolunteerRepository:
        dataSource.getRepository(OpportunityVolunteer),
      opportunityRepository: dataSource.getRepository(Opportunity),
      opportunityAuditLogRepository:
        dataSource.getRepository(OpportunityAuditLog),
      opportunityFeedbackRepository:
        dataSource.getRepository(OpportunityFeedback),
      dealRepository: dataSource.getRepository(Deal),
      agentRepository: dataSource.getRepository(Agent),
      agentPersonRepository: dataSource.getRepository(AgentPerson),
      accompanyingRepository: dataSource.getRepository(Accompanying),
      onetimerRepository: dataSource.getRepository(Onetimer),
      organizationRepository: dataSource.getRepository(Organization),
      organizationPersonRepository:
        dataSource.getRepository(OrganizationPerson),
      volunteerGroupRepository: dataSource.getRepository(VolunteerGroup),
      postcodeRepository: dataSource.getRepository(Postcode),
      postRepository: dataSource.getRepository(Post),
      postReactionRepository: dataSource.getRepository(PostReaction),
      postBookmarkRepository: dataSource.getRepository(PostBookmark),
      refreshSessionRepository: dataSource.getRepository(RefreshSession),
      trustedDomainRepository: dataSource.getRepository(TrustedDomain),
      volunteerAuditLogRepository: dataSource.getRepository(VolunteerAuditLog),
      districtRepository: dataSource.getRepository(District),
    });

    if (!fastify.db.userRepository || !fastify.db.personRepository) {
      logger.error(
        "ERROR: Repositories were not correctly initialized on fastify.db",
      );
      throw new Error("Database repositories failed to initialize.");
    }

    fastify.addHook("onClose", async () => {
      if (dataSource.isInitialized) {
        await dataSource.destroy();
        logger.info("TypeORM Data Source has been closed.");
      }
    });
  } catch (err) {
    logger.error(`Error during TypeORM Data Source initialization: ${err}`);
    throw err;
  }
};

export default fp(typeormPlugin, { name: "typeorm-plugin" });
