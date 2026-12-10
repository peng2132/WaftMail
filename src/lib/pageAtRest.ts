// What only the document itself can tell about a page that is asked to leave (see
// `releasedView`): overlays owned by single components, text typed into a field, work a
// toast is still reporting on, and how far the list and the open letter are scrolled.

/** A dialog, menu, popover or full-window layer is on screen. */
export function pageHasOverlay(doc: Document): boolean {
  return (
    doc.querySelector(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], ' +
        "[data-radix-popper-content-wrapper], .fixed.inset-0"
    ) !== null
  );
}

/** The fields whose value is text somebody typed. A slider, a picker or a tick box holds none. */
const TEXT_FIELDS = new Set(["text", "search", "email", "url", "tel", "password", "number", "textarea"]);

/** A field holds text that would be lost with the page. */
export function pageHasTypedText(doc: Document): boolean {
  for (const field of doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
    const type = field instanceof HTMLInputElement ? field.type : "textarea";
    // What a read-only field shows was not typed into it.
    if (!TEXT_FIELDS.has(type) || field.readOnly || field.disabled) continue;
    if (field.value.trim() !== "") return true;
  }
  for (const editor of doc.querySelectorAll<HTMLElement>('[contenteditable="true"]')) {
    if ((editor.textContent ?? "").trim() !== "") return true;
  }
  return false;
}

/** A toast is still showing a task in progress. */
export function pageIsWorking(doc: Document): boolean {
  return doc.querySelector('[data-sonner-toast][data-type="loading"]') !== null;
}

/** How far the list and the open letter are scrolled, and the letter's translation. */
export function readPagePlaces(doc: Document): {
  listScrollTop: number;
  readerScrollTop: number;
  translationTarget: string | null;
} {
  const list = doc.querySelector<HTMLElement>('[data-waft-scroll="list"]');
  const reader = doc.querySelector<HTMLElement>('[data-waft-scroll="reader"]');
  return {
    listScrollTop: Math.max(0, list?.scrollTop ?? 0),
    readerScrollTop: Math.max(0, reader?.scrollTop ?? 0),
    translationTarget: reader?.dataset.translationTarget || null,
  };
}
