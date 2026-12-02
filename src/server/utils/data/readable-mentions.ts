import { AgentMembershipStatus } from "need4deed-sdk";
import { In } from "typeorm";
import { dataSource } from "../../../data/data-source";
import Agent from "../../../data/entity/opportunity/agent.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import User from "../../../data/entity/user.entity";
import { getRepository } from "../../../data/utils";

const USER_TOKEN = /<@(\d+)>/g;
const AGENT_TOKEN = /<@agent:(\d+)>/g;
const MAX_INT4 = 2147483647;

const idsOf = (text: string, token: RegExp) => [
  ...new Set(
    [...text.matchAll(token)]
      .map((m) => Number(m[1]))
      .filter((id) => id <= MAX_INT4),
  ),
];

export async function readableMentions(text: string): Promise<string> {
  const userIds = idsOf(text, USER_TOKEN);
  const agentIds = idsOf(text, AGENT_TOKEN);
  const users: User[] = userIds.length
    ? await getRepository(dataSource, User).find({
        where: { id: In(userIds) },
        relations: ["person"],
      })
    : [];
  const agents: Agent[] = agentIds.length
    ? await getRepository(dataSource, Agent).find({
        where: { id: In(agentIds) },
      })
    : [];
  const userName = new Map(users.map((u) => [u.id, u.person?.name ?? ""]));
  const agentTitle = new Map(agents.map((a) => [a.id, a.title]));
  return text
    .replace(USER_TOKEN, (_, id) => `@${userName.get(Number(id)) ?? ""}`)
    .replace(AGENT_TOKEN, (_, id) => `@${agentTitle.get(Number(id)) ?? ""}`);
}

export async function authorWithAgents(
  name: string | undefined,
  personId: number | null | undefined,
): Promise<string | undefined> {
  if (!name || !personId) {
    return name;
  }
  const memberships = await getRepository(dataSource, AgentPerson).find({
    where: { personId, status: AgentMembershipStatus.ACTIVE },
    relations: ["agent"],
  });
  const titles = [
    ...new Set(memberships.map((m) => m.agent?.title).filter(Boolean)),
  ];
  return titles.length ? `${name} (${titles.join(", ")})` : name;
}
