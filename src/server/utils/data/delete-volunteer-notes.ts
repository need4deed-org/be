import { EntityTableName } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import Comment from "../../../data/entity/comment.entity";
import Communication from "../../../data/entity/communication.entity";
import Timeline from "../../../data/entity/timeline.entity";

export async function deleteVolunteerNotes(
  manager: EntityManager,
  volunteerId: number,
): Promise<void> {
  await manager.delete(Timeline, {
    targetEntityType: EntityTableName.VOLUNTEER,
    targetEntityId: volunteerId,
  });
  await manager.delete(Comment, {
    entityType: EntityTableName.VOLUNTEER,
    entityId: volunteerId,
  });
  await manager.update(Communication, { volunteerId }, { note: null });
}
