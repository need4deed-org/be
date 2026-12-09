import { FastifyInstance } from "fastify";
import {
  ApiAgentDistrictAggregateQuery,
  ApiDistrictAggregate,
  ApiDistrictMarker,
  ApiDistrictMarkerChild,
  ApiOpportunityDistrictAggregateQuery,
  ApiVolunteerDistrictAggregateQuery,
  QueryParamsKeys,
} from "need4deed-sdk";
import { Raw } from "typeorm";
import District from "../../data/entity/location/district.entity";
import {
  QuerystringAgentFiltering,
  QuerystringOpportunityFiltering,
  QuerystringVolunteerFiltering,
} from "../../server/types";
import { getDistrictLocationBucket } from "../../server/utils/data/district-map";
import { normalizeVolunteerStatusFilter } from "../../server/utils/data/get-volunteer-where";
import { getCoordinates } from "../dto/utils";

type DistrictFilterValue = string | number | boolean | Array<string | number>;

type MarkerItem = {
  child: ApiDistrictMarkerChild;
  latitude: number | null;
  longitude: number | null;
};

type Coordinates = { latitude: number | null; longitude: number | null };

function toStringFilter(
  value: DistrictFilterValue | undefined,
): string | string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value.map(String) : String(value);
}

function toStringArray(
  value: DistrictFilterValue | undefined,
): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  return (Array.isArray(value) ? value : [value]).map(String);
}

function toNumberFilter(
  value: DistrictFilterValue | undefined,
): number | number[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const values = Array.isArray(value) ? value : [value];
  const numbers = values.map(Number).filter(Number.isInteger);
  return Array.isArray(value) ? numbers : numbers[0];
}

export const postcodeSelect = {
  id: true,
  value: true,
  latitude: true,
  longitude: true,
  districtPostcode: { id: true, districtId: true },
};

export function normalizeAgentFilter(
  filter?: ApiAgentDistrictAggregateQuery["filter"],
): QuerystringAgentFiltering["filter"] {
  return {
    type: toStringArray(filter?.type),
    status: toStringArray(filter?.status),
    engagementStatus: toStringArray(filter?.engagementStatus),
    services: toStringArray(filter?.services),
    volunteerSearch: toStringArray(filter?.volunteerSearch),
  };
}

export function normalizeOpportunityFilter(
  filter?: ApiOpportunityDistrictAggregateQuery["filter"],
): QuerystringOpportunityFiltering["filter"] {
  return {
    type: toStringFilter(filter?.type),
    status: toStringFilter(filter?.status),
    agentId: toNumberFilter(filter?.agentId),
    match: toStringFilter(filter?.match),
    activity: toStringFilter(filter?.activity),
    skill: toStringFilter(filter?.skill),
    language: toStringFilter(filter?.language),
    availability: toStringFilter(filter?.availability),
  };
}

export function normalizeVolunteerFilter(
  filter?: ApiVolunteerDistrictAggregateQuery["filter"],
): QuerystringVolunteerFiltering["filter"] {
  return {
    type: toStringFilter(filter?.type),
    language: toStringFilter(filter?.language),
    [QueryParamsKeys.LANGUAGE_MATCH]: filter?.[QueryParamsKeys.LANGUAGE_MATCH],
    activity: toStringFilter(filter?.activity),
    skill: toStringFilter(filter?.skill),
    availability: toStringFilter(filter?.availability),
    engagement: normalizeVolunteerStatusFilter(
      toStringFilter(filter?.engagement),
    ),
    match: normalizeVolunteerStatusFilter(toStringFilter(filter?.match)),
  };
}

export function listDistricts(fastify: FastifyInstance): Promise<District[]> {
  return fastify.db.districtRepository.find({
    select: { id: true, title: true },
    order: { id: "ASC" },
  });
}

export function createDistrictAggregate(
  districts: District[],
): ApiDistrictAggregate {
  return {
    districts: districts.map(({ id }) => ({ districtId: id, count: 0 })),
    unassignedBerlin: 0,
    outsideBerlin: 0,
    remote: 0,
  };
}

export function addToAggregate(
  aggregate: ApiDistrictAggregate,
  location: ReturnType<typeof getDistrictLocationBucket>,
): void {
  if ("districtId" in location) {
    const district = aggregate.districts.find(
      ({ districtId }) => districtId === location.districtId,
    );
    if (district) {
      district.count += 1;
    } else {
      aggregate.outsideBerlin += 1;
    }
    return;
  }

  aggregate[location.bucket] += 1;
}

export function isInDistrict(
  location: ReturnType<typeof getDistrictLocationBucket>,
  districtId: number,
): boolean {
  return "districtId" in location && location.districtId === districtId;
}

export function firstDistrictPostcodeIdWhere(districtId: number) {
  return Raw(
    (column) => `${column} IN (
      SELECT map_dp.postcode_id
        FROM district_postcode map_dp
       WHERE map_dp.district_id = :districtId
         AND map_dp.id = (
           SELECT MIN(first_map_dp.id)
             FROM district_postcode first_map_dp
            WHERE first_map_dp.postcode_id = map_dp.postcode_id
         )
    )`,
    { districtId },
  );
}

export function markerCoordinates(
  postcode: Parameters<typeof getCoordinates>[0],
  centroid: Coordinates | undefined,
): Coordinates {
  const coordinates = getCoordinates(postcode);
  const hasCoordinates =
    coordinates.latitude !== null && coordinates.longitude !== null;
  return {
    latitude: hasCoordinates
      ? coordinates.latitude
      : (centroid?.latitude ?? null),
    longitude: hasCoordinates
      ? coordinates.longitude
      : (centroid?.longitude ?? null),
  };
}

function createMarker(
  districtId: number,
  entity: ApiDistrictMarker["entity"],
  child: ApiDistrictMarkerChild,
  latitude: number | null,
  longitude: number | null,
): ApiDistrictMarker {
  return {
    lat: latitude,
    lon: longitude,
    districtId,
    children: [child],
    entity,
  };
}

export function groupMarkers(
  districtId: number,
  entity: ApiDistrictMarker["entity"],
  items: MarkerItem[],
): ApiDistrictMarker[] {
  const markersByLocation = new Map<string, ApiDistrictMarker>();

  for (const { child, latitude, longitude } of items) {
    const key =
      latitude === null || longitude === null
        ? `missing:${child.id}`
        : `${latitude}:${longitude}`;
    const existing = markersByLocation.get(key);
    if (existing) {
      existing.children.push(child);
    } else {
      markersByLocation.set(
        key,
        createMarker(districtId, entity, child, latitude, longitude),
      );
    }
  }

  return [...markersByLocation.values()];
}
