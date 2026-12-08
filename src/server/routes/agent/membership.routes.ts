import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  ApiAgentMembership,
} from "need4deed-sdk";
import { In, Not } from "typeorm";
import { NotFoundError, UnauthorizedError } from "../../../config";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import logger from "../../../logger";
import {
  dtoSerializeAgentMembership,
  dtoSerializeAgentMemberSummary,
} from "../../../services";
import {
  membershipListQuerySchema,
  membershipListResponseSchema,
  membershipMessageResponseSchema,
  membershipPatchBodySchema,
  responseErrors,
} from "../../schema";
import { ParamsId } from "../../types";
import { claimAgent } from "../../utils/data/claim-agent";
import { resolveGroupCoordinatorScope } from "../../utils/data/group-scope";
import { isStaffRole } from "../../utils/data/is-staff-role";
import { linkAgentToDomainOrganizationSafely } from "../../utils/data/link-agent-organization";

async function managedAgentIds(
  request: FastifyRequest,
): Promise<number[] | null> {
  if (isStaffRole(request.authUser?.role)) {
    return null;
  }
  const scope = await resolveGroupCoordinatorScope(request);
  const activeAgents = scope?.adminAgentIds.length
    ? await request.server.db.agentRepository.find({
        select: { id: true },
        where: {
          id: In(scope.adminAgentIds),
          engagementStatus: Not(AgentEngagementStatusType.INACTIVE),
        },
      })
    : [];
  if (activeAgents.length === 0) {
    throw new UnauthorizedError("Permission denied");
  }
  return activeAgents.map(({ id }) => id);
}

async function findManagedMembership(
  request: FastifyRequest<{ Params: ParamsId }>,
): Promise<AgentPerson> {
  const agentIds = await managedAgentIds(request);
  const membership = await request.server.db.agentPersonRepository.findOne({
    where: { id: request.params.id },
  });
  if (!membership || (agentIds && !agentIds.includes(membership.agentId))) {
    throw new NotFoundError("Membership not found.");
  }
  if (agentIds && membership.personId === request.authUser?.personId) {
    throw new UnauthorizedError("You can't change your own membership.");
  }
  if (agentIds && membership.role === AgentRoleType.MANAGER) {
    throw new UnauthorizedError(
      "Only staff can change a manager's membership.",
    );
  }
  return membership;
}

export default async function agentMembershipRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());

  fastify.get<{ Querystring: { status?: AgentMembershipStatus } }>(
    "/",
    {
      schema: {
        querystring: membershipListQuerySchema,
        response: { 200: membershipListResponseSchema, ...responseErrors },
      },
    },
    async (request, reply) => {
      const status = request.query.status ?? AgentMembershipStatus.PENDING;
      const agentIds = await managedAgentIds(request);
      const rows = await fastify.db.agentPersonRepository.find({
        where: agentIds ? { status, agentId: In(agentIds) } : { status },
        relations: agentIds
          ? ["agent", "person"]
          : ["agent", "person", "person.address", "person.address.postcode"],
        order: { id: "DESC" },
      });

      const data: ApiAgentMembership[] = rows.map(
        agentIds ? dtoSerializeAgentMemberSummary : dtoSerializeAgentMembership,
      );
      return reply.status(200).send({
        message: `Memberships (${status}) fetched successfully`,
        data,
      });
    },
  );

  fastify.patch<{ Params: ParamsId; Body: { status: AgentMembershipStatus } }>(
    "/:id",
    {
      schema: {
        body: membershipPatchBodySchema,
        response: { 200: membershipMessageResponseSchema, ...responseErrors },
      },
    },
    async (request, reply) => {
      const repo = fastify.db.agentPersonRepository;
      const membership = await findManagedMembership(request);

      membership.status = request.body.status;
      if (membership.status === AgentMembershipStatus.ACTIVE) {
        membership.source = null;
      }
      await repo.manager.transaction(async (manager) => {
        await manager.save(membership);
        if (membership.status === AgentMembershipStatus.ACTIVE) {
          await claimAgent(membership.agentId, manager);
        }
      });
      if (membership.status === AgentMembershipStatus.ACTIVE) {
        await linkAgentToDomainOrganizationSafely(
          repo.manager,
          membership.agentId,
        );
      }
      logger.debug(
        `agent-membership: ${request.params.id} -> ${request.body.status}`,
      );
      return reply.status(200).send({ message: "Membership updated." });
    },
  );

  fastify.delete<{ Params: ParamsId }>(
    "/:id",
    {
      schema: {
        response: { 200: membershipMessageResponseSchema, ...responseErrors },
      },
    },
    async (request, reply) => {
      const membership = await findManagedMembership(request);
      await fastify.db.agentPersonRepository.delete(membership.id);
      return reply.status(200).send({ message: "Membership removed." });
    },
  );
}
