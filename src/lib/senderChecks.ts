import type { SenderDomainAuth } from "@/types/mail";

// One record per message, not one full header string per version. Keep the DNS
// marker for the session so closing and reopening a card never repeats a lookup.
interface SenderChecks {
  accountId: string;
  dns?: boolean;
  auth?: { key: string; result?: SenderDomainAuth };
}

export const senderChecks = new Map<string, SenderChecks>();

export function checksFor(messageId: string, accountId: string): SenderChecks {
  const current = senderChecks.get(messageId);
  if (current?.accountId === accountId) return current;
  const next = { accountId };
  senderChecks.set(messageId, next);
  return next;
}
