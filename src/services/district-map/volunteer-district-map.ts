import { FastifyInstance, FastifyRequest } from "fastify";
import {
  ApiDistrictAggregate,
  ApiDistrictMarkerChild,
  ApiDistrictMarkerGet,
  apiDistrictMarkerMaxEntities,
  ApiVolunteerDistrictAggregateQuery,
  ApiVolunteerDistrictMarkerQuery,
  EntityTableName,
  UserRole,
} from "need4deed-sdk";
import { FindOptionsWhere } from "typeorm";
import { UnauthorizedError } from "../../config/error/fastify";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import { getDistrictCentroids } from "../../data/utils/get-district";
import { getDistrictLocationBucket } from "../../server/utils/data/district-map";
import { findAvailabilityDealIds } from "../../server/utils/data/get-availability-deal-ids";
import { getVolunteerWhere } from "../../server/utils/data/get-volunteer-where";
import {
  GroupCoordinatorScope,
  resolveGroupCoordinatorScope,
} from "../../server/utils/data/group-scope";
import { mergeIntoWhere } from "../../server/utils/data/merge-into-where";
import { getNeed4deedAgentId } from "../../server/utils/data/need4deed-agent";
import { maskForCaller } from "../../server/utils/pii/pre-serialization";
import {
  applyStaffVolunteerScope,
  resolveVolunteerVisibility,
} from "../../server/utils/pii/volunteer-visibility";
import { getAvailability, getLanguages } from "../dto/utils";
import {
  addToAggregate,
  createDistrictAggregate,
  firstDistrictPostcodeIdWhere,
  groupMarkers,
  isInDistrict,
  listDistricts,
  markerCoordinates,
  normalizeVolunteerFilter,
  postcodeSelect,
} from "./common";

async function getCallerVolunteerWhere(
  request: FastifyRequest,
  query: ApiVolunteerDistrictAggregateQuery,
  groupAgentIds: number[] | null = null,
): Promise<FindOptionsWhere<Volunteer>> {
  const filter = normalizeVolunteerFilter(query.filter);
  const [visibility, availabilityDealIds, need4deedAgentId] = await Promise.all(
    [
      resolveVolunteerVisibility(request),
      findAvailabilityDealIds(filter.availability),
      getNeed4deedAgentId(request),
    ],
  );
  const where = getVolunteerWhere(
    filter,
    visibility,
    availabilityDealIds,
    need4deedAgentId,
    groupAgentIds,
  );
  await applyStaffVolunteerScope(request, where);
  return where;
}

function getVolunteerDistrictWhere(
  baseWhere: FindOptionsWhere<Volunteer>,
  districtId: number,
): FindOptionsWhere<Volunteer> {
  const districtWhere = {
    person: {
      address: {
        postcode: { id: firstDistrictPostcodeIdWhere(districtId) },
      },
    },
  };
  const where: FindOptionsWhere<Volunteer> = { ...baseWhere };
  mergeIntoWhere(where, districtWhere);
  return where;
}

function volunteerLocation(volunteer: Volunteer) {
  return getDistrictLocationBucket({
    postcode: volunteer.person?.address?.postcode,
  });
}

export async function getVolunteerDistrictAggregate(
  fastify: FastifyInstance,
  request: FastifyRequest,
  query: ApiVolunteerDistrictAggregateQuery,
): Promise<ApiDistrictAggregate> {
  const where = await getCallerVolunteerWhere(request, query);
  const [volunteers, districts] = await Promise.all([
    fastify.db.volunteerRepository.find({
      where,
      select: {
        id: true,
        person: {
          id: true,
          address: { id: true, postcode: postcodeSelect },
        },
      },
      relations: ["person.address.postcode.districtPostcode"],
      relationLoadStrategy: "query",
    }),
    listDistricts(fastify),
  ]);
  const data = createDistrictAggregate(districts);

  for (const volunteer of volunteers) {
    addToAggregate(data, volunteerLocation(volunteer));
  }

  return data;
}

async function assertCanViewVolunteerMarkers(
  request: FastifyRequest,
): Promise<GroupCoordinatorScope | null> {
  const groupScope = await resolveGroupCoordinatorScope(request);
  if (request.authUser?.role === UserRole.AGENT && groupScope === null) {
    throw new UnauthorizedError(
      "Agent users cannot access individual volunteer markers.",
    );
  }
  return groupScope;
}

export async function getVolunteerDistrictMarkers(
  fastify: FastifyInstance,
  request: FastifyRequest,
  query: ApiVolunteerDistrictMarkerQuery,
): Promise<ApiDistrictMarkerGet> {
  const groupScope = await assertCanViewVolunteerMarkers(request);
  const { districtId } = query;
  const where = await getCallerVolunteerWhere(
    request,
    query,
    groupScope?.groupAgentIds ?? null,
  );
  const [[volunteers, total], centroids] = await Promise.all([
    fastify.db.volunteerRepository.findAndCount({
      where: getVolunteerDistrictWhere(where, districtId),
      select: {
        id: true,
        statusTypes: true,
        person: {
          id: true,
          firstName: true,
          middleName: true,
          lastName: true,
          address: { id: true, postcode: postcodeSelect },
        },
        deal: {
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
      },
      relations: [
        "person.address.postcode.districtPostcode",
        "deal.dealLanguage.language",
        "deal.dealTimeslot.timeslot",
      ],
      relationLoadStrategy: "query",
      order: { id: "ASC" },
      take: apiDistrictMarkerMaxEntities,
    }),
    getDistrictCentroids([districtId]),
  ]);
  await maskForCaller(request, volunteers);

  const centroid = centroids.get(districtId);
  const items = volunteers
    .filter((volunteer) =>
      isInDistrict(volunteerLocation(volunteer), districtId),
    )
    .map((volunteer) => {
      const child: ApiDistrictMarkerChild = {
        id: volunteer.id,
        title: volunteer.person?.name || "Volunteer",
        languages: getLanguages(volunteer.deal?.dealLanguage ?? []),
        availability: getAvailability(volunteer.deal?.dealTimeslot ?? []),
        statusTypes: volunteer.statusTypes ?? [],
      };

      return {
        child,
        ...markerCoordinates(volunteer.person?.address?.postcode, centroid),
      };
    });

  return {
    markers: groupMarkers(districtId, EntityTableName.VOLUNTEER, items),
    total,
    maxEntities: apiDistrictMarkerMaxEntities,
  };
}
