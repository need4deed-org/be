import { FastifyInstance } from "fastify";
import {
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { And, LessThan, MoreThanOrEqual } from "typeorm";
import { resolveNeed4deedAgentId } from "../../server/utils/data/need4deed-agent";
import { isHiddenFromStaff } from "../../server/utils/pii/volunteer-visibility";
import { crossedMonthsAgo } from "./berlin-dates";
import { reportCronFailure } from "./report-cron-failure";

export async function scanPostMatchCheckup(
  fastify: FastifyInstance,
  now: Date = new Date(),
): Promise<void> {
  const { from, to } = crossedMonthsAgo(2, now);

  const ovs = await fastify.db.opportunityVolunteerRepository.find({
    where: {
      status: OpportunityVolunteerStatusType.MATCHED,
      updatedAt: And(MoreThanOrEqual(from), LessThan(to)),
      volunteer: { statusEngagement: VolunteerStateEngagementType.AVAILABLE },
    },
    relations: ["volunteer.person", "volunteer.person.users"],
  });

  const need4deedAgentId = await resolveNeed4deedAgentId(
    fastify.db.opportunityVolunteerRepository.manager,
  ).catch(() => null);
  const need4deedsOwn = ovs.filter(
    ({ volunteer }) => !isHiddenFromStaff(volunteer, { need4deedAgentId }),
  );

  for (const ov of need4deedsOwn) {
    try {
      await fastify.cronNotify.emailPostMatchCheckup(ov);
    } catch (err) {
      await reportCronFailure(
        fastify,
        "scanPostMatchCheckup",
        `match ${ov.id}`,
        err,
      );
    }
  }
}
