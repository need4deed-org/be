import {
  EntityTableName,
  MyActivityEntityType,
  MyActivityKind,
  VolunteerAuditLogType,
} from "need4deed-sdk";
import { responseErrors } from "./responseErrors";
import { volunteerAuditLogMatchSchema } from "./volunteer-audit-log.schema";

export const MY_ACTIVITY_DEFAULT_LIMIT = 50;
const MY_ACTIVITY_MAX_LIMIT = 200;

export const MY_ACTIVITY_ENTITY_TYPES = [
  EntityTableName.AGENT,
  EntityTableName.OPPORTUNITY,
  EntityTableName.VOLUNTEER,
] as const satisfies readonly MyActivityEntityType[];

const myActivityItemSchema = {
  type: "object",
  required: [
    "id",
    "kind",
    "occurredAt",
    "entityType",
    "entityId",
    "entityTitle",
    "text",
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    kind: { type: "string", enum: Object.values(MyActivityKind) },
    occurredAt: { type: "string", format: "date-time" },
    entityType: { type: "string", enum: [...MY_ACTIVITY_ENTITY_TYPES] },
    entityId: { type: "integer" },
    entityTitle: { type: "string" },
    text: { type: "string" },
    changeType: { type: "string", enum: Object.values(VolunteerAuditLogType) },
    match: volunteerAuditLogMatchSchema,
  },
};

export const myActivityGetSchema = {
  querystring: {
    type: "object",
    additionalProperties: false,
    properties: {
      limit: { type: "integer", minimum: 1, maximum: MY_ACTIVITY_MAX_LIMIT },
    },
  },
  response: {
    200: {
      type: "object",
      required: ["message", "data"],
      properties: {
        message: { type: "string" },
        data: { type: "array", items: myActivityItemSchema },
      },
    },
    ...responseErrors,
  },
};
