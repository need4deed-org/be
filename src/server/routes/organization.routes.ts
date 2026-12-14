import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  AgentRoleType,
  ApiOrganizationGet,
  ApiOrganizationGetList,
  ApiOrganizationMember,
  ApiOrganizationMemberList,
  ApiOrganizationMemberPost,
  ApiOrganizationPatch,
  UserRole,
} from "need4deed-sdk";
import { UnauthorizedError } from "../../config";
import {
  dtoOrganizationMember,
  dtoOrganizationMemberListItem,
} from "../../services";
import {
  idParamSchema,
  IdPersonIdParam,
  idPersonIdParamSchema,
  langQuerySchema,
  responseSchema,
} from "../schema";
import { ParamsId, ReplyData } from "../types";
import { getOrganizationProfile } from "../utils/data/get-organization-profile";
import { isStaffRole } from "../utils/data/is-staff-role";
import { listOrganizations } from "../utils/data/list-organizations";
import {
  addOrganizationMember,
  listOrganizationMembers,
  removeOrganizationMember,
} from "../utils/data/organization-member";
import { patchOrganization } from "../utils/data/patch-organization";
import { editLanguage } from "../utils/data/request-language";

export default async function organizationRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());

  fastify.get<{ Reply: ReplyData<ApiOrganizationGetList[]> }>(
    "/",
    {
      schema: { response: responseSchema("ApiOrganizationGetList#", true) },
    },
    async (_request, reply) =>
      reply.status(200).send({
        message: "Organizations found.",
        data: await listOrganizations(fastify),
      }),
  );

  fastify.get<{ Params: ParamsId; Reply: ReplyData<ApiOrganizationGet> }>(
    "/:id",
    {
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        response: responseSchema("ApiOrganizationGet#"),
      },
    },
    async (request, reply) => {
      const role = request.authUser?.role;
      if (!isStaffRole(role) && role !== UserRole.AGENT) {
        throw new UnauthorizedError();
      }
      const { id } = request.params;
      return reply.status(200).send({
        message: `Organization (id:${id}) fetched successfully.`,
        data: await getOrganizationProfile(request, id),
      });
    },
  );

  fastify.patch<{
    Params: ParamsId;
    Body: ApiOrganizationPatch;
    Reply: null;
  }>(
    "/:id",
    {
      preHandler: fastify.authenticate({ role: UserRole.COORDINATOR }),
      schema: {
        params: idParamSchema,
        querystring: langQuerySchema,
        body: { $ref: "ApiOrganizationPatch#" },
        response: responseSchema({ statusCode: 204 }),
      },
    },
    async (request, reply) => {
      await patchOrganization(
        request.params.id,
        request.body,
        editLanguage(request.query),
      );
      return reply.status(204).send();
    },
  );

  fastify.get<{
    Params: ParamsId;
    Reply: ReplyData<ApiOrganizationMemberList>;
  }>(
    "/:id/member",
    {
      preHandler: fastify.authenticate({ role: UserRole.ADMIN }),
      schema: {
        params: idParamSchema,
        response: responseSchema({
          dataSchemaRef: "ApiOrganizationMemberListItem#",
          isArray: true,
          count: false,
        }),
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const memberships = await listOrganizationMembers(
        fastify.db.organizationPersonRepository.manager,
        id,
      );
      return reply.status(200).send({
        message: `Members of organization (id:${id}) fetched successfully.`,
        data: memberships.map(dtoOrganizationMemberListItem),
      });
    },
  );

  fastify.post<{
    Params: ParamsId;
    Body: ApiOrganizationMemberPost;
    Reply: ReplyData<ApiOrganizationMember>;
  }>(
    "/:id/member",
    {
      preHandler: fastify.authenticate({ role: UserRole.ADMIN }),
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiOrganizationMemberPost#" },
        response: responseSchema({
          dataSchemaRef: "ApiOrganizationMember#",
          statusCode: 201,
        }),
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const membership = await addOrganizationMember(
        fastify.db.organizationPersonRepository.manager,
        id,
        request.body,
      );
      return reply.status(201).send({
        message: `Member added to organization (id:${id}).`,
        data: dtoOrganizationMember(membership),
      });
    },
  );

  fastify.delete<{
    Params: IdPersonIdParam;
    Querystring: { role?: AgentRoleType };
    Reply: null;
  }>(
    "/:id/member/:personId",
    {
      preHandler: fastify.authenticate({ role: UserRole.ADMIN }),
      schema: {
        params: idPersonIdParamSchema,
        querystring: {
          type: "object",
          properties: {
            role: { $ref: "AgentRoleType#" },
          },
          additionalProperties: false,
        },
        response: responseSchema({ statusCode: 204 }),
      },
    },
    async (request, reply) => {
      const { id, personId } = request.params;
      await removeOrganizationMember(
        fastify.db.organizationPersonRepository.manager,
        id,
        personId,
        request.query.role,
      );
      return reply.status(204).send();
    },
  );
}
