import type { Lang } from "./i18n";

// The demo window: a hand-built stand-in for Waft's main window, laid out like the
// real one and dressed in the app's own colours. Every message in it is invented.

type MailId = "review" | "beans" | "foreign" | "phish" | "invoice" | "invoice2" | "hike";

interface Mail {
  id: MailId;
  from: string;
  addr: string;
  subject: string;
  snippet: string;
  time: string;
  unread?: boolean;
  risk?: boolean;
  /** The walkthrough step this message belongs to. */
  step?: number;
}

interface Copy {
  all: string;
  summary: string;
  compose: string;
  nav: Array<[string, string, string?]>;
  boxes: [string, string];
  search: string;
  query: string;
  found: string;
  mails: Mail[];
  invoiceBody: string[];
  invoiceFile: string;
  reviewBody: string[];
  reviewFile: string;
  replyTitle: string;
  replyHint: string;
  draft: string;
  saved: string;
  send: string;
  guardTitle: string;
  guard: Array<[string, string]>;
  guardAct: string;
  phishBody: string[];
  lingo: string;
  original: string;
  foreignBody: string[];
  translated: string[];
  credit: string;
  plainBody: Record<"beans" | "hike", string[]>;
  me: string;
}

const ICON = {
  inbox: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M2 9.5l1.8-5.8h8.4L14 9.5v3H2v-3zm0 0h3.5l.8 1.5h3.4l.8-1.5H14"/></svg>',
  star: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 2.2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4L2.2 6.5l4-.6L8 2.2z"/></svg>',
  clock: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.4"/></svg>',
  draft: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M9.2 2.2H4v11.6h8V5L9.2 2.2zm0 0V5H12"/></svg>',
  sent: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M14 2L7.2 8.8M14 2L9.6 14l-2.4-5.2L2 6.4 14 2z"/></svg>',
  archive: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M2 3.5h12v3H2v-3zm1 3v6h10v-6M6.5 9h3"/></svg>',
  search: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="7" cy="7" r="4.3"/><path d="M10.2 10.2L13.5 13.5"/></svg>',
  pen: '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M10.8 2.6l2.6 2.6-7.6 7.6-3.2.6.6-3.2 7.6-7.6z"/></svg>',
  reply: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M6.5 4L2.5 8l4 4M2.5 8H9c2.5 0 4.5 1.5 4.5 4.5"/></svg>',
  trash: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M3 4.5h10M6.2 4.5V3h3.6v1.5M4.2 4.5l.6 8.5h6.4l.6-8.5"/></svg>',
  clip: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M12.5 7.2l-4.7 4.7a2.5 2.5 0 01-3.5-3.5l5-5a1.7 1.7 0 012.4 2.4l-4.9 4.9a.8.8 0 01-1.2-1.2L10 5.2"/></svg>',
  shield: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 1.8l5 1.9v3.8c0 3.2-2.1 5.6-5 6.7-2.9-1.1-5-3.5-5-6.7V3.7l5-1.9zM8 5.2v3.3M8 10.8v.1"/></svg>',
  check: '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M3.2 8.4l3 3 6.6-6.8"/></svg>',
  globe: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="5.8"/><path d="M2.2 8h11.6M8 2.2c2 2 2 9.6 0 11.6M8 2.2c-2 2-2 9.6 0 11.6"/></svg>',
  warn: '<svg class="flag" viewBox="0 0 16 16" width="13" height="13"><path d="M8 2.2l6 10.6H2L8 2.2zM8 6.5v3M8 11.2v.1"/></svg>',
  more: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M3.5 8h.1M8 8h.1M12.5 8h.1"/></svg>',
};

const COPY: Record<Lang, Copy> = {
  zh: {
    all: "全部邮箱",
    summary: "2 账号 · 3 未读",
    compose: "写邮件",
    nav: [
      ["inbox", "收件箱", "3"],
      ["star", "星标邮件"],
      ["clock", "稍后处理"],
      ["draft", "草稿箱", "1"],
      ["sent", "已发送"],
      ["archive", "归档"],
    ],
    boxes: ["个人 · Gmail", "工作 · Outlook"],
    search: "搜索邮件",
    query: "发票",
    found: "本机搜索 · 2 封",
    mails: [
      { id: "review", from: "陈禾", addr: "chenhe@qichuan.example", subject: "周五评审的材料", snippet: "附件是更新后的方案，第三页的时间线改过了，麻烦周四前看一眼。", time: "09:42", unread: true, step: 1 },
      { id: "beans", from: "青屿咖啡", addr: "hello@qingyu.example", subject: "十二月的豆子已寄出", snippet: "你订的两包豆子今天从大理发出，预计三天后到。", time: "08:15", unread: true },
      { id: "foreign", from: "Lars Eriksson", addr: "lars@nordlys-press.example", subject: "Re: Notes on the spring issue", snippet: "Thanks for the draft. I read it on the train this morning and", time: "昨天", step: 3 },
      { id: "phish", from: "账户安全中心", addr: "notice@acct-verify.example", subject: "您的账户将在 24 小时后停用", snippet: "请立即点击下方链接完成身份验证，否则账户将被永久停用。", time: "昨天", unread: true, risk: true, step: 2 },
      { id: "invoice", from: "栖川设计", addr: "billing@qichuan.example", subject: "十一月发票", snippet: "附件为本月发票，抬头和税号已按上次确认的信息填写。", time: "周一", step: 0 },
      { id: "hike", from: "林见川", addr: "jianchuan@qingyu.example", subject: "周末去爬山吗", snippet: "天气预报说周六放晴，早上七点出发怎么样？", time: "周日" },
      { id: "invoice2", from: "陈禾", addr: "chenhe@qichuan.example", subject: "Re: 发票抬头确认", snippet: "抬头就用公司全称，发票开好后直接发我邮箱。", time: "11月18日" },
    ],
    invoiceBody: ["予安，你好：", "附件为十一月的发票，抬头和税号已按上次确认的信息填写。如有问题，直接回复这封邮件即可。", "栖川设计 财务"],
    invoiceFile: "栖川设计_2026-11.pdf · 86 KB",
    reviewBody: ["予安：", "附件是更新后的方案，第三页的时间线改过了，麻烦周四前看一眼。评审定在周五下午三点。", "陈禾"],
    reviewFile: "评审方案_v3.pdf · 1.4 MB",
    replyTitle: "确认回复收件人",
    replyHint: "请核对下面的实际投递地址。",
    draft: "收到。第三页我今晚看完，周四上午把意见发你。",
    saved: "已保存至草稿箱",
    send: "发送",
    guardTitle: "发件来源需谨慎核实",
    guard: [
      ["发件域验证失败", "显示为「账户安全中心」，实际来自 acct-verify.example"],
      ["异常链接", "链接文字与实际地址不一致"],
      ["微型远程图片", "2 张，常用于跟踪邮件是否被打开"],
    ],
    guardAct: "移入垃圾邮件",
    phishBody: ["尊敬的用户：", "我们检测到您的账户存在异常登录。请在 24 小时内<u>点击此处</u>完成身份验证，否则账户将被永久停用。"],
    lingo: "检测到外语邮件内容",
    original: "显示原文",
    foreignBody: ["Hi Yu'an,", "Thanks for the draft. I read it on the train this morning and the opening works well. Could we move the interview to the second spread? I will send my notes by Thursday.", "Lars"],
    translated: ["予安，你好：", "谢谢你发来的初稿。我今天早上在火车上读完了，开头写得很好。能不能把访谈挪到第二个跨页？我周四前把批注发给你。", "Lars"],
    credit: "译文来自你配置的翻译服务",
    plainBody: {
      beans: ["予安，你好：", "你订的两包豆子今天从大理发出，预计三天后到。这一批是水洗的，建议放一周再喝。", "青屿咖啡"],
      hike: ["天气预报说周六放晴，早上七点出发怎么样？我带水和面包。", "见川"],
    },
    me: "我",
  },
  en: {
    all: "All inboxes",
    summary: "2 accounts · 3 unread",
    compose: "Compose",
    nav: [
      ["inbox", "Inbox", "3"],
      ["star", "Starred"],
      ["clock", "Snoozed"],
      ["draft", "Drafts", "1"],
      ["sent", "Sent"],
      ["archive", "Archive"],
    ],
    boxes: ["Personal · Gmail", "Work · Outlook"],
    search: "Search mail",
    query: "invoice",
    found: "Local search · 2 results",
    mails: [
      { id: "review", from: "Priya Mehta", addr: "priya@meridian.example", subject: "Materials for Friday's review", snippet: "The updated proposal is attached. I changed the timeline on page three.", time: "09:42", unread: true, step: 1 },
      { id: "beans", from: "Hokkaido Ceramics", addr: "studio@hokkaido-ceramics.example", subject: "Your December order has shipped", snippet: "Two mugs left the studio today and should arrive in about three days.", time: "08:15", unread: true },
      { id: "foreign", from: "陈禾", addr: "chenhe@qichuan.example", subject: "Re: 关于春季刊的几点想法", snippet: "谢谢你发来的初稿。我今天早上在火车上读完了，开头写得很好。", time: "Yesterday", step: 3 },
      { id: "phish", from: "Account Security Center", addr: "notice@acct-verify.example", subject: "Your account closes in 24 hours", snippet: "Verify your identity with the link below or the account will be closed.", time: "Yesterday", unread: true, risk: true, step: 2 },
      { id: "invoice", from: "Meridian Press", addr: "billing@meridian.example", subject: "November invoice", snippet: "This month's invoice is attached, using the billing details you confirmed.", time: "Mon", step: 0 },
      { id: "hike", from: "Nia Okafor", addr: "nia@tidewater.example", subject: "Hiking this weekend?", snippet: "The forecast says Saturday will clear up. Shall we leave at seven?", time: "Sun" },
      { id: "invoice2", from: "Priya Mehta", addr: "priya@meridian.example", subject: "Re: Invoice billing name", snippet: "Use the full company name, then send the invoice straight to my inbox.", time: "Nov 18" },
    ],
    invoiceBody: ["Hi Noor,", "The November invoice is attached, using the billing details you confirmed last time. Reply to this message if anything looks off.", "Meridian Press, Accounts"],
    invoiceFile: "Meridian_2026-11.pdf · 86 KB",
    reviewBody: ["Noor,", "The updated proposal is attached. I changed the timeline on page three. Could you take a look before Thursday? The review is on Friday at three.", "Priya"],
    reviewFile: "Review_proposal_v3.pdf · 1.4 MB",
    replyTitle: "Confirm reply recipients",
    replyHint: "Check the actual delivery address below.",
    draft: "Got it. I will read page three tonight and send notes Thursday morning.",
    saved: "Saved to Drafts",
    send: "Send",
    guardTitle: "Verify this sender before acting",
    guard: [
      ["Sender domain failed verification", "Shown as Account Security Center, sent from acct-verify.example"],
      ["Unusual link", "The link text does not match where it leads"],
      ["Tiny remote images", "2 found, often used to track whether mail is opened"],
    ],
    guardAct: "Move to spam",
    phishBody: ["Dear customer,", "We detected an unusual sign-in to your account. <u>Click here</u> within 24 hours to verify your identity, or the account will be permanently closed."],
    lingo: "Foreign-language message detected",
    original: "Show original",
    foreignBody: ["Noor，你好：", "谢谢你发来的初稿。我今天早上在火车上读完了，开头写得很好。能不能把访谈挪到第二个跨页？我周四前把批注发给你。", "陈禾"],
    translated: ["Hi Noor,", "Thanks for the draft. I read it on the train this morning and the opening works well. Could we move the interview to the second spread? I will send my notes by Thursday.", "Chen He"],
    credit: "Translated by the service you configured",
    plainBody: {
      beans: ["Hi Noor,", "Two mugs left the studio today and should arrive in about three days. The glaze on this batch is a little darker than the photos.", "Hokkaido Ceramics"],
      hike: ["The forecast says Saturday will clear up. Shall we leave at seven? I will bring water and bread.", "Nia"],
    },
    me: "Me",
  },
};

const STEP_MAIL: MailId[] = ["invoice", "review", "phish", "foreign"];
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function createMock(root: HTMLElement, getLang: () => Lang, onPick: (step: number) => void) {
  let step = 0;
  /** A message opened by hand, outside the walkthrough. */
  let picked: MailId | null = null;
  let timers: number[] = [];
  const quick = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const later = (fn: () => void, ms: number) => {
    timers.push(window.setTimeout(fn, quick ? 0 : ms));
  };

  function mark(text: string, c: Copy, on: boolean) {
    const safe = esc(text);
    if (!on) return safe;
    return safe.replace(new RegExp(c.query, "gi"), (m) => `<mark>${m}</mark>`);
  }

  function rows(c: Copy, searching: boolean, current: MailId) {
    const list = searching
      ? c.mails.filter((m) => m.id === "invoice" || m.id === "invoice2")
      : c.mails.filter((m) => m.id !== "invoice2");
    return list
      .map((m, n) => {
        const go = m.step !== undefined || m.id === "beans" || m.id === "hike";
        return `<button type="button" class="m-row${m.id === current ? " on" : ""}" style="--n:${n}" data-mail="${m.id}"${go ? "" : " disabled"}>
          ${m.unread && !searching ? '<i class="dot"></i>' : ""}
          <span class="top"><span class="from">${esc(m.from)}</span>${m.risk ? ICON.warn : ""}<span class="time">${esc(m.time)}</span></span>
          <span class="subj">${mark(m.subject, c, searching)}</span>
          <span class="snip">${mark(m.snippet, c, searching)}</span>
        </button>`;
      })
      .join("");
  }

  function head(c: Copy, id: MailId) {
    const m = c.mails.find((x) => x.id === id)!;
    return `<h3 class="m-subject">${esc(m.subject)}</h3>
      <div class="m-from">
        <span class="m-avatar">${esc(Array.from(m.from)[0])}</span>
        <div><b>${esc(m.from)}</b><small>${esc(m.addr)}</small></div>
        <time>${esc(m.time)}</time>
      </div>`;
  }

  const paras = (lines: string[], cls = "") =>
    `<div class="m-text ${cls}">${lines.map((l) => `<p>${l}</p>`).join("")}</div>`;

  function reader(c: Copy, id: MailId) {
    const tools = `<div class="m-tools"><span>${ICON.reply}</span><span>${ICON.archive}</span><span>${ICON.clock}</span><span>${ICON.star}</span><span class="gap"></span><span>${ICON.trash}</span><span>${ICON.more}</span></div>`;
    let body = "";
    let dock = "";
    if (id === "invoice") {
      const lines = c.invoiceBody.map((l) => mark(l, c, picked === null));
      body = `${head(c, id)}${paras(lines)}<span class="m-file">${ICON.clip}${esc(c.invoiceFile)}</span>`;
    } else if (id === "review") {
      body = `${head(c, id)}${paras(c.reviewBody.map(esc))}<span class="m-file">${ICON.clip}${esc(c.reviewFile)}</span>`;
      const to = c.mails.find((m) => m.id === "review")!;
      dock = `<div class="m-reply">
        <div class="m-check"><b>${ICON.shield}${esc(c.replyTitle)}</b><small>${esc(c.replyHint)}</small><span class="m-chip">${ICON.check}${esc(to.from)} &lt;${esc(to.addr)}&gt;</span></div>
        <div class="m-draft" data-draft></div>
        <div class="m-send"><span data-saved></span><b>${esc(c.send)}</b></div>
      </div>`;
    } else if (id === "phish") {
      body = `<div class="m-guard">
          <h4>${ICON.shield}${esc(c.guardTitle)}</h4>
          <ul>${c.guard.map(([a, b]) => `<li><span><b>${esc(a)}</b> · ${esc(b)}</span></li>`).join("")}</ul>
          <span class="act">${esc(c.guardAct)}</span>
        </div>${head(c, id)}${paras(c.phishBody, "dim")}`;
    } else if (id === "foreign") {
      body = `<div class="m-lingo">${ICON.globe}<span>${esc(c.lingo)}</span><b>${esc(c.original)}</b></div>
        ${head(c, id)}
        <div class="m-swap" data-swap>${paras(c.foreignBody.map(esc), "m-before")}${paras(c.translated.map(esc), "m-after")}</div>
        <p class="m-credit">${esc(c.credit)}</p>`;
    } else if (id === "beans" || id === "hike") {
      body = `${head(c, id)}${paras(c.plainBody[id].map(esc))}`;
    }
    return `${tools}<div class="m-body">${body}</div>${dock}`;
  }

  function render() {
    timers.forEach((id) => window.clearTimeout(id));
    timers = [];
    const c = COPY[getLang()];
    const current = picked ?? STEP_MAIL[step];
    const searching = step === 0 && picked === null;
    root.dataset.step = picked === null ? String(step) : "x";

    root.innerHTML = `
      <div class="m-side">
        <div class="m-lights"><i></i><i></i><i></i></div>
        <div class="m-acct"><b>${esc(c.all)}</b><span>${esc(c.summary)}</span></div>
        <div class="m-compose">${ICON.pen}${esc(c.compose)}</div>
        <ul class="m-nav">${c.nav
          .map(([icon, label, n], i) => `<li class="${i === 0 ? "on" : ""}">${ICON[icon as keyof typeof ICON]}${esc(label)}${n ? `<em>${n}</em>` : ""}</li>`)
          .join("")}</ul>
        <div class="m-boxes"><span><i></i>${esc(c.boxes[0])}</span><span><i style="--c:#16a34a"></i>${esc(c.boxes[1])}</span></div>
      </div>
      <div class="m-list">
        <div class="m-search">${ICON.search}<span class="m-query" data-query></span><span class="m-ph">${esc(c.search)}</span><kbd>⌘K</kbd></div>
        <div class="m-count" data-count></div>
        <div class="m-rows" data-rows>${rows(c, false, searching ? "review" : current)}</div>
      </div>
      <div class="m-read" data-read>${reader(c, searching ? "review" : current)}</div>`;

    const q = (sel: string) => root.querySelector<HTMLElement>(sel)!;

    if (searching) {
      // Type the query, then let the list narrow to what matches.
      const chars = Array.from(c.query);
      chars.forEach((_, i) => {
        later(() => (q("[data-query]").textContent = chars.slice(0, i + 1).join("")), 320 + i * 110);
      });
      later(() => {
        q("[data-count]").textContent = c.found;
        q("[data-rows]").innerHTML = rows(c, true, "invoice");
        q("[data-read]").innerHTML = reader(c, "invoice");
      }, 420 + chars.length * 110);
    } else if (current === "review") {
      const chars = Array.from(c.draft);
      chars.forEach((_, i) => {
        later(() => (q("[data-draft]").textContent = chars.slice(0, i + 1).join("")), 700 + i * 34);
      });
      later(() => (q("[data-saved]").textContent = c.saved), 900 + chars.length * 34);
    } else if (current === "foreign") {
      later(() => q("[data-swap]").classList.add("done"), 1100);
    }
  }

  root.addEventListener("click", (e) => {
    const row = (e.target as Element).closest<HTMLElement>("[data-mail]");
    if (!row || row.hasAttribute("disabled")) return;
    const id = row.dataset.mail as MailId;
    const at = STEP_MAIL.indexOf(id);
    if (at >= 0 && id !== "invoice2") {
      picked = null;
      if (at === step) render();
      else onPick(at);
      return;
    }
    picked = id;
    render();
  });

  return {
    setStep(next: number) {
      if (next === step && picked === null && root.childElementCount) return;
      step = next;
      picked = null;
      render();
    },
    refresh: render,
  };
}
