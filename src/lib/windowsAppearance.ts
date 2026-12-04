import palette from "./windowsPalette.json";

export function applyWindowsAppearance(root: HTMLElement, platform: string) {
  if (!/^Win/i.test(platform)) return;
  root.dataset.windowPlatform = "windows";
  root.style.setProperty("--waftmail-windows-light", "rgb(" + palette.light.surface.join(" ") + ")");
  root.style.setProperty("--waftmail-windows-dark", "rgb(" + palette.dark.surface.join(" ") + ")");
}
