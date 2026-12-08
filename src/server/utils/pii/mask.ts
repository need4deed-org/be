import {
  DocumentStatusType,
  EntityTableName,
  OpportunityStatusType,
  UserRole,
  VolunteerStateCGCType,
} from "need4deed-sdk";
import Comment from "../../../data/entity/comment.entity";
import Address from "../../../data/entity/location/address.entity";
import Accompanying from "../../../data/entity/opportunity/accompanying.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { isStaffRole } from "../data/is-staff-role";
import { isOwnAddressVisible } from "./own-address";
import { CallerVisibility } from "./visible-persons";

export const PERSON_PII_FIELDS = [
  "firstName",
  "middleName",
  "lastName",
  "email",
  "phone",
  "landline",
  "avatarUrl",
] as const;
const ADDRESS_PII_FIELDS = ["title", "street", "city"] as const;
const ACCOMPANYING_PII_FIELDS = ["name", "address", "phone", "email"] as const;
const COMMENT_PII_FIELDS = ["text"] as const;

export function maskString(): string {
  const c = String.fromCharCode(97 + Math.floor(Math.random() * 26));
  return `${c}***`;
}

export function maskFields(
  obj: Record<string, unknown>,
  fields: readonly string[],
): void {
  for (const field of fields) {
    if (typeof obj[field] === "string" && obj[field]) {
      obj[field] = maskString();
    }
  }
}

function maskPostcode(
  owner: Record<string, unknown>,
  { hideValue }: { hideValue: boolean },
): void {
  const postcode = owner.postcode;
  if (postcode && typeof postcode === "object") {
    owner.postcode = {
      ...postcode,
      latitude: null,
      longitude: null,
      ...(hideValue ? { value: null } : {}),
    };
  }
}

function maskAddress(
  address: Record<string, unknown>,
  { hidePostcode }: { hidePostcode: boolean },
): void {
  maskFields(address, ADDRESS_PII_FIELDS);
  maskPostcode(address, { hideValue: hidePostcode });
}

interface AddressSets {
  visible: WeakSet<object>;
  ofAgents: WeakSet<object>;
}

function isAgentVisible(agentId: number, ctx: CallerVisibility): boolean {
  return ctx.agentIds.has(agentId) || ctx.matchedAgentIds.has(agentId);
}

function canSeeAppointmentPostcode(
  opportunity: Opportunity,
  ctx: CallerVisibility,
): boolean {
  return (
    ctx.role === UserRole.VOLUNTEER &&
    opportunity.status === OpportunityStatusType.SEARCHING
  );
}

function isEntityVisible(
  entityType: EntityTableName,
  entityId: number,
  ctx: CallerVisibility,
): boolean {
  switch (entityType) {
    case EntityTableName.OPPORTUNITY:
      return ctx.opportunityIds.has(entityId);
    case EntityTableName.AGENT:
      return ctx.agentIds.has(entityId);
    default:
      return false;
  }
}

function isCommentVisible(comment: Comment, ctx: CallerVisibility): boolean {
  if (comment.userId === ctx.userId) {
    return true;
  }
  const authorRole = comment.user?.role ?? UserRole.USER;
  if (isStaffRole(authorRole)) {
    return false;
  }
  return isEntityVisible(comment.entityType, comment.entityId, ctx);
}

function isOrgScopedOnlyVolunteer(
  volunteer: Volunteer,
  ctx: CallerVisibility,
): boolean {
  if (!ctx.orgScopeAgentIds?.size) {
    return false;
  }
  const personId = volunteer.personId ?? volunteer.person?.id;
  if (personId !== undefined && ctx.personIds.has(personId)) {
    return false;
  }
  const ownerAgentId = volunteer.ownerAgentId ?? volunteer.ownerAgent?.id;
  return (
    ownerAgentId !== null &&
    ownerAgentId !== undefined &&
    ctx.orgScopeAgentIds.has(ownerAgentId)
  );
}

function collectAddresses(
  node: unknown,
  ctx: CallerVisibility,
  seen: WeakSet<object>,
  addresses: AddressSets,
): void {
  if (node === null || typeof node !== "object") {
    return;
  }
  if (seen.has(node)) {
    return;
  }
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) {
      collectAddresses(item, ctx, seen, addresses);
    }
    return;
  }

  if (node instanceof Person) {
    if (
      ctx.personIds.has(node.id) &&
      node.address &&
      typeof node.address === "object"
    ) {
      addresses.visible.add(node.address);
    }
  } else if (node instanceof Opportunity) {
    if (
      isOwnAddressVisible(ctx, node.id) &&
      node.address &&
      typeof node.address === "object"
    ) {
      addresses.visible.add(node.address);
    }
  } else if (node instanceof Agent) {
    if (node.address && typeof node.address === "object") {
      addresses.ofAgents.add(node.address);
      if (isAgentVisible(node.id, ctx)) {
        addresses.visible.add(node.address);
      }
    }
  }

  for (const key of Object.keys(node)) {
    collectAddresses(
      (node as Record<string, unknown>)[key],
      ctx,
      seen,
      addresses,
    );
  }
}

export function maskPii<T>(data: T, ctx: CallerVisibility): T {
  const addresses: AddressSets = {
    visible: new WeakSet<object>(),
    ofAgents: new WeakSet<object>(),
  };
  collectAddresses(data, ctx, new WeakSet<object>(), addresses);
  walk(data, ctx, new WeakSet<object>(), addresses);
  return data;
}

function walk(
  node: unknown,
  ctx: CallerVisibility,
  seen: WeakSet<object>,
  addresses: AddressSets,
): void {
  if (node === null || typeof node !== "object") {
    return;
  }
  if (seen.has(node)) {
    return;
  }
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) {
      walk(item, ctx, seen, addresses);
    }
    return;
  }

  if (node instanceof Person) {
    const isVisible = ctx.personIds.has(node.id);
    if (!isVisible) {
      maskFields(node as unknown as Record<string, unknown>, PERSON_PII_FIELDS);
    }
    if (node.address && typeof node.address === "object") {
      if (!addresses.visible.has(node.address)) {
        maskAddress(node.address as unknown as Record<string, unknown>, {
          hidePostcode: addresses.ofAgents.has(node.address),
        });
      }
      seen.add(node.address);
    }
  } else if (node instanceof Agent) {
    if (ctx.role === UserRole.VOLUNTEER && !isAgentVisible(node.id, ctx)) {
      maskFields(node as unknown as Record<string, unknown>, ["title"]);
    }
    if (
      node.address &&
      typeof node.address === "object" &&
      addresses.visible.has(node.address)
    ) {
      seen.add(node.address);
    }
  } else if (node instanceof Address) {
    if (!addresses.visible.has(node)) {
      maskAddress(node as unknown as Record<string, unknown>, {
        hidePostcode: addresses.ofAgents.has(node),
      });
    }
  } else if (node instanceof Opportunity) {
    if (!ctx.opportunityIds.has(node.id)) {
      if (node.accompanying instanceof Accompanying) {
        maskFields(
          node.accompanying as unknown as Record<string, unknown>,
          ACCOMPANYING_PII_FIELDS,
        );
        maskPostcode(node.accompanying as unknown as Record<string, unknown>, {
          hideValue: !canSeeAppointmentPostcode(node, ctx),
        });
      }
      if (node.deal && typeof node.deal === "object") {
        maskPostcode(node.deal as unknown as Record<string, unknown>, {
          hideValue: true,
        });
      }
    }
  } else if (node instanceof Volunteer) {
    if (isOrgScopedOnlyVolunteer(node, ctx)) {
      node.infoAbout = "";
      node.infoExperience = "";
      node.statusCGC = DocumentStatusType.UNDEFINED;
      node.statusVaccination = DocumentStatusType.UNDEFINED;
      node.statusCGCDate = null;
      node.statusCGCApplicationDate = null;
      node.statusVaccinationDate = null;
      node.statusCgcProcess = undefined as unknown as VolunteerStateCGCType;
    }
  } else if (node instanceof Comment) {
    if (!isCommentVisible(node, ctx)) {
      maskFields(
        node as unknown as Record<string, unknown>,
        COMMENT_PII_FIELDS,
      );
    }
  }

  for (const key of Object.keys(node)) {
    walk((node as Record<string, unknown>)[key], ctx, seen, addresses);
  }
}
