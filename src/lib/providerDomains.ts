import type { ProviderKind } from "../types/mail";

/**
 * The address domains a personal-mail provider hands out, the usual one first. Choosing one of
 * these providers, the user types only the name in front of the domain. Company mail and the
 * custom mailbox take any domain, so they have none here.
 */
export const PROVIDER_DOMAINS: Partial<Record<ProviderKind, readonly string[]>> = {
  qq: ["qq.com", "foxmail.com", "vip.qq.com"],
  netease163: ["163.com"],
  netease126: ["126.com", "yeah.net"],
  icloud: ["icloud.com", "me.com", "mac.com"],
  gmail: ["gmail.com", "googlemail.com"],
  yahoo: ["yahoo.com", "ymail.com", "rocketmail.com"],
};

/** A whole address split at one of the provider's own domains, or null for any other address. */
export function addressParts(
  address: string,
  domains: readonly string[] | undefined
): { local: string; domain: string } | null {
  const at = address.lastIndexOf("@");
  if (!domains?.length || at < 0) return null;
  const local = address.slice(0, at).trim();
  const domain = address.slice(at + 1).trim().toLowerCase();
  if (!local || local.includes("@") || !domains.includes(domain)) return null;
  return { local, domain };
}

/** The address from the name typed in front of a fixed domain; empty while no name is typed. */
export function joinAddress(local: string, domain: string): string {
  const name = local.trim();
  return name ? `${name}@${domain}` : "";
}
