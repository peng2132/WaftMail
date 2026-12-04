import type { ProviderKind } from "@/types/mail";

/** Provider pages for the app password or authorization code a mail client needs. */
export const PROVIDER_HELP_URLS: Partial<Record<ProviderKind, string>> = {
  icloud: "https://account.apple.com/account/manage",
  qq: "https://wx.mail.qq.com/account",
  netease163: "https://mail.163.com",
  netease126: "https://mail.126.com",
  fastmail: "https://app.fastmail.com/settings/security/integrations",
  yahoo: "https://login.yahoo.com/account/security",
  zoho: "https://www.zoho.com/mail/help/imap-access.html",
  exmailQq: "https://exmail.qq.com",
};

/** Where a replacement app password or authorization code is made, if Waft knows. */
export function passwordHelpUrl(provider: ProviderKind): string | undefined {
  if (provider === "gmail") return "https://myaccount.google.com/apppasswords";
  // Zoho's page lists server settings rather than issuing passwords.
  if (provider === "zoho") return undefined;
  return PROVIDER_HELP_URLS[provider];
}
