import { randomUUID } from "node:crypto";
import { FastifyInstance, FastifyPluginOptions } from "fastify";
import {
  ApiVolunteerEmailPost,
  ContactMethodType,
  ContactType,
  UserRole,
} from "need4deed-sdk";
import { NotFoundError, VolunteerEmailError } from "../../../config";
import { emailFromNotify } from "../../../config/constants";
import Communication from "../../../data/entity/communication.entity";
import EmailMessage from "../../../data/entity/email-message.entity";
import logger from "../../../logger";
import { dtoCommunication } from "../../../services/dto/dto-communication";
import { idParamSchema } from "../../schema";
import {
  volunteerEmailPostBodySchema,
  volunteerEmailResponseErrors,
} from "../../schema/volunteer-email.schema";
import { lockLiveVolunteer } from "../../utils/data/is-volunteer-deactivated";
import { assertVolunteerVisible } from "../../utils/pii/volunteer-visibility";

const messageIdFor = (from: string) =>
  `<${randomUUID()}@${from.split("@")[1] ?? "need4deed.org"}>`;

export default function volunteerEmailRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.post<{ Params: { id: number }; Body: ApiVolunteerEmailPost }>(
    "/",
    {
      onRequest: fastify.authenticate({ role: UserRole.COORDINATOR }),
      schema: {
        params: idParamSchema,
        body: volunteerEmailPostBodySchema,
        response: {
          201: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: { $ref: "ApiCommunicationGet#" },
            },
            required: ["message", "data"],
          },
          ...volunteerEmailResponseErrors,
        },
      },
    },
    async (request, reply) => {
      const volunteerId = Number(request.params.id);
      const { subject, text, opportunityId } = request.body;
      if (!subject.trim()) {
        throw new VolunteerEmailError({
          code: "blank_subject",
          message: "Fill in a subject.",
        });
      }
      if (!text.trim()) {
        throw new VolunteerEmailError({
          code: "blank_text",
          message: "Fill in the text.",
        });
      }
      if (!fastify.notify.isFreeTextEmailConfigured()) {
        throw new VolunteerEmailError({
          code: "not_configured",
          message: "Emails can't be sent from this environment.",
        });
      }

      await assertVolunteerVisible(request, volunteerId);
      const volunteer = await fastify.db.volunteerRepository.findOne({
        where: { id: volunteerId },
        relations: { person: true },
      });
      if (!volunteer) {
        throw new NotFoundError(`Volunteer (id:${volunteerId}) not found.`);
      }
      const to = volunteer.person?.email?.trim();
      if (!to) {
        throw new VolunteerEmailError({
          code: "no_email_address",
          message: "This volunteer has no email address.",
        });
      }
      if (
        opportunityId !== undefined &&
        !(await fastify.db.opportunityRepository.existsBy({
          id: opportunityId,
        }))
      ) {
        throw new NotFoundError(`Opportunity (id:${opportunityId}) not found.`);
      }

      const sentAt = new Date();
      const messageId = messageIdFor(emailFromNotify);
      const communication =
        await fastify.db.communicationRepository.manager.transaction(
          async (manager) => {
            await lockLiveVolunteer(manager, volunteerId);
            const saved = await manager.getRepository(Communication).save(
              new Communication({
                contactType: ContactType.TEXT_EMAIL,
                contactMethod: ContactMethodType.EMAIL,
                date: sentAt,
                userId: request.authUser!.id,
                volunteerId,
                opportunityId,
              }),
            );
            saved.email = await manager.getRepository(EmailMessage).save(
              new EmailMessage({
                communicationId: saved.id,
                direction: "sent",
                messageId,
                subject,
                text,
                fromAddress: emailFromNotify,
                toAddresses: [to],
                ccAddresses: [],
                mailbox: emailFromNotify,
                sentAt,
              }),
            );
            return saved;
          },
        );

      try {
        await fastify.notify.emailFreeText({
          from: emailFromNotify,
          to,
          subject,
          text,
          messageId,
        });
      } catch (err) {
        await fastify.db.communicationRepository.delete({
          id: communication.id,
        });
        logger.error(
          `free-text email to volunteer ${volunteerId} not sent: ${err instanceof Error ? err.name : "error"}`,
        );
        throw err;
      }

      return reply.status(201).send({
        message: `Email sent to volunteer_id:${volunteerId}`,
        data: dtoCommunication(communication),
      });
    },
  );
}
