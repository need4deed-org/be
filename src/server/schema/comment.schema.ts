import { EntityTableName } from "need4deed-sdk";

const dbId = { type: "integer", minimum: 1, maximum: 2147483647 };
const taggedPersonIds = { type: "array", items: dbId, maxItems: 100 };

export const commentPostBodySchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    entityType: {
      type: "string",
      enum: [
        EntityTableName.VOLUNTEER,
        EntityTableName.OPPORTUNITY,
        EntityTableName.AGENT,
      ],
    },
    entityId: dbId,
    taggedPersonIds,
  },
  required: ["text", "entityType", "entityId"],
  additionalProperties: false,
};

export const commentPatchBodySchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    taggedPersonIds,
  },
  additionalProperties: false,
};
