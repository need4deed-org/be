import { ApiCommunicationEmailGet, ApiCommunicationGet } from "need4deed-sdk";
import Communication from "../../data/entity/communication.entity";
import EmailMessage from "../../data/entity/email-message.entity";

export function dtoCommunication(
  communication: Communication,
): ApiCommunicationGet {
  const { email } = communication;
  return {
    id: communication.id,
    contactType: communication.contactType,
    contactMethod: communication.contactMethod,
    communicationType: communication.communicationType ?? undefined,
    date: communication.date,
    volunteerId: communication.volunteerId ?? undefined,
    opportunityId: communication.opportunityId ?? undefined,
    agentId: communication.agentId ?? undefined,
    userId: communication.userId,
    remindOn: communication.remindOn ?? null,
    ...(communication.note && { note: communication.note }),
    ...(email && {
      email: { subject: email.subject, direction: email.direction },
    }),
  };
}

export function dtoCommunicationEmail(
  email: EmailMessage,
): ApiCommunicationEmailGet {
  return {
    communicationId: email.communicationId,
    direction: email.direction,
    subject: email.subject,
    text: email.text,
    from: email.fromAddress,
    to: email.toAddresses,
    cc: email.ccAddresses,
    date: email.sentAt,
    mailbox: email.mailbox,
  };
}
