import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  ApiVolunteerImportPost,
  ApiVolunteerImportResult,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { idParamSchema, responseErrors } from "../../schema";
import { ParamsId, ReplyData } from "../../types";
import { assertAgentMemberOrStaffOr404 } from "../../utils/data/agent-membership";
import { importOwnedVolunteers } from "../../utils/data/import-owned-volunteers";
import {
  isHiddenFromStaff,
  resolveStaffVolunteerScope,
} from "../../utils/pii/volunteer-visibility";

const reportSchema = {
  type: "object",
  properties: {
    message: { type: "string" },
    data: { $ref: "ApiVolunteerImportResult#" },
  },
  required: ["message"],
};

async function stripVolunteerIdsHiddenFromStaff(
  request: FastifyRequest,
  report: ApiVolunteerImportResult,
): Promise<void> {
  const staffScope = await resolveStaffVolunteerScope(request);
  const ids = report.rows.flatMap(({ volunteerId }) =>
    volunteerId === undefined ? [] : [volunteerId],
  );
  if (!staffScope || ids.length === 0) {
    return;
  }
  const owners = await request.server.db.volunteerRepository.find({
    select: { id: true, ownerAgentId: true },
    where: { id: In(ids) },
  });
  const hidden = new Set(
    owners
      .filter((volunteer) => isHiddenFromStaff(volunteer, staffScope))
      .map(({ id }) => id),
  );
  report.rows.forEach((row) => {
    if (row.volunteerId !== undefined && hidden.has(row.volunteerId)) {
      delete row.volunteerId;
    }
  });
}

export default async function agentVolunteerImportRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.post<{
    Params: ParamsId;
    Body: ApiVolunteerImportPost;
    Reply: ReplyData<ApiVolunteerImportResult>;
  }>(
    "/",
    {
      onRequest: fastify.authenticate({ role: UserRole.AGENT }),
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiVolunteerImportPost#" },
        response: {
          ...responseErrors,
          200: reportSchema,
          201: reportSchema,
          400: reportSchema,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      await assertAgentMemberOrStaffOr404(request, id);
      const report = await importOwnedVolunteers(request, id, request.body);
      await stripVolunteerIdsHiddenFromStaff(request, report);
      if (report.invalid > 0 && report.invalid === report.rows.length) {
        return reply
          .status(400)
          .send({ message: "Every row is invalid.", data: report });
      }
      if (report.dryRun) {
        return reply
          .status(200)
          .send({ message: "Dry run: nothing was imported.", data: report });
      }
      return reply.status(201).send({
        message: `Imported ${report.created} volunteer(s); ${report.skipped} skipped, ${report.invalid} invalid.`,
        data: report,
      });
    },
  );
}
