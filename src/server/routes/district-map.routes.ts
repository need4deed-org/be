import { FastifyInstance } from "fastify";
import {
  ApiAgentDistrictAggregateQuery,
  ApiAgentDistrictMarkerQuery,
  ApiDistrictAggregate,
  ApiDistrictMarkerGet,
  ApiOpportunityDistrictAggregateQuery,
  ApiOpportunityDistrictMarkerQuery,
  ApiVolunteerDistrictAggregateQuery,
  ApiVolunteerDistrictMarkerQuery,
} from "need4deed-sdk";
import {
  getAgentDistrictAggregate,
  getAgentDistrictMarkers,
} from "../../services/district-map/agent-district-map";
import {
  getOpportunityDistrictAggregate,
  getOpportunityDistrictMarkers,
} from "../../services/district-map/opportunity-district-map";
import {
  assertCanViewVolunteerMarkers,
  getVolunteerDistrictAggregate,
  getVolunteerDistrictMarkers,
} from "../../services/district-map/volunteer-district-map";
import {
  agentDistrictAggregateQuerySchema,
  agentDistrictMarkerQuerySchema,
  districtAggregateResponseSchema,
  districtMarkerResponseSchema,
  opportunityDistrictAggregateQuerySchema,
  opportunityDistrictMarkerQuerySchema,
  volunteerDistrictAggregateQuerySchema,
  volunteerDistrictMarkerQuerySchema,
} from "../schema/district-map.schema";
import { ReplyData } from "../types";

export async function agentDistrictRoutes(fastify: FastifyInstance) {
  fastify.get<{
    Querystring: ApiAgentDistrictAggregateQuery;
    Reply: ReplyData<ApiDistrictAggregate>;
  }>(
    "/districts",
    {
      schema: {
        querystring: agentDistrictAggregateQuerySchema,
        response: districtAggregateResponseSchema,
      },
    },
    async (request, reply) => {
      const data = await getAgentDistrictAggregate(
        fastify,
        request,
        request.query,
      );
      return reply.status(200).send({
        message: "Agent district aggregates",
        data,
      });
    },
  );

  fastify.get<{
    Querystring: ApiAgentDistrictMarkerQuery;
    Reply: ReplyData<ApiDistrictMarkerGet>;
  }>(
    "/map",
    {
      schema: {
        querystring: agentDistrictMarkerQuerySchema,
        response: districtMarkerResponseSchema,
      },
    },
    async (request, reply) => {
      const data = await getAgentDistrictMarkers(
        fastify,
        request,
        request.query,
      );
      return reply.status(200).send({
        message: "Agent district markers",
        data,
      });
    },
  );
}

export async function opportunityDistrictRoutes(fastify: FastifyInstance) {
  fastify.get<{
    Querystring: ApiOpportunityDistrictAggregateQuery;
    Reply: ReplyData<ApiDistrictAggregate>;
  }>(
    "/districts",
    {
      schema: {
        querystring: opportunityDistrictAggregateQuerySchema,
        response: districtAggregateResponseSchema,
      },
    },
    async (request, reply) => {
      const data = await getOpportunityDistrictAggregate(
        fastify,
        request,
        request.query,
      );
      return reply.status(200).send({
        message: "Opportunity district aggregates",
        data,
      });
    },
  );

  fastify.get<{
    Querystring: ApiOpportunityDistrictMarkerQuery;
    Reply: ReplyData<ApiDistrictMarkerGet>;
  }>(
    "/map",
    {
      schema: {
        querystring: opportunityDistrictMarkerQuerySchema,
        response: districtMarkerResponseSchema,
      },
    },
    async (request, reply) => {
      const data = await getOpportunityDistrictMarkers(
        fastify,
        request,
        request.query,
      );
      return reply.status(200).send({
        message: "Opportunity district markers",
        data,
      });
    },
  );
}

export async function volunteerDistrictRoutes(fastify: FastifyInstance) {
  fastify.get<{
    Querystring: ApiVolunteerDistrictAggregateQuery;
    Reply: ReplyData<ApiDistrictAggregate>;
  }>(
    "/districts",
    {
      schema: {
        querystring: volunteerDistrictAggregateQuerySchema,
        response: districtAggregateResponseSchema,
      },
    },
    async (request, reply) => {
      const data = await getVolunteerDistrictAggregate(
        fastify,
        request,
        request.query,
      );
      return reply.status(200).send({
        message: "Volunteer district aggregates",
        data,
      });
    },
  );

  fastify.get<{
    Querystring: ApiVolunteerDistrictMarkerQuery;
    Reply: ReplyData<ApiDistrictMarkerGet>;
  }>(
    "/map",
    {
      schema: {
        querystring: volunteerDistrictMarkerQuerySchema,
        response: districtMarkerResponseSchema,
      },
    },
    async (request, reply) => {
      const groupScope = await assertCanViewVolunteerMarkers(request);
      const data = await getVolunteerDistrictMarkers(
        fastify,
        request,
        request.query,
        groupScope,
      );
      return reply.status(200).send({
        message: "Volunteer district markers (postcode centroids)",
        data,
      });
    },
  );
}
