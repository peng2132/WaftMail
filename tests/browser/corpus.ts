// Synthetic mail for the equivalence tests. Nothing here comes from a real message: the
// addresses use reserved example domains and the text is made up.

import { seededRandom, type SeededRandom } from "../support/random.ts";

export interface SyntheticMail {
  name: string;
  html: string;
  /** Plain-text alternative; used as the body when `html` is empty. */
  text?: string;
  attachments?: Array<{
    id: string;
    messageId: string;
    filename: string;
    mimeType: string;
    size: number;
    isInline: boolean;
    contentId?: string | null;
    previewDataUrl?: string | null;
  }>;
}

// A 1×1 PNG; stands in for inline images and remote pictures.
export const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const COLORS = [
  "#fff", "#ffffff", "#000", "#111827", "#f3f4f6", "#e5e7eb", "#2563eb", "#1d4ed8", "#dc2626",
  "#fef3c7", "#065f46", "#7c3aed", "#f59e0b", "#0ea5e9", "#ffffffcc", "#00000022", "#fafafa80",
  "white", "black", "navy", "silver", "orange", "yellow", "teal", "transparent",
  "rgb(255, 255, 255)", "rgb(17,24,39)", "rgb(250 250 250)", "rgb(100% 0% 0%)",
  "rgba(255,255,255,0.05)", "rgba(255,255,255,0.1)", "rgba(255,255,255,0.12)", "rgba(255,255,255,0.13)",
  "rgba(255,255,255,0.15)", "rgba(255,255,255,0.16)", "rgba(255,255,255,0.2)", "rgba(255,255,255,0.25)",
  "rgba(255,255,255,0.26)", "rgba(255,255,255,0.3)", "rgba(255,255,255,0.5)", "rgba(250,240,230,0.123)",
  "rgba(240,248,255,0.333)", "rgba(245,245,220,0.999)", "rgba(0,0,0,0.2)", "rgba(0,0,0,0.26)",
  "rgba(37,99,235,0.18)", "rgba(37,99,235,0.6)", "rgb(254 243 199 / 40%)", "rgb(254 243 199 / 0.251)",
  "hsl(210, 100%, 97%)", "hsl(0 0% 100% / 0.22)", "hsla(48, 96%, 89%, 0.7)", "hsl(220, 13%, 18%)",
];

const mail = (name: string, html: string, extra: Partial<SyntheticMail> = {}): SyntheticMail => ({
  name,
  html,
  ...extra,
});

/**
 * The sanitizer returns the body of the parsed mail, so a style sheet that opens the mail
 * (it is parsed into the head) is dropped, while one that follows body content is kept.
 * Mails with a style sheet come both ways.
 */
const afterLead = (html: string) => `<p class="lead" style="color:#374151">Lead-in line.</p>${html}`;

function nestedBackgrounds(): string {
  return `
<table width="600" bgcolor="#f3f4f6" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb">
  <tr><td style="padding:24px;background:#ffffff">
    <h1 style="color:#111827;margin:0 0 12px">Autumn schedule</h1>
    <p style="color:#374151">The workshop moves to <b>Thursday</b>. <span style="color:#6b7280">Rooms stay the same.</span></p>
    <div style="background-color:#eff6ff;border:1px solid #bfdbfe;padding:12px">
      <p style="margin:0;color:#1e3a8a">Bring the printed handout.</p>
      <a href="https://example.test/handout" style="display:inline-block;background:#2563eb;color:#ffffff;padding:8px 14px;border-radius:6px">Open handout</a>
      <span style="background:#111827;color:#fff;padding:2px 6px">NEW</span>
      <span style="background:rgba(17,24,39,0.2);color:#111">soft badge</span>
      <span style="background:rgba(17,24,39,0.26);color:#fff">firmer badge</span>
    </div>
    <div style="background:linear-gradient(#fff,#eee);color:#222">Gradient panel <i>with emphasis</i></div>
    <div style="background:url(${PIXEL}) #fde68a;color:#78350f">Picture panel</div>
  </td></tr>
  <tr><td bgcolor="#111827" style="padding:16px"><font color="#f9fafb">Footer on a dark band</font> <font color="#9ca3af" size="2" face="Arial">small print</font></td></tr>
</table>`;
}

function translucentLadder(): string {
  const alphas = [0, 0.05, 0.1, 0.12, 0.13, 0.15, 0.16, 0.2, 0.25, 0.26, 0.3, 0.5, 0.123, 0.333, 0.999, 1];
  let html = "";
  for (const outer of alphas) {
    html += `<div style="background-color:rgba(255,255,255,${outer});padding:2px"><span>outer ${outer}</span>`;
    for (const inner of alphas) {
      html += `<p style="background-color:rgba(20,30,40,${inner});margin:0"><span style="color:#444">text</span> <b>bold</b><em style="color:rgba(0,0,0,0.5)">faint</em></p>`;
    }
    html += `<div><div><span style="color:#fff">white three levels down</span><u>plain</u></div></div></div>`;
  }
  return html;
}

function zebraTable(): string {
  let rows = "";
  for (let row = 0; row < 24; row++) {
    const bg = row % 2 ? "#f9fafb" : "#ffffff";
    let cells = "";
    for (let col = 0; col < 8; col++) {
      const style = col === 3 ? ` style="color:#b91c1c;border-top:1px solid #f3f4f6"` : col === 5 ? ` style="background-color:#fef3c7"` : "";
      cells += `<td${style}>R${row}C${col} <span>${row * col}</span></td>`;
    }
    rows += `<tr bgcolor="${bg}" style="border-color:#e5e7eb">${cells}</tr>`;
  }
  return `<table border="1" bordercolor="#e5e7eb" style="border-collapse:collapse;border-color:#d1d5db;color:#1f2937"><thead><tr style="background:#1f2937;color:#f9fafb"><th colspan="8">Inventory</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function beyondTheLimit(): string {
  // More than the 4000 elements the dark pass visits, with backgrounds at several depths.
  let html = "";
  for (let section = 0; section < 45; section++) {
    const bg = ["#ffffff", "#111827", "rgba(255,255,255,0.2)", "#fef3c7", "transparent"][section % 5];
    let rows = "";
    for (let row = 0; row < 12; row++) {
      rows += `<tr><td style="${row % 4 === 0 ? "background:#e0f2fe;" : ""}color:#0f172a"><span>${section}.${row}</span><b style="color:#475569">b</b><i>i</i><u>u</u><em>e</em></td></tr>`;
    }
    html += `<div style="background-color:${bg};padding:4px"><h3 style="color:#1e293b">Section ${section}</h3><table>${rows}</table></div>`;
  }
  return html;
}

function premarked(): string {
  return `
<div data-waftmail-dark="1" style="background:#ffffff;color:#111">
  <p>already handled, light background kept as it is</p>
  <span style="color:#222">child of a handled element</span>
  <div><div data-waftmail-dark="1"><em style="color:#333">handled inside unhandled</em><b>b</b></div><i>i</i></div>
</div>
<div style="background:#fff"><p data-waftmail-dark="1" style="background:#000;color:#000">marked black on black</p><span>after</span></div>
<div data-waftmail-dark="0" style="background:#fff;color:#000">a different value is not a mark</div>
<section data-waftmail-dark="1"><article><div><span style="color:#555">deep under a mark</span><div style="background:rgba(255,255,255,0.3)"><b>b</b></div></div></article></section>`;
}

function styleSheetMail(): string {
  return `
<style>
  body { background-color: #ffffff !important; color: #222; }
  .card { background: #fff; border: 1px solid #eee; }
  .card .title { color: #111; }
  .card > .muted { color: rgba(0,0,0,0.45); }
  td { background-color: inherit; }
  .cur { background-color: currentColor; color: #fafafa; }
  .cur span { color: #101010; }
  .sib + .sib { background: #eeeeee; }
  .first ~ p { color: #333333; }
  [data-waftmail-dark="1"] > .child { background: #f0f0f0; }
  [data-waftmail-dark="1"] + .next { background-color: #fffbeb; color: #000; }
  [style*="color"] ~ .after-styled { background: #dddddd; }
  [style*="important"] > .under-important { background: #cccccc; color: #000000; }
  .imp { background-color: #ffffff !important; color: #000000 !important; }
  .dark-band { background: #0b1220; color: #e5e7eb; }
  .dark-band a { color: #93c5fd; }
  .none { display: none; background: #fff; }
  .contents { display: contents; background: #fff; }
  .contents span { color: #123; }
  p:not(.title):nth-child(odd) { border-top: 1px solid #fafafa; }
  @media (max-width: 9999px) { .wide { background: #fdf2f8; color: #831843; } }
</style>
<div class="card"><p class="title">Card title</p><p class="muted">muted line</p>
  <table style="background-color:#fef9c3"><tr><td>inherits the table colour <span>span</span></td><td style="color:#444">second</td></tr></table>
  <div class="cur">current colour block <span>inside</span></div>
  <div class="sib">one</div><div class="sib">two <b>b</b></div><div class="sib">three</div>
  <p class="first">first</p><p>after first</p><p style="color:#000">styled</p><p class="after-styled">after styled</p>
  <div><span class="child">child of a handled parent</span></div><div class="next">next to a handled sibling <i>i</i></div>
  <div class="imp">important rules <span>span</span></div>
  <div><p class="under-important">under an element that gets an important style</p></div>
  <div class="dark-band">dark band <a href="https://example.test/a">link</a> <span>span</span></div>
  <div class="none"><span>hidden</span></div><div class="contents"><span>contents child</span></div>
  <div class="wide">media rule</div>
</div>`;
}

function hasSelectorMail(escaped: boolean): string {
  const has = escaped ? ":h\\61s" : ":has";
  return `
<style>
  .wrap${has}([data-waftmail-dark="1"]) { background: #ffffff; }
  .w2${has}(> span[style*="color"]) { background-color: #000000; }
  .w3${has}(.late[data-waftmail-dark="1"]) .inner { background: #fde68a; }
  .row${has}(+ .row[data-waftmail-dark]) { background: #e0e7ff; }
</style>
<div class="wrap"><span>first child, the wrapper is still unmarked</span><span>second child</span><p><b>third</b> <i style="color:#222">fourth</i></p></div>
<div class="w2"><span>one</span><span style="color:#333">two</span><em>three</em></div>
<div class="w3"><div class="inner"><span>a</span><span>b</span><span>c</span></div><div class="late">late <b>x</b></div><div class="inner"><span>d</span></div></div>
<div class="row"><span>r1</span></div><div class="row"><span>r2</span></div><div class="row"><span>r3</span></div>`;
}

function motionMail(): string {
  return `
<style>
  .t { transition: background-color 2s, color 2s, border-color 2s; background: #ffffff; color: #111111; border: 1px solid #f5f5f5; }
  @keyframes pulse { from { background-color: #ffffff; color: #000000; } to { background-color: #000000; color: #ffffff; } }
  .a { animation: pulse 3s linear infinite; }
  .a2 { animation: pulse 3s linear -1.5s infinite paused; }
</style>
<div class="t">transition parent <span>child</span><div><b>grandchild</b><i style="color:#555">styled</i></div></div>
<div class="a">animated parent <span>child</span><p>para <em>em</em></p></div>
<div class="a2">paused halfway <span>child</span><p style="color:#777">para</p></div>`;
}

function deepChain(): string {
  let open = `<div style="background:#ffffff;color:#1f2937">`;
  let close = `</div>`;
  for (let depth = 0; depth < 70; depth++) {
    open += depth % 9 === 4 ? `<div style="background-color:rgba(255,255,255,0.2)">` : depth % 23 === 11 ? `<div style="background:#0f172a">` : `<div>`;
    close = `</div>` + close;
  }
  let leaves = "";
  for (let i = 0; i < 120; i++) leaves += `<span${i % 7 === 0 ? ` style="color:#64748b"` : ""}>leaf ${i}</span>`;
  return open + leaves + close;
}

function linksAndImages(): string {
  return `
<p>Read the <a href="https://example.test/notes?id=1" target="_blank" ping="https://example.test/ping">meeting notes</a>,
write to <a href="mailto:team@example.test">team@example.test</a>, or ignore <a href="javascript:alert(1)">this</a>.</p>
<p><img src="cid:logo@example.test" width="120" height="40" alt="Logo"> <img src="cid:missing@example.test" alt="Missing">
<img src="https://example.test/banner.png" width="600" alt="Banner"> <img src="https://example.test/icon.png" width="24" height="24" alt="">
<img src="//example.test/protocol-relative.png" srcset="https://example.test/a.png 1x, https://example.test/b.png 2x">
<img src="https://example.test/open.gif" width="1" height="1"> <img src="https://www.google-analytics.com/collect?v=1" width="2" height="2">
<img src="${PIXEL}" alt="inline data"><picture><source srcset="https://example.test/p.webp"><img src="https://example.test/p.png"></picture></p>
<map name="m"><area href="https://example.test/area" shape="rect" coords="0,0,10,10" alt="Area"></map>
<table background="https://example.test/bg.png"><tr><td background="https://example.test/cell.png">cell</td></tr></table>
<form action="https://example.test/post"><input name="q"><button>Go</button></form>
<script>window.bad = 1</script><iframe src="https://example.test/"></iframe><object data="x"></object>
<a href="https://example.test/x" onclick="steal()" onmouseover="x()">handlers</a>
<div class="gmail_quote">On Monday someone wrote:<blockquote type="cite">quoted <span style="color:#500050">text</span></blockquote></div>
<div id="divRplyFwdMsg"><font size="2" face="Calibri" color="#000000">From: sender@example.test</font></div>`;
}

function darkDeclared(): string {
  return `<meta name="color-scheme" content="light dark"><style>@media (prefers-color-scheme: dark) { .x { color: #fff; } }</style>
<div class="x" style="background:#000;color:#eee">This mail brings its own dark colours. <span style="color:#fff">ok</span></div>`;
}

function svgAndOddities(): string {
  return `
<svg width="40" height="20" viewBox="0 0 40 20" style="background:#ffffff"><rect width="40" height="20" fill="#ffffff" style="color:#000"></rect><text x="2" y="14" style="fill:#111">svg</text></svg>
<div style="color:currentColor;background:inherit">inherit and currentColor</div>
<div style="background-color:initial;color:initial">initial</div>
<div style="border-top-color:#ffffff;border-style:solid;border-width:1px">light top border</div>
<div style="border:2px solid rgba(255,255,255,0.1)">faint border</div>
<div style="border-color:#000">dark border</div>
<p style="color:rgba(0,0,0,0.1)">nearly invisible text</p>
<p style="color:rgba(0,0,0,0.15)">threshold text</p>
<p style="color:rgba(0,0,0,0.16)">just over the threshold</p>
<p style="color: #2563EB">brand blue</p><p style="color:#ff0000">red</p><p style="color:hsl(120, 100%, 20%)">green</p>
<pre style="background:#f6f8fa;color:#24292f"><code>const answer = 42;</code></pre>
<blockquote style="border-left:3px solid #d0d7de;color:#57606a">quote</blockquote>
<ul><li style="color:#000">one</li><li>two<ul><li style="background:#fff">nested</li></ul></li></ul>
<div style="background:#FFF"></div><div></div><br><hr style="border-color:#eee;background-color:#eee;color:#eee">`;
}

function randomMail(random: SeededRandom, size: number, withHas: boolean): string {
  const classes = ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"];
  const color = () => random.pick(COLORS);
  const selectors = [
    ".c0", ".c1 .c2", ".c3 > .c4", ".c5 + .c6", ".c7 ~ .c0", "td", "span.c2", "div .c5 span",
    "[data-waftmail-dark=\"1\"] .c2", "[data-waftmail-dark=\"1\"] + .c3", "[style*=\"color\"] + .c4",
    "[style*=\"important\"] .c6", ".c1:not(.c2)", "p:nth-child(2n)", ".c4:last-child", "b, i",
  ];
  if (withHas) {
    selectors.push(".c0:has(.c1)", ".c2:has([data-waftmail-dark=\"1\"])", ".c3:has(> [style*=\"color\"])", "div:has(+ [data-waftmail-dark])");
  }
  let css = "";
  const rules = random.int(4, 14);
  for (let i = 0; i < rules; i++) {
    const declarations: string[] = [];
    if (random.chance(0.7)) declarations.push(`background-color: ${random.pick([color(), "inherit", "currentColor"])}${random.chance(0.15) ? " !important" : ""}`);
    if (random.chance(0.6)) declarations.push(`color: ${random.pick([color(), "inherit"])}${random.chance(0.15) ? " !important" : ""}`);
    if (random.chance(0.25)) declarations.push(`border: 1px solid ${color()}`);
    css += `${random.pick(selectors)} { ${declarations.join("; ")} }\n`;
  }

  const tags = ["div", "div", "div", "p", "span", "span", "b", "i", "a", "section", "ul", "li", "h2", "blockquote", "font", "table"];
  let made = 0;
  const element = (depth: number): string => {
    made++;
    const tag = random.pick(tags);
    const attrs: string[] = [];
    if (random.chance(0.35)) attrs.push(`class="${random.pick(classes)}${random.chance(0.3) ? " " + random.pick(classes) : ""}"`);
    const style: string[] = [];
    if (random.chance(0.25)) style.push(`background-color:${color()}`);
    else if (random.chance(0.08)) style.push(`background:${random.pick([color(), "linear-gradient(#fff,#ddd)", "#fff url(" + PIXEL + ")"])}`);
    if (random.chance(0.3)) style.push(`color:${color()}`);
    if (random.chance(0.1)) style.push(`border:1px solid ${color()}`);
    if (random.chance(0.03)) style.push(random.pick(["display:none", "display:contents", "display:inline-block"]));
    if (style.length) attrs.push(`style="${style.join(";")}"`);
    if (random.chance(0.05)) attrs.push(`bgcolor="${random.pick(["#ffffff", "#f0f0f0", "#202020", "white"])}"`);
    if (tag === "font" && random.chance(0.7)) attrs.push(`color="${random.pick(["#000000", "#333333", "#ffffff", "red"])}"`);
    if (random.chance(0.04)) attrs.push(`data-waftmail-dark="1"`);
    const open = `<${tag}${attrs.length ? " " + attrs.join(" ") : ""}>`;
    if (tag === "table") {
      let rows = "";
      const count = random.int(1, 3);
      for (let r = 0; r < count; r++) {
        made += 2;
        rows += `<tr${random.chance(0.3) ? ` bgcolor="${random.pick(["#ffffff", "#eeeeee", "#111111"])}"` : ""}><td>${depth < 7 && made < size ? element(depth + 2) : "cell"}</td></tr>`;
      }
      return `${open}${rows}</table>`;
    }
    let inner = random.chance(0.6) ? "text " : "";
    const children = depth >= 9 ? 0 : random.int(0, depth < 2 ? 5 : 3);
    for (let i = 0; i < children && made < size; i++) inner += element(depth + 1);
    return `${open}${inner}</${tag}>`;
  };
  let body = "";
  while (made < size) body += element(0);
  return `<style>\n${css}</style>\n${body}`;
}

export function buildCorpus(): SyntheticMail[] {
  const random = seededRandom(2026);
  const mails: SyntheticMail[] = [
    mail("plain paragraphs", `<p>Hello,</p><p>The notes from Tuesday are attached. <b>Thanks</b> for joining.</p><p>— Sam</p>`),
    mail("text only", "", { text: "A message without any HTML part.\nSecond line <not a tag> & more." }),
    mail("nested backgrounds", nestedBackgrounds()),
    mail("translucent ladder", translucentLadder()),
    mail("zebra table", zebraTable()),
    mail("beyond 4000 elements", beyondTheLimit()),
    mail("pre-marked elements", premarked()),
    mail("style sheet", styleSheetMail()),
    mail("style sheet in body", afterLead(styleSheetMail())),
    mail("has selector", hasSelectorMail(false)),
    mail("has selector in body", afterLead(hasSelectorMail(false))),
    mail("escaped has selector", hasSelectorMail(true)),
    mail("escaped has selector in body", afterLead(hasSelectorMail(true))),
    mail("transitions and animations", motionMail()),
    mail("transitions and animations in body", afterLead(motionMail())),
    mail("deep chain", deepChain()),
    mail("links and images", linksAndImages(), {
      attachments: [
        { id: "att-logo", messageId: "m", filename: "logo.png", mimeType: "image/png", size: 68, isInline: true, contentId: "<Logo@Example.test>", previewDataUrl: PIXEL },
        { id: "att-doc", messageId: "m", filename: "notes.pdf", mimeType: "application/pdf", size: 1200, isInline: false, contentId: null, previewDataUrl: null },
        { id: "att-late", messageId: "m", filename: "late.png", mimeType: "image/png", size: 68, isInline: true, contentId: "<missing@example.test>", previewDataUrl: null },
      ],
    }),
    mail("declares a dark scheme", darkDeclared()),
    mail("svg and oddities", svgAndOddities()),
    mail("empty", ""),
    mail("unclosed and misnested", `<div style="background:#fff"><p style="color:#000">open <b>bold <i>both</b> italic</i><table><tr><td>cell<div>stray</table><span>tail`),
  ];
  for (let i = 0; i < 28; i++) {
    const html = randomMail(random, random.int(30, 260), false);
    mails.push(mail(`random ${i}`, i % 2 ? afterLead(html) : html));
  }
  for (let i = 0; i < 8; i++) {
    const html = randomMail(random, random.int(30, 200), true);
    mails.push(mail(`random with has ${i}`, i % 4 ? afterLead(html) : html));
  }
  return mails;
}
