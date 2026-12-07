import { dataSource } from "../../data/data-source";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import { isNgoOwnedVolunteer } from "../../server/utils/pii/volunteer-visibility";

export async function need4deedPrivacy<T extends string | string[]>(
  volunteer: Pick<Volunteer, "ownerAgentId"> | undefined,
  mailbox: T,
): Promise<{ cc?: T; redactReport?: true }> {
  const isNgoOwned = await isNgoOwnedVolunteer(
    dataSource.manager,
    volunteer?.ownerAgentId,
  ).catch(() => true);
  return isNgoOwned ? { redactReport: true } : { cc: mailbox };
}

export async function need4deedCc<T extends string | string[]>(
  volunteer: Pick<Volunteer, "ownerAgentId"> | undefined,
  mailbox: T,
): Promise<T | undefined> {
  return (await need4deedPrivacy(volunteer, mailbox)).cc;
}
