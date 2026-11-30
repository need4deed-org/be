const taggedPersonIds = { type: "array", items: { type: "integer" } };

export const commentPostBodySchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    entityType: { type: "string", enum: ["volunteer", "opportunity", "agent"] },
    entityId: { type: "number", minimum: 1 },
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

export interface CommentPostBody {
  text: string;
  entityType: "volunteer" | "opportunity" | "agent";
  entityId: number;
  taggedPersonIds?: number[];
}

export interface CommentPatchBody {
  text?: string;
  taggedPersonIds?: number[];
}
