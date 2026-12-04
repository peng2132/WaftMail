import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { uiText } from "@/i18n";

function localMinute(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function CustomSnoozeDialog({ onSelect, onClose }: {
  onSelect: (until: number) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(() => localMinute(new Date(Date.now() + 3_600_000)));
  const [error, setError] = useState(false);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const date = new Date(value);
    if (!(date.getTime() > Date.now()) || localMinute(date) !== value) {
      setError(true);
      return;
    }
    onSelect(date.getTime());
    close();
  };

  return (
    <dialog ref={dialog} aria-label={uiText("自定义提醒时间")}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); close(); }}
      className="m-auto w-[min(320px,92vw)] rounded-xl border border-[var(--waftmail-border)] bg-[var(--waftmail-surface-elevated)] p-4 text-[var(--waftmail-ink)] shadow-xl backdrop:bg-black/30">
      <form onSubmit={submit} noValidate>
        <label className="block text-sm font-semibold">
          {uiText("自定义提醒时间")}
          <input type="datetime-local" autoFocus required value={value} min={localMinute(new Date())}
            aria-invalid={error} aria-describedby={error ? "snooze-time-error" : undefined}
            onChange={(event) => { setValue(event.target.value); setError(false); }}
            className="mt-3 block w-full rounded-lg border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface)] p-2 text-sm font-normal" />
        </label>
        {error && <p id="snooze-time-error" role="alert" className="mt-1 text-xs text-[var(--waftmail-red)]">{uiText("请选择将来的本地日期和时间。")}</p>}
        <div className="mt-4 flex justify-end gap-2 text-sm">
          <button type="button" onClick={close} className="rounded-lg px-3 py-1.5 hover:bg-[var(--waftmail-wash)]">{uiText("取消")}</button>
          <button type="submit" className="rounded-lg bg-[var(--waftmail-accent)] px-3 py-1.5 text-white">{uiText("设置提醒")}</button>
        </div>
      </form>
    </dialog>
  );
}
