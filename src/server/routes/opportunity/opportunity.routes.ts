import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  ApiOpportunityDeleteResult,
  ApiOpportunityGet,
  ApiOpportunityGetList,
  ApiOpportunityOtherGetList,
  ApiOpportunityPatch,
  OpportunityFormDataWithAgentSubmitter,
  UserRole,
} from "need4deed-sdk";
import { UnauthorizedError } from "../../../config";
import {
  assertCanCreateOpportunity,
  createOpportunity,
} from "../../../services/opportunity/create-opportunity";
import {
  assertCanDeleteOpportunity,
  deleteOpportunity,
} from "../../../services/opportunity/delete-opportunity";
import { getOpportunityForCaller } from "../../../services/opportunity/get-opportunity";
import { listOpportunitiesForCaller } from "../../../services/opportunity/list-opportunities";
import {
  assertCanPatchOpportunity,
  patchOpportunity,
} from "../../../services/opportunity/patch-opportunity";
import {
  idParamSchema,
  langQuerySchema,
  opportunityCreateBodySchema,
  opportunityCreateResponseSchema,
  opportunityListQuerySchema,
  otherOpportunityListQuerySchema,
  responseSchema,
} from "../../schema";
import {
  ParamsId,
  QuerystringOpportunityList,
  ReplyData,
  ReplyDataCount,
  RoutePrefix,
} from "../../types";
import {
  assertCommuteFilterAccess,
  assertRoleIn,
  getAgentOpportunityRemovalNotificationText,
  getSkipTake,
} from "../../utils";
import { getOtherOpportunities } from "../../utils/data/get-other-opportunities";
import {
  editLanguage,
  requestLanguage,
} from "../../utils/data/request-language";
import { opportunityDistrictRoutes } from "../district-map.routes";
import opportunityAuditLogRoutes from "./audit-log.routes";
import opportunityFeedbackRoutes from "./feedback.routes";
import opportunityLegacyRoutes from "./legacy.routes";
import opportunityRecommendedVolunteerRoutes from "./opportunity-recommended-volunteer.routes";
import opportunityOpportunityVolunteerRoutes from "./opportunity-volunteer.routes";

export default async function opportunityRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());
  fastify.register(opportunityDistrictRoutes);

  await fastify.register(opportunityLegacyRoutes, {
    prefix: RoutePrefix.LEGACY,
  });

  await fastify.register(opportunityOpportunityVolunteerRoutes, {
    prefix: `:id${RoutePrefix.VOLUNTEER_LINKED}`,
  });

  await fastify.register(opportunityAuditLogRoutes, {
    prefix: `:id${RoutePrefix.AUDIT_LOG}`,
  });

  await fastify.register(opportunityFeedbackRoutes, {
    prefix: `:id${RoutePrefix.FEEDBACK}`,
  });

  await fastify.register(opportunityRecommendedVolunteerRoutes, {
    prefix: `:id${RoutePrefix.RECOMMENDED_VOLUNTEERS}`,
  });

  fastify.get<{
    Querystring: {
      page?: number;
      limit?: number;
      search?: string;
      language?: string;
    };
    Reply: ReplyDataCount<ApiOpportunityOtherGetList[]>;
  }>(
    "/other",
    {
      schema: {
        querystring: otherOpportunityListQuerySchema,
        response: responseSchema("ApiOpportunityOtherGetList#", true),
      },
    },
    async (request, reply) => {
      if (request.authUser?.role !== UserRole.AGENT) {
        throw new UnauthorizedError();
      }
      const [skip, take] = getSkipTake({
        page: request.query.page,
        limit: request.query.limit,
      });
      const { data, count } = await getOtherOpportunities(request, {
        skip,
        take,
        search: request.query.search,
        language: requestLanguage(request.query),
      });
      return reply
        .status(200)
        .send({ message: "Other opportunities.", data, count });
    },
  );

  fastify.get<{
    Params: ParamsId;
    Querystring: { language?: string };
    Reply: ReplyData<ApiOpportunityGet>;
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        response: responseSchema("ApiOpportunityGet#"),
      },
    },
    async (request, reply) => {
      const id = request.params.id;
      const data = await getOpportunityForCaller(
        fastify,
        request,
        id,
        requestLanguage(request.query),
      );
      return reply.status(200).send({ message: `Opportunity id:${id}`, data });
    },
  );

  fastify.get<{
    Querystring: QuerystringOpportunityList;
    Reply: ReplyDataCount<ApiOpportunityGetList[]>;
  }>(
    "/",
    {
      schema: {
        querystring: opportunityListQuerySchema,
        response: responseSchema("ApiOpportunityGetList#", true),
      },
    },
    async (request, reply) => {
      assertCommuteFilterAccess(request.query.filter, request.authUser?.role);
      const { data, count } = await listOpportunitiesForCaller(
        fastify,
        request,
        request.query,
      );
      return reply.status(200).send({
        message: `Opportunities page:${request.query.page}.`,
        data,
        count,
      });
    },
  );

  fastify.post<{
    Body: OpportunityFormDataWithAgentSubmitter;
    Reply: ReplyData<{ id: number }>;
  }>(
    "/",
    {
      schema: {
        body: opportunityCreateBodySchema,
        response: opportunityCreateResponseSchema,
      },
    },
    async (request, reply) => {
      assertRoleIn(request);
      const agent = await assertCanCreateOpportunity(
        fastify,
        request,
        request.body.agent_id,
      );
      const id = await createOpportunity(fastify, request, request.body, agent);
      return reply.status(201).send({
        message: `Opportunity (${id}) created.`,
        data: { id },
      });
    },
  );

  fastify.patch<{
    Params: ParamsId;
    Querystring: { language?: string };
    Body: ApiOpportunityPatch;
    Reply: null;
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        body: { $ref: "ApiVolunteerOpportunityPatch#" },
        response: responseSchema({ statusCode: 204 }),
      },
    },
    async (request, reply) => {
      assertRoleIn(request);
      const opportunity = await assertCanPatchOpportunity(
        fastify,
        request,
        request.params.id,
        request.body,
      );
      await patchOpportunity(
        fastify,
        request,
        opportunity,
        request.body,
        editLanguage(request.query),
      );
      return reply.status(204).send();
    },
  );

  fastify.delete<{
    Params: ParamsId;
    Reply: ReplyData<ApiOpportunityDeleteResult>;
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        response: responseSchema("ApiOpportunityDeleteResult#"),
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const deletable = await assertCanDeleteOpportunity(fastify, request, id);
      const { outcome, changed } = await deleteOpportunity(
        deletable,
        request.authUser?.id,
      );
      if (deletable.closeIfEngaged && changed) {
        const { title, agent, agentId } = deletable.opportunity;
        fastify.notify.arrival(
          getAgentOpportunityRemovalNotificationText(
            title,
            id,
            agent?.title ?? `id:${agentId}`,
            outcome,
            request.authUser?.id,
          ),
        );
      }
      return reply.status(200).send({
        message: `Opportunity (id:${id}) ${outcome}.`,
        data: { outcome },
      });
    },
  );
}
