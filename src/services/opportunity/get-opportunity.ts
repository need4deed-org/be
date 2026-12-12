import { FastifyInstance, FastifyRequest } from "fastify";
import { ApiOpportunityGet, Lang } from "need4deed-sdk";
import { NotFoundError } from "../../config";
import Comment from "../../data/entity/comment.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import { getDistrictCentroids } from "../../data/utils/get-district";
import logger from "../../logger";
import {
  addAgentTypeServiceTranslations,
  addComments2Entity,
  assertAgentCanReadOpportunity,
  getDistrictToAgentHandler,
  getDistrictToOpportunityHandler,
  getOpportunityOrphanageAgent,
  updateBackfilledColumn,
} from "../../server/utils";
import { getCallerMatchStatus } from "../../server/utils/data/get-caller-match-status";
import { assertOwnedVolunteerSeesOpportunity } from "../../server/utils/data/owned-volunteer-scope";
import { translateOpportunities } from "../../server/utils/data/translate-opportunities";
import { canSeeOpportunityDescription } from "../../server/utils/pii/accompanying-description";
import { isOwnAddressVisible } from "../../server/utils/pii/own-address";
import {
  maskForCaller,
  resolveCallerMask,
} from "../../server/utils/pii/pre-serialization";
import {
  dtoOpportunityGet,
  getOpportunityDistrictIdNeedingCentroid,
} from "../dto";

const opportunityRelations = [
  "address.postcode.districtPostcode",
  "accompanying.postcode.districtPostcode",
  "deal.postcode",
  "onetimer",
  "deal.dealLanguage.language",
  "deal.dealActivity.activity",
  "deal.dealSkill.skill",
  "deal.dealDistrict.district",
  "deal.dealTimeslot.timeslot",
  "agent.agentPerson.person.address.postcode",
  "agent.address.postcode",
  "agent.district",
  "agent.agentType",
  "contactPerson",
  "submittedByPerson.agentPerson",
  "originalLanguage",
  "opportunityVolunteer",
];

export async function getOpportunityForCaller(
  fastify: FastifyInstance,
  request: FastifyRequest,
  id: number,
  language: Lang,
): Promise<ApiOpportunityGet> {
  const opportunityRepository = fastify.db.opportunityRepository;
  const opportunity = await opportunityRepository.findOne({
    where: { id },
    relations: opportunityRelations,
    relationLoadStrategy: "query",
  });

  if (!opportunity) {
    throw new NotFoundError(`Opportunity (id:${id}) not found.`);
  }
  await assertAgentCanReadOpportunity(request, id, opportunity.agentId);
  await assertOwnedVolunteerSeesOpportunity(
    request,
    id,
    opportunity.agentId,
    opportunity.opportunityVolunteer,
  );

  const opportunityComments: Opportunity & { comments: Comment[] } =
    await addComments2Entity(opportunity);

  if (!opportunityComments.agent) {
    const agent = await getOpportunityOrphanageAgent();
    await opportunityRepository.update({ id }, { agentId: agent.id });
    opportunityComments.agent = agent;
    logger.warn(
      `Opportunity (id:${id}) has no agent, adding to orphanage agent.`,
    );
  }
  const { addDistrictToAgent, updates: districtUpdates } =
    getDistrictToAgentHandler(true);
  Object.assign(
    opportunityComments.agent,
    await addDistrictToAgent(opportunityComments.agent),
  );
  await addAgentTypeServiceTranslations([opportunityComments.agent]);

  if (districtUpdates.length) {
    const agentRepository = fastify.db.agentRepository;
    await agentRepository.save(districtUpdates);
  }

  const { addDistrictToOpportunity, updates: opportunityUpdates } =
    getDistrictToOpportunityHandler();
  Object.assign(
    opportunityComments,
    await addDistrictToOpportunity(opportunityComments),
  );

  await updateBackfilledColumn(
    fastify.db.opportunityRepository,
    opportunityUpdates,
    "districtId",
  );

  await translateOpportunities(fastify, [opportunityComments], language);

  await maskForCaller(request, opportunityComments);

  const districtIdNeedingCentroid =
    getOpportunityDistrictIdNeedingCentroid(opportunityComments);
  const districtCentroid =
    districtIdNeedingCentroid !== undefined
      ? (await getDistrictCentroids([districtIdNeedingCentroid])).get(
          districtIdNeedingCentroid,
        )
      : undefined;

  const myMatchStatus = await getCallerMatchStatus(request, id);
  const data = {
    ...dtoOpportunityGet(opportunityComments, districtCentroid),
    ...(myMatchStatus !== undefined && { myMatchStatus }),
  };
  const callerMask = await resolveCallerMask(request);
  const isOwnOpportunity = isOwnAddressVisible(callerMask, id);
  if (!isOwnOpportunity) {
    data.address = null;
  }
  if (
    !canSeeOpportunityDescription(
      opportunityComments.type,
      request.authUser?.role,
      myMatchStatus,
      isOwnOpportunity,
    )
  ) {
    data.description = "";
  }

  return data;
}
