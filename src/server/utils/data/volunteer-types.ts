import {
  OpportunityType,
  ProfileVolunteeringType,
  VolunteerType,
  volunteerTypesFromStatusType,
} from "need4deed-sdk";

export function toVolunteerTypes(
  types: readonly (ProfileVolunteeringType | string)[],
): VolunteerType[] {
  const flat = types.flatMap((type) =>
    volunteerTypesFromStatusType(type as ProfileVolunteeringType),
  );
  return Object.values(OpportunityType).filter((type) => flat.includes(type));
}

export function legacyStatusType(
  types: readonly VolunteerType[] | null | undefined,
): ProfileVolunteeringType | null {
  const sorted = toVolunteerTypes(types ?? []);
  if (
    sorted.includes(OpportunityType.REGULAR) &&
    sorted.includes(OpportunityType.ACCOMPANYING)
  ) {
    return ProfileVolunteeringType.REGULAR_ACCOMPANYING;
  }
  return sorted[0] ?? null;
}

export function legacyStatusTypeSql(column: string): string {
  return `CASE
    WHEN ${column}::text[] @> ARRAY['${OpportunityType.REGULAR}', '${OpportunityType.ACCOMPANYING}'] THEN '${ProfileVolunteeringType.REGULAR_ACCOMPANYING}'
    ELSE (${column}::text[])[1]
  END`;
}
