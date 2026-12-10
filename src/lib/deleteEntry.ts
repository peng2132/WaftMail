import { uiText } from "@/i18n";

export interface DeleteEntry {
  action: "trash" | "restore";
  label: string;
}

/**
 * What the delete control does for mail shown in a folder. Mail already in the Trash is put
 * back where it was; in Drafts only the draft goes and the mail it answers stays.
 */
export function deleteEntry(inTrash: boolean, folderRole: string): DeleteEntry {
  if (inTrash) return { action: "restore", label: uiText("恢复") };
  if (folderRole === "drafts") return { action: "trash", label: uiText("舍弃草稿") };
  return { action: "trash", label: uiText("移至废纸篓") };
}
