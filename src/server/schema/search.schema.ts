import { SearchScope, SearchSuggestionCategory } from "need4deed-sdk";
import { responseErrors } from "./responseErrors";

export const searchSuggestMaxLimit = 20;
export const searchSuggestDefaultLimit = 5;

export const searchSuggestQuerySchema = {
  type: "object",
  required: ["scope", "q"],
  properties: {
    scope: { type: "string", enum: Object.values(SearchScope) },
    q: {
      type: "string",
      maxLength: 100,
      pattern: "^[^\\u0000]*[^\\s\\u0000][^\\u0000]*$",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: searchSuggestMaxLimit,
      default: searchSuggestDefaultLimit,
    },
  },
  additionalProperties: false,
};

export const searchSuggestResponseSchema = {
  200: {
    type: "object",
    required: ["message", "data"],
    properties: {
      message: { type: "string" },
      data: {
        type: "array",
        items: {
          type: "object",
          required: ["category", "label"],
          properties: {
            category: {
              type: "string",
              enum: Object.values(SearchSuggestionCategory),
            },
            label: { type: "string" },
            id: { type: "integer" },
            filterKey: { type: "string" },
            filterValue: { type: "string" },
          },
          additionalProperties: false,
        },
      },
    },
  },
  ...responseErrors,
};
