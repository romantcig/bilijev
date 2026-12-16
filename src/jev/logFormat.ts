import { DanmakuLine, JevLog, JevLogSummary, JevTrace, SubtitleTrack } from "./types";

export const FULL_LOG_RETENTION_COUNT = 20;

const BLOATED_STATE_KEYS = new Set([
    "transcript",
    "transcript_window",
    "transcript_excerpt",
    "transcript_text",
    "ad_criteria",
    "danmaku_ad_rules",
]);

function countDanmaku(segments: Record<string, DanmakuLine[]>): number {
    let total = 0;
    for (const items of Object.values(segments)) total += items.length;
    return total;
}

/** 剥离重复字幕上下文与静态判别规则，保留 Jev 实际拿到的压缩弹幕与路标线索。 */
export function compactTraceState(state: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(state)) {
        if (!BLOATED_STATE_KEYS.has(key)) result[key] = value;
    }
    return result;
}

function logCounts(log: JevLog): { subtitles: number; danmaku: number } {
    return log.counts ?? {
        subtitles: log.subtitles.length,
        danmaku: countDanmaku(log.danmakuSegments),
    };
}

/** 生成用于快速复盘的精简摘要：保留步骤、分数、用量与压缩线索，去掉全量原始弹幕/字幕。 */
export function summarizeLog(log: JevLog): JevLogSummary {
    return {
        id: log.id,
        createdAt: log.createdAt,
        bvid: log.bvid,
        cid: log.cid,
        title: log.title,
        videoUrl: log.videoUrl,
        ...(log.mode ? { mode: log.mode } : {}),
        ...(log.compacted ? { compacted: true } : {}),
        counts: logCounts(log),
        steps: log.steps,
        ...(log.subtitleTrack ? { subtitleTrack: sanitizeSubtitleTrack(log.subtitleTrack) } : {}),
        traces: log.traces.map(trace => ({
            stage: trace.stage,
            target: trace.target,
            durationMs: trace.durationMs,
            input: compactTraceState(trace.request.state),
            response: trace.response,
        })),
    };
}

function compactTrace(trace: JevTrace): JevTrace {
    return {
        stage: trace.stage,
        target: trace.target,
        durationMs: trace.durationMs,
        request: {
            model: trace.request.model,
            state: compactTraceState(trace.request.state),
            questions: {},
        },
        response: trace.response,
    };
}

/** 压缩超出保留窗口的旧日志：丢弃全量原始字幕、弹幕与重复请求体，保留条目数与打分结果。 */
export function compactLog(log: JevLog): JevLog {
    if (log.compacted) return log;
    return {
        ...log,
        compacted: true,
        counts: logCounts(log),
        subtitles: [],
        danmakuSegments: {},
        ...(log.subtitleTrack ? { subtitleTrack: sanitizeSubtitleTrack(log.subtitleTrack) } : {}),
        traces: log.traces.map(compactTrace),
    };
}

/** 将日志 id（如 `7f3a9c21`）与 BV 号拼成安全的单文件导出名。 */
export function logFileName(log: Pick<JevLog, "id" | "bvid">): string {
    const safeId = log.id.replace(/[\\/:*?"<>|]/g, "_");
    const safeBv = log.bvid.replace(/[\\/:*?"<>|]/g, "_");
    return `${safeId}_${safeBv}.json`;
}

function readTitleText(element: Element | null): string {
    if (!element) return "";
    if (element.querySelector("#categoryPill")) {
        const clone = element.cloneNode(true) as Element;
        clone.querySelector("#categoryPill")?.remove();
        return clone.textContent?.trim() ?? "";
    }
    return element.textContent?.trim() ?? "";
}

/** 仅保留语言标识，剥离带时效签名的字幕链接与播放器轨道原始字段。 */
export function sanitizeSubtitleTrack(
    track: SubtitleTrack | Pick<SubtitleTrack, "lan" | "lan_doc">
): Pick<SubtitleTrack, "lan" | "lan_doc"> {
    return {
        lan: track.lan,
        ...(track.lan_doc ? { lan_doc: track.lan_doc } : {}),
    };
}

/** 仅从页面主视频标题节点提取纯视频名，不读取网页标签页标题。 */
export function extractVideoTitle(doc: Document): string {
    return readTitleText(doc.querySelector("h1.video-title"));
}

/** 仅保留 BV 号与分 P 参数，剥离收藏夹列表（ml...）与 vd_source 等关联信息。 */
export function canonicalVideoUrl(bvid: string, href: string): string {
    const base = `https://www.bilibili.com/video/${bvid}`;
    const part = Number(new URL(href, "https://www.bilibili.com").searchParams.get("p"));
    return Number.isInteger(part) && part > 1 ? `${base}?p=${part}` : base;
}
