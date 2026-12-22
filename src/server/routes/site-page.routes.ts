import {
  FastifyContextConfig,
  FastifyInstance,
  FastifyPluginOptions,
} from "fastify";
import { ApiSitePagePut, SitePage, UserRole } from "need4deed-sdk";
import { cdnCacheSeconds } from "../../config";
import { getSitePage, saveSitePage } from "../../services/site-page";
import {
  responseErrors,
  sitePageParamsSchema,
  sitePagePutBodySchema,
  sitePageResponseSchema,
  sitePageSaveResponseErrors,
} from "../schema";

type PageParams = { page: SitePage };

export default async function sitePageRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.get<{ Params: PageParams }>(
    "/:page",
    {
      config: {
        public: true,
        rateLimit: { max: 120, timeWindow: "1 minute" },
      } as FastifyContextConfig,
      schema: {
        params: sitePageParamsSchema,
        response: { 200: sitePageResponseSchema, ...responseErrors },
      },
    },
    async (request, reply) => {
      const { page } = request.params;
      return reply.status(200).send({
        message: `Site page "${page}".`,
        data: await getSitePage(page),
      });
    },
  );

  fastify.put<{ Params: PageParams; Body: ApiSitePagePut }>(
    "/:page",
    {
      onRequest: fastify.authenticate({ role: UserRole.ADMIN }),
      schema: {
        params: sitePageParamsSchema,
        body: sitePagePutBodySchema,
        response: {
          200: sitePageResponseSchema,
          ...sitePageSaveResponseErrors,
        },
      },
    },
    async (request, reply) => {
      const { page } = request.params;
      const saved = await saveSitePage(
        page,
        request.body,
        request.authUser!.id,
      );
      return reply.status(200).send({
        message: `Site page "${page}" saved. It reaches the CDN within ${cdnCacheSeconds / 60} minutes.`,
        data: { ...saved, cdnCacheSeconds },
      });
    },
  );
}
