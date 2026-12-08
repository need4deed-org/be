import {
  ApiAgentMembershipSummary,
  ApiGroupMembershipSummary,
  ApiUserGet,
  ApiUserPostReply,
  ApiUserPublic,
} from "need4deed-sdk";
import User from "../../data/entity/user.entity";

export function serializeUserToMeDTO(
  user: User,
  agentId?: number,
  agentMemberships?: ApiAgentMembershipSummary[],
  volunteerId?: number,
  groupMemberships?: ApiGroupMembershipSummary[],
): ApiUserGet {
  return {
    id: user.id,
    personId: user.personId ?? undefined,
    email: user.email,
    isActive: user.isActive,
    role: user.role,
    firstName: user.person?.firstName || "",
    fullName: user.person?.name || "",
    avatarUrl: user.person?.avatarUrl || "",
    isoCode: user.language || "en",
    timezone: user.timezone || "CET",
    agentId,
    agentMemberships,
    groupMemberships,
    volunteerId,
    deactivatedAt: user.deactivatedAt ?? null,
  };
}

export function serializeUserToPublicDTO(user: User): ApiUserPublic {
  return {
    id: user.id,
    personId: user.personId ?? undefined,
    role: user.role,
    isActive: user.isActive,
    firstName: user.person?.firstName || "",
    fullName: user.person?.name || "",
    avatarUrl: user.person?.avatarUrl || "",
  };
}

export function dtoUserPostReply(user: User): ApiUserPostReply {
  return { id: user.id, isActive: user.isActive };
}
