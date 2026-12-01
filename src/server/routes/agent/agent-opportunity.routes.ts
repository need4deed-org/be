import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { NotFoundError } from "../../../config";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import { dtoAgentOpportunity } from "../../../services";
import { idParamSchema, langQuerySchema, responseSchema } from "../../schema";
import { ParamsId, ReplyData } from "../../types";
import {
  assertAgentVisible,
  maskVolunteerIdentities,
  shouldMaskInactiveAgentData,
} from "../../utils";
import { requestLanguage } from "../../utils/data/request-language";
import { translateOpportunities } from "../../utils/data/translate-opportunities";
import { maskFields } from "../../utils/pii/mask";
import { makePiiSerialization } from "../../utils/pii/pre-serialization";
import { maskMatchesHiddenFromStaff } from "../../utils/pii/volunteer-visibility";

export default async function agentOpportunityRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{
    Params: ParamsId;
    Reply: ReplyData<Opportunity[]>;
  }>(
    "/",
    {
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        response: responseSchema("ApiAgentOpportunity#", true, false),
      },
      preSerialization: makePiiSerialization(dtoAgentOpportunity),
    },
    async (request, reply) => {
      const { id } = request.params;
      const agentRepository = fastify.db.agentRepository;
      const relations = [
        "opportunity.opportunityVolunteer.volunteer.person",
        "opportunity.deal.dealLanguage.language",
        "opportunity.deal.dealActivity.activity",
        "opportunity.deal.dealDistrict.district",
        "opportunity.deal.dealTimeslot.timeslot",
        "opportunity.district",
      ];
      const agent = await agentRepository.findOne({
        where: { id },
        relations,
        relationLoadStrategy: "query",
      });

      if (!agent) {
        throw new NotFoundError(`Agent (id:${id}) not found.`);
      }
      assertAgentVisible(agent, request.authUser?.role);

      await translateOpportunities(
        fastify,
        (agent.opportunity ?? []).filter(Boolean),
        requestLanguage(request.query),
      );

      if (shouldMaskInactiveAgentData(agent, request.authUser?.role)) {
        for (const opportunity of (agent.opportunity ?? []).filter(Boolean)) {
          maskFields(opportunity as unknown as Record<string, unknown>, [
            "title",
          ]);
          maskVolunteerIdentities(opportunity.opportunityVolunteer ?? []);
        }
      }
      await maskMatchesHiddenFromStaff(
        request,
        (agent.opportunity ?? []).flatMap(
          (opportunity) => opportunity?.opportunityVolunteer ?? [],
        ),
      );

      return reply.status(200).send({
        message: `Opportunities of the agent (id:${id})`,
        data: agent.opportunity,
      });
    },
  );
}
