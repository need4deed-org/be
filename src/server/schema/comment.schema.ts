const taggedPersonIds = { type: "array", items: { type: "integer" } };

export const commentPostBodySchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    entityType: { type: "string", enum: ["volunteer", "opportunity", "agent"] },
    entityId: { type: "integer", minimum: 1, maximum: 2147483647 },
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
