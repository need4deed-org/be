import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  ApiAppreciationGet,
  ApiAppreciationPost,
  UserRole,
} from "need4deed-sdk";
import { FindOptionsWhere } from "typeorm";
import { UnauthorizedError } from "../../../config";
import Appreciation from "../../../data/entity/volunteer/appreciation.entity";
import { dtoAppreciation } from "../../../services/dto/dto-appreciation";
import { idParamSchema, responseErrors } from "../../schema";
import {
  areAgentsInSameGroup,
  isAgentInGroup,
  isInactive,
  resolveGroupCoordinatorScope,
} from "../../utils";
import {
  agentAppreciationWhere,
  assertAgentCanAppreciate,
  hasAppreciationAccess,
  resolveAgentAppreciationAccess,
} from "../../utils/data/agent-appreciation-access";
import { isStaffRole } from "../../utils/data/is-staff-role";
import { lockLiveVolunteer } from "../../utils/data/is-volunteer-deactivated";
import { maskForCaller } from "../../utils/pii/pre-serialization";

export default function volunteerAppreciationRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{
    Params: { id: string };
    Reply: {
      message: string;
      data?: ApiAppreciationGet[];
    };
  }>(
    "/",
    {
      config: { allowPastMatchVisibility: true },
      schema: {
        params: idParamSchema,
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { type: "array", items: { $ref: "ApiAppreciationGet#" } },
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
    },
    async (request, reply) => {
      const volunteerId = Number(request.params.id);

      const groupScope = await resolveGroupCoordinatorScope(request);
      let isActiveGroupVolunteer = false;
      if (groupScope !== null) {
        const volunteer = await fastify.db.volunteerRepository.findOne({
          relations: { ownerAgent: true },
          select: {
            id: true,
            ownerAgentId: true,
            ownerAgent: { id: true, engagementStatus: true },
          },
          where: { id: volunteerId },
        });
        isActiveGroupVolunteer =
          isAgentInGroup(groupScope, volunteer?.ownerAgentId) &&
          !isInactive(volunteer?.ownerAgent);
      }
      let where: FindOptionsWhere<Appreciation>[] = [{ volunteerId }];
      if (
        request.authUser?.role === UserRole.AGENT &&
        !isActiveGroupVolunteer
      ) {
        const access = await resolveAgentAppreciationAccess(
          request,
          volunteerId,
        );
        where = hasAppreciationAccess(access)
          ? [agentAppreciationWhere(volunteerId, access)]
          : [];
      }
      const appreciations = where.length
        ? await fastify.db.appreciationRepository.find({
            where,
            order: { id: "ASC" },
          })
        : [];

      await maskForCaller(request, appreciations);
      const data = appreciations.map(dtoAppreciation);

      return reply.status(200).send({
        message: `List of appreciations for volunteer_id:${volunteerId}`,
        data,
      });
    },
  );

  fastify.post<{ Params: { id: number }; Body: ApiAppreciationPost }>(
    "/",
    {
      preValidation: async (request) => {
        const { role } = request.authUser ?? {};
        if (role !== UserRole.AGENT && !isStaffRole(role)) {
          throw new UnauthorizedError("Permission denied");
        }
      },
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiAppreciationPost#" },
        response: {
          201: {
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
      const volunteerId = Number(request.params.id);
      const userId = request.authUser!.id;
      const { title, status, dateDue, dateDelivery, opportunityId } =
        request.body;
      const groupScope = await resolveGroupCoordinatorScope(request);
      let canAppreciateAsGroup = false;
      if (groupScope !== null) {
        const volunteer = await fastify.db.volunteerRepository.findOne({
          relations: { ownerAgent: true },
          select: {
            id: true,
            ownerAgentId: true,
            ownerAgent: { id: true, engagementStatus: true },
          },
          where: { id: volunteerId },
        });
        if (isAgentInGroup(groupScope, volunteer?.ownerAgentId)) {
          if (opportunityId === null || opportunityId === undefined) {
            if (isInactive(volunteer?.ownerAgent)) {
              throw new UnauthorizedError("This NGO is inactive.");
            }
            canAppreciateAsGroup = true;
          } else {
            const opportunity = await fastify.db.opportunityRepository.findOne({
              relations: { agent: true },
              select: {
                id: true,
                agentId: true,
                agent: { id: true, engagementStatus: true },
              },
              where: { id: opportunityId },
            });
            if (
              opportunity &&
              areAgentsInSameGroup(
                groupScope,
                volunteer?.ownerAgentId,
                opportunity.agentId,
              )
            ) {
              if (
                isInactive(volunteer?.ownerAgent) ||
                isInactive(opportunity.agent)
              ) {
                throw new UnauthorizedError("This NGO is inactive.");
              }
              canAppreciateAsGroup = true;
            }
          }
        }
      }
      if (request.authUser?.role === UserRole.AGENT && !canAppreciateAsGroup) {
        await assertAgentCanAppreciate(request, volunteerId, opportunityId);
      }

      const appreciationRepository = fastify.db.appreciationRepository;
      const newAppreciation = appreciationRepository.create({
        title,
        status,
        dateDue,
        dateDelivery,
        opportunityId,
        volunteerId,
        userId,
      });

      const savedAppreciation =
        await appreciationRepository.manager.transaction(async (manager) => {
          await lockLiveVolunteer(manager, volunteerId);
          return manager.getRepository(Appreciation).save(newAppreciation);
        });

      return reply.status(201).send({
        message: `Appreciation for volunteer_id:${volunteerId} created successfully.`,
        data: savedAppreciation,
      });
    },
  );
}
