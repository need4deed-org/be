import { FastifyInstance, FastifyRequest } from "fastify";
import {
  ApiOpportunityGetList,
  OpportunitySortField,
  SortOrder,
  UserRole,
} from "need4deed-sdk";
import { FindOptionsWhere, In } from "typeorm";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import logger from "../../logger";
import { QuerystringOpportunityList } from "../../server/types";
import {
  andIntoWhere,
  getOpportunityListWhere,
  getSkipTake,
  intersectAgentIds,
  isStaffRole,
  parseAgentIdsFilter,
  resolveGroupCoordinatorScope,
} from "../../server/utils";
import { getCallerReadableAgentIds } from "../../server/utils/data/get-caller-organization-scope";
import {
  dtoOpportunityListForCaller,
  loadOpportunityList,
} from "../../server/utils/data/opportunity-list";
import { applyVolunteerOpportunityScope } from "../../server/utils/data/owned-volunteer-scope";
import { requestLanguage } from "../../server/utils/data/request-language";

export async function getOpportunityListWhereForCaller(
  request: FastifyRequest,
  query: Partial<QuerystringOpportunityList>,
): Promise<
  FindOptionsWhere<Opportunity> | FindOptionsWhere<Opportunity>[] | null
> {
  const groupScope = await resolveGroupCoordinatorScope(request);
  const readableAgentIds =
    request.authUser?.role === UserRole.AGENT
      ? await getCallerReadableAgentIds(request, request.authUser.personId)
      : null;
  const callerAgentIds = groupScope
    ? [...new Set([...groupScope.agentIds, ...(readableAgentIds ?? [])])]
    : readableAgentIds;
  const requestedAgentIds = parseAgentIdsFilter(query.filter?.agent);
  const agentIds = intersectAgentIds(callerAgentIds, requestedAgentIds);
  if (agentIds?.length === 0) {
    return null;
  }

  const searchComments = isStaffRole(request.authUser?.role)
    ? true
    : (groupScope?.agentIds ?? false);
  const where = await getOpportunityListWhere(
    query.filter,
    requestLanguage(query),
    query,
    searchComments,
  );
  if (agentIds) {
    andIntoWhere(where, "agentId", In(agentIds));
  }
  await applyVolunteerOpportunityScope(request, where);
  return where;
}

export async function listOpportunitiesForCaller(
  fastify: FastifyInstance,
  request: FastifyRequest,
  query: QuerystringOpportunityList,
): Promise<{ data: ApiOpportunityGetList[]; count: number }> {
  const [skip, take] = getSkipTake({
    page: query.page,
    limit: query.limit,
  });
  const order =
    query.sortOrder === SortOrder.NewToOld
      ? { order: { createdAt: "DESC" } as const }
      : query.sortOrder === SortOrder.OldToNew
        ? { order: { createdAt: "ASC" } as const }
        : undefined;

  const where = await getOpportunityListWhereForCaller(request, query);
  if (!where) {
    return { data: [], count: 0 };
  }

  logger.debug(
    `GET /opportunities called. options: ${JSON.stringify({ where })}`,
  );

  const opportunityRepository = fastify.db.opportunityRepository;

  const [pageRows, count] =
    query.sortBy === OpportunitySortField.START_DATE
      ? await opportunityRepository
          .createQueryBuilder("opportunity")
          .setFindOptions({
            where,
            select: { id: true, createdAt: true },
            skip,
            take,
          })
          .leftJoinAndSelect("opportunity.onetimer", "onetimerSort")
          .orderBy(
            "onetimerSort.date",
            query.sortOrder === SortOrder.OldToNew ? "ASC" : "DESC",
            "NULLS LAST",
          )
          .getManyAndCount()
      : await opportunityRepository.findAndCount({
          where,
          select: { id: true, createdAt: true },
          skip,
          take,
          ...(order ? order : {}),
        });

  const data = await dtoOpportunityListForCaller(
    fastify,
    request,
    await loadOpportunityList(
      fastify,
      pageRows.map(({ id }) => id),
    ),
    requestLanguage(query),
  );

  return { data, count };
}
