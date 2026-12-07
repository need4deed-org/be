import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  ApiAppreciationPatch,
  AppreciationStatusType,
  UserRole,
} from "need4deed-sdk";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../config/error/fastify";
import Appreciation from "../../data/entity/volunteer/appreciation.entity";
import { idParamSchema } from "../schema";
import { assertAgentCanAppreciate } from "../utils/data/agent-appreciation-access";
import { isStaffRole } from "../utils/data/is-staff-role";
import {
  assertNotHiddenFromStaff,
  assertVolunteerVisible,
} from "../utils/pii/volunteer-visibility";

const isAgentsOwnOrStaff = (
  request: FastifyRequest,
  appreciation: Appreciation,
) =>
  request.authUser?.role !== UserRole.AGENT ||
  appreciation.userId === request.authUser.id;

export default async function appreciationRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  await fastify.addHook("onRequest", fastify.authenticate());
  await fastify.addHook("onRequest", async (request) => {
    const { role } = request.authUser ?? {};
    if (role !== UserRole.AGENT && !isStaffRole(role)) {
      throw new UnauthorizedError("Permission denied");
    }
  });

  fastify.patch<{
    Params: { id: string };
    Body: ApiAppreciationPatch;
  }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiAppreciationPatch#" },
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "ApiAppreciationGet#" },
            },
            required: ["message", "data"],
          },
        },
      },
    },
    async (request, reply) => {
      const id = Number(request.params.id);

      const appreciationRepository = fastify.db.appreciationRepository;
      const appreciation = await appreciationRepository.findOne({
        where: { id },
      });

      if (!appreciation || !isAgentsOwnOrStaff(request, appreciation)) {
        throw new NotFoundError(`Appreciation with id:${id} not found.`);
      }
      await assertVolunteerVisible(request, appreciation.volunteerId);

      const {
        title,
        status,
        dateDue,
        dateDelivery,
        opportunityId,
        volunteerId: movedTo,
      } = request.body;
      const patch: ApiAppreciationPatch = Object.fromEntries(
        Object.entries({
          title,
          status,
          dateDue,
          dateDelivery,
          opportunityId,
          volunteerId: movedTo,
        }).filter(([, value]) => value !== undefined),
      );
      const isMoved =
        movedTo !== undefined && movedTo !== appreciation.volunteerId;
      if (request.authUser?.role === UserRole.AGENT) {
        if (isMoved) {
          throw new BadRequestError(
            "Appreciation can't be moved to another volunteer.",
          );
        }
        await assertAgentCanAppreciate(
          request,
          appreciation.volunteerId,
          patch.opportunityId ?? appreciation.opportunityId,
        );
      } else {
        if (isMoved) {
          if (
            !(await fastify.db.volunteerRepository.existsBy({ id: movedTo }))
          ) {
            throw new NotFoundError(`Volunteer (id:${movedTo}) not found.`);
          }
          await assertNotHiddenFromStaff(request, movedTo);
        }
        if (
          patch.opportunityId !== undefined &&
          !(await fastify.db.opportunityRepository.existsBy({
            id: patch.opportunityId,
          }))
        ) {
          throw new NotFoundError(
            `Opportunity (id:${patch.opportunityId}) not found.`,
          );
        }
      }
      if (
        patch.status === undefined &&
        (patch.dateDelivery !== undefined || patch.dateDue !== undefined)
      ) {
        const nextDateDelivery =
          patch.dateDelivery !== undefined
            ? patch.dateDelivery
            : appreciation.dateDelivery;
        patch.status = nextDateDelivery
          ? AppreciationStatusType.RECEIVED
          : AppreciationStatusType.PENDING;
      }

      const updatedAppreciation = await appreciationRepository.save({
        ...appreciation,
        ...patch,
      });

      return reply.status(200).send({
        message: `Appreciation with id:${id} updated.`,
        data: updatedAppreciation,
      });
    },
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
            },
            required: ["message"],
          },
        },
      },
    },
    async (request, reply) => {
      const id = Number(request.params.id);

      const appreciationRepository = fastify.db.appreciationRepository;
      const appreciation = await appreciationRepository.findOne({
        where: { id },
      });

      if (!appreciation || !isAgentsOwnOrStaff(request, appreciation)) {
        throw new NotFoundError(`Appreciation with id:${id} not found.`);
      }
      await assertVolunteerVisible(request, appreciation.volunteerId);
      if (request.authUser?.role === UserRole.AGENT) {
        await assertAgentCanAppreciate(
          request,
          appreciation.volunteerId,
          appreciation.opportunityId,
        );
      }

      await appreciationRepository.remove(appreciation);

      return reply.status(200).send({
        message: `Appreciation with id:${id} deleted.`,
      });
    },
  );
}
