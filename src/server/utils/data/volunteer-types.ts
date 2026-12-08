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
  const has = (type: VolunteerType) => `'${type}' = ANY(${column}::text[])`;
  return `CASE
    WHEN ${has(OpportunityType.REGULAR)} AND ${has(OpportunityType.ACCOMPANYING)} THEN '${ProfileVolunteeringType.REGULAR_ACCOMPANYING}'
    ${Object.values(OpportunityType)
      .map((type) => `WHEN ${has(type)} THEN '${type}'`)
      .join("\n    ")}
  END`;
}
