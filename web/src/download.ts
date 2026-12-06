// The page ships with direct links for its desktop release. GitHub supplies
// newer assets, publication dates and download sizes as they become available.

const REPO = "peng2132/WaftMail";

export type Os = "mac" | "win" | "linux" | "other";
type AssetKey = "dmg" | "dmg-intel" | "exe" | "deb" | "appimage";

interface Asset {
  url: string;
  size: number;
}

interface Release {
  tag: string;
  date: string;
  assets: Partial<Record<AssetKey, Asset>>;
}

const MATCH: Record<AssetKey, RegExp> = {
  dmg: /_aarch64\.dmg$/i,
  "dmg-intel": /_x64\.dmg$/i,
  exe: /_x64-setup\.exe$/i,
  deb: /_amd64\.deb$/i,
  appimage: /_amd64\.AppImage$/i,
};

/** macOS and Linux visitors choose their installer in the download list. */
const PRIMARY: Partial<Record<Os, AssetKey>> = { win: "exe" };

export function detectOs(): Os {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return "other";
  if (/Mac/i.test(ua)) return "mac";
  if (/Win/i.test(ua)) return "win";
  if (/Linux|X11/i.test(ua)) return "linux";
  return "other";
}

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

function paint(release: Release, os: Os) {
  document.querySelectorAll<HTMLAnchorElement>("a[data-asset]").forEach((a) => {
    const asset = release.assets[a.dataset.asset as AssetKey];
    if (!asset) return;
    a.href = asset.url;
    const size = a.querySelector<HTMLElement>("[data-size]");
    if (size) size.textContent = megabytes(asset.size);
  });
  document.querySelectorAll<HTMLElement>("[data-version]").forEach((el) => (el.textContent = release.tag));
  document.querySelectorAll<HTMLElement>("[data-released]").forEach((el) => (el.textContent = release.date));
  paintPrimary(os, release);
}

/** The hero and letter buttons: a direct download where there is one obvious file, else the list. */
function paintPrimary(os: Os, release?: Release) {
  const key = PRIMARY[os];
  document.querySelectorAll<HTMLAnchorElement>("a[data-download]").forEach((a) => {
    if (!key) {
      a.setAttribute("href", "#download");
      return;
    }
    const url = release?.assets[key]?.url ?? document.querySelector<HTMLAnchorElement>(`a[data-asset="${key}"]`)?.href;
    if (url) a.href = url;
  });
}

function fromApi(data: unknown): Release | null {
  const d = data as { tag_name?: string; published_at?: string; assets?: Array<{ name: string; size: number; browser_download_url: string }> };
  if (!d?.tag_name || !/^v\d+\.\d+\.\d+$/.test(d.tag_name) || !Array.isArray(d.assets)) return null;
  const builtTag = `v${import.meta.env.VITE_DESKTOP_VERSION}`;
  if (d.tag_name.localeCompare(builtTag, "en", { numeric: true }) < 0) return null;
  const assets: Release["assets"] = {};
  const prefix = `https://github.com/${REPO}/releases/download/${d.tag_name}/`;
  for (const key of Object.keys(MATCH) as AssetKey[]) {
    const hit = d.assets.find((a) => MATCH[key].test(a.name) &&
      a.browser_download_url === prefix + a.name && Number.isFinite(a.size) && a.size > 0);
    if (!hit) return null;
    assets[key] = { url: hit.browser_download_url, size: hit.size };
  }
  return { tag: d.tag_name, date: (d.published_at ?? "").slice(0, 10), assets };
}

export function initDownloads(os: Os) {
  document.querySelector(`.platforms [data-os="${os}"]`)?.classList.add("yours");
  paintPrimary(os);

  const abort = new AbortController();
  const timer = window.setTimeout(() => abort.abort(), 7000);
  fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    cache: "no-cache",
    headers: { Accept: "application/vnd.github+json" },
    signal: abort.signal,
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      const release = fromApi(data);
      if (!release) return;
      paint(release, os);
    })
    // Keep the links built into the page when GitHub metadata is unavailable.
    .catch(() => undefined)
    .finally(() => window.clearTimeout(timer));
}
