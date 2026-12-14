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
import {
  emailErrorSummary,
  isPlainPersonName,
} from "../../utils/email-error-summary";
import { publicFormRateLimit } from "../../utils/login-rate-limit";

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

        // The form is public and the address unverified: a repeat submission
        // (a clone exists) or a name carrying links gets no email, so the
        // form can't be used to mail arbitrary content to arbitrary people.
        if (
          volunteer.person.email &&
          volunteerCloneIds.length === 0 &&
          isPlainPersonName(volunteer.person.name)
        ) {
          fastify.notify
            .emailRegistration({
              email: volunteer.person.email,
              name: volunteer.person.name,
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
