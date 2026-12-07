import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  AGENT_STATISTICS_CSV_COLUMNS,
  AGENT_STATISTICS_CSV_HEADERS,
  AGENT_STATISTICS_CSV_TOTAL_LABEL,
  ApiAgentStatisticsCounts,
  ApiAgentStatisticsGet,
  ApiAgentStatisticsQuery,
  CSV_EXPORT_CONTENT_TYPE,
  CSV_UTF8_BOM,
  Lang,
} from "need4deed-sdk";
import {
  agentStatisticsQuerySchema,
  agentStatisticsResponseSchema,
  idParamSchema,
} from "../../schema";
import { ParamsId, RoutePrefix } from "../../types";
import { getAgentStatistics } from "../../utils/data/agent-statistics";
import { toCsv } from "../../utils/data/csv";
import { resolveExportAgentIds } from "../../utils/data/export-agent-scope";
import { requestLanguage } from "../../utils/data/request-language";

type Route = { Params: ParamsId; Querystring: ApiAgentStatisticsQuery };

const formatHours = (hours: number, lang: Lang) =>
  lang === Lang.DE ? String(hours).replace(".", ",") : String(hours);

export function agentStatisticsCsvRows(
  { months, totals }: ApiAgentStatisticsGet,
  lang: Lang,
): string[][] {
  const row = (month: string, counts: ApiAgentStatisticsCounts) =>
    AGENT_STATISTICS_CSV_COLUMNS.map((column) => {
      if (column === "month") {
        return month;
      }
      if (column === "hoursLogged") {
        return formatHours(counts.hoursLogged, lang);
      }
      return String(counts[column]);
    });
  return [
    AGENT_STATISTICS_CSV_COLUMNS.map(
      (column) => AGENT_STATISTICS_CSV_HEADERS[lang][column],
    ),
    ...months.map((month) => row(month.month, month)),
    row(AGENT_STATISTICS_CSV_TOTAL_LABEL[lang], totals),
  ];
}

export default async function agentStatisticsRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  const statisticsOf = async (request: FastifyRequest<Route>) => {
    const { id } = request.params;
    const agentIds = await resolveExportAgentIds(
      request,
      id,
      request.query.agentId,
    );
    return getAgentStatistics(agentIds, request.query);
  };

  fastify.get<Route>(
    `/:id${RoutePrefix.STATISTICS}`,
    {
      schema: {
        params: idParamSchema,
        querystring: agentStatisticsQuerySchema,
        response: { 200: agentStatisticsResponseSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const data = await statisticsOf(request);
      return reply
        .status(200)
        .send({ message: `Statistics for agent id:${id}.`, data });
    },
  );

  fastify.get<Route>(
    `/:id${RoutePrefix.STATISTICS}${RoutePrefix.EXPORT}`,
    {
      schema: {
        params: idParamSchema,
        querystring: agentStatisticsQuerySchema,
        response: {
          200: {
            description: `CSV with the columns ${AGENT_STATISTICS_CSV_COLUMNS.join(", ")} and a total row.`,
            content: {
              [CSV_EXPORT_CONTENT_TYPE]: { schema: { type: "string" } },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const data = await statisticsOf(request);
      const rows = agentStatisticsCsvRows(data, requestLanguage(request.query));
      return reply
        .status(200)
        .header("Content-Type", CSV_EXPORT_CONTENT_TYPE)
        .header(
          "Content-Disposition",
          `attachment; filename="statistics-agent-${id}.csv"`,
        )
        .send(CSV_UTF8_BOM + toCsv(rows));
    },
  );
}
