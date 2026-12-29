import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ApiVolunteerOpportunityGetList } from "need4deed-sdk";
import { In } from "typeorm";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import { dtoVolunteerOpportunityGetList } from "../../../services/dto/dto-opportunity";
import {
  responseSchema,
  volunteerOpportunityListQuerySchema,
} from "../../schema";
import {
  QuerystringVolunteerOpportunityGetList,
  ReplyDataCount,
} from "../../types";
import {
  applyVolunteerOpportunityScope,
  getCategoryToDealHandler,
  getOpportunityListWhere,
  getSkipTake,
  intersectAgentIds,
  mergeIntoWhere,
  resolveGroupCoordinatorScope,
  updateBackfilledColumn,
} from "../../utils";
import { requestLanguage } from "../../utils/data/request-language";
import { translateOpportunities } from "../../utils/data/translate-opportunities";
import { maskForCaller } from "../../utils/pii/pre-serialization";

export default async function volunteerOpportunityRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{
    Querystring: QuerystringVolunteerOpportunityGetList;
    Reply: ReplyDataCount<ApiVolunteerOpportunityGetList[]>;
  }>(
    "/",
    {
      schema: {
        querystring: volunteerOpportunityListQuerySchema,
        response: responseSchema("ApiVolunteerOpportunityGetList#", true),
      },
    },
    async (request, reply) => {
      const relations = [
        "deal.dealLanguage.language",
        "deal.dealActivity.activity",
        "deal.dealDistrict.district",
        "deal.dealTimeslot.timeslot",
        "deal.postcode",
        "address.postcode.districtPostcode",
        "accompanying.postcode.districtPostcode",
      ];

      const { page, limit, language, agentId, ...filter } = request.query;

      const [skip, take] = getSkipTake({ page, limit });

      const groupScope = await resolveGroupCoordinatorScope(request);
      const requestedAgentIds = agentId
        ? Array.isArray(agentId)
          ? agentId
          : [agentId]
        : null;
      const scopedAgentIds = intersectAgentIds(
        groupScope ? groupScope.agentIds : null,
        requestedAgentIds,
      );
      if (scopedAgentIds?.length === 0) {
        return reply.status(200).send({
          message: `Opportunities for a volunteer.`,
          data: [],
          count: 0,
        });
      }

      const where = await getOpportunityListWhere(
        filter,
        requestLanguage({ language }),
      );
      if (scopedAgentIds) {
        mergeIntoWhere<Opportunity>(where, {
          agentId: In(scopedAgentIds),
        });
      }
      await applyVolunteerOpportunityScope(request, where);

      const opportunityRepository = fastify.db.opportunityRepository;

      const [opportunities, count] = await opportunityRepository.findAndCount({
        where,
        relations,
        relationLoadStrategy: "query",
        order: { id: "ASC" },
        skip,
        take,
      });

      const { addCategoryToDeal, updates } = getCategoryToDealHandler();
      const opportunitiesCategory = opportunities.map((opportunity) => {
        addCategoryToDeal(opportunity.deal);
        return opportunity;
      });

      await updateBackfilledColumn(
        fastify.db.dealRepository,
        updates,
        "categoryId",
      );

      await translateOpportunities(
        fastify,
        opportunitiesCategory,
        requestLanguage({ language }),
      );
      await maskForCaller(request, opportunitiesCategory);
      const data = opportunitiesCategory.map(dtoVolunteerOpportunityGetList);

      return reply.status(200).send({
        message: `Opportunities for a volunteer.`,
        data,
        count,
      });
    },
  );
}
