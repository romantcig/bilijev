import { getCapturedSubtitlesFromWindow, PLAYER_SUBTITLES_CAPTURED_EVENT, sourceId } from "../utils/injectedScriptMessageUtils";
import { SubtitleTrack } from "./types";

export function waitCapturedSubtitles(options: {
    cid: string;
    signal?: AbortSignal;
    queryCached?: (cid: string) => Promise<SubtitleTrack[] | null>;
}): Promise<SubtitleTrack[] | null> {
    const {
        cid,
        signal,
        queryCached = getCapturedSubtitlesFromWindow,
    } = options;

    if (signal?.aborted) return Promise.resolve(null);

    return new Promise(resolve => {
        let settled = false;
        const finish = (tracks: SubtitleTrack[] | null) => {
            if (settled) return;
            settled = true;
            window.removeEventListener("message", onMessage);
            signal?.removeEventListener("abort", onAbort);
            resolve(tracks);
        };

        const onAbort = () => finish(null);

        const onMessage = (event: MessageEvent) => {
            if (event.source !== window || event.data?.source !== sourceId) return;
            if (event.data?.type !== PLAYER_SUBTITLES_CAPTURED_EVENT) return;
            const payload = event.data.data as { cid?: unknown; tracks?: unknown } | undefined;
            if (String(payload?.cid) !== cid || !Array.isArray(payload?.tracks)) return;
            finish(payload.tracks as SubtitleTrack[]);
        };

        // 先挂监听再查主世界缓存，防止推送恰好在异步查询往返间隙到达而被错过。
        window.addEventListener("message", onMessage);
        signal?.addEventListener("abort", onAbort, { once: true });

        void queryCached(cid).then(cached => {
            if (cached !== null) finish(cached);
        }).catch(() => {});
    });
}
