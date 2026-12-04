import { uiDiagnostic, uiText } from "@/i18n";
import { toast } from "sonner";
import { openMailAttachment } from "@/lib/mailConfirmation";
import { api } from "@/lib/tauri";
import type { AttachmentInfo, SavedFile } from "@/types/mail";

const PREVIEWABLE_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i;

/** Raster images already in memory open in the reader; every other file opens directly. */
export function canPreviewImage(att: AttachmentInfo) {
  return !!att.previewDataUrl && PREVIEWABLE_IMAGE.test(att.previewDataUrl);
}

/** Each system names its file manager differently. */
export function revealLabel() {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  if (/Mac/i.test(platform)) return uiText("在访达中显示");
  if (/Win/i.test(platform)) return uiText("在资源管理器中显示");
  return uiText("在文件夹中显示");
}

/** Opens with the system app; risky files still ask first (see `openMailAttachment`). */
export async function openAttachment(att: AttachmentInfo) {
  try {
    await openMailAttachment(att);
  } catch (e) {
    toast.info(uiDiagnostic(e));
  }
}

/** Saves copies in Downloads one after another and reports once, offering to show them. */
export async function saveAttachments(attachments: AttachmentInfo[]) {
  if (attachments.length === 0) return;
  const many = attachments.length > 1;
  const progress = many
    ? toast.loading(uiText("正在保存 {0} 个附件…", attachments.length))
    : undefined;
  const saved: SavedFile[] = [];
  let failure: unknown = null;
  let failed = 0;
  for (const att of attachments) {
    try {
      saved.push(await api.saveAttachmentToDownloads(att.id));
    } catch (e) {
      failed += 1;
      failure = e;
    }
  }
  const reveal = saved.length
    ? {
        label: revealLabel(),
        onClick: () => {
          void api.revealFiles(saved.map((file) => file.path)).catch((e) => toast.error(uiDiagnostic(e)));
        },
      }
    : undefined;
  if (failed === 0) {
    toast.success(
      many
        ? uiText("已保存 {0} 个附件到下载文件夹", saved.length)
        : uiText("已保存到下载文件夹：{0}", saved[0].name),
      { id: progress, action: reveal },
    );
  } else if (saved.length) {
    toast.warning(uiText("已保存 {0} 个附件，{1} 个未能保存", saved.length, failed), {
      id: progress,
      description: uiDiagnostic(failure),
      action: reveal,
    });
  } else {
    toast.info(uiDiagnostic(failure), { id: progress });
  }
}
