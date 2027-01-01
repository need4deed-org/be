import {
  ActivityLogSource,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import {
  EntityManager,
  EntitySubscriberInterface,
  EventSubscriber,
  InsertEvent,
  QueryRunner,
  RemoveEvent,
  UpdateEvent,
} from "typeorm";
import { DeactivatedVolunteerError } from "../../config/error";
import {
  berlinDateOf,
  shiftBerlinDate,
} from "../../services/jobs/berlin-dates";
import OpportunityVolunteer from "../entity/m2m/opportunity-volunteer";
import Opportunity from "../entity/opportunity/opportunity.entity";
import Volunteer from "../entity/volunteer/volunteer.entity";

// Recomputes Volunteer/Opportunity.statusMatch whenever a link is saved or
// removed. Runs on the event's EntityManager, i.e. inside the save's own
// transaction, and is awaited — so the recompute sees the row just written and
// a failure surfaces to the caller (be#1106). Entity listeners can't do this:
// they get no manager, so they had to read via a separate connection before
// the transaction committed.
//
// Before the link row is written, its parent rows are locked: opportunities
// then volunteers, each by ascending id, covering both the old and the new
// parents when an update moves the link. Every link write therefore takes its
// locks in the order opportunity → volunteer → link, and the recompute only
// touches rows already held. applyOnetimerTransition also locks the
// opportunity before its links, so the two queue on the opportunity instead of
// deadlocking (link held by one, opportunity by the other). FOR NO KEY UPDATE
// is the lock the recompute's UPDATE takes anyway, so it doesn't conflict with
// the KEY SHARE locks of foreign-key checks.
//
// Not fired by repository.delete()/update() (no entity loaded) — callers using
// those must call updateVolunteerMatching/updateOpportunityMatching themselves.
@EventSubscriber()
export class OpportunityVolunteerSubscriber
  implements EntitySubscriberInterface<OpportunityVolunteer>
{
  listenTo() {
    return OpportunityVolunteer;
  }

  async beforeInsert(event: InsertEvent<OpportunityVolunteer>) {
    await stampLifecycleDates(
      event.manager,
      event.entity,
      undefined,
      savedAt(event.queryRunner),
    );
    await lockParents(event, parentIds(event.entity));
    await rejectDeactivatedVolunteer(event.manager, undefined, event.entity);
  }

  async beforeUpdate(event: UpdateEvent<OpportunityVolunteer>) {
    const after = event.entity as Partial<OpportunityVolunteer> | undefined;
    await lockParents(event, parentIds(event.databaseEntity, after));
    if (event.databaseEntity) {
      const current = await event.manager.findOne(OpportunityVolunteer, {
        select: {
          id: true,
          status: true,
          volunteerId: true,
          opportunityId: true,
          matchedAt: true,
          startedOn: true,
          endedOn: true,
          countedThrough: true,
        },
        where: { id: event.databaseEntity.id },
      });
      await stampLifecycleDates(
        event.manager,
        after,
        current ?? event.databaseEntity,
        savedAt(event.queryRunner),
      );
      await rejectDeactivatedVolunteer(
        event.manager,
        current ?? event.databaseEntity,
        after,
      );
    }
  }

  beforeRemove(event: RemoveEvent<OpportunityVolunteer>) {
    return lockParents(event, parentIds(event.databaseEntity, event.entity));
  }

  async afterInsert(event: InsertEvent<OpportunityVolunteer>) {
    await recompute(event.manager, parentIds(event.entity));
    await logChange(event, undefined, event.entity);
    await syncEngagement(event.manager, undefined, event.entity);
    await recordMatch(event.manager, event.entity);
  }

  async afterUpdate(event: UpdateEvent<OpportunityVolunteer>) {
    await recompute(
      event.manager,
      parentIds(event.databaseEntity, event.entity ?? undefined),
    );
    if (event.databaseEntity) {
      const after = event.entity as Partial<OpportunityVolunteer> | undefined;
      await logChange(event, event.databaseEntity, after);
      await syncEngagement(event.manager, event.databaseEntity, after);
      await recordMatch(event.manager, { ...event.databaseEntity, ...after });
    }
  }

  async afterRemove(event: RemoveEvent<OpportunityVolunteer>) {
    await recompute(
      event.manager,
      parentIds(event.databaseEntity, event.entity),
    );
    await syncEngagement(
      event.manager,
      event.databaseEntity ?? event.entity,
      undefined,
    );
  }
}

export interface ParentIds {
  opportunityIds: number[];
  volunteerIds: number[];
}

// Distinct, ascending parent ids of the given link states (old and new).
function parentIds(
  ...links: (Partial<OpportunityVolunteer> | undefined)[]
): ParentIds {
  const ids = (key: "opportunityId" | "volunteerId") =>
    [...new Set(links.map((link) => link?.[key]).filter((id) => !!id))].sort(
      (a, b) => (a as number) - (b as number),
    ) as number[];

  return {
    opportunityIds: ids("opportunityId"),
    volunteerIds: ids("volunteerId"),
  };
}

export async function lockParents(
  {
    manager,
    queryRunner,
  }: { manager: EntityManager; queryRunner: QueryRunner },
  { opportunityIds, volunteerIds }: ParentIds,
): Promise<void> {
  // Row locks only last until the transaction ends; outside one (e.g. a save
  // with { transaction: false }) there is nothing to order.
  if (!queryRunner.isTransactionActive) {
    return;
  }

  const lock = (entity: typeof Opportunity | typeof Volunteer, id: number) =>
    manager
      .createQueryBuilder(entity, "parent")
      .select("parent.id")
      .where("parent.id = :id", { id })
      .setLock("for_no_key_update")
      .getRawOne();

  for (const id of opportunityIds) {
    await lock(Opportunity, id);
  }
  for (const id of volunteerIds) {
    await lock(Volunteer, id);
  }
}

async function rejectDeactivatedVolunteer(
  manager: EntityManager,
  before: Partial<OpportunityVolunteer> | undefined,
  after: Partial<OpportunityVolunteer> | undefined,
): Promise<void> {
  const volunteerId = after?.volunteerId ?? before?.volunteerId;
  const status = after?.status ?? before?.status;
  if (!volunteerId || status === OpportunityVolunteerStatusType.PAST) {
    return;
  }
  const opensLink =
    !before ||
    before.status === OpportunityVolunteerStatusType.PAST ||
    isRepointed(before, after) ||
    (after?.status !== undefined &&
      after.status !== before.status &&
      (before.status === OpportunityVolunteerStatusType.PENDING ||
        after.status === OpportunityVolunteerStatusType.PENDING));
  if (!opensLink) {
    return;
  }
  const { isVolunteerDeactivated } = await import(
    "../../server/utils/data/is-volunteer-deactivated"
  );
  if (await isVolunteerDeactivated(manager, volunteerId)) {
    throw new DeactivatedVolunteerError();
  }
}

async function recompute(
  manager: EntityManager,
  { opportunityIds, volunteerIds }: ParentIds,
): Promise<void> {
  // Dynamic import: ../utils imports data-source, which registers this
  // subscriber.
  const { updateVolunteerMatching, updateOpportunityMatching } = await import(
    "../utils"
  );
  for (const id of volunteerIds) {
    await updateVolunteerMatching(id, manager);
  }
  for (const id of opportunityIds) {
    await updateOpportunityMatching(id, manager);
  }
}

// A coordinator can re-point a link to another volunteer or opportunity; to
// the volunteers involved that is a removal plus a new link.
function isRepointed(
  before: Partial<OpportunityVolunteer> | undefined,
  after: Partial<OpportunityVolunteer> | undefined,
): boolean {
  return Boolean(
    before &&
      after &&
      ((after.volunteerId !== undefined &&
        after.volunteerId !== before.volunteerId) ||
        (after.opportunityId !== undefined &&
          after.opportunityId !== before.opportunityId)),
  );
}

// Writes the volunteer activity-log entries for a created, changed or
// re-pointed link. Routes pass the acting user as the save's `data.actorUserId`.
async function logChange(
  {
    manager,
    queryRunner,
  }: { manager: EntityManager; queryRunner: QueryRunner },
  before: Partial<OpportunityVolunteer> | undefined,
  after: Partial<OpportunityVolunteer> | undefined,
): Promise<void> {
  const actorUserId = (queryRunner.data as { actorUserId?: number } | undefined)
    ?.actorUserId;
  const { logMatchChangeSafely } = await import("../utils");
  const entry = (
    link: Partial<OpportunityVolunteer> | undefined,
    from: OpportunityVolunteer["status"] | undefined,
    to: OpportunityVolunteer["status"] | undefined,
  ) =>
    link?.volunteerId && link.opportunityId
      ? logMatchChangeSafely(manager, {
          volunteerId: link.volunteerId,
          opportunityId: link.opportunityId,
          from,
          to,
          actorUserId,
          title: link.opportunity?.title,
        })
      : undefined;

  if (isRepointed(before, after)) {
    await entry(before, before?.status, undefined);
    await entry(
      { ...before, ...after },
      undefined,
      after?.status ?? before?.status,
    );
    return;
  }
  if (after?.status !== undefined) {
    await entry({ ...before, ...after }, before?.status, after.status);
  }
}

async function recordMatch(
  manager: EntityManager,
  link: Partial<OpportunityVolunteer> | undefined,
): Promise<void> {
  const { MATCHED_VOLUNTEER_STATUSES } = await import(
    "../../server/utils/data/no-match-found"
  );
  if (
    !link?.id ||
    !link.status ||
    !MATCHED_VOLUNTEER_STATUSES.includes(link.status)
  ) {
    return;
  }
  const { recordMatchEvents } = await import(
    "../../server/utils/data/record-statistics-events"
  );
  await recordMatchEvents(manager, new Date(), [link.id]);
}

async function syncEngagement(
  manager: EntityManager,
  before: Partial<OpportunityVolunteer> | undefined,
  after: Partial<OpportunityVolunteer> | undefined,
): Promise<void> {
  const { syncEngagementForMatchChange } = await import(
    "../../server/utils/data/sync-volunteer-engagement"
  );
  if (isRepointed(before, after)) {
    if (before?.volunteerId) {
      await syncEngagementForMatchChange(
        manager,
        before.volunteerId,
        before.status,
        undefined,
      );
    }
    const volunteerId = after?.volunteerId ?? before?.volunteerId;
    if (volunteerId) {
      await syncEngagementForMatchChange(
        manager,
        volunteerId,
        undefined,
        after?.status ?? before?.status,
      );
    }
    return;
  }
  const volunteerId = after?.volunteerId ?? before?.volunteerId;
  if (!volunteerId) {
    return;
  }
  await syncEngagementForMatchChange(
    manager,
    volunteerId,
    before?.status,
    after?.status,
  );
}

const MATCHED_STATUSES = [
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
  OpportunityVolunteerStatusType.PAST,
];

const NOT_STARTED_STATUSES = [
  OpportunityVolunteerStatusType.PENDING,
  OpportunityVolunteerStatusType.MATCHED,
];

async function stampLifecycleDates(
  manager: EntityManager,
  link: Partial<OpportunityVolunteer> | undefined,
  before?: Partial<OpportunityVolunteer>,
  now: Date = new Date(),
): Promise<void> {
  if (!link?.status || link.status === before?.status) {
    return;
  }
  const isSet = (key: "matchedAt" | "startedOn" | "endedOn") =>
    Boolean(link[key] ?? before?.[key]);
  if (MATCHED_STATUSES.includes(link.status) && !isSet("matchedAt")) {
    link.matchedAt = now;
  }
  if (link.status === OpportunityVolunteerStatusType.ACTIVE) {
    const today = berlinDateOf(now);
    const currentStart = link.startedOn ?? before?.startedOn;
    if (!currentStart || currentStart > today) {
      link.startedOn = today;
    }
    const endedOn = link.endedOn === undefined ? before?.endedOn : link.endedOn;
    if (before && endedOn && endedOn === before.endedOn && endedOn <= today) {
      link.endedOn = null;
    }
    const yesterday = shiftBerlinDate(today, -1);
    if (before?.id && before.status === OpportunityVolunteerStatusType.PAST) {
      const { countMatchHours } = await import(
        "../../server/utils/data/count-match-hours"
      );
      await countMatchHours(manager, before.id, { yesterday, now });
    }
    link.countedThrough = yesterday;
  }
  const startedOn = link.startedOn ?? before?.startedOn;
  const plannedEnd = link.endedOn ?? before?.endedOn;
  if (
    link.status === OpportunityVolunteerStatusType.PAST &&
    startedOn &&
    startedOn <= berlinDateOf(now) &&
    (!plannedEnd || plannedEnd > berlinDateOf(now))
  ) {
    link.endedOn = berlinDateOf(now);
  }
  if (
    link.status === OpportunityVolunteerStatusType.PAST &&
    before?.status &&
    NOT_STARTED_STATUSES.includes(before.status)
  ) {
    link.countedThrough =
      link.endedOn ?? before.endedOn ?? shiftBerlinDate(berlinDateOf(now), -1);
  }
  if (link.status === OpportunityVolunteerStatusType.PENDING) {
    link.matchedAt = null;
  }
  const neverStarted =
    link.status === OpportunityVolunteerStatusType.PAST &&
    startedOn &&
    startedOn > berlinDateOf(now);
  if (neverStarted && (await hasCountedHours(manager, before?.id, true))) {
    link.countedThrough = link.endedOn ?? before?.endedOn ?? startedOn;
  } else if (
    isSet("startedOn") &&
    (neverStarted ||
      (NOT_STARTED_STATUSES.includes(link.status) &&
        !(await hasCountedHours(manager, before?.id))))
  ) {
    link.startedOn = null;
    link.endedOn = null;
    link.countedThrough = null;
  }
}

async function hasCountedHours(
  manager: EntityManager,
  opportunityVolunteerId: number | undefined,
  anySource = false,
): Promise<boolean> {
  if (!opportunityVolunteerId) {
    return false;
  }
  const { default: ActivityLog } = await import(
    "../entity/m2m/activity-log.entity"
  );
  return manager.exists(ActivityLog, {
    where: {
      opportunityVolunteerId,
      ...(anySource ? {} : { source: ActivityLogSource.SCHEDULE }),
    },
  });
}

const savedAt = (queryRunner: QueryRunner) =>
  (queryRunner.data as { now?: Date } | undefined)?.now ?? new Date();
