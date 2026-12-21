import {
  OpportunityVolunteerStatusType,
  VolunteerAuditLogType,
} from "need4deed-sdk";

export const matchStatusSchema = {
  type: "string",
  enum: Object.values(OpportunityVolunteerStatusType),
};

export const matchKindSchema = {
  type: "string",
  enum: ["linked", "removed", "status-changed"],
};

export const volunteerAuditLogMatchSchema = {
  type: "object",
  properties: {
    kind: matchKindSchema,
    opportunityId: { type: "number", minimum: 1 },
    opportunityTitle: { type: "string" },
    from: matchStatusSchema,
    to: matchStatusSchema,
    imported: { type: "boolean" },
  },
  required: ["kind"],
};

export const volunteerAuditLogSchemaGet200 = {
  type: "object",
  properties: {
    message: { type: "string" },
    data: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "number", minimum: 1 },
          volunteerId: { type: "number", minimum: 1 },
          type: { type: "string", enum: Object.values(VolunteerAuditLogType) },
          detail: { type: "string" },
          actorUserId: { type: ["number", "null"], minimum: 1 },
          occurredAt: { type: "string", format: "date-time" },
          match: volunteerAuditLogMatchSchema,
        },
        required: ["id", "volunteerId", "type", "detail", "occurredAt"],
      },
    },
  },
  required: ["message", "data"],
};
