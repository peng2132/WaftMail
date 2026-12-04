// What, if anything, is worth a second look before a message goes out. A plain reply to the
// people in the conversation sends straight away (the undo-send window still applies); the
// confirmation appears only for one of these reasons, all of them in a single dialog.

export type SendWarning =
  /** The reply goes somewhere other than the sender, or the reply address is not known yet. */
  | { kind: "replyNotice"; text: string }
  /** The user switched the sending account away from the conversation's account. */
  | { kind: "accountChanged"; from: string; to: string }
  /** A recipient added by hand looks like a mistyped address from the conversation. */
  | { kind: "lookalike"; address: string; similarTo: string }
  | { kind: "missingAttachment" }
  | { kind: "emptySubject" };

export interface SendCheckInput {
  /** The message as the compose window opened it. */
  opened: { accountId: string; to: string[]; cc: string[]; bcc: string[]; replyNotice?: string; isReply: boolean };
  /** What is about to be sent. */
  sending: { accountId: string; to: string[]; cc: string[]; bcc: string[]; subject: string; text: string; attachmentCount: number };
  accountEmail: (accountId: string) => string;
}

const ATTACHMENT_WORDS = /(附件|附上|attached|attachment)/i;

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

const split = (address: string) => {
  const at = address.lastIndexOf("@");
  return { local: address.slice(0, at), domain: address.slice(at + 1) };
};

/** `candidate` looks like a slip of `known`: a near-identical domain, or the same name elsewhere. */
function looksLike(candidate: string, known: string): boolean {
  const a = split(candidate.toLowerCase());
  const b = split(known.toLowerCase());
  if (!a.domain || !b.domain || a.domain === b.domain) return false;
  if (editDistance(a.domain, b.domain) <= 2) return true;
  return a.local.length >= 3 && a.local === b.local;
}

export function sendWarnings({ opened, sending, accountEmail }: SendCheckInput): SendWarning[] {
  const warnings: SendWarning[] = [];
  if (opened.isReply) {
    if (opened.replyNotice) warnings.push({ kind: "replyNotice", text: opened.replyNotice });
    if (opened.accountId && sending.accountId !== opened.accountId) {
      warnings.push({
        kind: "accountChanged",
        from: accountEmail(opened.accountId),
        to: accountEmail(sending.accountId),
      });
    }
    const conversation = [...opened.to, ...opened.cc, ...opened.bcc];
    const known = new Set(conversation.map((a) => a.toLowerCase()));
    for (const address of [...sending.to, ...sending.cc, ...sending.bcc]) {
      if (known.has(address.toLowerCase())) continue;
      const similarTo = conversation.find((other) => looksLike(address, other));
      if (similarTo) warnings.push({ kind: "lookalike", address, similarTo });
    }
  }
  if (sending.attachmentCount === 0 && ATTACHMENT_WORDS.test(`${sending.subject} ${sending.text}`)) {
    warnings.push({ kind: "missingAttachment" });
  }
  if (!sending.subject.trim()) warnings.push({ kind: "emptySubject" });
  return warnings;
}

/** Whether the warnings are about where the message goes (so the dialog lists the recipients). */
export const concernsRecipients = (warnings: SendWarning[]) =>
  warnings.some((w) => w.kind === "replyNotice" || w.kind === "accountChanged" || w.kind === "lookalike");
