import { FastifyInstance, FastifyRequest } from "fastify";
import {
  ApiAgentDistrictAggregateQuery,
  ApiAgentDistrictMarkerQuery,
  ApiDistrictAggregate,
  ApiDistrictMarkerChild,
  ApiDistrictMarkerGet,
  apiDistrictMarkerMaxEntities,
  EntityTableName,
} from "need4deed-sdk";
import { FindOptionsWhere, IsNull } from "typeorm";
import Agent from "../../data/entity/opportunity/agent.entity";
import { getDistrictCentroids } from "../../data/utils/get-district";
import { addAgentTypeServiceTranslations } from "../../server/utils/data/add-agent-type-service-translations";
import { getDistrictLocationBucket } from "../../server/utils/data/district-map";
import { getAgentWhere } from "../../server/utils/data/get-agent-where";
import { isStaffRole } from "../../server/utils/data/is-staff-role";
import { resolveCallerMask } from "../../server/utils/pii/pre-serialization";
import {
  addToAggregate,
  createDistrictAggregate,
  firstDistrictPostcodeIdWhere,
  groupMarkers,
  isInDistrict,
  listDistricts,
  markerCoordinates,
  normalizeAgentFilter,
  postcodeSelect,
} from "./common";

const agentRelations = ["address.postcode.districtPostcode", "agentType"];

const agentSelect = {
  id: true,
  title: true,
  districtId: true,
  agentTypeId: true,
  agentType: { id: true, title: true },
  address: { id: true, postcode: postcodeSelect },
};

async function getCallerAgentWhere(
  request: FastifyRequest,
  query: ApiAgentDistrictAggregateQuery,
): Promise<FindOptionsWhere<Agent>> {
  const filter = normalizeAgentFilter(query.filter);
  const visibility = await resolveCallerMask(request);
  const where = await getAgentWhere(filter, visibility);
  if (!isStaffRole(request.authUser?.role)) {
    where.unclaimed = false;
  }
  return where;
}

function getAgentDistrictWhere(
  baseWhere: FindOptionsWhere<Agent>,
  districtId: number,
): FindOptionsWhere<Agent>[] {
  return [
    { ...baseWhere, districtId },
    {
      ...baseWhere,
      districtId: IsNull(),
      address: { postcode: { id: firstDistrictPostcodeIdWhere(districtId) } },
    },
  ];
}

function agentLocation(agent: Agent) {
  return getDistrictLocationBucket({
    districtId: agent.districtId,
    postcode: agent.address?.postcode,
  });
}

export async function getAgentDistrictAggregate(
  fastify: FastifyInstance,
  request: FastifyRequest,
  query: ApiAgentDistrictAggregateQuery,
): Promise<ApiDistrictAggregate> {
  const where = await getCallerAgentWhere(request, query);

  const [agents, districts] = await Promise.all([
    fastify.db.agentRepository.find({
      where,
      select: agentSelect,
      relations: agentRelations,
      relationLoadStrategy: "query",
    }),
    listDistricts(fastify),
  ]);
  const data = createDistrictAggregate(districts);

  for (const agent of agents) {
    addToAggregate(data, agentLocation(agent));
  }

  return data;
}

export async function getAgentDistrictMarkers(
  fastify: FastifyInstance,
  request: FastifyRequest,
  query: ApiAgentDistrictMarkerQuery,
): Promise<ApiDistrictMarkerGet> {
  const { districtId } = query;
  const baseWhere = await getCallerAgentWhere(request, query);

  const [[agents, total], centroids] = await Promise.all([
    fastify.db.agentRepository.findAndCount({
      where: getAgentDistrictWhere(baseWhere, districtId),
      select: agentSelect,
      relations: agentRelations,
      relationLoadStrategy: "query",
      order: { id: "ASC" },
      take: apiDistrictMarkerMaxEntities,
    }),
    getDistrictCentroids([districtId]),
  ]);
  await addAgentTypeServiceTranslations(agents);

  const centroid = centroids.get(districtId);
  const items = agents
    .filter((agent) => isInDistrict(agentLocation(agent), districtId))
    .map((agent) => {
      const child: ApiDistrictMarkerChild = {
        id: agent.id,
        title: agent.title,
        ...(agent.agentTypeId && agent.agentType
          ? {
              type: {
                id: agent.agentTypeId,
                title: agent.agentType.translations ?? {
                  de: agent.agentType.title,
                },
              },
            }
          : {}),
      };

      return {
        child,
        ...markerCoordinates(agent.address?.postcode, centroid),
      };
    });

  return {
    markers: groupMarkers(districtId, EntityTableName.AGENT, items),
    total,
    maxEntities: apiDistrictMarkerMaxEntities,
  };
}
