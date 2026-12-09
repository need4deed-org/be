import {
  FastifyContextConfig,
  FastifyInstance,
  FastifyPluginOptions,
} from "fastify";
import {
  AgentRoleType,
  ApiAgentMembershipSummary,
  ApiCoordinatorInvitePost,
  ApiCoordinatorInviteResponse,
  ApiCoordinatorRegisterWithInvite,
  ApiGroupMembershipSummary,
  ApiOrganizationMembershipSummary,
  ApiUserGet,
  ApiUserPost,
  ApiUserPostReply,
  ApiUserPublic,
  ApiUserVerifyEmail,
  Lang,
  SortOrder,
  UserRole,
} from "need4deed-sdk";
import { EntityManager, FindOptionsWhere, ILike, In } from "typeorm";
import {
  BadRequestError,
  InvalidOrganizationEmailError,
  NotFoundError,
  PersonAlreadyRegisteredError,
  UnauthenticatedError,
  UnauthorizedError,
} from "../../config";
import {
  COORDINATOR_INVITE_LIFESPAN_MS,
  emailFromContact,
  urlCoordinatorInvite,
} from "../../config/constants";
import Person from "../../data/entity/person.entity";
import User from "../../data/entity/user.entity";
import { hashPassword } from "../../data/utils";
import logger from "../../logger";
import {
  dtoUserPostReply,
  dtoUserPublic,
  serializeUserToMeDTO,
} from "../../services/dto/dto-user";
import { signPasswordResetToken } from "../../services/notify";
import { idParamSchema, responseSchema, userListQuerySchema } from "../schema";
import { ApiErrorReply, responseErrors } from "../schema/responseErrors";
import {
  coordinatorInviteBodySchema,
  createUserBodySchema,
  registerWithInviteBodySchema,
  registerWithInviteQuerySchema,
  selfRegisterUserBodySchema,
  signedLinkResponseSchema,
  userListResponseSchema,
  userRegisterResponseSchema,
  userResponseSchema,
  userResponseSchemaIncludePerson,
  userVerifyEmailSchema,
} from "../schema/user.schema";
import {
  CoordinatorInvitePerson,
  ParamsId,
  QuerystringUserList,
  ReplyDataCount,
  ReplyMessage,
  RoutePrefix,
} from "../types";
import {
  activateVerifiedUser,
  assertEmailAvailable,
  createUserReclaimingEmail,
  getSkipTake,
  getUserWhere,
  isStaffRole,
  resolvePersonByEmail,
  resolveSelfRegistrationPerson,
  STAFF_ROLES,
  verifyTokenOfType,
} from "../utils";
import {
  assertActiveAdminRemains,
  eraseUserByAdmin,
  lockActiveAdminIds,
  revokeApiKeys,
} from "../utils/data/admin-account";
import { deactivateVolunteerProfile } from "../utils/data/deactivate-volunteer-profile";
import { notErasedEmail } from "../utils/data/erase-person-pii";
import { getActiveAgentMemberships } from "../utils/data/get-agent-memberships";
import { pickRepresentativeMembership } from "../utils/data/get-agent-person-representative";
import { getActiveOrganizationMemberships } from "../utils/data/get-organization-memberships";
import { getVolunteerIdByPersonId } from "../utils/data/get-volunteer-id-by-person-id";
import { getGroupMemberships } from "../utils/data/group-memberships";
import { isAgentDomainAllowed } from "../utils/data/is-agent-domain-allowed";
import { resolveNgoRegistrationOwner } from "../utils/data/ngo-registration-token";
import { notifyMembershipRequests } from "../utils/data/notify-membership-requests";
import { notifyRegistrationLinkForExistingVolunteer } from "../utils/data/notify-registration-link-for-existing-volunteer";
import { escapeLikePattern } from "../utils/data/person-name-ilike";
import { revokeUserRefreshSessions } from "../utils/data/refresh-session";
import { signLink } from "../utils/data/sign-link";
import { REGISTER_IP_RATE_LIMIT } from "../utils/login-rate-limit";
import {
  excludeHiddenVolunteerUsers,
  isPersonHiddenFromStaff,
} from "../utils/pii/volunteer-visibility";

const ORGANIZATION_ROLE_PRECEDENCE: readonly AgentRoleType[] = [
  AgentRoleType.MANAGER,
  AgentRoleType.VOLUNTEER_COORDINATOR,
  AgentRoleType.PROJECT_COORDINATOR,
  AgentRoleType.SOCIAL_WORKER,
  AgentRoleType.PSYCHOLOGIST,
  AgentRoleType.PROJECT_STAFF,
  AgentRoleType.CHILDCARE_WORKER,
  AgentRoleType.OTHER,
];

function organizationRoleRank(role: AgentRoleType): number {
  const index = ORGANIZATION_ROLE_PRECEDENCE.indexOf(role);
  return index === -1 ? ORGANIZATION_ROLE_PRECEDENCE.length : index;
}

export default async function userRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{
    Querystring: QuerystringUserList;
    Reply: ReplyDataCount<ApiUserGet[] | ApiUserPublic[]>;
  }>(
    "/",
    {
      schema: {
        querystring: userListQuerySchema,
        response: userListResponseSchema,
      },
      onRequest: [fastify.authenticate()],
    },
    async (request, reply) => {
      const { page, limit, search, role, sortOrder } = request.query;
      const [skip, take] = getSkipTake({ page, limit });
      const direction = sortOrder === SortOrder.OldToNew ? "ASC" : "DESC";

      // Non-staff only see active staff accounts, by name, without contact details.
      const callerRole = request.authUser?.role;
      const isPrivileged = isStaffRole(callerRole);
      if (!isPrivileged && role && !isStaffRole(role)) {
        return reply
          .status(200)
          .send({ message: "List of users page:1", data: [], count: 0 });
      }
      const where = getUserWhere(
        search,
        role,
        isPrivileged,
      ) as FindOptionsWhere<User>;
      if (!isPrivileged) {
        where.role = role ?? In(STAFF_ROLES);
        where.isActive = true;
      }
      where.email = notErasedEmail();
      await excludeHiddenVolunteerUsers(request, where);

      const userRepository = fastify.db.userRepository;
      const [users, count] = await userRepository.findAndCount({
        where,
        relations: ["person"],
        skip,
        take,
        order: { id: direction },
      });

      const data = isPrivileged
        ? users.map((user) => serializeUserToMeDTO(user))
        : users.map(dtoUserPublic);

      return reply.status(200).send({
        message: `List of users page:${page || 1}`,
        data,
        count,
      });
    },
  );

  fastify.get<{ Reply: { message: string; data: ApiUserPublic } }>(
    "/contact",
    {
      schema: { response: responseSchema("ApiUserPublic#") },
      onRequest: [fastify.authenticate()],
    },
    async (_request, reply) => {
      const contact = await fastify.db.userRepository.findOne({
        where: {
          email: ILike(escapeLikePattern(emailFromContact)),
          role: In(STAFF_ROLES),
          isActive: true,
        },
        relations: ["person"],
      });
      if (!contact) {
        throw new NotFoundError("Contact account not found.");
      }
      return reply.status(200).send({
        message: "Contact account",
        data: dtoUserPublic(contact),
      });
    },
  );

  fastify.get<{
    Reply: {
      message: string;
      data?: User;
    };
  }>(
    "/:id",
    {
      schema: {
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: userResponseSchema,
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate({ allowSelf: true })],
    },
    async (request, reply) => {
      const userId = (request.params as { id: string }).id;
      try {
        const userRepository = fastify.db.userRepository;
        const user = await userRepository.findOne({
          where: { id: parseInt(userId) },
        });

        if (
          !user ||
          (user.id !== request.authUser?.id &&
            user.role === UserRole.VOLUNTEER &&
            user.personId &&
            (await isPersonHiddenFromStaff(request, user.personId)))
        ) {
          return reply
            .status(404)
            .send({ message: `User id:${userId} not found.` });
        }

        return reply
          .status(200)
          .send({ message: `Details for account id:${userId}`, data: user });
      } catch (error) {
        logger.error(`Error fetching user: ${error}`);
        return reply.status(500).send({ message: "Internal server error." });
      }
    },
  );

  fastify.delete<{ Params: ParamsId; Reply: ReplyMessage }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        response: responseSchema(""),
      },
      onRequest: [fastify.authenticate()],
    },
    async (request, reply) => {
      const { id } = request.params;
      const caller = request.authUser!;

      if (caller.id !== id) {
        if (caller.role !== UserRole.ADMIN) {
          throw new UnauthorizedError("Permission denied");
        }
        const message = await fastify.db.userRepository.manager.transaction(
          (manager) => eraseUserByAdmin(manager, id, caller.id),
        );
        return reply.status(200).send({ message });
      }

      await fastify.db.userRepository.manager.transaction(async (manager) => {
        const { role, personId } = request.authUser!;
        if (role === UserRole.ADMIN) {
          assertActiveAdminRemains(await lockActiveAdminIds(manager), [id]);
        }
        if (role === UserRole.VOLUNTEER && personId) {
          await deactivateVolunteerProfile(manager, personId, id);
        }
        const now = new Date();
        const result = await manager.update(
          User,
          { id },
          { isActive: false, deactivatedAt: now, credentialsValidAfter: now },
        );
        if (!result.affected) {
          throw new NotFoundError(`User id:${id} not found.`);
        }
        await revokeUserRefreshSessions(manager, id);
        await revokeApiKeys(manager, [id], now);
      });

      return reply
        .status(200)
        .send({ message: `Account id:${id} deactivated.` });
    },
  );

  fastify.get<{ Querystring: { access?: string } }>(
    RoutePrefix.ME,
    {
      schema: {
        querystring: {
          type: ["object", "null"],
          properties: {
            access: { type: "string" },
          },
        },
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: {
                $ref: "ApiUserMe#",
              },
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate()],
    },
    async (request, reply) => {
      const userRepository = fastify.db.userRepository;
      if (!userRepository) {
        logger.error("userRepository is not initialized!");
        return reply.status(500).send({ message: "Internal Server Error." });
      }

      try {
        const user = await userRepository.findOne({
          where: { id: request.authUser!.id },
          relations: ["person"],
        });

        if (!user) {
          return reply.status(404).send({ message: "User not found." });
        }

        let agentId: number | undefined;
        let agentMemberships: ApiAgentMembershipSummary[] | undefined;
        let organizationMemberships:
          | ApiOrganizationMembershipSummary[]
          | undefined;
        let groupMemberships: ApiGroupMembershipSummary[] | undefined;
        if (user.role === UserRole.AGENT && user.personId) {
          const [memberships, orgMemberships, groups] = await Promise.all([
            getActiveAgentMemberships(user.personId),
            getActiveOrganizationMemberships(user.personId),
            getGroupMemberships(userRepository.manager, user.personId),
          ]);
          groupMemberships = groups;
          agentId = pickRepresentativeMembership(memberships)?.agentId;

          const membershipsByAgentId = new Map(
            memberships.map((m) => [
              m.agentId,
              { agentId: m.agentId, agentTitle: m.agent?.title ?? "" },
            ]),
          );
          agentMemberships = Array.from(membershipsByAgentId.values());
          const orgMembershipsByOrgId = new Map<
            number,
            ApiOrganizationMembershipSummary
          >();
          for (const m of orgMemberships) {
            const existing = orgMembershipsByOrgId.get(m.organizationId);
            if (
              !existing ||
              organizationRoleRank(m.role) < organizationRoleRank(existing.role)
            ) {
              orgMembershipsByOrgId.set(m.organizationId, {
                organizationId: m.organizationId,
                organizationTitle: m.organization?.title ?? "",
                role: m.role,
              });
            }
          }
          organizationMemberships = Array.from(orgMembershipsByOrgId.values());
        }

        let volunteerId: number | undefined;
        if (user.role === UserRole.VOLUNTEER && user.personId) {
          volunteerId = await getVolunteerIdByPersonId(user.personId);
        }

        const payload = serializeUserToMeDTO(
          user,
          agentId,
          agentMemberships,
          volunteerId,
          organizationMemberships,
          groupMemberships,
        );
        return reply
          .status(200)
          .send({ message: "Logged in User", data: payload });
      } catch (error) {
        logger.error(`Error fetching user: ${error}`);
        return reply.status(500).send({ message: "Internal server error." });
      }
    },
  );

  fastify.post<{
    Body: { token: string };
    Reply: ApiUserVerifyEmail | ApiErrorReply;
  }>(
    RoutePrefix.VERIFY_EMAIL,
    {
      schema: {
        body: userVerifyEmailSchema,
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              verified: { type: "boolean" },
              hasVolunteerProfile: { type: "boolean" },
              setPassword: { type: "boolean" },
              resetToken: { type: "string" },
            },
            required: ["message", "verified"],
          },
          ...responseErrors,
        },
      },
    },
    async (request, reply) => {
      const token = request.body.token;

      const userRepository = fastify.db.userRepository;
      if (!userRepository) {
        logger.error("userRepository is not initialized!");
        return reply.status(500).send({ message: "Internal Server Error." });
      }

      if (!token) {
        return reply
          .status(400)
          .send({ message: "Token is required for email verification." });
      }

      let decodedToken: {
        id?: number;
        email: string;
        type?: string;
        ownerAgentId?: number;
      };
      try {
        decodedToken = await fastify.jwt.verify(token);
      } catch (error) {
        logger.error(`JWT verification failed: ${error}`);
        return reply.status(400).send({ message: "Invalid or expired token." });
      }

      const email = decodedToken?.email;

      if (!email || decodedToken.type !== "verify") {
        return reply.status(400).send({ message: "Invalid token format." });
      }

      // a reclaimed email's new User must not be activated by the old User's link
      const found = decodedToken.id
        ? await userRepository.findOne({
            where: { id: decodedToken.id, email },
          })
        : null;

      if (!found) {
        logger.warn("User not found for login attempt.");
        throw new BadRequestError("Invalid token.");
      }

      const { user, linkedExistingPerson, demotedAgentIds } =
        await activateVerifiedUser(userRepository.manager, found.id);

      if (demotedAgentIds.length) {
        await notifyMembershipRequests(fastify, demotedAgentIds);
      }

      if (linkedExistingPerson) {
        fastify.notify.passwordReset(user).catch((err) => {
          logger.error(
            `Failed to send password reset for user ${user.id}: ${err instanceof Error ? err.message : err}`,
          );
        });
      }

      let hasVolunteerProfile: boolean | undefined;
      if (user.role === UserRole.VOLUNTEER && user.personId) {
        const volunteerId = await getVolunteerIdByPersonId(user.personId);
        hasVolunteerProfile = volunteerId !== undefined;
        if (volunteerId !== undefined && decodedToken.ownerAgentId) {
          void notifyRegistrationLinkForExistingVolunteer(
            fastify,
            volunteerId,
            decodedToken.ownerAgentId,
          );
        }
      }

      const volunteerProfileFields =
        hasVolunteerProfile !== undefined ? { hasVolunteerProfile } : {};

      const setPasswordFields = linkedExistingPerson
        ? {
            setPassword: true,
            resetToken: signPasswordResetToken(fastify.jwt, user),
          }
        : {};

      return reply.status(200).send({
        message: "Email verified successfully.",
        verified: true,
        ...volunteerProfileFields,
        ...setPasswordFields,
      });
    },
  );

  fastify.post<{
    Body: ApiUserPost;
    Reply: ApiUserPostReply | ApiErrorReply;
  }>(
    "/",
    {
      config: { rateLimit: REGISTER_IP_RATE_LIMIT },
      schema: {
        body: selfRegisterUserBodySchema,
        response: {
          201: userRegisterResponseSchema,
          ...responseErrors,
        },
      },
      preHandler: async (request) => {
        const { person: personData, email, role, ngoToken } = request.body;

        if (isStaffRole(role)) {
          throw new UnauthorizedError();
        }

        if (role === UserRole.AGENT) {
          const allowed = await isAgentDomainAllowed(email, (domain) =>
            fastify.db.agentRepository
              .findOne({
                where: {
                  agentPerson: {
                    person: {
                      email: ILike(`%@${escapeLikePattern(domain)}`),
                    },
                  },
                },
              })
              .then((agent) => !!agent),
          );
          if (!allowed) {
            throw new InvalidOrganizationEmailError();
          }
        }

        if (personData.id) {
          throw new BadRequestError(
            "Linking to an existing person by id is not allowed on self-registration.",
          );
        }

        if (ngoToken !== undefined) {
          if (role !== UserRole.VOLUNTEER) {
            throw new BadRequestError(
              "An NGO registration link is only for volunteers.",
            );
          }
          request.ngoOwnerAgentId = await resolveNgoRegistrationOwner(
            request,
            ngoToken,
          );
        }
      },
    },
    async (request, reply) => {
      const {
        email,
        password: passwordPlain,
        role,
        language,
        person: personData,
      } = request.body;
      const password = await hashPassword(passwordPlain);

      const result = await createUserReclaimingEmail(
        fastify.db.userRepository.manager,
        email,
        async (manager) => {
          // the same answer for deactivated accounts: only login, after the password, may reveal it
          if (await manager.existsBy(User, { email })) {
            throw new PersonAlreadyRegisteredError();
          }
          const person = await resolveSelfRegistrationPerson(
            manager.getRepository(Person),
            email,
            personData,
          );
          return new User({
            email,
            password,
            role,
            isActive: false,
            language: language ?? Lang.EN,
            timezone: "CET",
            person,
          });
        },
      );
      if (result.status === "error") {
        return reply.status(400).send({
          message: "Validation failed for newUser data",
          errors: result.errors,
        });
      }
      logger.info(`Password set for user ${result.user.id} via register`);

      fastify.notify
        .emailVerification(result.user, request.ngoOwnerAgentId)
        .catch((err) => {
          logger.error(
            `Failed to send verification email for user ${result.user.id}: ${err instanceof Error ? err.message : err}`,
          );
        });

      return reply.status(201).send(dtoUserPostReply(result.user));
    },
  );

  fastify.post<{
    Body: ApiUserPost;
    Reply: User | ApiErrorReply;
  }>(
    "/admin",
    {
      schema: {
        body: createUserBodySchema,
        response: {
          201: userResponseSchemaIncludePerson,
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate({ role: UserRole.ADMIN })],
    },
    async (request, reply) => {
      const {
        email,
        password: passwordPlain,
        role,
        language,
        person: personData,
      } = request.body;
      const password = await hashPassword(passwordPlain);

      const resolvePerson = async (manager: EntityManager) => {
        const personRepository = manager.getRepository(Person);
        if (!personData.id) {
          return resolvePersonByEmail(
            personRepository,
            email,
            personData,
            "create",
          );
        }
        const person = await personRepository.findOneBy({
          id: personData.id,
        });
        if (!person) {
          throw new BadRequestError(
            `Person with ID ${personData.id} not found.`,
          );
        }
        if (!person.email) {
          person.email = email;
        }
        return person;
      };

      const result = await createUserReclaimingEmail(
        fastify.db.userRepository.manager,
        email,
        async (manager) =>
          new User({
            email,
            password,
            role,
            isActive: true,
            language: language ?? Lang.EN,
            timezone: "CET",
            person: await resolvePerson(manager),
          }),
        personData.id,
      );
      if (result.status === "error") {
        return reply.status(400).send({
          message: "Validation failed for newUser data",
          errors: result.errors,
        });
      }
      logger.info(`Password set for user ${result.user.id} via admin-create`);

      return reply.status(201).send(result.user);
    },
  );

  fastify.post<{
    Body: ApiCoordinatorInvitePost;
    Reply: ApiCoordinatorInviteResponse | ApiErrorReply;
  }>(
    "/admin/coordinator-invite",
    {
      schema: {
        body: coordinatorInviteBodySchema,
        response: {
          201: signedLinkResponseSchema,
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate({ role: UserRole.ADMIN })],
    },
    async (request, reply) => {
      const { email, person } = request.body;

      await assertEmailAvailable(fastify.db.userRepository, email, "allow");

      return reply
        .status(201)
        .send(
          signLink(
            fastify,
            { email, person, type: "coordinator-invite" },
            COORDINATOR_INVITE_LIFESPAN_MS,
            urlCoordinatorInvite,
            "token",
          ),
        );
    },
  );

  fastify.post<{
    Body: ApiCoordinatorRegisterWithInvite;
    Querystring: { token: string };
    Reply: User | ApiErrorReply;
  }>(
    "/register-with-invite",
    {
      config: { public: true } as FastifyContextConfig,
      schema: {
        querystring: registerWithInviteQuerySchema,
        body: registerWithInviteBodySchema,
        response: {
          201: userResponseSchemaIncludePerson,
          ...responseErrors,
        },
      },
      preHandler: async (request) => {
        const { token } = request.query as { token?: string };

        const payload = await verifyTokenOfType<{
          email: string;
          person?: CoordinatorInvitePerson;
        }>(
          fastify,
          token,
          "coordinator-invite",
          "Invalid or expired invite token.",
          "Invalid invite token.",
        );

        if (!payload.person) {
          throw new UnauthenticatedError("Invalid invite token.");
        }

        request.coordinatorInvite = {
          email: payload.email,
          person: payload.person,
        };
      },
    },
    async (request, reply) => {
      const { email, person: personData } = request.coordinatorInvite!;
      const password = await hashPassword(request.body.password);

      const result = await createUserReclaimingEmail(
        fastify.db.userRepository.manager,
        email,
        async (manager) =>
          new User({
            email,
            password,
            role: UserRole.COORDINATOR,
            isActive: true,
            language: Lang.EN,
            timezone: "CET",
            person: await resolvePersonByEmail(
              manager.getRepository(Person),
              email,
              personData,
            ),
          }),
      );
      if (result.status === "error") {
        return reply.status(400).send({
          message: "Validation failed for newUser data",
          errors: result.errors,
        });
      }
      logger.info(
        `Password set for user ${result.user.id} via register-with-invite`,
      );

      return reply.status(201).send(result.user);
    },
  );
}
