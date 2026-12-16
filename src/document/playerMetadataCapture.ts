import type { SubtitleTrack } from "../jev/types";

const CAPTURE_INSTALLED = Symbol("jevPlayerMetadataCaptureInstalled");
const CAPTURE_CACHE = Symbol("jevPlayerMetadataCache");

type CaptureCallback = (cid: string, tracks: SubtitleTrack[]) => void;

type CaptureWindow = Window & typeof globalThis & {
    [CAPTURE_INSTALLED]?: boolean;
    [CAPTURE_CACHE]?: Map<string, SubtitleTrack[]>;
};

function getCache(targetWindow: CaptureWindow): Map<string, SubtitleTrack[]> {
    if (!targetWindow[CAPTURE_CACHE]) {
        targetWindow[CAPTURE_CACHE] = new Map();
    }
    return targetWindow[CAPTURE_CACHE];
}

function parsePlayerV2Cid(rawUrl: string, baseHref: string): string | null {
    try {
        const url = new URL(rawUrl, baseHref);
        if (url.pathname !== "/x/player/wbi/v2") return null;
        return url.searchParams.get("cid");
    } catch {
        return null;
    }
}

function recordPayload(
    targetWindow: CaptureWindow,
    cid: string,
    payload: unknown,
    onCaptured?: CaptureCallback
): void {
    const data = payload as { code?: unknown; data?: { subtitle?: { subtitles?: unknown } } } | null;
    if (!data || data.code !== 0) return;
    const subtitles = data.data?.subtitle?.subtitles;
    if (!Array.isArray(subtitles)) return;
    const tracks = subtitles as SubtitleTrack[];
    getCache(targetWindow).set(cid, tracks);
    onCaptured?.(cid, tracks);
}

function readXhrJson(xhr: XMLHttpRequest): unknown {
    if (xhr.status < 200 || xhr.status >= 300) return null;
    if (xhr.responseType === "json") return xhr.response;
    if (xhr.responseType === "" || xhr.responseType === "text") {
        return xhr.responseText ? JSON.parse(xhr.responseText) : null;
    }
    return null;
}

export function getCapturedSubtitles(targetWindow: Window, cid: string): SubtitleTrack[] | null {
    return (targetWindow as CaptureWindow)[CAPTURE_CACHE]?.get(cid) ?? null;
}

export function installPlayerMetadataCapture(targetWindow: Window, onCaptured?: CaptureCallback): void {
    const win = targetWindow as CaptureWindow;
    if (win[CAPTURE_INSTALLED]) return;
    win[CAPTURE_INSTALLED] = true;

    const baseHref = win.location?.href ?? "https://www.bilibili.com";

    // 实际样本实测确认 B 站网页播放器通过 XHR 请求 /x/player/wbi/v2，只旁路监听该通道。
    const xhrProto = win.XMLHttpRequest?.prototype;
    if (!xhrProto || typeof xhrProto.open !== "function" || typeof xhrProto.send !== "function") return;

    const xhrCids = new WeakMap<XMLHttpRequest, string>();
    const watched = new WeakSet<XMLHttpRequest>();
    const originalOpen = xhrProto.open;
    const originalSend = xhrProto.send;

    xhrProto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
        const rawUrl = args[1];
        const cid = typeof rawUrl === "string" || rawUrl instanceof URL
            ? parsePlayerV2Cid(String(rawUrl), baseHref)
            : null;
        if (cid) xhrCids.set(this, cid);
        else xhrCids.delete(this);
        return (originalOpen as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof xhrProto.open;

    xhrProto.send = function (this: XMLHttpRequest, ...args: unknown[]) {
        const cid = xhrCids.get(this);
        if (cid && !watched.has(this)) {
            watched.add(this);
            this.addEventListener("load", () => {
                const currentCid = xhrCids.get(this);
                if (!currentCid) return;
                try {
                    recordPayload(win, currentCid, readXhrJson(this), onCaptured);
                } catch {
                    // 忽略非预期响应体，绝不干扰宿主页面原请求。
                }
            });
        }
        return (originalSend as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof xhrProto.send;
}
