import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ComboBox } from "@heroui/react/combo-box";
import { Input } from "@heroui/react/input";
import { ListBox } from "@heroui/react/list-box";
import { Tag } from "@heroui/react/tag";
import { TagGroup } from "@heroui/react/tag-group";
import { uiText } from "@/i18n";
import { cn } from "@/lib/cn";
import { incompleteAddress, withPendingAddresses } from "@/lib/recipientAddresses";
import { api } from "@/lib/tauri";
import type { ContactSuggestion } from "@/types/mail";

interface RecipientFieldProps {
  label: string;
  addresses: string[];
  input: string;
  setAddresses: (addresses: string[]) => void;
  setInput: (input: string) => void;
  autoFocus?: boolean;
  children?: ReactNode;
}

export function RecipientField({ label, addresses, input, setAddresses, setInput, autoFocus, children }: RecipientFieldProps) {
  const errorId = useId();
  const [focused, setFocused] = useState(false);
  const [needsAddress, setNeedsAddress] = useState(false);
  const [matches, setMatches] = useState<{ query: string; items: ContactSuggestion[] }>();
  const query = focused ? input.trim() : "";
  const tags = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const hasError = needsAddress || addresses.some(incompleteAddress);

  useEffect(() => {
    if (!query) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      const items = await api.suggestContacts(query).catch(() => []);
      if (active) setMatches({ query, items });
    }, 80);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query]);

  const suggestions = query && matches?.query === query ? matches.items : [];
  const commit = (raw: string) => {
    if (raw.trim()) setAddresses(withPendingAddresses(addresses, raw));
    setNeedsAddress(false);
    setInput("");
  };

  const finishInput = () => {
    if (input.trim() && incompleteAddress(input.trim())) setNeedsAddress(true);
    else commit(input);
  };

  return (
    <div className="py-1.5">
      <div className="flex items-baseline gap-2">
        <span className="w-12 shrink-0 text-[var(--waftmail-ink-3)]">{label}</span>
        <div className="min-w-0 flex-1 flex flex-wrap items-center gap-1">
          {addresses.length > 0 && (
            <TagGroup aria-label={label} ref={tags} className="min-w-0 max-w-full"
              onRemove={(keys) => {
                const remaining = addresses.filter((address) => !keys.has(address));
                setAddresses(remaining);
                if (!remaining.length) inputRef.current?.focus();
              }}>
              <TagGroup.List className="flex flex-wrap gap-1">
                {addresses.map((address) => (
                  <Tag key={address} id={address} textValue={address}
                    className={cn("inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] outline-none data-[focus-visible]:ring-2",
                      incompleteAddress(address) ? "bg-[var(--waftmail-wash)] text-[var(--waftmail-red)]" : "bg-[var(--waftmail-accent-soft)] text-[var(--waftmail-accent-text)]")}>
                    <span className="truncate" title={address}>{address}</span>
                    <Tag.RemoveButton aria-label={uiText("移除地址 {0}", address)} className="shrink-0 px-0.5">×</Tag.RemoveButton>
                  </Tag>
                ))}
              </TagGroup.List>
            </TagGroup>
          )}
          <ComboBox aria-label={label} autoFocus={autoFocus} allowsCustomValue menuTrigger="input"
            allowsEmptyCollection={!!query && matches?.query !== query}
            className="min-w-[8ch] flex-1" items={suggestions}
            selectedKey={null} inputValue={input} onInputChange={(value) => { setNeedsAddress(false); setInput(value); }}
            onSelectionChange={(key) => { if (typeof key === "string") commit(key); }}
            onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); finishInput(); }}>
            <Input ref={inputRef} placeholder={uiText("邮箱地址")} autoComplete="off" spellCheck={false}
              aria-describedby={hasError ? errorId : undefined}
              onKeyDownCapture={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                  event.stopPropagation();
                  return;
                }
                if (event.metaKey || event.ctrlKey || event.altKey) return;
                const picked = event.currentTarget.getAttribute("aria-activedescendant");
                if (event.key === "Enter" && picked) return;
                if (event.key === "Enter" || [",", ";", "，", "；"].includes(event.key)) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === "Enter" && incompleteAddress(input) && suggestions.length === 1) commit(suggestions[0].email);
                  else finishInput();
                } else if (event.key === "Backspace" && !input && addresses.length) {
                  event.preventDefault();
                  tags.current?.querySelector<HTMLElement>('[role="row"]:last-child')?.focus();
                }
              }}
              onPaste={(event) => {
                const pasted = event.clipboardData.getData("text");
                if (!/[,;，；\s]/.test(pasted.trim())) return;
                event.preventDefault();
                const field = event.currentTarget;
                commit(input.slice(0, field.selectionStart ?? input.length) + pasted + input.slice(field.selectionEnd ?? input.length));
              }}
              className="w-full min-w-0 bg-transparent py-0.5 text-[var(--waftmail-ink)] outline-none" />
            <ComboBox.Popover placement="bottom start" offset={4} className={cn(!suggestions.length && "invisible", "z-[250] w-80 max-w-[calc(100vw-2rem)] overflow-auto rounded-xl border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] p-1 shadow-[var(--waftmail-modal-shadow)]")}>
              <ListBox className="outline-none">
                {(item: ContactSuggestion) => (
                  <ListBox.Item id={item.email} textValue={item.email} className="flex flex-col rounded-lg px-2.5 py-1.5 text-[12px] outline-none data-[focused]:bg-[var(--waftmail-wash)]">
                    {item.name && <span className="font-medium text-[var(--waftmail-ink)]">{item.name}</span>}
                    <span className="break-all text-[var(--waftmail-ink-2)]">{item.email}</span>
                  </ListBox.Item>
                )}
              </ListBox>
            </ComboBox.Popover>
          </ComboBox>
        </div>
        {children}
      </div>
      {hasError && <p id={errorId} role="status" className="ml-14 mt-1 text-xs text-[var(--waftmail-red)]">{uiText("请补全收件地址，或从候选联系人中选择。")}</p>}
    </div>
  );
}
