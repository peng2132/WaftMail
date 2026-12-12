import { uiText } from "@/i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/tauri";
import { createMessageBodyCache } from "./bodyCache.ts";
import type { AttachmentInfo, MessageBody, MessageDetail, SecurityAnalysis } from "@/types/mail";

const cache = createMessageBodyCache();
const pending = new Map<string, { id: string; request: Promise<MessageBody>; keep: boolean }>();
const pendingImages = new Map<string, Promise<AttachmentInfo[]>>();
const queuedImages = new Set<() => void>();
const maxImageRequests = 2;

export function trimMessageBodyCache(keepMessageIds?: ReadonlySet<string>): void {
  cache.trim(keepMessageIds);
  // Deliver in-flight reads to their callers without repopulating evicted history.
  for (const entry of pending.values()) entry.keep = !!keepMessageIds?.has(entry.id);
}

function startQueuedImages() {
  for (const start of queuedImages) {
    if (pendingImages.size >= maxImageRequests) break;
    queuedImages.delete(start);
    start();
  }
}

function getBody(id: string, version: number): Promise<MessageBody> {
  const saved = cache.get(id, version);
  if (saved) return Promise.resolve(saved);
  const key = JSON.stringify([id, version]);
  const inFlight = pending.get(key);
  if (inFlight) {
    inFlight.keep = true;
    return inFlight.request;
  }
  const request = api.getMessageBody(id, version).then((body) => {
    if (!body) throw new Error(uiText("邮件内容已更新，请刷新后重试"));
    if (pending.get(key)?.keep) cache.set(id, version, body);
    return body;
  }).finally(() => pending.delete(key));
  pending.set(key, { id, request, keep: true });
  return request;
}

function mergeBody(message: MessageDetail, body: MessageBody): MessageDetail {
  const { htmlBody, textBody, inlinePreviews } = body;
  return {
    ...message, htmlBody, textBody,
    attachments: message.attachments.map((attachment) => {
      const previewDataUrl = inlinePreviews[attachment.id];
      return previewDataUrl ? { ...attachment, previewDataUrl } : attachment;
    }),
  };
}

export async function readMessageBody(message: MessageDetail): Promise<MessageDetail> {
  if (message.bodyVersion === undefined) return message;
  return mergeBody(message, await getBody(message.id, message.bodyVersion));
}

export function warmMessageBody(message: MessageDetail): void {
  if (message.bodyVersion !== undefined && !message.htmlBody && !message.textBody) {
    void getBody(message.id, message.bodyVersion).catch(() => {});
  }
}

export function useMessageBody(message: MessageDetail | null | undefined, open: boolean) {
  const id = message?.id;
  const version = message?.bodyVersion;
  const inlineCandidates = open && id && !id.startsWith("demo")
    ? JSON.stringify(
        message?.attachments
          .filter(
            (attachment) =>
              attachment.isInline &&
              (/^image\/(?!svg)/i.test(attachment.mimeType) ||
                (Boolean(attachment.contentId?.trim()) &&
                  /^application\/(?:octet-stream|png)$/i.test(attachment.mimeType)))
          )
          .slice(0, 8)
          .map((attachment) => [
            attachment.id,
            attachment.contentId ?? "",
            Boolean(attachment.previewDataUrl),
          ]) ?? []
      )
    : "";
  const [loaded, setLoaded] = useState<{
    id: string; version: number; body?: MessageBody; images?: AttachmentInfo[]; error?: string;
  }>();
  useEffect(() => {
    if (!open || !id || version === undefined) {
      setLoaded(undefined);
      return;
    }
    let cancelled = false;
    let startImages: (() => void) | undefined;
    void getBody(id, version).then(
      (body) => {
        if (cancelled) return;
        setLoaded({ id, version, body });
        if (!inlineCandidates || !/\bcid:/i.test(body.htmlBody)) return;
        const isGraph = id.includes(":graph:");
        const attachmentIds = (JSON.parse(inlineCandidates) as [string, string, boolean][])
          .filter(([attachment, cid, hasPreview]) =>
            !hasPreview && (!body.inlinePreviews[attachment] || (!cid && isGraph))
          )
          .map(([attachment]) => attachment);
        if (!attachmentIds.length) return;
        const key = JSON.stringify([id, version, attachmentIds]);
        startImages = () => {
          let request = pendingImages.get(key);
          if (!request) {
            request = api.loadInlineImages(id, version, attachmentIds).finally(() => {
              pendingImages.delete(key);
              startQueuedImages();
            });
            pendingImages.set(key, request);
          }
          void request.then(
            (images) => { if (!cancelled) setLoaded({ id, version, body, images }); },
            () => { if (!cancelled) setLoaded({ id, version, body, images: [] }); },
          );
        };
        if (pendingImages.has(key)) {
          startImages();
        } else {
          queuedImages.add(startImages);
          startQueuedImages();
        }
      },
      (error) => { if (!cancelled) setLoaded({ id, version, error: String(error) }); },
    );
    return () => {
      cancelled = true;
      if (startImages) queuedImages.delete(startImages);
    };
  }, [id, version, open, inlineCandidates]);
  const current = open && loaded?.id === id && loaded?.version === version ? loaded : undefined;
  const hydrated = useMemo(() => {
    if (!message || !open) return null;
    if (version === undefined) return message;
    return current?.body ? mergeBody(message, current.body) : null;
  }, [message, current?.body, open, version]);
  return { message: hydrated, error: current?.error, inlineImages: current?.images };
}

export function useDefaultRemoteImages(message: MessageDetail | null, blockRemoteImages: boolean) {
  const key = message && JSON.stringify([
    message.id, message.bodyVersion, message.from.email, message.from.name,
    message.subject, message.rfcMessageId,
  ]);
  const [checked, setChecked] = useState<{ key: string; risk: SecurityAnalysis["riskLevel"] }>();
  const onLocalAnalysis = useCallback((analysis: SecurityAnalysis) => {
    if (key) setChecked({ key, risk: analysis.riskLevel });
  }, [key]);
  // Older messages can still be waiting for their first local risk assessment.
  const risk = message?.securityAnalysis?.riskLevel ?? (checked?.key === key ? checked?.risk : undefined);
  const allowByDefault = !blockRemoteImages && !message?.isSpam &&
    (risk === "safe" || risk === "caution");
  return { allowByDefault, onLocalAnalysis };
}
