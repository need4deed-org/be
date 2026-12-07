import { OpportunityStatusType } from "need4deed-sdk";
import { langProp } from "./querystring";

const dateProp = {
  type: "string",
  format: "date",
  pattern: "^[1-9][0-9]{3}-",
};

const countProps = {
  newOpportunities: { type: "integer" },
  newMatches: { type: "integer" },
  hoursLogged: { type: "number" },
  volunteersWithHours: { type: "integer" },
  newOwnVolunteers: { type: "integer" },
};

const countsSchema = {
  type: "object",
  additionalProperties: false,
  required: Object.keys(countProps),
  properties: countProps,
};

export const agentStatisticsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    from: dateProp,
    to: dateProp,
    agentId: {
      anyOf: [
        { type: "integer", minimum: 1 },
        { type: "array", items: { type: "integer", minimum: 1 } },
      ],
    },
    ...langProp,
  },
};

export const agentStatisticsResponseSchema = {
  type: "object",
  required: ["message", "data"],
  properties: {
    message: { type: "string" },
    data: {
      type: "object",
      additionalProperties: false,
      required: ["agentIds", "from", "to", "months", "totals", "current"],
      properties: {
        agentIds: { type: "array", items: { type: "integer" } },
        from: { type: "string" },
        to: { type: "string" },
        months: {
          type: "array",
          items: {
            ...countsSchema,
            required: ["month", ...countsSchema.required],
            properties: { month: { type: "string" }, ...countProps },
          },
        },
        totals: countsSchema,
        current: {
          type: "object",
          additionalProperties: false,
          required: [
            "opportunitiesByStatus",
            "activeVolunteers",
            "ownVolunteers",
          ],
          properties: {
            opportunitiesByStatus: {
              type: "object",
              additionalProperties: false,
              required: Object.values(OpportunityStatusType),
              properties: Object.fromEntries(
                Object.values(OpportunityStatusType).map((status) => [
                  status,
                  { type: "integer" },
                ]),
              ),
            },
            activeVolunteers: { type: "integer" },
            ownVolunteers: { type: "integer" },
          },
        },
      },
    },
  },
};
