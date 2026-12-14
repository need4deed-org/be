import {
  FastifyContextConfig,
  FastifyInstance,
  FastifyPluginOptions,
} from "fastify";
import {
  OpportunityVolunteerStatusType,
  VolunteerLegacyFormData,
} from "need4deed-sdk";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import logger from "../../../logger";
import {
  leadFromParser,
  parseFormData,
  volunteerFormParser,
} from "../../../services";
import {
  getVolunteerClones,
  getVolunteerFormData,
  getVolunteerNotificationText,
  writeVolunteerLegacy,
} from "../../utils";
import { findVolunteerIdByEmail } from "../../utils/data/find-volunteer-id-by-email";
import { publicFormRateLimit } from "../../utils/login-rate-limit";
import {
  emailErrorSummary,
  greetingName,
  normalizedSingleEmail,
} from "../../utils/registration-email";

export default async function volunteerLegacyRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  fastify.post<{ Querystring: { id: number }; Body: VolunteerLegacyFormData }>(
    "/",
    {
      config: {
        public: true,
        rateLimit: publicFormRateLimit("volunteer-legacy"),
      } as FastifyContextConfig,
    },
    async (request, reply) => {
      const volunteerFormData = await getVolunteerFormData(request.body);

      const volunteer = await parseFormData(
        volunteerFormData,
        volunteerFormParser,
      );

      const leads = await parseFormData(
        volunteerFormData.leadFrom as string[],
        leadFromParser,
      );

      // Public form, unverified address: email only a single valid address
      // that isn't a known volunteer yet. Looked up before the insert: two
      // concurrent submits may both get the email, but never neither (after
      // the insert each would see the other). A failed lookup skips the
      // email, never the registration.
      const confirmationEmail = normalizedSingleEmail(volunteer.person.email);
      const sendConfirmation =
        !!confirmationEmail &&
        (await findVolunteerIdByEmail(
          fastify.db.volunteerRepository,
          confirmationEmail,
        ).catch((error) => {
          logger.warn(
            `Known-volunteer lookup failed, skipping the confirmation email: ${emailErrorSummary(error)}`,
          );
          return -1;
        })) === null;

      volunteer.isLeadFromStatisticsEligible = true;
      const id = await writeVolunteerLegacy(
        volunteer,
        undefined,
        undefined,
        leads,
      );
      if (id) {
        if (request.body.origin_opportunity) {
          const opportunityVolunteerRepository =
            fastify.db.opportunityVolunteerRepository;
          const opportunityVolunteer = new OpportunityVolunteer({
            volunteerId: id,
            opportunityId: request.body.origin_opportunity,
            status: OpportunityVolunteerStatusType.PENDING,
          });

          await opportunityVolunteerRepository.save(opportunityVolunteer);
        }
      }

      const volunteerCloneIds = await getVolunteerClones({
        id,
        email: volunteer.person.email,
        phone: volunteer.person.phone,
      });

      const opportunityMessage = request.body.origin_opportunity
        ? ` with opportunity id:${request.body.origin_opportunity}`
        : "";

      if (id) {
        fastify.notify.arrival(
          getVolunteerNotificationText(
            volunteer.person.email || "No email",
            volunteer.person.name,
            volunteerCloneIds,
          ),
        );

        if (sendConfirmation && confirmationEmail) {
          fastify.notify
            .emailRegistration({
              email: confirmationEmail,
              name: greetingName(volunteer.person.name),
            })
            .catch((error) => {
              logger.warn(
                `Registration confirmation email failed for volunteer ${id}: ${emailErrorSummary(error)}`,
              );
            });
        }
      }

      return reply.status(200).send({
        message: `Volunteer has been created.${opportunityMessage}`,
        data: { id },
      });
    },
  );
}
