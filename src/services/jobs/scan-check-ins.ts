import { FastifyInstance } from "fastify";
import {
  CommunicationType,
  ContactMethodType,
  ContactType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import {
  And,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThan,
  MoreThanOrEqual,
  Not,
  Or,
} from "typeorm";
import Communication from "../../data/entity/communication.entity";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import { resolveNeed4deedAgentId } from "../../server/utils/data/need4deed-agent";
import { isHiddenFromStaff } from "../../server/utils/pii/volunteer-visibility";
import {
  addDays,
  berlinDateOf,
  berlinDayBoundaries,
  monthsAgo,
} from "./berlin-dates";
import { reportCronFailure } from "./report-cron-failure";

const JOB = "scanCheckIns";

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
  );

  let created = 0;
  for (const { type, months, status, from } of CHECK_INS) {
    const lastDay = dayMonthsBefore(months, today);
    const lastDayBefore = dayMonthsBefore(months, dayBefore(today));
    if (lastDay <= lastDayBefore) {
      continue;
    }
    const window =
      from === "matchedAt"
        ? And(
            MoreThan(endOfBerlinDay(lastDayBefore)),
            LessThanOrEqual(endOfBerlinDay(lastDay)),
          )
        : And(MoreThan(lastDayBefore), LessThanOrEqual(lastDay));
    let matches: OpportunityVolunteer[];
    try {
      matches = await fastify.db.opportunityVolunteerRepository.find({
        select: {
          id: true,
          opportunityId: true,
          volunteerId: true,
          matchedAt: true,
          startedOn: true,
          volunteer: { id: true, ownerAgentId: true },
          opportunity: { id: true },
        },
        relations: { volunteer: true, opportunity: true },
        where: {
          status,
          [from]: window,
          opportunity: { type: OpportunityType.REGULAR },
          volunteer: {
            statusEngagement: Or(
              IsNull(),
              Not(VolunteerStateEngagementType.INACTIVE),
            ),
          },
          ...(volunteerIds ? { volunteerId: In(volunteerIds) } : {}),
        },
        order: { id: "ASC" },
      });
    } catch (err) {
      await reportCronFailure(fastify, JOB, type, err);
      continue;
    }

    for (const match of matches) {
      if (isHiddenFromStaff(match.volunteer, { need4deedAgentId })) {
        continue;
      }
      try {
        const since =
          from === "matchedAt"
            ? match.matchedAt!
            : startOfBerlinDay(match.startedOn!);
        if (await createCheckIn(fastify, match, type, today, since)) {
          created++;
        }
      } catch (err) {
        await reportCronFailure(fastify, JOB, `match ${match.id}`, err);
      }
    }
  }
  fastify.log.info(`${JOB}: planned ${created} check-in(s)`);
  return created;
}

const localDay = (berlinDate: string) => new Date(`${berlinDate}T00:00:00`);

const ymd = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const dayMonthsBefore = (months: number, berlinDate: string) =>
  ymd(monthsAgo(months, localDay(berlinDate)));

const dayBefore = (berlinDate: string) =>
  ymd(addDays(localDay(berlinDate), -1));

const startOfBerlinDay = (berlinDate: string) =>
  berlinDayBoundaries(localDay(berlinDate)).startOfDay;

const endOfBerlinDay = (berlinDate: string) =>
  berlinDayBoundaries(localDay(berlinDate)).endOfDay;

async function createCheckIn(
  fastify: FastifyInstance,
  { volunteerId, opportunityId }: OpportunityVolunteer,
  communicationType: CommunicationType,
  today: string,
  since: Date,
): Promise<boolean> {
  const repository = fastify.db.communicationRepository;
  const exists = await repository.exists({
    where: {
      volunteerId,
      opportunityId,
      communicationType,
      date: MoreThanOrEqual(since),
    },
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
