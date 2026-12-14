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
import { publicFormRateLimit } from "../../utils/login-rate-limit";
import {
  emailErrorSummary,
  isKnownVolunteerEmail,
  plainPersonNameOrGeneric,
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

      // Looked up before the insert: concurrent double-submits must not each
      // see the other as a repeat and leave the volunteer without an email.
      const sendConfirmation =
        !!volunteer.person.email &&
        !(await isKnownVolunteerEmail(
          fastify.db.volunteerRepository.manager,
          volunteer.person.email,
        ));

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

        // The form is public and the address unverified: a known volunteer
        // gets no repeat email, and only a plain name is echoed back, so the
        // form can't carry arbitrary text to arbitrary inboxes.
        if (sendConfirmation && volunteer.person.email) {
          fastify.notify
            .emailRegistration({
              email: volunteer.person.email,
              name: plainPersonNameOrGeneric(volunteer.person.name),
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
