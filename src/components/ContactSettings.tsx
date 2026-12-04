import { useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { PressButton } from "@/components/motion/PressButton";
import { SettingsCard } from "@/components/SettingsRows";
import { uiDiagnostic, uiText } from "@/i18n";
import { api } from "@/lib/tauri";
import type { ContactImportSummary } from "@/types/mail";

async function readCsv(file: File): Promise<string> {
  if (file.size > 5 * 1024 * 1024) throw new Error(uiText("联系人 CSV 文件太大"));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Error(uiText("请选择 UTF-8 或 UTF-16 编码的 CSV 文件"));
  }
}

export function ContactSettings() {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ content: string; summary: ContactImportSummary } | null>(null);

  async function previewFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setPreview(null);
    setBusy(true);
    try {
      const content = await readCsv(file);
      const summary = await api.previewContactImport(content);
      setPreview({ content, summary });
    } catch (error) {
      toast.error(uiDiagnostic(error));
    } finally {
      setBusy(false);
    }
  }

  async function importContacts() {
    if (!preview || busy) return;
    setBusy(true);
    try {
      const result = await api.importContactsCsv(preview.content);
      setPreview(null);
      toast.success(uiText("已导入 {0} 位联系人", result.added));
    } catch (error) {
      toast.error(uiDiagnostic(error));
    } finally {
      setBusy(false);
    }
  }

  async function exportContacts() {
    setBusy(true);
    try {
      const file = await api.exportContactsCsv();
      toast.success(uiText("已保存到下载文件夹：{0}", file.name), {
        action: {
          label: uiText("在文件夹中显示"),
          onClick: () => void api.revealFiles([file.path]).catch(error => toast.error(uiDiagnostic(error))),
        },
      });
    } catch (error) {
      toast.error(uiDiagnostic(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard>
      <div className="space-y-3 px-4 py-3">
        <p className="text-[12px] leading-snug text-[var(--waftmail-ink-2)]">
          {uiText("CSV 文件须包含邮箱列，可以包含姓名列。导出包含已导入及往来联系人。")}
        </p>
        <input ref={picker} type="file" accept=".csv,text/csv"
          aria-label={uiText("导入联系人")} className="hidden" onChange={(event) => void previewFile(event)} />
        <div className="flex flex-wrap gap-2">
          <PressButton size="sm" variant="subtle" disabled={busy} onClick={() => picker.current?.click()}>
            {uiText("导入联系人")}
          </PressButton>
          <PressButton size="sm" variant="subtle" disabled={busy} onClick={() => void exportContacts()}>
            {uiText("导出联系人")}
          </PressButton>
        </div>
        {preview && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--waftmail-border)] pt-3">
            <p role="status" className="text-[12px] text-[var(--waftmail-ink-2)]">
              {uiText("将导入 {0} 位，重复 {1} 位，无效 {2} 项",
                preview.summary.added, preview.summary.duplicates, preview.summary.invalid)}
            </p>
            <div className="flex flex-wrap gap-2">
              <PressButton size="sm" disabled={busy} onClick={() => setPreview(null)}>
                {uiText("取消")}
              </PressButton>
              <PressButton size="sm" variant="primary" disabled={busy || !preview.summary.added} onClick={() => void importContacts()}>
                {uiText("确认导入")}
              </PressButton>
            </div>
          </div>
        )}
      </div>
    </SettingsCard>
  );
}
