import { FastifyInstance, FastifyRequest } from "fastify";
import {
  OpportunityFormDataWithAgentSubmitter,
  OpportunityLegacyFormData,
  OpportunityLegacyType,
  OpportunityType,
} from "need4deed-sdk";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../config";
import Agent from "../../data/entity/opportunity/agent.entity";
import Onetimer from "../../data/entity/opportunity/onetimer.entity";
import { hasActiveMembership } from "../../data/utils";
import {
  assertAgentMemberOrStaffOr403,
  assertAppointmentNotTooSoon,
  getDistrictToOpportunityHandler,
  getOpportunityNotificationText,
  isInactive,
  resolveGroupCoordinatorScope,
  writeOpportunityLegacy,
} from "../../server/utils";
import { requestLanguage } from "../../server/utils/data/request-language";
import {
  accompanyingParserOpportunity,
  parseBerlinDatetime,
  parseOpportunityLegacy,
} from "../dto";
import { dealParserOpportunityCreate } from "../dto/parser-deal-opportunity-create";
import {
  assertAddressAllowedForType,
  newOpportunityAddress,
} from "../dto/parser-opportunity-address";
import { notifyNewOpportunity } from "./notify-new-opportunity";

export async function assertCanCreateOpportunity(
  fastify: FastifyInstance,
  request: FastifyRequest,
  agentId: number | undefined,
): Promise<Agent> {
  if (!agentId) {
    throw new BadRequestError("agent_id is required.");
  }
  const agent = await fastify.db.agentRepository.findOne({
    where: { id: agentId },
    relations: ["address.postcode", "agentPerson"],
  });
  if (!agent) {
    throw new NotFoundError("The selected NGO could not be found.");
  }

  if (!agent.address?.postcode?.value) {
    throw new BadRequestError(
      "The selected NGO's address must include a postcode before creating an opportunity.",
    );
  }

  await assertAgentMemberOrStaffOr403(
    request,
    agentId,
    "Agents can only create opportunities for their own agent.",
  );
  if (
    (await resolveGroupCoordinatorScope(request)) !== null &&
    isInactive(agent)
  ) {
    throw new UnauthorizedError("This NGO is inactive.");
  }

  return agent;
}

export async function createOpportunity(
  fastify: FastifyInstance,
  request: FastifyRequest,
  body: OpportunityFormDataWithAgentSubmitter,
  agent: Agent,
): Promise<number> {
  const legacyBody = body as unknown as OpportunityLegacyFormData;
  const opportunity = await parseOpportunityLegacy(legacyBody);
  assertAddressAllowedForType(opportunity.type, body.address);
  if (body.address) {
    opportunity.address = await newOpportunityAddress(body.address);
    opportunity.districtId = undefined;
  }
  opportunity.deal = await dealParserOpportunityCreate(
    body,
    agent.address?.postcode?.value,
  );

  opportunity.accompanying = undefined;
  opportunity.onetimer = undefined;

  if (body.opportunity_type === OpportunityLegacyType.ACCOMPANYING) {
    opportunity.accompanying = await accompanyingParserOpportunity(legacyBody);
    opportunity.onetimer = new Onetimer({
      date: parseBerlinDatetime(legacyBody.accomp_datetime),
    });
    assertAppointmentNotTooSoon(
      opportunity.onetimer.date,
      request.authUser?.role,
    );
  } else if (opportunity.type === OpportunityType.EVENTS) {
    opportunity.onetimer = new Onetimer({
      date: parseBerlinDatetime(legacyBody.onetime_date_time),
    });
  }

  opportunity.agentId = agent.id;
  opportunity.submittedByPersonId =
    body.submitted_by_id ?? request.authUser?.personId;
  opportunity.contactPersonId = hasActiveMembership(
    agent,
    opportunity.submittedByPersonId,
  )
    ? opportunity.submittedByPersonId
    : agent.representative?.personId;

  opportunity.agent = agent;
  const { addDistrictToOpportunity } = getDistrictToOpportunityHandler();
  Object.assign(opportunity, await addDistrictToOpportunity(opportunity));

  const id = await writeOpportunityLegacy(opportunity, requestLanguage(body));

  fastify.notify.arrival(getOpportunityNotificationText(opportunity.title));
  notifyNewOpportunity(fastify, id, body.opportunity_type);

  return id;
}
