import { validate } from "class-validator";
import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  ApiComment,
  ApiCommentPatch,
  ApiCommentPost,
  EntityTableName,
  UserRole,
} from "need4deed-sdk";
import { FindOptionsWhere, In } from "typeorm";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../config";
import Comment from "../../data/entity/comment.entity";
import CommentPerson from "../../data/entity/m2m/comment-person";
import User from "../../data/entity/user.entity";
import logger from "../../logger";
import { commentSerializer } from "../../services";
import { responseErrors } from "../schema";
import {
  commentPatchBodySchema,
  commentPostBodySchema,
} from "../schema/comment.schema";
import { notifyTaggedByEmail, STAFF_ROLES, syncCommentTags } from "../utils";
import {
  commentReadWhere,
  isCommentTargetVisible,
  resolveCommentReadScope,
  staffCommentWhere,
} from "../utils/data/comment-read-scope";
import { assertVolunteerNotErased } from "../utils/data/is-volunteer-deactivated";

const COMMENT_READER_ROLES = STAFF_ROLES;

function rethrowInvalidTaggedPerson(error: unknown): never {
  const { code, table } = error as { code?: string; table?: string };
  if (code === "23503" && table === "comment_person") {
    throw new BadRequestError("Invalid tagged person id.");
  }
  throw error;
}

function notifyCommentTags(
  fastify: FastifyInstance,
  comment: Comment,
  personIds: number[],
  tagger: User,
): void {
  if (personIds.length === 0) {
    return;
  }
  const authorName = tagger.person?.name;
  fastify.notify.tagged({
    kind: "comment",
    authorName: authorName ?? "Someone",
    taggedNames: (comment.commentPerson ?? [])
      .filter((cp) => personIds.includes(cp.personId))
      .map((cp) => cp.person?.name)
      .filter((n): n is string => Boolean(n)),
    text: comment.text,
  });
  void notifyTaggedByEmail(fastify, {
    personIds,
    author: { userId: tagger.id, personId: tagger.personId, name: authorName },
    allowedRoles: COMMENT_READER_ROLES,
    text: comment.text,
    where: {
      kind: "comment",
      entityType: comment.entityType,
      entityId: comment.entityId,
    },
  });
}

export default async function commentRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{
    Querystring: {
      userId?: number;
      entityId?: number;
      entityType?: EntityTableName;
      taggedPersonId?: number;
    };
    Reply: {
      message: string;
      count?: number;
      data?: Array<ApiComment>;
    };
  }>(
    "/",
    {
      schema: {
        querystring: {
          type: "object",
          properties: {
            userId: { type: "number" },
            entityId: { type: "number" },
            entityType: { type: "string" },
            taggedPersonId: { type: "number" },
          },
        },
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { type: "array", items: { $ref: "ApiComment#" } },
              count: { type: "number" },
            },
            required: ["message", "data", "count"],
          },
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate()],
    },
    async (request, reply) => {
      // Non-readers get an empty list, not a 403: the notification badge asks for every role.
      const readScope = await resolveCommentReadScope(request);
      if (readScope === "none") {
        return reply
          .status(200)
          .send({ message: "Comments", data: [], count: 0 });
      }

      const { userId, entityId, entityType, taggedPersonId } = request.query;

      const commentRepository = fastify.db.commentRepository;

      let commentIdFilter: number[] | undefined;
      if (taggedPersonId !== undefined) {
        const tagRows = await commentRepository.manager
          .getRepository(CommentPerson)
          .find({
            where: { personId: taggedPersonId },
            select: ["commentId"],
          });
        commentIdFilter = tagRows.map((r) => r.commentId);
        if (commentIdFilter.length === 0) {
          return reply
            .status(200)
            .send({ message: "Comments", data: [], count: 0 });
        }
      }

      const base: FindOptionsWhere<Comment> = {
        userId,
        entityId,
        entityType,
        ...(commentIdFilter ? { id: In(commentIdFilter) } : {}),
      };
      const where =
        readScope === "all"
          ? await staffCommentWhere(request, base)
          : commentReadWhere(base, readScope);
      const [comments, count] = await commentRepository.findAndCount({
        where,
        relations: ["user", "user.person", "language", "commentPerson"],
      });

      const data = comments.map(commentSerializer);

      return { message: "Comments", data, count };
    },
  );

  fastify.get(
    "/:id",
    {
      schema: {
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "Comment#" },
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate()],
    },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      if (isNaN(id) || id <= 0) {
        throw new BadRequestError("Invalid comment ID provided.");
      }

      const readScope = await resolveCommentReadScope(request);
      const comment =
        readScope === "none"
          ? null
          : await fastify.db.commentRepository.findOne({
              where:
                readScope === "all"
                  ? await staffCommentWhere(request, { id })
                  : commentReadWhere({ id }, readScope),
              relations: ["user", "user.person", "language", "commentPerson"],
            });
      if (!comment) {
        throw new NotFoundError(`Comment id:${id} not found.`);
      }

      return { message: `Details for comment ${id}`, data: comment };
    },
  );

  fastify.post(
    "/",
    {
      schema: {
        body: commentPostBodySchema,
        response: {
          201: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "ApiComment#" },
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate()],
    },
    async (request, reply) => {
      const commentRepository = fastify.db.commentRepository;
      const { text, entityType, entityId, taggedPersonIds } =
        request.body as ApiCommentPost;

      const newComment = commentRepository.create({
        text,
        entityType,
        entityId,
        user: { id: request.authUser!.id },
      });

      if (
        !(await isCommentTargetVisible(request, {
          entityType,
          entityId,
        }))
      ) {
        throw new NotFoundError(`Volunteer (id:${entityId}) not found.`);
      }
      if (entityType === EntityTableName.VOLUNTEER) {
        await assertVolunteerNotErased(commentRepository.manager, entityId);
      }

      const errors = await validate(newComment);
      if (errors.length > 0) {
        logger.error(`Comment validation errors: ${JSON.stringify(errors)}`);

        throw new BadRequestError("Entity validation failed during creation", {
          errors: errors.flatMap((e) => Object.values(e.constraints || {})),
        });
      }

      const reloaded = await commentRepository.manager
        .transaction(async (manager) => {
          const saved = await manager.getRepository(Comment).save(newComment);
          await syncCommentTags(saved.id, taggedPersonIds, manager);
          return manager.getRepository(Comment).findOne({
            where: { id: saved.id },
            relations: [
              "user",
              "user.person",
              "language",
              "commentPerson",
              "commentPerson.person",
            ],
          });
        })
        .catch(rethrowInvalidTaggedPerson);

      if (!reloaded) {
        throw new Error(`Failed to reload comment after create`);
      }

      notifyCommentTags(
        fastify,
        reloaded,
        (reloaded.commentPerson ?? []).map((cp) => cp.personId),
        reloaded.user,
      );

      return reply.status(201).send({
        message: "Successfully created a new comment",
        data: commentSerializer(reloaded),
      });
    },
  );

  fastify.patch(
    "/:id",
    {
      schema: {
        body: commentPatchBodySchema,
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "ApiComment#" },
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate()],
    },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      if (isNaN(id) || id <= 0) {
        throw new BadRequestError("Invalid comment ID provided.");
      }

      const commentRepository = fastify.db.commentRepository;
      const comment = await commentRepository.findOne({
        where: { id },
        relations: ["user"],
      });

      if (!comment || !(await isCommentTargetVisible(request, comment))) {
        throw new NotFoundError(`Comment id:${id} not found.`);
      }

      const user = request.authUser!;

      if (user.role !== UserRole.ADMIN && user.id !== comment.user.id) {
        throw new UnauthorizedError("Insufficient permissions.");
      }

      const { text, taggedPersonIds } = request.body as ApiCommentPatch;

      if (text !== undefined && text !== comment.text) {
        comment.text = text;
        comment.updatedAt = new Date();
      }

      const errors = await validate(comment);
      if (errors.length > 0) {
        logger.error(
          `Comment validation errors (PATCH): ${JSON.stringify(errors)}`,
        );
        throw new BadRequestError("Entity validation failed during update", {
          errors: errors.flatMap((e) => Object.values(e.constraints || {})),
        });
      }

      const tagger =
        taggedPersonIds === undefined
          ? undefined
          : await fastify.db.userRepository.findOneOrFail({
              where: { id: user.id },
              relations: ["person"],
            });

      let previousPersonIds: number[] = [];
      const reloaded = await commentRepository.manager
        .transaction(async (manager) => {
          await manager.getRepository(Comment).save(comment);
          if (taggedPersonIds !== undefined) {
            previousPersonIds = (
              await manager
                .getRepository(CommentPerson)
                .find({ where: { commentId: id }, select: ["personId"] })
            ).map((cp) => cp.personId);
            await syncCommentTags(id, taggedPersonIds, manager);
          }
          return manager.getRepository(Comment).findOne({
            where: { id },
            relations: [
              "user",
              "user.person",
              "language",
              "commentPerson",
              "commentPerson.person",
            ],
          });
        })
        .catch(rethrowInvalidTaggedPerson);

      if (!reloaded) {
        throw new Error(`Failed to reload comment after update`);
      }

      if (tagger) {
        notifyCommentTags(
          fastify,
          reloaded,
          (reloaded.commentPerson ?? [])
            .map((cp) => cp.personId)
            .filter((personId) => !previousPersonIds.includes(personId)),
          tagger,
        );
      }

      return {
        message: `Successfully updated comment ${id}`,
        data: commentSerializer(reloaded),
      };
    },
  );

  fastify.patch(
    "/:id/read",
    {
      schema: {
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "ApiComment#" },
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate()],
    },
    async (request, reply) => {
      const id = Number((request.params as { id: string }).id);
      if (isNaN(id) || id <= 0) {
        throw new BadRequestError("Invalid comment ID provided.");
      }

      const personId = request.authUser?.personId;
      if (!personId) {
        throw new UnauthorizedError("No person linked to this user.");
      }

      const cpRepository =
        fastify.db.commentRepository.manager.getRepository(CommentPerson);
      const cp = await cpRepository.findOne({
        where: { commentId: id, personId },
      });
      if (!cp) {
        throw new NotFoundError(
          `No tag found for comment id:${id} on your person.`,
        );
      }
      const target = await fastify.db.commentRepository.findOne({
        select: { id: true, entityType: true, entityId: true },
        where: { id },
      });
      if (target && !(await isCommentTargetVisible(request, target))) {
        throw new NotFoundError(`Comment id:${id} not found.`);
      }

      cp.readAt = new Date();
      await cpRepository.save(cp);

      const comment = await fastify.db.commentRepository.findOne({
        where: { id },
        relations: ["user", "user.person", "language", "commentPerson"],
      });
      if (!comment) {
        throw new NotFoundError(`Comment id:${id} not found.`);
      }

      return reply.status(200).send({
        message: `Comment id:${id} marked as read`,
        data: commentSerializer(comment),
      });
    },
  );

  fastify.delete(
    "/:id",
    {
      schema: {
        response: {
          200: {
            type: "object",
            properties: {
              message: { type: "string" },
            },
            required: ["message"],
          },
          ...responseErrors,
        },
      },
      onRequest: [fastify.authenticate()],
    },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      if (isNaN(id) || id <= 0) {
        throw new BadRequestError("Invalid comment ID provided.");
      }

      const commentRepository = fastify.db.commentRepository;
      const comment = await commentRepository.findOne({
        where: { id },
        relations: ["user"],
      });

      if (!comment || !(await isCommentTargetVisible(request, comment))) {
        throw new NotFoundError(`Comment id:${id} not found.`);
      }

      const user = request.authUser!;

      if (user.role !== UserRole.ADMIN && user.id !== comment.user.id) {
        throw new UnauthorizedError("Insufficient permissions.");
      }

      await commentRepository.remove(comment);

      return { message: `Successfully deleted comment ${id}` };
    },
  );
}
