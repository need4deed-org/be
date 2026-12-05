import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  AgentMembershipStatus,
  AgentRoleType,
  ApiAgentContactGet,
  ApiAgentContactPatch,
  ApiAgentContactPost,
  UserRole,
} from "need4deed-sdk";
import { NotFoundError, UnauthorizedError } from "../../../config";
import Agent from "../../../data/entity/opportunity/agent.entity";
import logger from "../../../logger";
import { dtoSerializeAgentMembership } from "../../../services";
import {
  agentContactMembershipParamSchema,
  agentContactPatchBodySchema,
  agentContactPostBodySchema,
  agentContactResponseSchema,
  idParamSchema,
} from "../../schema";
import { ParamsId } from "../../types";
import {
  assertAgentMemberOrStaffOr403,
  assertAgentVisible,
  assertRoleIn,
  createAgentContact,
  isAgentManager,
  isStaffRole,
  updateAgentContact,
} from "../../utils";
import { AgentContactResult } from "../../utils/data/create-agent-contact";
import { maskForCaller } from "../../utils/pii/pre-serialization";

function notifyAgentAccess(
  fastify: FastifyInstance,
  { agentPerson, accessGranted }: AgentContactResult,
  agent: Agent,
): void {
  const user = agentPerson.person?.users?.find(
    ({ role, isActive }) => role === UserRole.AGENT && isActive,
  );
  if (!accessGranted || !user?.email) {
    return;
  }
  fastify.notify
    .emailAgentAccess({
      recipient: {
        email: user.email,
        name: agentPerson.person.name,
        language: user.language,
      },
      agentTitle: agent.title,
    })
    .catch((error: unknown) =>
      logger.warn(
        `Agent access email failed (agent ${agent.id}): ${error instanceof Error ? error.name : typeof error}`,
      ),
    );
}

async function serializeContactResult(
  request: FastifyRequest,
  { agentPerson, linkedExistingUser }: AgentContactResult,
  agent: Agent,
): Promise<ApiAgentContactGet> {
  agentPerson.agent = agent;
  await maskForCaller(request, agentPerson);
  return { ...dtoSerializeAgentMembership(agentPerson), linkedExistingUser };
}

export default function agentContactRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.post<{ Params: ParamsId; Body: ApiAgentContactPost }>(
    "/",
    {
      schema: {
        params: idParamSchema,
        body: agentContactPostBodySchema,
        response: { 201: agentContactResponseSchema },
      },
    },
    async (request, reply) => {
      const agentId = Number(request.params.id);

      assertRoleIn(request);

      const agent = await fastify.db.agentRepository.findOneBy({
        id: agentId,
      });
      if (!agent) {
        throw new NotFoundError(`Agent (id:${agentId}) not found.`);
      }
      assertAgentVisible(agent, request.authUser?.role);

      await assertAgentMemberOrStaffOr403(
        request,
        agentId,
        "Only active members of this agent can manage its contacts.",
      );

      if (
        request.body.role === AgentRoleType.MANAGER &&
        !isStaffRole(request.authUser?.role) &&
        !(await isAgentManager(request, agentId))
      ) {
        throw new UnauthorizedError(
          "Only managers or staff can add a manager contact.",
        );
      }

      const result = await createAgentContact(
        agentId,
        request.body,
        request.authUser?.role as UserRole,
      );
      notifyAgentAccess(fastify, result, agent);

      return reply.status(201).send({
        message: `Contact added to agent (id:${agentId}).`,
        data: await serializeContactResult(request, result, agent),
      });
    },
  );

  fastify.patch<{
    Params: ParamsId & { membershipId: number };
    Body: ApiAgentContactPatch;
  }>(
    "/:membershipId",
    {
      schema: {
        params: agentContactMembershipParamSchema,
        body: agentContactPatchBodySchema,
        response: { 200: agentContactResponseSchema },
      },
    },
    async (request, reply) => {
      const agentId = Number(request.params.id);
      const membershipId = Number(request.params.membershipId);

      assertRoleIn(request);

      const agent = await fastify.db.agentRepository.findOneBy({
        id: agentId,
      });
      if (!agent) {
        throw new NotFoundError(`Agent (id:${agentId}) not found.`);
      }
      assertAgentVisible(agent, request.authUser?.role);

      await assertAgentMemberOrStaffOr403(
        request,
        agentId,
        "Only active members of this agent can manage its contacts.",
      );

      const membership = await fastify.db.agentPersonRepository.findOne({
        where: { id: membershipId, agentId },
        relations: ["person.address.postcode"],
      });
      if (!membership) {
        throw new NotFoundError(
          `Contact (membershipId:${membershipId}) not found for agent (id:${agentId}).`,
        );
      }

      if (
        !isStaffRole(request.authUser?.role) &&
        membership.status !== AgentMembershipStatus.ACTIVE
      ) {
        throw new UnauthorizedError(
          "Only active contacts of this agent can be edited.",
        );
      }

      const roleChanged =
        request.body.role !== undefined &&
        request.body.role !== membership.role;
      const emailChanged =
        request.body.email !== undefined &&
        (request.body.email?.trim().toLowerCase() || null) !==
          (membership.person?.email?.trim().toLowerCase() || null);
      const managerEmailChanged =
        emailChanged &&
        (membership.role === AgentRoleType.MANAGER ||
          (await fastify.db.agentPersonRepository.existsBy({
            personId: membership.personId,
            role: AgentRoleType.MANAGER,
          })));
      if (
        (roleChanged || managerEmailChanged) &&
        !isStaffRole(request.authUser?.role) &&
        !(await isAgentManager(request, agentId))
      ) {
        throw new UnauthorizedError(
          roleChanged
            ? "Only managers or staff can change a contact's role."
            : "Only managers or staff can change a manager contact's email.",
        );
      }

      const result = await updateAgentContact(
        membership,
        request.body,
        request.authUser?.role,
      );
      notifyAgentAccess(fastify, result, agent);

      const notApplied = result.linkedExistingUser
        ? Object.entries(request.body)
            .filter(
              ([field, value]) =>
                value !== undefined && field !== "email" && field !== "role",
            )
            .map(([field]) => field)
        : [];
      return reply.status(200).send({
        message: result.linkedExistingUser
          ? `Contact linked to an existing NGO user.${notApplied.length ? ` Not applied to their own profile: ${notApplied.join(", ")}.` : ""}`
          : `Contact (membershipId:${membershipId}) updated.`,
        data: await serializeContactResult(request, result, agent),
      });
    },
  );
}
