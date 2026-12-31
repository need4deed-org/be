import { FastifyInstance } from "fastify";
import {
  CommunicationType,
  ContactMethodType,
  ContactType,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import { And, In, LessThanOrEqual, MoreThan } from "typeorm";
import Communication from "../../data/entity/communication.entity";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import { resolveNeed4deedAgentId } from "../../server/utils/data/need4deed-agent";
import { isHiddenFromStaff } from "../../server/utils/pii/volunteer-visibility";
import { addDays, berlinDateOf, monthsAgo } from "./berlin-dates";
import { reportCronFailure } from "./report-cron-failure";

const JOB = "scanCheckIns";
const CATCH_UP_DAYS = 7;

const CHECK_INS = [
  {
    type: CommunicationType.CHECK_IN_1M,
    months: 1,
    status: OpportunityVolunteerStatusType.MATCHED,
    from: "matchedAt",
  },
  {
    type: CommunicationType.CHECK_IN_3M,
    months: 3,
    status: OpportunityVolunteerStatusType.ACTIVE,
    from: "startedOn",
  },
  {
    type: CommunicationType.CHECK_IN_6M,
    months: 6,
    status: OpportunityVolunteerStatusType.ACTIVE,
    from: "startedOn",
  },
] as const;

export async function scanCheckIns(
  fastify: FastifyInstance,
  now: Date = new Date(),
  volunteerIds?: number[],
): Promise<number> {
  const today = berlinDateOf(now);
  const need4deedAgentId = await resolveNeed4deedAgentId(
    fastify.db.opportunityVolunteerRepository.manager,
  ).catch(() => null);

  let created = 0;
  for (const { type, months, status, from } of CHECK_INS) {
    const due = monthsAgo(months, now);
    const earliest = monthsAgo(months, addDays(now, -CATCH_UP_DAYS));
    const window =
      from === "matchedAt"
        ? And(MoreThan(earliest), LessThanOrEqual(due))
        : And(
            MoreThan(berlinDateOf(earliest)),
            LessThanOrEqual(berlinDateOf(due)),
          );
    const matches = await fastify.db.opportunityVolunteerRepository.find({
      select: {
        id: true,
        opportunityId: true,
        volunteerId: true,
        volunteer: { id: true, ownerAgentId: true },
      },
      relations: { volunteer: true },
      where: {
        status,
        [from]: window,
        ...(volunteerIds ? { volunteerId: In(volunteerIds) } : {}),
      },
      order: { id: "ASC" },
    });

    for (const match of matches) {
      if (isHiddenFromStaff(match.volunteer, { need4deedAgentId })) {
        continue;
      }
      try {
        if (await createCheckIn(fastify, match, type, today)) {
          created++;
        }
      } catch (err) {
        await reportCronFailure(fastify, JOB, `match ${match.id}`, err);
      }
    }
  }
  return created;
}

async function createCheckIn(
  fastify: FastifyInstance,
  { volunteerId, opportunityId }: OpportunityVolunteer,
  communicationType: CommunicationType,
  today: string,
): Promise<boolean> {
  const repository = fastify.db.communicationRepository;
  const exists = await repository.exists({
    where: { volunteerId, opportunityId, communicationType },
  });
  if (exists) {
    return false;
  }
  await repository.save(
    new Communication({
      volunteerId,
      opportunityId,
      communicationType,
      contactType: ContactType.CALL,
      contactMethod: ContactMethodType.PHONE,
      remindOn: today,
    }),
  );
  return true;
}
