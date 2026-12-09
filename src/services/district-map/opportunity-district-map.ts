import { FastifyInstance, FastifyRequest } from "fastify";
import {
  ApiDistrictAggregate,
  ApiDistrictMarkerChild,
  ApiDistrictMarkerGet,
  apiDistrictMarkerMaxEntities,
  ApiOpportunityDistrictAggregateQuery,
  ApiOpportunityDistrictMarkerQuery,
  EntityTableName,
  OpportunityType,
  UserRole,
} from "need4deed-sdk";
import {
  And,
  Equal,
  FindOperator,
  FindOptionsWhere,
  In,
  IsNull,
  Not,
} from "typeorm";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import { getDistrictCentroids } from "../../data/utils/get-district";
import { getDistrictLocationBucket } from "../../server/utils/data/district-map";
import { findOpportunityAvailabilityDealIds } from "../../server/utils/data/get-availability-deal-ids";
import { getCallerReadableAgentIds } from "../../server/utils/data/get-caller-organization-scope";
import { getOpportunityWhere } from "../../server/utils/data/get-opportunity-where";
import { resolveGroupCoordinatorScope } from "../../server/utils/data/group-scope";
import { isStaffRole } from "../../server/utils/data/is-staff-role";
import { mergeIntoWhere } from "../../server/utils/data/merge-into-where";
import { applyVolunteerOpportunityScope } from "../../server/utils/data/owned-volunteer-scope";
import { translateOpportunities } from "../../server/utils/data/translate-opportunities";
import { isOwnAddressVisible } from "../../server/utils/pii/own-address";
import { resolveCallerMask } from "../../server/utils/pii/pre-serialization";
import {
  getOpportunityLocation,
  getOwnLocationPostcode,
} from "../dto/dto-opportunity";
import { getAvailability, getLanguages } from "../dto/utils";
import {
  addToAggregate,
  createDistrictAggregate,
  firstDistrictPostcodeIdWhere,
  groupMarkers,
  isInDistrict,
  listDistricts,
  markerCoordinates,
  normalizeOpportunityFilter,
  postcodeSelect,
} from "./common";

type OpportunityWhere =
  | FindOptionsWhere<Opportunity>
  | FindOptionsWhere<Opportunity>[];

const opportunityRelations = [
  "agent.address.postcode.districtPostcode",
  "address.postcode.districtPostcode",
  "accompanying.postcode.districtPostcode",
  "deal.postcode.districtPostcode",
  "deal.dealLanguage.language",
  "deal.dealTimeslot.timeslot",
  "onetimer",
];

const opportunitySelect = {
  id: true,
  title: true,
  type: true,
  districtId: true,
  agentId: true,
  agent: {
    id: true,
    districtId: true,
    address: { id: true, postcode: postcodeSelect },
  },
  address: { id: true, postcode: postcodeSelect },
  accompanying: { id: true, postcode: postcodeSelect },
  deal: {
    id: true,
    postcode: postcodeSelect,
    dealLanguage: {
      id: true,
      proficiency: true,
      purpose: true,
      language: { id: true, title: true },
    },
    dealTimeslot: {
      id: true,
      timeslot: {
        id: true,
        rrule: true,
        start: true,
        end: true,
        occasional: true,
      },
    },
  },
  onetimer: { id: true, date: true },
};

async function getCallerOpportunityWhereOrNone(
  request: FastifyRequest,
  query: ApiOpportunityDistrictAggregateQuery,
): Promise<OpportunityWhere | null> {
  const filter = normalizeOpportunityFilter(query.filter);
  const availabilityDealIds = await findOpportunityAvailabilityDealIds(
    filter.availability,
  );
  const groupScope = await resolveGroupCoordinatorScope(request);
  const searchComments = isStaffRole(request.authUser?.role)
    ? true
    : (groupScope?.agentIds ?? false);
  const where = getOpportunityWhere(
    filter,
    undefined,
    undefined,
    availabilityDealIds,
    searchComments,
  );
  if (groupScope !== null || request.authUser?.role === UserRole.AGENT) {
    const readableAgentIds =
      request.authUser?.role === UserRole.AGENT
        ? await getCallerReadableAgentIds(request, request.authUser.personId)
        : [];
    const agentIds = groupScope
      ? [...new Set([...groupScope.agentIds, ...readableAgentIds])]
      : readableAgentIds;
    if (agentIds.length === 0) {
      return null;
    }
    for (const branch of Array.isArray(where) ? where : [where]) {
      mergeIntoWhere([branch], { agent: { id: In(agentIds) } });
    }
  }
  await applyVolunteerOpportunityScope(request, where);
  return where;
}

function getOpportunityDistrictWhere(
  baseWhere: OpportunityWhere,
  districtId: number,
): FindOptionsWhere<Opportunity>[] {
  const branches = Array.isArray(baseWhere) ? baseWhere : [baseWhere];
  const locations: FindOptionsWhere<Opportunity>[] = [
    { districtId },
    {
      districtId: IsNull(),
      type: Not(OpportunityType.ACCOMPANYING),
      address: { postcode: { id: firstDistrictPostcodeIdWhere(districtId) } },
    },
    {
      districtId: IsNull(),
      type: Not(OpportunityType.ACCOMPANYING),
      addressId: IsNull(),
      deal: { postcode: { id: firstDistrictPostcodeIdWhere(districtId) } },
    },
    {
      districtId: IsNull(),
      type: OpportunityType.ACCOMPANYING,
      accompanying: {
        postcode: { id: firstDistrictPostcodeIdWhere(districtId) },
      },
    },
    {
      districtId: IsNull(),
      type: Not(OpportunityType.ACCOMPANYING),
      addressId: IsNull(),
      agent: { districtId },
    },
    {
      districtId: IsNull(),
      type: Not(OpportunityType.ACCOMPANYING),
      addressId: IsNull(),
      agent: {
        districtId: IsNull(),
        address: { postcode: { id: firstDistrictPostcodeIdWhere(districtId) } },
      },
    },
    {
      districtId: IsNull(),
      type: OpportunityType.ACCOMPANYING,
      accompanying: { postcode: IsNull() },
      agent: { districtId },
    },
    {
      districtId: IsNull(),
      type: OpportunityType.ACCOMPANYING,
      accompanying: { postcode: IsNull() },
      agent: {
        districtId: IsNull(),
        address: { postcode: { id: firstDistrictPostcodeIdWhere(districtId) } },
      },
    },
  ];
  return branches.flatMap((branch) =>
    locations.map((location) => {
      const merged: FindOptionsWhere<Opportunity> = { ...branch };
      const conditions: FindOptionsWhere<Opportunity> = { ...location };
      const type = conditions.type;
      delete conditions.type;
      mergeIntoWhere(merged, conditions);
      if (type !== undefined) {
        const existingType = branch.type;
        merged.type =
          existingType === undefined
            ? type
            : And(
                existingType instanceof FindOperator
                  ? existingType
                  : Equal(existingType),
                type instanceof FindOperator ? type : Equal(type),
              );
      }
      return merged;
    }),
  );
}

function getOpportunityPhysicalLocation(opportunity: Opportunity) {
  return {
    districtId: getOpportunityLocation(opportunity).districtId,
    postcode: getOwnLocationPostcode(opportunity) ?? opportunity.deal?.postcode,
  };
}

export async function getOpportunityDistrictAggregate(
  fastify: FastifyInstance,
  request: FastifyRequest,
  query: ApiOpportunityDistrictAggregateQuery,
): Promise<ApiDistrictAggregate> {
  const where = await getCallerOpportunityWhereOrNone(request, query);
  if (where === null) {
    return createDistrictAggregate(await listDistricts(fastify));
  }

  const [opportunities, districts] = await Promise.all([
    fastify.db.opportunityRepository.find({
      where,
      select: opportunitySelect,
      relations: opportunityRelations,
      relationLoadStrategy: "query",
    }),
    listDistricts(fastify),
  ]);
  const data = createDistrictAggregate(districts);

  for (const opportunity of opportunities) {
    addToAggregate(
      data,
      getDistrictLocationBucket(getOpportunityPhysicalLocation(opportunity)),
    );
  }

  return data;
}

export async function getOpportunityDistrictMarkers(
  fastify: FastifyInstance,
  request: FastifyRequest,
  query: ApiOpportunityDistrictMarkerQuery,
): Promise<ApiDistrictMarkerGet> {
  const { districtId } = query;
  const baseWhere = await getCallerOpportunityWhereOrNone(request, query);
  if (baseWhere === null) {
    return {
      markers: [],
      total: 0,
      maxEntities: apiDistrictMarkerMaxEntities,
    };
  }

  const [[opportunities, total], centroids] = await Promise.all([
    fastify.db.opportunityRepository.findAndCount({
      where: getOpportunityDistrictWhere(baseWhere, districtId),
      select: opportunitySelect,
      relations: opportunityRelations,
      relationLoadStrategy: "query",
      order: { id: "ASC" },
      take: apiDistrictMarkerMaxEntities,
    }),
    getDistrictCentroids([districtId]),
  ]);

  await translateOpportunities(fastify, opportunities, query.language);
  const matching = opportunities
    .map((opportunity) => ({
      opportunity,
      location: getOpportunityPhysicalLocation(opportunity),
    }))
    .filter(({ location }) =>
      isInDistrict(getDistrictLocationBucket(location), districtId),
    );
  const callerMask = await resolveCallerMask(request);
  const centroid = centroids.get(districtId);
  const items = matching.map(({ opportunity, location }) => {
    const postcode =
      opportunity.type === OpportunityType.ACCOMPANYING &&
      !isOwnAddressVisible(callerMask, opportunity.id)
        ? undefined
        : location.postcode;
    const child: ApiDistrictMarkerChild = {
      id: opportunity.id,
      title: opportunity.title,
      languages: getLanguages(opportunity.deal?.dealLanguage ?? []),
      availability: getAvailability(opportunity.deal?.dealTimeslot ?? []),
    };

    return { child, ...markerCoordinates(postcode, centroid) };
  });

  return {
    markers: groupMarkers(districtId, EntityTableName.OPPORTUNITY, items),
    total,
    maxEntities: apiDistrictMarkerMaxEntities,
  };
}
