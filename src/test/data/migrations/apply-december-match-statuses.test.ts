import {
  OpportunityVolunteerStatusType,
  UserRole,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { In, QueryRunner } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dataSource } from "../../../data/data-source";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import User from "../../../data/entity/user.entity";
import VolunteerAuditLog from "../../../data/entity/volunteer/volunteer-audit-log.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { ApplyDecemberMatchStatuses1797415160234 } from "../../../data/migrations/1797415160234-apply-december-match-statuses";
import {
  applyDatedMatchChanges,
  DatedMatchChange,
} from "../../../data/utils/legacy-match-changes";
import { randomNumericSuffix } from "../../random";
import { createOpportunity, createVolunteer } from "../match-fixtures";

const { PENDING, MATCHED, ACTIVE, PAST } = OpportunityVolunteerStatusType;

describe("applyDatedMatchChanges", () => {
  const suffix = randomNumericSuffix();
  let queryRunner: QueryRunner;
  let volunteer: Volunteer;
  let returning: Volunteer;
  let leaving: Volunteer;
  let away: Volunteer;
  let erased: Volunteer;
  let toPast: Opportunity;
  let toMatched: Opportunity;
  let newLink: Opportunity;
  let linkedSince: Opportunity;
  let stillActive: Opportunity;
  let mismatched: Opportunity;
  let backToActive: Opportunity;
  let activeToPast: Opportunity;
  let alreadyActive: Opportunity;
  let awayActive: Opportunity;
  let erasedNew: Opportunity;
  let erasedOld: Opportunity;
  let matchLogsBefore: number;
  let engagementLogsBefore: number;
  let result: { created: number; changed: number; skipped: string[] };

  const link = (v: Volunteer, opportunity: Opportunity) =>
    queryRunner.manager.findOneByOrFail(OpportunityVolunteer, {
      volunteerId: v.id,
      opportunityId: opportunity.id,
    });
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const countAuditLogs = (type: VolunteerAuditLog["type"]) =>
    queryRunner.manager.countBy(VolunteerAuditLog, {
      volunteerId: In([volunteer.id, returning.id, leaving.id]),
      type,
    });

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    const manager = queryRunner.manager;

    volunteer = await createVolunteer(manager);
    returning = await createVolunteer(manager, {
      statusEngagement: VolunteerStateEngagementType.AVAILABLE,
    });
    leaving = await createVolunteer(manager);
    away = await createVolunteer(manager);
    erased = await createVolunteer(manager);
    erasedOld = await createOpportunity(
      manager,
      `December erased old ${suffix}`,
    );
    await manager.save(
      new OpportunityVolunteer({
        volunteerId: erased.id,
        opportunityId: erasedOld.id,
        status: MATCHED,
      }),
    );
    await manager.save(
      new User({
        email: `december-erased-${suffix}@example.org`,
        password: "x",
        role: UserRole.VOLUNTEER,
        personId: erased.personId,
        isActive: false,
        deactivatedAt: new Date(),
      }),
    );
    const opportunity = (name: string) =>
      createOpportunity(manager, `December ${name} ${suffix}`);
    toPast = await opportunity("past");
    toMatched = await opportunity("matched");
    newLink = await opportunity("new");
    linkedSince = await opportunity("linked since");
    stillActive = await opportunity("still active");
    mismatched = await opportunity("mismatch");
    backToActive = await opportunity("back to active");
    activeToPast = await opportunity("active to past");
    alreadyActive = await opportunity("already active");
    awayActive = await opportunity("away active");
    erasedNew = await opportunity("erased new");

    const links: [Volunteer, Opportunity, OpportunityVolunteerStatusType][] = [
      [volunteer, toPast, PENDING],
      [volunteer, toMatched, PENDING],
      [volunteer, linkedSince, PENDING],
      [volunteer, stillActive, ACTIVE],
      [volunteer, mismatched, MATCHED],
      [returning, backToActive, PAST],
      [leaving, activeToPast, ACTIVE],
      [volunteer, alreadyActive, ACTIVE],
      [away, awayActive, ACTIVE],
    ];
    for (const [v, o, status] of links) {
      await manager.save(
        new OpportunityVolunteer({
          volunteerId: v.id,
          opportunityId: o.id,
          status,
        }),
      );
    }
    await manager.update(Volunteer, away.id, {
      statusEngagement: VolunteerStateEngagementType.TEMP_UNAVAILABLE,
    });
    matchLogsBefore = await countAuditLogs("opportunity_status_changed");
    engagementLogsBefore = await countAuditLogs("availability_changed");

    const changes: DatedMatchChange[] = [
      [volunteer.id, toPast.id, PENDING, PAST, "2025-08-12", "2025-08-14"],
      [volunteer.id, toMatched.id, PENDING, MATCHED, "2024-05-08", null],
      [volunteer.id, newLink.id, null, MATCHED, "2025-05-27", null],
      [volunteer.id, linkedSince.id, null, PAST, null, "2025-11-25"],
      [volunteer.id, stillActive.id, ACTIVE, ACTIVE, null, "2024-01-01"],
      [volunteer.id, mismatched.id, PENDING, PAST, null, "2025-01-01"],
      [volunteer.id, 0, PENDING, PAST, null, "2025-01-01"],
      [returning.id, backToActive.id, PAST, ACTIVE, null, "2025-01-21"],
      [leaving.id, activeToPast.id, ACTIVE, PAST, null, "2026-08-10"],
      [volunteer.id, alreadyActive.id, null, MATCHED, "2025-03-18", null],
      [away.id, awayActive.id, ACTIVE, ACTIVE, null, "2025-06-01"],
      [erased.id, erasedNew.id, null, MATCHED, "2026-09-18", null],
      [erased.id, erasedOld.id, MATCHED, PAST, null, "2026-09-29"],
    ];
    result = await applyDatedMatchChanges(queryRunner, changes);
  });

  afterAll(async () => {
    await queryRunner.rollbackTransaction();
    await queryRunner.release();
  });

  it("dates a past row by its match and past dates", async () => {
    const row = await link(volunteer, toPast);
    expect(row.status).toBe(PAST);
    expect(day(row.createdAt)).toBe("2025-08-12");
    expect(day(row.updatedAt)).toBe("2025-08-14");
  });

  it("dates a matched row by its match date", async () => {
    const row = await link(volunteer, toMatched);
    expect(row.status).toBe(MATCHED);
    expect(day(row.createdAt)).toBe("2024-05-08");
    expect(day(row.updatedAt)).toBe("2024-05-08");
  });

  it("creates a missing link with the listed status and date", async () => {
    const row = await link(volunteer, newLink);
    expect(row.status).toBe(MATCHED);
    expect(day(row.createdAt)).toBe("2025-05-27");
    expect(result.created).toBe(1);
  });

  it("updates a link that appeared since the list was made", async () => {
    const row = await link(volunteer, linkedSince);
    expect(row.status).toBe(PAST);
    expect(day(row.updatedAt)).toBe("2025-11-25");
  });

  it("only sets the date when the status stays", async () => {
    const row = await link(volunteer, stillActive);
    expect(row.status).toBe(ACTIVE);
    expect(day(row.createdAt)).toBe("2024-01-01");
    expect(day(row.updatedAt)).toBe("2024-01-01");
  });

  it("skips rows whose status doesn't match, and missing rows", async () => {
    expect((await link(volunteer, mismatched)).status).toBe(MATCHED);
    expect(result.changed).toBe(8);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        `${volunteer.id}/${mismatched.id}:${MATCHED}`,
        `${volunteer.id}/0:missing`,
        `${volunteer.id}/${alreadyActive.id}:${ACTIVE}`,
        `${erased.id}/${erasedNew.id}:deactivated`,
      ]),
    );
    expect(result.skipped).toHaveLength(4);
  });

  it("leaves a link that moved on since the list was made", async () => {
    const row = await link(volunteer, alreadyActive);
    expect(row.status).toBe(ACTIVE);
  });

  it("does not create links for deactivated volunteers", async () => {
    expect(
      await queryRunner.manager.findOneBy(OpportunityVolunteer, {
        volunteerId: erased.id,
        opportunityId: erasedNew.id,
      }),
    ).toBeNull();
  });

  it("still closes a deactivated volunteer's open match", async () => {
    expect((await link(erased, erasedOld)).status).toBe(PAST);
  });

  it("keeps a hand-set engagement when the row only fixes a date", async () => {
    const updated = await queryRunner.manager.findOneByOrFail(Volunteer, {
      id: away.id,
    });
    expect(updated.statusEngagement).toBe(
      VolunteerStateEngagementType.TEMP_UNAVAILABLE,
    );
  });

  it("makes a volunteer with a new active match Active", async () => {
    const updated = await queryRunner.manager.findOneByOrFail(Volunteer, {
      id: returning.id,
    });
    expect(updated.statusEngagement).toBe(VolunteerStateEngagementType.ACTIVE);
  });

  it("makes a volunteer without an active match Available", async () => {
    const updated = await queryRunner.manager.findOneByOrFail(Volunteer, {
      id: leaving.id,
    });
    expect(updated.statusEngagement).toBe(
      VolunteerStateEngagementType.AVAILABLE,
    );
  });

  it("writes no match activity-log entries", async () => {
    expect(await countAuditLogs("opportunity_status_changed")).toBe(
      matchLogsBefore,
    );
  });

  it("logs the engagement changes it makes", async () => {
    expect(await countAuditLogs("availability_changed")).toBe(
      engagementLogsBefore + 2,
    );
  });

  it("does not touch the database outside prod", async () => {
    const query = vi.fn();
    const runner = {
      query,
      connection: { logger: { log: vi.fn() } },
    } as unknown as QueryRunner;

    await new ApplyDecemberMatchStatuses1797415160234().up(runner);

    expect(query).not.toHaveBeenCalled();
  });
});

describe("applyDatedMatchChanges on the schema of its migration", () => {
  const suffix = randomNumericSuffix();
  let queryRunner: QueryRunner;
  let volunteer: Volunteer;
  let opportunity: Opportunity;

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    const manager = queryRunner.manager;

    volunteer = await createVolunteer(manager, {
      statusEngagement: VolunteerStateEngagementType.AVAILABLE,
    });
    opportunity = await createOpportunity(
      manager,
      `December old schema ${suffix}`,
    );
    await manager.save(
      new OpportunityVolunteer({
        volunteerId: volunteer.id,
        opportunityId: opportunity.id,
        status: PENDING,
      }),
    );
  });

  afterAll(async () => {
    if (queryRunner?.isTransactionActive) {
      await queryRunner.rollbackTransaction();
    }
    await queryRunner?.release();
  });

  it("logs the engagement change without the later audit-log match column", async () => {
    let rows: { detail: string }[];
    // The dropped column locks the shared table, so roll back right away.
    try {
      await queryRunner.query(`SET LOCAL lock_timeout = '2s'`);
      await queryRunner.query(
        `ALTER TABLE "volunteer_audit_log" DROP COLUMN "match"`,
      );
      await applyDatedMatchChanges(queryRunner, [
        [volunteer.id, opportunity.id, PENDING, ACTIVE, null, "2026-01-01"],
      ]);
      rows = await queryRunner.query(
        `SELECT detail FROM "volunteer_audit_log"
          WHERE volunteer_id = $1 AND type = 'availability_changed'`,
        [volunteer.id],
      );
    } finally {
      await queryRunner.rollbackTransaction();
    }

    expect(rows).toEqual([
      {
        detail: `Status changed from ${VolunteerStateEngagementType.AVAILABLE} to ${VolunteerStateEngagementType.ACTIVE}.`,
      },
    ]);
  });
});
