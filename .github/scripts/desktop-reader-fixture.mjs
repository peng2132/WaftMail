export const inspectWideMail = String.raw`(() => {
  const doc = document.querySelector('[data-tour=reader] iframe')?.contentDocument;
  const ink = doc?.getElementById("waft-test-ink");
  const last = doc?.getElementById("waft-test-last-column");
  if (!ink || !last) return null;
  const width = doc.documentElement.clientWidth;
  const scrollWidth = doc.scrollingElement.scrollWidth;
  const color = doc.defaultView.getComputedStyle(ink).color;
  doc.scrollingElement.scrollLeft = scrollWidth;
  const range = doc.createRange();
  range.selectNodeContents(last);
  const text = range.getBoundingClientRect();
  return {
    width, scrollWidth, color, scrolled: doc.scrollingElement.scrollLeft > 0,
    endVisible: text.left >= 0 && text.right <= width + 1 && text.width > 0,
  };
})()`;

export function wideMailIsReadable(result) {
  return Boolean(result && result.scrollWidth > result.width && result.scrolled
    && result.endVisible && result.color !== "rgb(7, 7, 7)");
}
