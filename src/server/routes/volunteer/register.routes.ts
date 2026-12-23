import {
  FastifyContextConfig,
  FastifyInstance,
  FastifyPluginOptions,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { UserRole } from "need4deed-sdk";
import {
  BadRequestError,
  ConflictError,
  UnauthenticatedError,
  UnauthorizedError,
} from "../../../config";
import logger from "../../../logger";
import {
  parserVolunteerSelfRegister,
  VolunteerSelfRegisterBody,
} from "../../../services/dto/parser-volunteer-self-register";
import {
  messageResponseSchema,
  registerVolunteerQuerySchema,
  responseErrors,
  volunteerRegisterBodySchema,
} from "../../schema";
import {
  notifyNewVolunteer,
  verifyTokenOfType,
  writeVolunteerLegacy,
} from "../../utils";
import { getNgoLinkVolunteerNotificationText } from "../../utils/common";
import { isIssuedBeforeCutoff } from "../../utils/credentials-cutoff";
import { findLinkableAgent } from "../../utils/data/ngo-registration-token";
import { isNgoOwnedVolunteer } from "../../utils/pii/volunteer-visibility";
import { emailErrorSummary } from "../../utils/registration-email";

function isDuplicateVolunteerProfile(err: unknown): boolean {
  const e = err as { code?: string; detail?: string };
  return e?.code === "23505" && !!e.detail?.includes("person_id");
}

async function authByVerifyToken(
  fastify: FastifyInstance,
  request: FastifyRequest,
  _reply: FastifyReply,
) {
  const { token } = request.query as { token?: string };

  const payload = await verifyTokenOfType<{
    id: number;
    email: string;
    ownerAgentId?: number;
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

  if (!user || !user.isActive || isIssuedBeforeCutoff(user, payload.iat)) {
    throw new UnauthenticatedError("Account not found or not verified.");
  }

  if (user.role !== UserRole.VOLUNTEER && user.role !== UserRole.ADMIN) {
    throw new UnauthorizedError(
      "Only volunteer accounts can register a volunteer profile.",
    );
  }

  request.registrant = user;
  request.ngoOwnerAgentId = payload.ownerAgentId;
}

export default async function volunteerRegisterRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.post(
    "/link",
    {
      onRequest: fastify.authenticate({ role: UserRole.VOLUNTEER }),
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: {
        response: { 200: messageResponseSchema, ...responseErrors },
      },
    },
    async (request, reply) => {
      const user = request.authUser!;
      if (
        user.personId &&
        (await fastify.db.volunteerRepository.existsBy({
          personId: user.personId,
        }))
      ) {
        throw new ConflictError("Volunteer registration already completed.");
      }
      await fastify.notify.emailVerification(user);
      return reply.status(200).send({ message: "Setup link sent." });
    },
  );

  fastify.post<{
    Body: VolunteerSelfRegisterBody;
    Querystring: { token: string };
    Reply: { message: string; data?: { id: number } };
  }>(
    "/",
    {
      config: { public: true } as FastifyContextConfig,
      schema: {
        querystring: registerVolunteerQuerySchema,
        body: volunteerRegisterBodySchema,
        response: {
          201: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: {
                type: "object",
                properties: { id: { type: "number" } },
                required: ["id"],
              },
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
      preHandler: (request, reply) =>
        authByVerifyToken(fastify, request, reply),
    },
    async (request, reply) => {
      const user = request.registrant;
      const person = user?.person;
      if (!person) {
        throw new BadRequestError("Account is missing a person record.");
      }

      const existing = await fastify.db.volunteerRepository.findOneBy({
        personId: person.id,
      });
      if (existing) {
        throw new BadRequestError(
          "A volunteer profile already exists for this account.",
        );
      }

      const { volunteer, leads, addressPostcodeId } =
        await parserVolunteerSelfRegister(person, request.body);

      const owner = request.ngoOwnerAgentId
        ? await findLinkableAgent(fastify, request.ngoOwnerAgentId)
        : null;
      if (owner) {
        volunteer.ownerAgentId = owner.id;
      }

      volunteer.isLeadFromStatisticsEligible = true;
      let id: number;
      try {
        id = await writeVolunteerLegacy(
          volunteer,
          addressPostcodeId,
          owner
            ? {
                type: "owner_changed",
                detail: `Registered through the registration link of ${owner.title} (id:${owner.id}).`,
                actorUserId: user?.id,
              }
            : undefined,
          leads,
        );
      } catch (err) {
        if (isDuplicateVolunteerProfile(err)) {
          throw new BadRequestError(
            "A volunteer profile already exists for this account.",
          );
        }
        throw err;
      }

      const isNgoOwned =
        !!owner &&
        (await isNgoOwnedVolunteer(
          fastify.db.agentRepository.manager,
          owner.id,
        ).catch((error) => {
          logger.warn(`need4deed agent lookup failed: ${error}`);
          return true;
        }));
      if (isNgoOwned && owner) {
        fastify.notify.arrival(
          getNgoLinkVolunteerNotificationText(owner.title, owner.id),
        );
      } else {
        notifyNewVolunteer(fastify, {
          id,
          email: person.email,
          phone: person.phone,
          name: person.name,
        });
      }

      if (person.email) {
        fastify.notify
          .emailRegistration({
            email: person.email,
            name: person.name,
            isNgoOwned,
          })
          .catch((error) => {
            logger.warn(
              `Registration confirmation email failed for volunteer ${id}: ${emailErrorSummary(error)}`,
            );
          });
      }

      return reply.status(201).send({
        message: "Volunteer registration complete.",
        data: { id },
      });
    },
  );
}
