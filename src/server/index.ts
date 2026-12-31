import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import Fastify, { FastifyInstance } from "fastify";
import qs from "qs";
import { isProd, isTest, pluginTimeout, selfUrl } from "../config/constants";
import logger from "../logger";
import cors, { corsOptions } from "./plugins/cors";
import jwtPlugin from "./plugins/jwt";
import notifyPlugin from "./plugins/notify";
import rateLimitPlugin from "./plugins/rate-limit";
import schedulerDailyPlugin from "./plugins/scheduler-daily";
import translationPlugin from "./plugins/translation";
import typeormPlugin from "./plugins/typeorm";
import activityLogRoutes from "./routes/activity-log.routes";
import agentRoutes from "./routes/agent/agent.routes";
import appreciationRoutes from "./routes/appreciation.routes";
import authRoutes from "./routes/auth";
import commentRoutes from "./routes/comment";
import communicationRoutes from "./routes/communication.routes";
import districtGeometryRoutes from "./routes/district-geometry.routes";
import emailTemplateRoutes from "./routes/email-template.routes";
import eventN4DRegistrationRoutes from "./routes/event-n4d-registration.routes";
import eventRoutes from "./routes/event.routes";
import groupRoutes from "./routes/group.routes";
import healthRoutes from "./routes/health";
import activityLogCollectionRoutes from "./routes/m2m/activity-log.routes";
import matchScheduleRoutes from "./routes/m2m/match-schedule.routes";
import m2mOpportunityVolunteerRoutes from "./routes/m2m/opportunity-volunteer.routes";
import myActivityRoutes from "./routes/my-activity.routes";
import opportunityRoutes from "./routes/opportunity/opportunity.routes";
import optionRoutes from "./routes/option";
import organizationRoutes from "./routes/organization.routes";
import personRoutes from "./routes/person.routes";
import postRoutes from "./routes/post.routes";
import postcodeRoutes from "./routes/postcode.routes";
import searchRoutes from "./routes/search.routes";
import sitePageRoutes from "./routes/site-page.routes";
import statisticsRoutes from "./routes/statistics.routes";
import translationRoutes from "./routes/translation.routes";
import trustedDomainRoutes from "./routes/trusted-domain.routes";
import userRoutes from "./routes/user";
import userAdminRoutes from "./routes/user-admin.routes";
import volunteerRoutes from "./routes/volunteer/volunteer.routes";
import workerRoutes from "./routes/worker.routes";
import { emailNoteSchema } from "./schema/email-note.schema";
import entityTypesSchema from "./schema/entity-types.json";
import optionListsSchema from "./schema/option-lists.json";
import sdkTypesSchema from "./schema/sdk-types.json";
import volunteerApiIdPartSchema from "./schema/volunteer-api-id-part.json";
import volunteerGetPropertiesSchema from "./schema/volunteer-api-id-properties.json";
import volunteerApiIdSchema from "./schema/volunteer-api-id.json";
import volunteerApiOpportunitySchema from "./schema/volunteer-api-opportunity.json";
import volunteerApiSchema from "./schema/volunteer-api.json";
import { RoutePrefix } from "./types";
import { getErrorReply } from "./utils/error-reply";
import {
  notFoundHandler,
  withRequestLogSerializers,
} from "./utils/request-log-serializers";
import { buildValidator } from "./validator-compiler";

const decodeTrustProxyEnv = (
  value: string | undefined,
): boolean | string | number | string[] => {
  if (value === undefined || value === null || value.trim() === "") {
    return false;
  }

  const normalized = value.trim();

  if (/^\d+$/.test(normalized)) {
    return parseInt(normalized, 10);
  }

  if (normalized.toLowerCase() === "true") {
    return true;
  }

  if (normalized.toLowerCase() === "false") {
    return false;
  }

  if (normalized.includes(",")) {
    return normalized.split(",").map((item) => item.trim());
  }

  return normalized;
};

const QS_ARRAY_LIMIT = 200;

export async function createServer({
  scheduler = !isTest,
}: { scheduler?: boolean } = {}): Promise<FastifyInstance> {
  const fastifyInstance: FastifyInstance = Fastify({
    pluginTimeout,
    querystringParser: (str) => qs.parse(str, { arrayLimit: QS_ARRAY_LIMIT }),
    loggerInstance: withRequestLogSerializers(logger.child({})),
    trustProxy: decodeTrustProxyEnv(process.env.TRUST_PROXY),
    ajv: {
      customOptions: {
        strict: false,
      },
    },
    schemaController: { compilersFactory: { buildValidator } },
  });

  fastifyInstance.setNotFoundHandler(notFoundHandler);

  await fastifyInstance.addSchema({
    $id: "entity-types",
    ...entityTypesSchema,
  });
  await fastifyInstance.addSchema(emailNoteSchema);
  await fastifyInstance.addSchema({
    $id: "sdk-types",
    ...sdkTypesSchema,
  });
  await fastifyInstance.addSchema({
    $id: "volunteer-api-id-properties",
    ...volunteerGetPropertiesSchema,
  });
  await fastifyInstance.addSchema({
    $id: "volunteer-api",
    ...volunteerApiSchema,
  });
  await fastifyInstance.addSchema({
    $id: "volunteer-api-id",
    ...volunteerApiIdSchema,
  });
  await fastifyInstance.addSchema({
    $id: "volunteer-api-id-part",
    ...volunteerApiIdPartSchema,
  });
  await fastifyInstance.addSchema({
    $id: "volunteer-api-opportunity",
    ...volunteerApiOpportunitySchema,
  });
  await fastifyInstance.addSchema({
    $id: "option-lists",
    ...optionListsSchema,
  });

  await fastifyInstance.setErrorHandler((error, request, reply) => {
    if (error.statusCode === 429) {
      request.log.warn({ statusCode: 429 }, error.message);
      reply.status(429).send(error);
      return;
    }

    const { statusCode, body } = getErrorReply(error);
    if (statusCode >= 500) {
      request.log.error(error);
    } else {
      request.log.warn({ statusCode, error: body.error }, String(body.message));
    }
    return reply.status(statusCode).send(body);
  });

  await fastifyInstance.register(typeormPlugin);
  await fastifyInstance.register(cookie);

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is not defined in environment variables.");
  }

  if (isProd && secret.length < 64) {
    throw new Error("JWT_SECRET must be at least 64 characters in production.");
  }

  await fastifyInstance.register(jwtPlugin, { secret });
  await fastifyInstance.register(cors, corsOptions);
  await fastifyInstance.register(multipart, {
    attachFieldsToBody: "keyValues",
  });
  await fastifyInstance.register(rateLimitPlugin);

  if (!isProd) {
    await fastifyInstance.register(fastifySwagger, {
      openapi: {
        info: {
          title: "N4D Fastify API Documentation",
          description: "will come later",
          version: "0.0.1",
        },
        servers: [
          {
            url: selfUrl,
            description: "Local development server",
          },
        ],
      },
    });
    await fastifyInstance.register(fastifySwaggerUi, {
      routePrefix: RoutePrefix.SWAGGER,
      uiConfig: {
        docExpansion: "full",
        deepLinking: false,
      },
    });
  }
  await fastifyInstance.register(notifyPlugin);
  if (scheduler) {
    await fastifyInstance.register(schedulerDailyPlugin);
  }
  await fastifyInstance.register(translationPlugin);
  await fastifyInstance.register(healthRoutes, {
    prefix: RoutePrefix.HEALTH_CHECK,
  });
  await fastifyInstance.register(authRoutes, { prefix: RoutePrefix.AUTH });
  await fastifyInstance.register(userRoutes, { prefix: RoutePrefix.USER });
  await fastifyInstance.register(userAdminRoutes, { prefix: RoutePrefix.USER });
  await fastifyInstance.register(myActivityRoutes, {
    prefix: RoutePrefix.USER,
  });
  await fastifyInstance.register(personRoutes, { prefix: RoutePrefix.PERSON });
  await fastifyInstance.register(postRoutes, { prefix: RoutePrefix.POST });
  await fastifyInstance.register(volunteerRoutes, {
    prefix: RoutePrefix.VOLUNTEER,
  });
  await fastifyInstance.register(opportunityRoutes, {
    prefix: RoutePrefix.OPPORTUNITY,
  });
  await fastifyInstance.register(optionRoutes, { prefix: RoutePrefix.OPTION });
  await fastifyInstance.register(commentRoutes, {
    prefix: RoutePrefix.COMMENT,
  });
  await fastifyInstance.register(communicationRoutes, {
    prefix: RoutePrefix.COMMUNICATION,
  });
  await fastifyInstance.register(eventRoutes, { prefix: RoutePrefix.EVENT });
  await fastifyInstance.register(activityLogRoutes, {
    prefix: RoutePrefix.ACTIVITY_LOG,
  });
  await fastifyInstance.register(appreciationRoutes, {
    prefix: RoutePrefix.APPRECIATION,
  });
  await fastifyInstance.register(agentRoutes, { prefix: RoutePrefix.AGENT });
  await fastifyInstance.register(m2mOpportunityVolunteerRoutes, {
    prefix: RoutePrefix.OPPORTUNITY_VOLUNTEER,
  });
  await fastifyInstance.register(activityLogCollectionRoutes, {
    prefix: RoutePrefix.OPPORTUNITY_VOLUNTEER,
  });
  await fastifyInstance.register(matchScheduleRoutes, {
    prefix: RoutePrefix.OPPORTUNITY_VOLUNTEER,
  });
  await fastifyInstance.register(organizationRoutes, {
    prefix: RoutePrefix.ORGANIZATION,
  });
  await fastifyInstance.register(workerRoutes, {
    prefix: RoutePrefix.WORKER,
  });
  await fastifyInstance.register(translationRoutes, {
    prefix: RoutePrefix.TRANSLATION,
  });
  await fastifyInstance.register(statisticsRoutes, {
    prefix: RoutePrefix.STATISTICS,
  });
  await fastifyInstance.register(trustedDomainRoutes, {
    prefix: RoutePrefix.TRUSTED_DOMAIN,
  });
  await fastifyInstance.register(emailTemplateRoutes, {
    prefix: RoutePrefix.ADMIN_EMAIL_TEMPLATE,
  });
  await fastifyInstance.register(sitePageRoutes, {
    prefix: RoutePrefix.SITE_PAGE,
  });
  await fastifyInstance.register(eventN4DRegistrationRoutes, {
    prefix: RoutePrefix.EVENT_REGISTRATION,
  });
  await fastifyInstance.register(groupRoutes, {
    prefix: RoutePrefix.GROUP,
  });
  await fastifyInstance.register(districtGeometryRoutes, {
    prefix: RoutePrefix.DISTRICT_GEOMETRY,
  });
  await fastifyInstance.register(postcodeRoutes, {
    prefix: RoutePrefix.POSTCODE,
  });
  await fastifyInstance.register(searchRoutes, { prefix: RoutePrefix.SEARCH });

  await fastifyInstance.ready();

  return fastifyInstance;
}
