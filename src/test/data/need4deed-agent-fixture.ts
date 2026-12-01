import { dataSource } from "../../data/data-source";
import Agent from "../../data/entity/opportunity/agent.entity";
import { findNeed4deedAgentId } from "../../server/utils/data/need4deed-agent";

// Committed, never deleted: the lookup caches the id per process.
export async function ensureNeed4deedAgent(): Promise<number> {
  if (!dataSource.isInitialized) {
    await dataSource.initialize();
  }
  return dataSource.transaction(async (manager) => {
    await manager.query("SELECT pg_advisory_xact_lock(1457)");
    const existing = await findNeed4deedAgentId(manager);
    if (existing !== null) {
      return existing;
    }
    await manager.save(
      new Agent({ title: "Need4Deed", website: "https://www.need4deed.org/" }),
    );
    const created = await findNeed4deedAgentId(manager);
    if (created === null) {
      throw new Error(
        "Need4Deed agent fixture was not found after creating it.",
      );
    }
    return created;
  });
}
