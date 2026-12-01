import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { uiDiagnostic, uiText } from "@/i18n";
import { api } from "@/lib/tauri";
import { keyPage } from "@/lib/keyPages";

/**
 * Under an API key field: one click opens the chosen service's own page for creating a
 * key, in the browser. Nothing is shown for a local or custom service.
 */
export function KeyPageLink({ service }: { service: string }) {
  const page = keyPage(service);
  if (!page) return null;
  return (
    <button
      type="button"
      data-key-page={service}
      onClick={() => void api.openExternalUrl(page.url).catch((e) => toast.error(uiDiagnostic(e)))}
      className="flex w-fit items-center gap-0.5 text-[11px] leading-4 font-medium text-[var(--waftmail-accent-text)] hover:underline cursor-default"
    >
      {/* A Chinese name sits in the sentence without spaces around it. */}
      {/\p{Script=Han}/u.test(page.name)
        ? uiText("前往{0}获取密钥", uiText(page.name))
        : uiText("前往 {0} 获取密钥", page.name)}
      <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
    </button>
  );
}
