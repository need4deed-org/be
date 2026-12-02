import {
  FastifyContextConfig,
  FastifyInstance,
  FastifyPluginOptions,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  ApiAgentRegister,
  ApiOrganizationGetList,
  UserRole,
} from "need4deed-sdk";
import {
  BaseError,
  UnauthenticatedError,
  UnauthorizedError,
} from "../../../config";
import logger from "../../../logger";
import { dtoAgentRegisterStatus } from "../../../services/dto/dto-agent-register-status";
import {
  registerAgentBodySchema,
  registerAgentConflictSchema,
  registerAgentQuerySchema,
  registerAgentResponseSchema,
  registerAgentStatusResponseSchema,
  registerSearchQuerySchema,
  registerSearchResponseSchema,
  responseErrors,
  responseSchema,
} from "../../schema";
import { ReplyData } from "../../types";
import {
  createAgentForPerson,
  findRegistrationMembership,
  getAgentIdsJoinableAsActive,
  isExactStreetMatch,
  joinAgent,
  searchAgentCandidates,
  verifyTokenOfType,
} from "../../utils";
import { isIssuedBeforeCutoff } from "../../utils/credentials-cutoff";
import { listOrganizations } from "../../utils/data/list-organizations";
import { notifyMembershipRequests } from "../../utils/data/notify-membership-requests";

async function findUserBySession(
  fastify: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  await fastify.tryAuthenticate().call(fastify, request, reply, () => {});
  if (!request.authUser) {
    throw new UnauthenticatedError("Registration token or login required.");
  }
  return fastify.db.userRepository.findOne({
    where: { id: request.authUser.id },
    relations: ["person"],
  });
}

async function findUserByVerifyToken(fastify: FastifyInstance, token: string) {
  const payload = await verifyTokenOfType<{
    id: number;
    email: string;
    iat?: number;
  }>(
    fastify,
    token,
    "verify",
    "Invalid or expired registration token.",
    "Invalid registration token.",
  );

  const user = await fastify.db.userRepository.findOne({
    where: { id: payload.id },
    relations: ["person"],
  });

  return user && !isIssuedBeforeCutoff(user, payload.iat) ? user : null;
}

async function authByVerifyToken(
  fastify: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const { token } = request.query as { token?: string };

  const user = token
    ? await findUserByVerifyToken(fastify, token)
    : await findUserBySession(fastify, request, reply);

  if (!user || !user.isActive) {
    throw new UnauthenticatedError("Account not found or not verified.");
  }

  if (user.role !== UserRole.AGENT && user.role !== UserRole.ADMIN) {
    throw new UnauthorizedError("Only agent accounts can register an agent.");
  }

  request.registrant = user;
}

function getRegistrantPersonId(request: FastifyRequest): number {
  const user = request.registrant!;
  if (!user.personId) {
    logger.error(`register-agent: registrant ${user.id} has no linked person`);
    throw new BaseError("Account is missing a person record.", 500);
  }
  return user.personId;
}

export default async function agentRegisterRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{ Querystring: { token?: string } }>(
    "/status",
    {
      config: { public: true } as FastifyContextConfig,
      schema: {
        querystring: registerAgentQuerySchema,
        response: { 200: registerAgentStatusResponseSchema, ...responseErrors },
      },
      preHandler: (request, reply) =>
        authByVerifyToken(fastify, request, reply),
    },
    async (request, reply) => {
      const membership = await findRegistrationMembership(
        getRegistrantPersonId(request),
        { relations: ["agent"] },
      );
      return reply.status(200).send({
        message: "Agent registration status.",
        data: dtoAgentRegisterStatus(membership),
      });
    },
  );

  fastify.get<{
    Querystring: { token?: string };
    Reply: ReplyData<ApiOrganizationGetList[]>;
  }>(
    "/organizations",
    {
      config: {
        public: true,
        rateLimit: { max: 30, timeWindow: "1 minute" },
      } as FastifyContextConfig,
      schema: {
        querystring: registerAgentQuerySchema,
        response: responseSchema("ApiOrganizationGetList#", true, false),
      },
      preHandler: (request, reply) =>
        authByVerifyToken(fastify, request, reply),
    },
    async (_request, reply) =>
      reply.status(200).send({
        message: "Organizations found.",
        data: await listOrganizations(fastify),
      }),
  );

  fastify.get<{
    Querystring: { token?: string; street?: string };
  }>(
    "/search",
    {
      config: {
        public: true,
        rateLimit: { max: 30, timeWindow: "1 minute" },
      } as FastifyContextConfig,
      schema: {
        querystring: registerSearchQuerySchema,
        response: { 200: registerSearchResponseSchema, ...responseErrors },
      },
      preHandler: (request, reply) =>
        authByVerifyToken(fastify, request, reply),
    },
    async (request, reply) => {
      const street = (request.query.street ?? "").trim();
      if (street.length < 3) {
        return reply.status(200).send({ message: "No query", data: [] });
      }

      const candidates = await fastify.db.agentRepository
        .createQueryBuilder("agent")
        .leftJoinAndSelect("agent.address", "address")
        .where("agent.unclaimed = :unclaimed", { unclaimed: false })
        .andWhere("agent.engagementStatus != :inactive", {
          inactive: AgentEngagementStatusType.INACTIVE,
        })
        .getMany();

      const matches = searchAgentCandidates(candidates, street);
      const joinable = await getAgentIdsJoinableAsActive(
        request.registrant?.email ?? "",
        matches.map((a) => a.id),
      );
      const data = matches
        .filter((a) => joinable.has(a.id) || isExactStreetMatch(a, street))
        // Address-only matches must not reveal NGO names to untrusted registrants.
        .map((a) =>
          joinable.has(a.id) ? { id: a.id, title: a.title } : { id: a.id },
        );
      return reply
        .status(200)
        .send({ message: `Found ${data.length} matches`, data });
    },
  );

  fastify.post<{ Body: ApiAgentRegister; Querystring: { token?: string } }>(
    "/",
    {
      config: { public: true } as FastifyContextConfig,
      schema: {
        querystring: registerAgentQuerySchema,
        body: registerAgentBodySchema,
        response: {
          201: registerAgentResponseSchema,
          ...responseErrors,
          409: registerAgentConflictSchema,
        },
      },
      preHandler: (request, reply) =>
        authByVerifyToken(fastify, request, reply),
    },
    async (request, reply) => {
      const personId = getRegistrantPersonId(request);
      const email = request.registrant!.email;
      const body = request.body;

      const result =
        "agentId" in body
          ? await joinAgent(personId, body.agentId, email)
          : await createAgentForPerson(personId, body.agent, email);

      const pending = result.membershipStatus === AgentMembershipStatus.PENDING;
      if (pending) {
        await notifyMembershipRequests(fastify, [result.agentId]);
      }

      const message = pending
        ? "Join request submitted — an administrator will review it."
        : "Agent registration complete.";

      return reply.status(201).send({ message, data: result });
    },
  );
}
