// A pretend AI service for the installed-app checks: an OpenAI-compatible chat endpoint on the
// loopback interface. Answers are scripted from the request and, when streaming is asked for,
// written out a few characters at a time so the app visibly shows them as they arrive.
// Every request is recorded so a check can see what the app sent.
import { createServer } from "node:http";

const PIECE = 2; // characters per streamed piece
const PAUSE = 70; // milliseconds between pieces

function guessCategory(text) {
  const has = (...words) => words.some((word) => text.includes(word));
  if (has("验证码", "verification code", "sign-in code", "登录验证")) return "verification";
  if (has("账单", "发票", "invoice", "receipt", "结算", "打款", "订单", "行程确认", "payment")) return "receipt";
  if (has("weekly", "newsletter", "digest")) return "newsletter";
  if (has("优惠", "折扣", "sale", "offer")) return "promotion";
  if (has("提到了你", "github", "figma", "membership", "renewed", "pull request", "apple id")) return "notification";
  return "people";
}

function decisionAnswer(payload) {
  const state = payload.STATE ?? {};
  const questions = payload.QUESTIONS ?? {};
  const text = ["subject", "body", "senderName", "senderDomain", "text", "draft"]
    .map((key) => String(state[key] ?? "")).join(" ").toLowerCase();
  // The kind of mail comes from its subject: a colleague's message may well mention Figma.
  const category = guessCategory(String(state.subject ?? "").toLowerCase() || text);
  const asks = ["？", "?", "请", "能否", "确认", "走查", "麻烦", "review"].some((word) => text.includes(word));
  const answers = {};
  for (const [key, question] of Object.entries(questions)) {
    const ask = String(question?.question ?? "").toLowerCase();
    if (question?.type === "choice") {
      const options = question.options ?? {};
      const choice = category in options ? category : (Object.keys(options)[0] ?? "other");
      answers[key] = { choice, p: 0.92 };
    } else if (ask.includes("reply")) {
      answers[key] = { p: category === "people" ? (asks ? 0.88 : 0.55) : 0.04 };
    } else if (ask.includes("attached")) {
      answers[key] = { p: ["附件", "attach", "enclosed"].some((word) => text.includes(word)) ? 0.9 : 0.05 };
    } else {
      answers[key] = { p: 0.05 };
    }
  }
  return JSON.stringify({ answers });
}

function replyAnswer(payload) {
  const subject = String(payload.threadSubject ?? "").trim();
  const them = String(payload.replyToRecipient?.name ?? "").trim();
  const me = String(payload.myIdentity?.name ?? "").trim();
  const wish = String(payload.userInstruction ?? "").trim();
  const everyone = (payload.replyAudience ?? []).length > 1;
  const revision = String(payload.revision ?? "").trim();
  const hello = everyone ? "各位好！" : (them ? them + "，您好！" : "您好！");
  const point = wish ? "关于这件事：" + wish.replace(/。$/, "") + "。" : "";
  let body;
  if (revision === "更短") {
    body = hello + "\n\n收到，谢谢。" + point + "\n\n有问题随时找我。";
  } else if (revision === "更长") {
    body = hello + "\n\n来信已收到，谢谢把情况和时间安排说得这么清楚，我仔细看过了。" + point
      + "\n\n下一步我会先把需要确认的几处细节整理成清单，明天上午发给大家。\n\n再次感谢！";
  } else if (revision === "换一版") {
    body = hello + "\n\n谢谢来信，内容我都看到了。" + point + "\n\n后面如果有新情况，我会及时告诉"
      + (everyone ? "大家" : "您") + "。\n\n此致";
  } else {
    body = hello + "\n\n来信已收到，谢谢您把情况说得这么清楚。" + point
      + "\n\n如果还有需要补充的地方，随时告诉我，我会尽快回复。\n\n祝好";
  }
  if (me) body += "\n" + me;
  return JSON.stringify({ subject: subject ? "Re: " + subject : "", textBody: body });
}

function polishAnswer(payload) {
  let html = String(payload.draftHtml ?? "").trim();
  if (!html) {
    html = String(payload.draftText ?? "").split("\n\n").filter((part) => part.trim())
      .map((part) => "<p>" + part + "</p>").join("");
  }
  return JSON.stringify({
    revisedHtml: "<p>您好，</p>" + html + "<p>如有任何问题，欢迎随时联系我。谢谢！</p>",
    revisedSubject: null,
    changeSummary: "补充了问候和结尾，原有链接和格式都保留",
  });
}

function askAnswer(payload) {
  const question = String(payload.question ?? "").trim();
  return "你问的是「" + question + "」。\n\n这段话的大意是对方在说明一件需要你知道的事。"
    + "\n\n（这是测试用的模拟 AI 服务的回答。）";
}

/** The user's own extraction rules, which the app adds after its built-in prompt. */
function rulesFrom(system) {
  const mark = "which always applies:\n";
  return system.includes(mark) ? system.split(mark)[1].trim() : "";
}

function todoAnswer(payload, rules) {
  const sources = (payload.sources ?? []).map((source) => {
    const subject = String(source.subject ?? "").trim().replace(/^((re|fwd?)\s*[:：]\s*)+/i, "");
    const short = subject.split("：")[0].split(":")[0].split("—")[0].trim().slice(0, 24) || "这封邮件";
    let items = [{ title: "回复「" + short + "」", dueOn: null }];
    if (["走查", "路线图", "评审"].some((word) => subject.includes(word))) {
      items.push({ title: "整理走查意见发给设计组", dueOn: null });
    }
    if (rules.includes("15 个字")) items = items.map((item) => ({ ...item, title: [...item.title].slice(0, 15).join("") }));
    return { index: source.index ?? 0, items: items.slice(0, 3) };
  });
  return JSON.stringify({ sources });
}

/** What kind of request this is, from the app's instructions. */
function kindOf(system) {
  if (system.includes("connectivity probe")) return "probe";
  if (system.includes("decision function")) return "decision";
  if (system.includes("revisedHtml")) return "polish";
  if (system.includes("selected passage")) return "ask";
  if (system.includes("textBody")) return "reply";
  if (system.includes('"sources"')) return "todos";
  return "other";
}

function answerFor(kind, system, payload) {
  switch (kind) {
    case "probe": return "ok";
    case "decision": return decisionAnswer(payload);
    case "polish": return polishAnswer(payload);
    case "ask": return askAnswer(payload);
    case "reply": return replyAnswer(payload);
    case "todos": return todoAnswer(payload, rulesFrom(system));
    default: return "{}";
  }
}

/**
 * Starts the service. `failNext(kind, failure)` makes the next request of that kind fail:
 * "model" (the model does not exist, 404), "key" (401) or "busy" (429).
 */
export async function startAiService() {
  const requests = [];
  const failures = new Map();
  const failure = {
    model: [404, { error: { message: "The model `waft-test-model` does not exist", code: "model_not_found" } }],
    key: [401, { error: { message: "Incorrect API key provided", code: "invalid_api_key" } }],
    busy: [429, { error: { message: "Rate limit reached for requests", code: "rate_limit_exceeded" } }],
  };
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", async () => {
      const sendJson = (status, value) => {
        const data = JSON.stringify(value);
        response.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) });
        response.end(data);
      };
      if (request.method !== "POST" || !request.url.endsWith("/chat/completions")) {
        return sendJson(404, { error: { message: "Not found" } });
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        return sendJson(400, { error: { message: "Malformed JSON" } });
      }
      const messages = body.messages ?? [];
      const system = String(messages[0]?.content ?? "");
      const user = String(messages.at(-1)?.content ?? "");
      let payload = {};
      try { payload = JSON.parse(user); } catch {}
      const kind = kindOf(system);
      const record = {
        kind, model: body.model, stream: !!body.stream, payload, system,
        rules: kind === "todos" ? rulesFrom(system) : undefined,
        finished: false, aborted: false, status: 200,
      };
      requests.push(record);
      const planned = failures.get(kind);
      if (planned) {
        failures.delete(kind);
        record.status = failure[planned][0];
        return sendJson(...failure[planned]);
      }
      const content = answerFor(kind, system, payload);
      if (!body.stream) {
        record.finished = true;
        return sendJson(200, { choices: [{ message: { role: "assistant", content } }] });
      }
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      let closed = false;
      response.on("close", () => {
        closed = true;
        if (!record.finished) record.aborted = true;
      });
      const characters = [...content];
      for (let start = 0; start < characters.length && !closed; start += PIECE) {
        const piece = characters.slice(start, start + PIECE).join("");
        response.write("data: " + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + "\n\n");
        await new Promise((resolve) => setTimeout(resolve, PAUSE));
      }
      if (closed) return;
      record.finished = true;
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    url: "http://127.0.0.1:" + port + "/v1",
    model: "waft-test-model",
    requests,
    of: (kind) => requests.filter((entry) => entry.kind === kind),
    failNext: (kind, why) => failures.set(kind, why),
    stop: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
