import { Lang, SitePage } from "need4deed-sdk";
import { responseErrors } from "./responseErrors";

const textId = { type: "string", minLength: 1, maxLength: 100 };
const text = { type: "string", maxLength: 10000 };

const perLang = (required: string[], optional: string[] = []) => {
  const fields = {
    type: "object",
    required,
    additionalProperties: false,
    properties: Object.fromEntries(
      [...required, ...optional].map((field) => [field, text]),
    ),
  };
  return {
    type: "object",
    required: Object.values(Lang),
    additionalProperties: false,
    properties: Object.fromEntries(
      Object.values(Lang).map((lang) => [lang, fields]),
    ),
  };
};

const contentSchema = {
  type: "object",
  required: ["page", "sections"],
  additionalProperties: false,
  properties: {
    page: perLang(["title"], ["tagline", "intro"]),
    sections: {
      type: "array",
      maxItems: 50,
      items: {
        type: "object",
        required: ["id", "text", "items"],
        additionalProperties: false,
        properties: {
          id: textId,
          text: perLang(["heading"], ["note"]),
          items: {
            type: "array",
            maxItems: 100,
            items: {
              type: "object",
              required: ["id", "text"],
              additionalProperties: false,
              properties: {
                id: textId,
                text: perLang(["title", "body"]),
              },
            },
          },
        },
      },
    },
  },
};

export const sitePageParamsSchema = {
  type: "object",
  required: ["page"],
  properties: {
    page: { type: "string", enum: Object.values(SitePage) },
  },
};

export const sitePagePutBodySchema = {
  type: "object",
  required: ["version", "content"],
  additionalProperties: false,
  properties: {
    version: { type: "string" },
    content: contentSchema,
  },
};

export const sitePageResponseSchema = {
  type: "object",
  required: ["message", "data"],
  properties: {
    message: { type: "string" },
    data: {
      type: "object",
      required: ["page", "editable", "version", "content"],
      properties: {
        page: { type: "string" },
        editable: { type: "boolean" },
        version: { type: "string" },
        content: { anyOf: [contentSchema, { type: "null" }] },
        cdnCacheSeconds: { type: "integer" },
      },
    },
  },
};

const saveErrorSchema = {
  type: "object",
  properties: {
    error: { type: "string" },
    message: { type: "string" },
    code: { type: "string" },
    sectionId: { type: "string" },
    itemId: { type: "string" },
    field: { type: "string" },
    lang: { type: "string" },
  },
};

export const sitePageSaveResponseErrors = {
  ...responseErrors,
  400: saveErrorSchema,
  403: saveErrorSchema,
  409: saveErrorSchema,
};
