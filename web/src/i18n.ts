// Chinese lives in the markup; this file holds the English for the same keys.
export type Lang = "zh" | "en";

const en: Record<string, string> = {
  skip: "Skip to content",
  "nav.label": "Page navigation",
  "nav.daily": "Everyday",
  "nav.privacy": "Privacy",
  "nav.download": "Download",
  "hero.kicker": "Desktop email client",
  "hero.title.a": "Email,",
  "hero.title.b": "a little lighter.",
  "hero.lede":
    "Waft is a fast, quiet desktop email client. Bring your accounts into one app. Find a message, follow the conversation, and get back to writing.",
  "hero.note": "Installers for macOS, Windows, and Linux. Open source under Apache 2.0.",
  "hero.hint.mouse": "Move the pointer to stir the wind. Try clicking the envelope.",
  "hero.hint.touch": "Drag a finger to stir the wind. Try tapping the envelope.",
  "hero.scroll": "Scroll down to everyday email",
  "daily.kicker": "Everyday email",
  "daily.title": "Four things you do every day, made easy.",
  "daily.lede":
    "Several accounts, one window. The window below is live: click around, or keep scrolling and it will walk through each step.",
  "step.0.title": "Find",
  "step.0.desc":
    "Local search across subjects and message bodies. Browse mail by account, folder, or conversation.",
  "step.1.title": "Write",
  "step.1.desc":
    "Drafts are saved as you go. Check who will receive a reply, and carry the original attachments when forwarding.",
  "step.2.title": "Verify",
  "step.2.desc":
    "For unfamiliar mail, read the notices about the sender, suspicious links, and tracking pixels before you act.",
  "step.3.title": "Translate",
  "step.3.desc":
    "Translate a message or polish a draft with the translation service or AI model you configure.",
  "mock.label": "Waft interface demo",
  "mock.note": "Illustrative interface. The messages are fictional.",
  "privacy.kicker": "Data and privacy",
  "privacy.title": "Your mail stays between you and your mailbox.",
  "fact.0.t": "Kept on your computer",
  "fact.0.d": "Waft stores its mail index and drafts in a local database.",
  "fact.1.t": "Protected by the system",
  "fact.1.d": "The operating system protects account credentials and service keys.",
  "fact.2.t": "Straight to your provider",
  "fact.2.d": "Mail sync connects directly to your email provider.",
  "fact.3.t": "AI on your terms",
  "fact.3.d":
    "When you enable translation or AI features, those requests go to the service you configured.",
  "dl.kicker": "Download",
  "dl.title": "This one is for you.",
  "dl.open": "Open the envelope and read the letter",
  "dl.yours": "Your system",
  "dl.mac.apple": "Apple silicon",
  "dl.get.dmg": "Download for Apple silicon Macs",
  "dl.get.dmgIntel": "Download for Intel Macs",
  "dl.get.exe": "Download the Windows installer",
  "dl.get.deb": "Download the deb package",
  "dl.get.appimage": "Download the AppImage",
  "dl.latest": "Latest release",
  "letter.close": "Put the letter away",
  "letter.hi": "Dear reader,",
  "letter.p1": "Thank you for opening this.",
  "letter.p2":
    "Waft tries to do a few things well: bring your accounts into one window, and make the everyday work of finding a message, following a conversation, and writing back a little easier and a little quieter.",
  "letter.p3":
    "Your mail index and drafts stay on your own computer, and sync goes straight to your provider. Whether to use translation or AI, and which service to trust with it, is yours to decide.",
  "letter.p4": "It is open source and still getting better. If something gets in your way, say so on GitHub.",
  "letter.bye": "May your inbox feel a little lighter.",
  "letter.ps": "P.S. The installer came with this letter.",
  "foot.tag": "The fast, quiet email client.",
  "foot.label": "Project links",
  "foot.issues": "Issues",
  "foot.contrib": "Contributing",
  "foot.security": "Security policy",
  "foot.privacy": "Privacy policy",
  "dl.cta.mac": "Download for macOS",
  "dl.cta.win": "Download for Windows",
  "dl.cta.linux": "Download for Linux",
  "dl.cta.other": "Get Waft",
  "meta.title": "Waft · Email, a little lighter",
  "meta.desc":
    "Waft is a fast, quiet desktop email client for macOS, Windows, and Linux. Bring your accounts into one app. Open source.",
};

// Strings that are set from script rather than read from the markup.
const zhExtra: Record<string, string> = {
  "dl.cta.mac": "下载 macOS 版",
  "dl.cta.win": "下载 Windows 版",
  "dl.cta.linux": "下载 Linux 版",
  "dl.cta.other": "下载 Waft",
  "meta.title": "Waft · 让邮件轻一点",
};

const zh: Record<string, string> = { ...zhExtra };
const listeners: Array<(lang: Lang) => void> = [];
let current: Lang = "zh";

export function t(key: string): string {
  return (current === "en" ? en[key] : zh[key]) ?? zh[key] ?? key;
}

export function lang(): Lang {
  return current;
}

export function onLang(fn: (lang: Lang) => void) {
  listeners.push(fn);
}

function apply() {
  document.documentElement.lang = current === "zh" ? "zh-CN" : "en";
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n!);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-attr]").forEach((el) => {
    const [attr, key] = el.dataset.i18nAttr!.split(":");
    el.setAttribute(attr, t(key));
  });
  document.title = t("meta.title");
  document.querySelector('meta[name="description"]')?.setAttribute("content", t("meta.desc"));

  const toggle = document.querySelector<HTMLElement>("[data-lang-toggle]");
  const label = document.querySelector<HTMLElement>("[data-lang-label]");
  if (toggle && label) {
    label.textContent = current === "zh" ? "EN" : "中文";
    toggle.setAttribute("aria-label", current === "zh" ? "Switch to English" : "切换到中文");
  }
}

export function initI18n() {
  // The markup is the Chinese source of truth: read it once before anything is replaced.
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    zh[el.dataset.i18n!] = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-attr]").forEach((el) => {
    const [attr, key] = el.dataset.i18nAttr!.split(":");
    zh[key] = el.getAttribute(attr) ?? "";
  });
  zh["meta.desc"] = document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "";

  current = document.documentElement.lang.toLowerCase().startsWith("zh") ? "zh" : "en";
  apply();

  document.querySelector("[data-lang-toggle]")?.addEventListener("click", () => {
    current = current === "zh" ? "en" : "zh";
    try {
      localStorage.setItem("waft-lang", current);
    } catch {
      /* private mode: the choice simply does not persist */
    }
    apply();
    listeners.forEach((fn) => fn(current));
  });
}
