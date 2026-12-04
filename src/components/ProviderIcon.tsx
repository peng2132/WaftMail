import { Mail } from "lucide-react";
import { uiText, useUiLanguage } from "@/i18n";
import gmailSvg from "@/assets/providers/gmail.svg";
import outlookSvg from "@/assets/providers/outlook.svg";
import icloudSvg from "@/assets/providers/icloud.svg";
import qqSvg from "@/assets/providers/qq.svg";
import netease163Svg from "@/assets/providers/netease163.svg";
import netease126Svg from "@/assets/providers/netease126.svg";
import fastmailSvg from "@/assets/providers/fastmail.svg";
import yahooSvg from "@/assets/providers/yahoo.svg";
import zohoSvg from "@/assets/providers/zoho.svg";
import exmailSvg from "@/assets/providers/exmail.svg";
import aliyunSvg from "@/assets/providers/aliyun.svg";
import feishuSvg from "@/assets/providers/feishu.svg";
import imapSvg from "@/assets/providers/imap.svg";
import waftIcon from "@/assets/providers/waft.png";
import type { Account, ProviderKind } from "@/types/mail";
import { cn } from "@/lib/cn";
import { mailDomain, useDomainIcon } from "@/lib/domainIcon";

/**
 * Every icon shows its artwork within the same visible box: 20 of 24 units, the
 * proportion the bundled logos are drawn at. `scale` shrinks artwork that fills its
 * whole square, and website icons arrive from the backend already fitted to this box.
 */
const VISIBLE_SHARE = 20 / 24;

const PROVIDER_ASSETS: Record<
  ProviderKind,
  { src: string; alt: string; monochrome?: boolean; scale?: number }
> = {
  gmail: { src: gmailSvg, alt: "Gmail" },
  outlook: { src: outlookSvg, alt: "Outlook" },
  icloud: { src: icloudSvg, alt: "iCloud Mail" },
  qq: { src: qqSvg, alt: "QQ 邮箱", scale: VISIBLE_SHARE },
  netease163: { src: netease163Svg, alt: "网易 163 邮箱" },
  netease126: { src: netease126Svg, alt: "网易 126 邮箱" },
  fastmail: { src: fastmailSvg, alt: "Fastmail" },
  yahoo: { src: yahooSvg, alt: "Yahoo Mail" },
  zoho: { src: zohoSvg, alt: "Zoho Mail" },
  exmailQq: { src: exmailSvg, alt: "腾讯企业邮" },
  aliyunQiye: { src: aliyunSvg, alt: "阿里企业邮" },
  feishu: { src: feishuSvg, alt: "飞书邮箱" },
  customImap: { src: imapSvg, alt: "IMAP / SMTP", monochrome: true },
  // The Waft artwork covers 112 of its 128 pixels.
  demo: { src: waftIcon, alt: "Waft", scale: VISIBLE_SHARE / (112 / 128) },
};

export function ProviderIcon({
  provider,
  size = 20,
  className,
}: {
  provider: ProviderKind;
  size?: number;
  className?: string;
}) {
  useUiLanguage();
  const asset = PROVIDER_ASSETS[provider] ?? PROVIDER_ASSETS.customImap;

  if (provider === "customImap" || asset.monochrome) {
    return (
      <Mail
        aria-label={uiText(asset.alt)}
        width={size}
        height={size}
        strokeWidth={1.75}
        className={cn("inline-block shrink-0 text-[var(--waftmail-ink-2)]", className)}
      />
    );
  }

  return (
    <img
      src={asset.src}
      alt={uiText(asset.alt)}
      width={size}
      height={size}
      draggable={false}
      style={{
        width: size,
        height: size,
        transform: asset.scale ? `scale(${asset.scale})` : undefined,
      }}
      className={cn("inline-block shrink-0 object-contain select-none", className)}
    />
  );
}

type AccountIconSource = Pick<Account, "provider" | "email" | "color">;

/**
 * The icon for a connected account. Accounts on a custom domain show the icon of the
 * domain's website, or the domain's initial on the account colour when it has none.
 */
export function AccountIcon({
  account,
  size = 20,
  className,
}: {
  account: AccountIconSource;
  size?: number;
  className?: string;
}) {
  if (account.provider !== "customImap") {
    return <ProviderIcon provider={account.provider} size={size} className={className} />;
  }
  return <DomainIcon email={account.email} color={account.color} size={size} className={className} />;
}

export function DomainIcon({
  email,
  color,
  size = 20,
  className,
}: {
  email: string;
  color?: string;
  size?: number;
  className?: string;
}) {
  const icon = useDomainIcon(email);
  const domain = mailDomain(email);

  if (icon) {
    return (
      <img
        src={icon}
        alt={domain ?? ""}
        width={size}
        height={size}
        draggable={false}
        style={{ width: size, height: size }}
        className={cn("inline-block shrink-0 object-contain select-none", className)}
      />
    );
  }

  const tile = Math.round(size * VISIBLE_SHARE);
  const initial = (domain ?? email).replace(/^(www|mail)\./, "").charAt(0).toUpperCase() || "@";
  return (
    <span
      role="img"
      aria-label={domain ?? email}
      style={{ width: size, height: size }}
      className={cn("inline-flex shrink-0 items-center justify-center select-none", className)}
    >
      <span
        style={{
          width: tile,
          height: tile,
          borderRadius: Math.max(2, tile * 0.22),
          backgroundColor: color || "#64748B",
          fontSize: Math.max(7, tile * 0.6),
        }}
        className="flex items-center justify-center font-semibold leading-none text-white"
      >
        {initial}
      </span>
    </span>
  );
}
