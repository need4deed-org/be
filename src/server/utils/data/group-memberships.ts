import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  ApiGroupMembershipSummary,
} from "need4deed-sdk";
import { EntityManager } from "typeorm";

const GROUP_AGENT_JOIN = `agent a
  ON vg.agent_id = a.id
  OR (vg.organization_id IS NOT NULL AND vg.organization_id = a.organization_id)`;

export async function getGroupMemberships(
  manager: EntityManager,
  personId: number,
): Promise<ApiGroupMembershipSummary[]> {
  const rows: {
    group_id: number;
    group_title: string;
    is_manager: boolean;
    agent_ids: number[];
  }[] = await manager.query(
    `WITH mine AS (
       SELECT vg.id AS group_id, bool_or(ap.role::text = $2) AS is_manager
       FROM volunteer_group vg
       JOIN ${GROUP_AGENT_JOIN}
       JOIN agent_person ap ON ap.agent_id = a.id
       WHERE ap.person_id = $1
         AND ap.status::text = $3
         AND a.engagement_status::text != $4
       GROUP BY vg.id
     )
     SELECT vg.id AS group_id, vg.title AS group_title, mine.is_manager,
       array_agg(a.id ORDER BY a.id) AS agent_ids
     FROM mine
     JOIN volunteer_group vg ON vg.id = mine.group_id
     JOIN ${GROUP_AGENT_JOIN}
     WHERE a.engagement_status::text != $4
     GROUP BY vg.id, vg.title, mine.is_manager
     ORDER BY vg.title, vg.id`,
    [
      personId,
      AgentRoleType.MANAGER,
      AgentMembershipStatus.ACTIVE,
      AgentEngagementStatusType.INACTIVE,
    ],
  );
  return rows.map((row) => ({
    groupId: Number(row.group_id),
    groupTitle: row.group_title,
    isManager: row.is_manager,
    agentIds: row.agent_ids.map(Number),
  }));
}
