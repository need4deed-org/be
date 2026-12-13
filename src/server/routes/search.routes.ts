import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  ApiSearchSuggestion,
  ApiSearchSuggestQuery,
  SearchScope,
  UserRole,
} from "need4deed-sdk";
import { UnauthorizedError } from "../../config";
import {
  searchSuggestQuerySchema,
  searchSuggestResponseSchema,
} from "../schema";
import { suggestSearch } from "../utils/data/search-suggest";

export default async function searchRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.addHook("onRequest", fastify.authenticate());

  fastify.get<{
    Querystring: Required<ApiSearchSuggestQuery>;
    Reply: { message: string; data: ApiSearchSuggestion[] };
  }>(
    "/suggest",
    {
      schema: {
        querystring: searchSuggestQuerySchema,
        response: searchSuggestResponseSchema,
      },
    },
    async (request, reply) => {
      const { scope, q, limit } = request.query;
      if (
        scope === SearchScope.AGENT &&
        request.authUser?.role === UserRole.VOLUNTEER
      ) {
        throw new UnauthorizedError();
      }
      const data = await suggestSearch(
        request,
        scope as SearchScope,
        q.trim(),
        limit,
      );
      return reply
        .status(200)
        .send({ message: `Search suggestions (${scope}).`, data });
    },
  );
}
