export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface EmailMessage {
  to: string | string[];
  cc?: string | string[];
  replyTo?: string | string[];
  subject: string;
  text?: string;
  html?: string;
  from?: string;
  attachments?: EmailAttachment[];
  redactReport?: boolean;
  messageId?: string;
}

export type SlackChannel = "ops" | "arrivals" | "activity";

export interface SlackMessage {
  channel: SlackChannel;
  text: string;
  blocks?: unknown[];
}

export interface EmailTransport {
  send(msg: EmailMessage): Promise<void>;
}

export interface SlackTransport {
  send(msg: SlackMessage): Promise<void>;
}
