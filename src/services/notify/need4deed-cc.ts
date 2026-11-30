import { dataSource } from "../../data/data-source";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import { isNgoOwnedVolunteer } from "../../server/utils/pii/volunteer-visibility";

export async function need4deedCc<T extends string | string[]>(
  volunteer: Pick<Volunteer, "ownerAgentId"> | undefined,
  mailbox: T,
): Promise<T | undefined> {
  return (await isNgoOwnedVolunteer(
    dataSource.manager,
    volunteer?.ownerAgentId,
  ))
    ? undefined
    : mailbox;
}
