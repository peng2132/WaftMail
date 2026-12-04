import { useEffect, useState } from "react";
import { api } from "@/lib/tauri";

// One request per mail domain per session; the backend keeps the icon on disk.
const resolved = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

export function mailDomain(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
  return domain.includes(".") ? domain : null;
}

export function loadDomainIcon(email: string | null | undefined): Promise<string | null> {
  const domain = mailDomain(email);
  return domain ? iconForDomain(domain) : Promise.resolve(null);
}

function iconForDomain(domain: string): Promise<string | null> {
  if (resolved.has(domain)) return Promise.resolve(resolved.get(domain) ?? null);
  let request = pending.get(domain);
  if (!request) {
    request = api
      .getDomainIcon(domain)
      .catch(() => null)
      .then((icon) => {
        resolved.set(domain, icon ?? null);
        pending.delete(domain);
        return icon ?? null;
      });
    pending.set(domain, request);
  }
  return request;
}

/** The website icon for the address's domain, or null while loading or when there is none. */
export function useDomainIcon(email: string | null | undefined): string | null {
  const domain = mailDomain(email);
  const [icon, setIcon] = useState<{ domain: string | null; src: string | null }>(() => ({
    domain,
    src: domain ? resolved.get(domain) ?? null : null,
  }));

  useEffect(() => {
    if (!domain) return;
    let alive = true;
    void iconForDomain(domain).then((src) => {
      if (alive) setIcon({ domain, src });
    });
    return () => {
      alive = false;
    };
  }, [domain]);

  if (icon.domain === domain) return icon.src;
  return domain ? resolved.get(domain) ?? null : null;
}
