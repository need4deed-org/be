import { FastifyInstance, FastifyPluginOptions, FastifyReply } from "fastify";
import {
  CSV_EXPORT_CONTENT_TYPE,
  CSV_UTF8_BOM,
  OPPORTUNITY_EXPORT_CSV_COLUMNS,
  QueryParamsKeys,
  VOLUNTEER_EXPORT_CSV_COLUMNS,
} from "need4deed-sdk";
import {
  idParamSchema,
  opportunityExportQuerySchema,
  volunteerExportQuerySchema,
} from "../../schema";
import { ParamsId, RoutePrefix } from "../../types";
import {
  intersectAgentIds,
  parseAgentIdsFilter,
} from "../../utils/data/agent-ids-filter";
import { toCsv } from "../../utils/data/csv";
import { resolveExportAgentIds } from "../../utils/data/export-agent-scope";
import {
  buildOpportunityExportRows,
  OpportunityExportQuery,
} from "../../utils/data/opportunity-export";
import { requestLanguage } from "../../utils/data/request-language";
import {
  buildVolunteerExportRows,
  VolunteerExportQuery,
} from "../../utils/data/volunteer-export";

function sendCsv(reply: FastifyReply, filename: string, rows: string[][]) {
  return reply
    .status(200)
    .header("Content-Type", CSV_EXPORT_CONTENT_TYPE)
    .header("Content-Disposition", `attachment; filename="${filename}"`)
    .send(CSV_UTF8_BOM + toCsv(rows));
}

const csvResponse = (columns: readonly string[]) => ({
  200: {
    description: `CSV with the columns ${columns.join(", ")}.`,
    content: { [CSV_EXPORT_CONTENT_TYPE]: { schema: { type: "string" } } },
  },
});

export default async function agentExportRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{ Params: ParamsId; Querystring: VolunteerExportQuery }>(
    `/:id${RoutePrefix.VOLUNTEER}${RoutePrefix.EXPORT}`,
    {
      schema: {
        params: idParamSchema,
        querystring: volunteerExportQuerySchema,
        response: csvResponse(VOLUNTEER_EXPORT_CSV_COLUMNS),
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const agentIds = await resolveExportAgentIds(request, id, undefined);
      const lang = requestLanguage(request.query);
      const rows = await buildVolunteerExportRows(
        request,
        agentIds,
        request.query,
        lang,
      );
      return sendCsv(reply, `volunteers-agent-${id}.csv`, rows);
    },
  );

  fastify.get<{ Params: ParamsId; Querystring: OpportunityExportQuery }>(
    `/:id${RoutePrefix.OPPORTUNITY}${RoutePrefix.EXPORT}`,
    {
      schema: {
        params: idParamSchema,
        querystring: opportunityExportQuerySchema,
        response: csvResponse(OPPORTUNITY_EXPORT_CSV_COLUMNS),
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { filter } = request.query;
      const picked = intersectAgentIds(
        filter?.agentId === undefined ? null : [filter.agentId].flat(),
        parseAgentIdsFilter(filter?.[QueryParamsKeys.AGENT]),
      );
      const agentIds = await resolveExportAgentIds(
        request,
        id,
        picked ?? undefined,
      );
      const lang = requestLanguage(request.query);
      const rows = await buildOpportunityExportRows(
        request,
        agentIds,
        request.query,
        lang,
      );
      return sendCsv(reply, `opportunities-agent-${id}.csv`, rows);
    },
  );
}
