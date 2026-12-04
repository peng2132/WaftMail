import { Fragment } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { uiText } from "@/i18n";
import type { MessageDetail } from "@/types/mail";

export function MessageRecipients({ to, cc, bcc }: Pick<MessageDetail, "to" | "cc" | "bcc">) {
  const groups = [
    { label: uiText("收件人"), people: to },
    { label: uiText("抄送"), people: cc },
    { label: uiText("密送"), people: bcc },
  ].filter(({ people }) => people.length > 0);
  const first = groups[0];
  if (!first) return null;

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          title={uiText("收件人详情")}
          onClick={(event) => event.stopPropagation()}
          className="group mt-0.5 flex max-w-full items-center gap-1.5 rounded text-left text-xs leading-5 text-[var(--waftmail-ink-2)] hover:text-[var(--waftmail-ink)] focus-visible:outline-2 focus-visible:outline-[var(--waftmail-accent)]"
        >
          <span className="truncate">{first.label} {first.people[0].name || first.people[0].email}</span>
          {first.people.length > 1 && <span className="shrink-0 tabular-nums">+{first.people.length - 1}</span>}
          {groups.slice(1).map(({ label, people }) => (
            <span key={label} className="shrink-0 tabular-nums">· {label} {people.length}</span>
          ))}
          <ChevronDown aria-hidden className="size-3 shrink-0 group-data-[state=open]:rotate-180" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={uiText("收件人详情")}
          align="start"
          sideOffset={5}
          collisionPadding={12}
          data-ignore-keyboard
          onClick={(event) => event.stopPropagation()}
          className="waftmail-popover-content waftmail-scroll z-[150] w-80 max-w-[calc(100vw-24px)] max-h-[min(22rem,var(--radix-popover-content-available-height))] overflow-y-auto overscroll-contain rounded-xl border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] p-3.5 shadow-[var(--waftmail-modal-shadow)]"
        >
          <dl className="waftmail-selectable grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-3 text-xs leading-[1.45]">
            {groups.map(({ label, people }) => (
              <Fragment key={label}>
                <dt className="font-medium text-[var(--waftmail-ink-2)]">
                  {label}{people.length > 1 && <span className="ml-1 tabular-nums">{people.length}</span>}
                </dt>
                <dd>
                  <ul className="space-y-1.5">
                    {people.map(({ name, email }, index) => (
                      <li key={index} className="[overflow-wrap:anywhere] text-[var(--waftmail-ink)]">
                        {name && name !== email && <span className="block font-medium">{name}</span>}
                        {email && <span className="text-[var(--waftmail-ink-2)]">{email}</span>}
                      </li>
                    ))}
                  </ul>
                </dd>
              </Fragment>
            ))}
          </dl>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
