import { OpportunityVolunteerStatusType } from "need4deed-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import OpportunityAuditLog from "../../../data/entity/opportunity/opportunity-audit-log.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import VolunteerAuditLog from "../../../data/entity/volunteer/volunteer-audit-log.entity";
import { BackfillVolunteerAuditLogOpportunityId1797371127148 } from "../../../data/migrations/1797371127148-backfill-volunteer-audit-log-opportunity-id";
import { randomNumericSuffix } from "../../random";
import { createOpportunity, createVolunteer } from "../match-fixtures";

describe("BackfillVolunteerAuditLogOpportunityId migration", () => {
  const suffix = randomNumericSuffix();
  let oppPass1: Opportunity;
  let oppPass2: Opportunity;
  let results: {
    pass1: number | null;
    pass2: number | null;
    deletedOpp: number | null;
    futureOpp: number | null;
  };

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const manager = queryRunner.manager;

      const volunteer = await createVolunteer(manager);
      oppPass1 = await createOpportunity(manager, `Backfill Pass1 ${suffix}`);
      const sharedTitle = `Backfill Shared Title ${suffix}`;
      oppPass2 = await createOpportunity(manager, sharedTitle);

      await manager.save(
        new OpportunityVolunteer({
          volunteerId: volunteer.id,
          opportunityId: oppPass2.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
      );

      const now = new Date();
      const afterOppCreated = new Date(oppPass2.createdAt.getTime() + 60_000);
      const beforeOppCreated = new Date(oppPass2.createdAt.getTime() - 60_000);

      await manager.save(
        new OpportunityAuditLog({
          opportunityId: oppPass1.id,
          type: "match-changed",
          detail: `Volunteer #${volunteer.id} linked as opp-matched.`,
          occurredAt: now,
        }),
      );

      const [pass1Log, pass2Log, deletedOppLog, futureOppLog] =
        await manager.save([
          new VolunteerAuditLog({
            volunteerId: volunteer.id,
            opportunityId: null,
            type: "opportunity_status_changed",
            detail: `Linked to opportunity "Renamed ${suffix}" as opp-matched.`,
            occurredAt: now,
          }),
          new VolunteerAuditLog({
            volunteerId: volunteer.id,
            opportunityId: null,
            type: "opportunity_status_changed",
            detail: `Linked to opportunity "${sharedTitle}" as opp-matched.`,
            occurredAt: afterOppCreated,
          }),
          new VolunteerAuditLog({
            volunteerId: volunteer.id,
            opportunityId: null,
            type: "opportunity_status_changed",
            detail: `Removed from opportunity "${sharedTitle}" (was opp-matched).`,
            occurredAt: afterOppCreated,
          }),
          new VolunteerAuditLog({
            volunteerId: volunteer.id,
            opportunityId: null,
            type: "opportunity_status_changed",
            detail: `Linked to opportunity "${sharedTitle}" as opp-matched.`,
            occurredAt: beforeOppCreated,
          }),
        ]);

      await new BackfillVolunteerAuditLogOpportunityId1797371127148().up(
        queryRunner,
      );

      const opportunityIdOf = async (id: number) =>
        (await manager.findOneByOrFail(VolunteerAuditLog, { id }))
          .opportunityId;

      results = {
        pass1: await opportunityIdOf(pass1Log.id),
        pass2: await opportunityIdOf(pass2Log.id),
        deletedOpp: await opportunityIdOf(deletedOppLog.id),
        futureOpp: await opportunityIdOf(futureOppLog.id),
      };
    } finally {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
    }
  });

  it("backfills rows matched by an opportunity_audit_log twin in pass 1", () => {
    expect(results.pass1).toBe(oppPass1.id);
  });

  it("backfills active-match title rows created before the audit entry in pass 2", () => {
    expect(results.pass2).toBe(oppPass2.id);
  });

  it("leaves deleted-opportunity removal entries NULL even when another matched opportunity shares the title", () => {
    expect(results.deletedOpp).toBeNull();
  });

  it("leaves entries older than the candidate opportunity's created_at NULL", () => {
    expect(results.futureOpp).toBeNull();
  });
});
