import { useLayoutEffect, useRef } from "react";
import { uiDiagnostic } from "@/i18n";
import { useMailConfirmation } from "@/lib/mailConfirmation";

function displayText(value: string) {
  return value.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, "�");
}

export function MailConfirmation() {
  const current = useMailConfirmation((s) => s.current);
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || !current) return;
    node.showModal();
    node.querySelector("button")?.focus();
    return () => { node.close(); };
  }, [current]);

  if (!current) return null;
  return (
    <dialog ref={dialog} aria-labelledby="mail-confirm-title" aria-describedby="mail-confirm-reason"
      onCancel={(e) => { e.preventDefault(); current.finish(false); }}
      className="m-auto w-[min(420px,92vw)] max-h-[80vh] overflow-auto rounded-2xl border border-[var(--waftmail-border)] bg-[var(--waftmail-surface-elevated)] p-5 text-[var(--waftmail-ink)] shadow-xl backdrop:bg-black/35">
      <h2 id="mail-confirm-title" className="text-base font-semibold">{current.title}</h2>
      <p id="mail-confirm-reason" className="mt-2 whitespace-pre-line text-sm text-[var(--waftmail-ink-2)]">{displayText(uiDiagnostic(current.reason))}</p>
      <dl className="my-4 space-y-2 rounded-lg bg-[var(--waftmail-wash)] p-3 text-sm">
        {current.rows.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-xs text-[var(--waftmail-ink-3)]">{label}</dt>
            <dd dir="ltr" className="select-text whitespace-pre-wrap break-all">
              {displayText(value)}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap justify-end gap-2 text-sm">
        <button type="button" className="rounded-lg border border-[var(--waftmail-border)] px-3 py-1.5" onClick={() => current.finish(false)}>{current.cancel}</button>
        <button type="button" className="rounded-lg bg-[var(--waftmail-wash)] px-3 py-1.5" onClick={() => current.finish(true)}>{current.accept}</button>
      </div>
    </dialog>
  );
}
