// A draft rewritten by AI: shown while it is written, previewed, then put in the editor.

import DOMPurify from "dompurify";

const KEPT_TAGS = ["p", "br", "strong", "b", "em", "i", "u", "s", "a", "ul", "ol", "li", "blockquote", "h1", "h2", "h3", "span"];
const SAFE_HREF = /^(?:https?:|mailto:)/i;

/**
 * The tags the compose editor keeps, links that open a web page or a new message, and text
 * colour: nothing that runs, loads, or styles beyond what the editor itself offers.
 */
export function cleanRevisedHtml(html: string): string {
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: KEPT_TAGS,
    ALLOWED_ATTR: ["href", "style"],
  });
  for (const link of fragment.querySelectorAll("a")) {
    const href = link.getAttribute("href")?.trim() ?? "";
    if (!SAFE_HREF.test(href)) link.removeAttribute("href");
  }
  for (const element of fragment.querySelectorAll<HTMLElement>("[style]")) {
    const color = element.style.color;
    element.removeAttribute("style");
    if (color && !/url\(/i.test(color)) element.style.color = color;
  }
  const holder = document.createElement("template");
  holder.content.append(fragment);
  return holder.innerHTML.trim();
}

/** Readable text of HTML that may stop partway, for showing a draft as it is written. */
export function partialHtmlText(html: string): string {
  const text = html
    .replace(/<(?:br|\/p|\/li|\/h[1-6]|\/blockquote|\/ul|\/ol)\b[^>]*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<[^>]*>/g, "")
    // A tag still being written.
    .replace(/<[^>]*$/, "")
    // An entity still being written.
    .replace(/&[#a-z0-9]{0,10}$/i, "");
  const decoder = document.createElement("textarea");
  decoder.innerHTML = text;
  return decoder.value.replace(/\n{3,}/g, "\n\n").trimStart();
}
