type Need4deedAgentId = number | null | undefined;

export function isPlatformPool(
  ownerAgentId: number | null | undefined,
  need4deedAgentId: Need4deedAgentId,
) {
  return !ownerAgentId || ownerAgentId === need4deedAgentId;
}

export function ngoOwnerId(
  ownerAgentId: number | null | undefined,
  need4deedAgentId: Need4deedAgentId,
) {
  return isPlatformPool(ownerAgentId, need4deedAgentId)
    ? null
    : (ownerAgentId as number);
}

export function platformPoolSql(
  column: string,
  need4deedAgentId: Need4deedAgentId,
) {
  return need4deedAgentId
    ? `(${column} IS NULL OR ${column} = ${Number(need4deedAgentId)})`
    : `(${column} IS NULL)`;
}

export function withoutPlatformAgent(
  agentIds: Iterable<number>,
  need4deedAgentId: Need4deedAgentId,
) {
  return [...agentIds].filter((id) => id !== need4deedAgentId);
}
