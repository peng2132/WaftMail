export function withPendingAddresses(list: string[], input: string): string[] {
  if (!input.trim()) return list;
  const result = [...list];
  const seen = new Set(list.map((address) => address.toLowerCase()));
  for (const part of input.split(/[,;，；\s]+/).filter(Boolean)) {
    const key = part.toLowerCase();
    if (!seen.has(key)) {
      result.push(part);
      seen.add(key);
    }
  }
  return result;
}

// Catch incomplete entries while composing. The mail transport validates the final mailbox syntax.
export function incompleteAddress(address: string): boolean {
  const mailbox = address.match(/<([^<>]+)>$/)?.[1] ?? address;
  const at = mailbox.lastIndexOf("@");
  return at <= 0 || at === mailbox.length - 1;
}
