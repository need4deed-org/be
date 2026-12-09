import { FastifyInstance } from "fastify";
import { CommunicationType, Lang, OpportunityLegacyType } from "need4deed-sdk";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import logger from "../../logger";
import { logEmailCommunication } from "../../server/utils/data/log-email-communication";
import { addTranslatedFields } from "../../server/utils/data/translation";

async function sendNewOpportunityEmail(
  fastify: FastifyInstance,
  id: number,
  relations: string[],
  notifyFn: (opp: Opportunity) => Promise<void>,
  label: string,
): Promise<void> {
  const opp = await fastify.db.opportunityRepository.findOne({
    where: { id },
    relationLoadStrategy: "query",
    relations,
  });
  if (!opp) {
    return;
  }
  const alreadySent = await fastify.db.communicationRepository.findOne({
    where: {
      opportunityId: id,
      communicationType: CommunicationType.OPPORTUNITY_CONFIRMATION,
    },
  });
  if (alreadySent) {
    return;
  }
  const comm = await logEmailCommunication(
    fastify.db.communicationRepository,
    CommunicationType.OPPORTUNITY_CONFIRMATION,
    { opportunityId: id },
  );
  try {
    await notifyFn(opp);
  } catch (sendErr) {
    await fastify.db.communicationRepository.remove(comm).catch((removeErr) => {
      logger.error(
        `${label} dedup rollback failed (opp ${id}, comm ${comm.id}): ${removeErr}`,
      );
    });
    throw sendErr;
  }
}

export function notifyNewOpportunity(
  fastify: FastifyInstance,
  id: number,
  opportunityType: OpportunityLegacyType,
): void {
  if (opportunityType === OpportunityLegacyType.VOLUNTEERING) {
    (async () => {
      try {
        await sendNewOpportunityEmail(
          fastify,
          id,
          [
            "submittedByPerson",
            "submittedByPerson.users",
            "contactPerson",
            "contactPerson.users",
            "agent.agentPerson.person",
            "agent.agentPerson.person.users",
          ],
          (opp) => fastify.notify.emailNewRegular(opp),
          "emailNewRegular",
        );
      } catch (err) {
        logger.error(`emailNewRegular side-effect failed (opp ${id}): ${err}`);
      }
    })();
  } else if (opportunityType === OpportunityLegacyType.ACCOMPANYING) {
    (async () => {
      try {
        await sendNewOpportunityEmail(
          fastify,
          id,
          [
            "accompanying",
            "accompanying.postcode",
            "onetimer",
            "deal.dealLanguage.language",
            "submittedByPerson",
            "submittedByPerson.users",
            "contactPerson",
            "contactPerson.users",
            "agent.agentPerson.person",
            "agent.agentPerson.person.users",
            "district",
          ],
          async (opp) => {
            await addTranslatedFields([opp], Lang.DE);
            await fastify.notify.emailNewAccompanying(opp);
          },
          "emailNewAccompanying",
        );
      } catch (err) {
        logger.error(
          `emailNewAccompanying side-effect failed (opp ${id}): ${err}`,
        );
      }
    })();
  }
}
