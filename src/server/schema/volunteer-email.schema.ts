import { responseErrors } from "./responseErrors";

export const volunteerEmailPostBodySchema = {
  type: "object",
  required: ["subject", "text"],
  additionalProperties: false,
  properties: {
    subject: { type: "string", maxLength: 300 },
    text: { type: "string", maxLength: 20000 },
    opportunityId: { type: "integer", minimum: 1 },
  },
};

const emailErrorSchema = {
  type: "object",
  properties: {
    error: { type: "string" },
    message: { type: "string" },
    code: { type: "string" },
  },
};

export const volunteerEmailResponseErrors = {
  ...responseErrors,
  400: emailErrorSchema,
  503: emailErrorSchema,
};

export const communicationEmailResponseSchema = {
  type: "object",
  required: ["message", "data"],
  properties: {
    message: { type: "string" },
    data: {
      type: "object",
      required: [
        "communicationId",
        "direction",
        "subject",
        "text",
        "from",
        "to",
        "cc",
        "date",
        "mailbox",
      ],
      properties: {
        communicationId: { type: "integer" },
        direction: { type: "string", enum: ["sent", "received"] },
        subject: { type: "string" },
        text: { type: "string" },
        from: { type: "string" },
        to: { type: "array", items: { type: "string" } },
        cc: { type: "array", items: { type: "string" } },
        date: { type: "string", format: "date-time" },
        mailbox: { type: "string" },
      },
    },
  },
};
