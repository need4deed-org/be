import { VolunteerAuditLogType } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import Agent from "../../../data/entity/opportunity/agent.entity";
import VolunteerAuditLog from "../../../data/entity/volunteer/volunteer-audit-log.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";

export async function connectVolunteerToAgent(
  manager: EntityManager,
  volunteerId: number,
  agent: Pick<Agent, "id" | "title">,
  actorUserId: number,
): Promise<boolean> {
  return manager.transaction(async (tx) => {
    const owned = await tx.existsBy(Volunteer, {
      id: volunteerId,
      ownerAgentId: agent.id,
    });
    if (owned) {
      return false;
    }
    const inserted: unknown[] = await tx.query(
      `INSERT INTO "public"."volunteer_agent_link" (volunteer_id, agent_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING
       RETURNING volunteer_id`,
      [volunteerId, agent.id],
    );
    if (!inserted.length) {
      return false;
    }
    await tx.insert(
      VolunteerAuditLog,
      new VolunteerAuditLog({
        volunteerId,
        type: VolunteerAuditLogType.AGENT_LINKED,
        detail: `Connected to ${agent.title} (id:${agent.id}) through its registration link.`,
        actorUserId,
        occurredAt: new Date(),
      }),
    );
    return true;
  });
}
