import { dataSource } from "../../data/data-source";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import { isNgoOwnedVolunteer } from "../../server/utils/data/need4deed-agent";

export async function need4deedCc(
  volunteer: Pick<Volunteer, "ownerAgentId"> | undefined,
  mailbox: string,
): Promise<string | undefined> {
  return (await isNgoOwnedVolunteer(
    dataSource.manager,
    volunteer?.ownerAgentId,
  ))
    ? undefined
    : mailbox;
}
