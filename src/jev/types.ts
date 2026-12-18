export const JEV_MODEL = "jev-1.16.0";
export const JEV_SETTINGS_KEY = "jevSettings";
export const JEV_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const JEV_CACHE_DURATION_TOLERANCE_SECONDS = 2;
export const JEV_CACHE_VERSION = 5;

export interface SubtitleLine { from: number; to: number; content: string }
export interface DanmakuLine { time: number; content: string }
export interface SubtitleTrack { lan: string; lan_doc?: string; subtitle_url: string }
export interface JevSettings {
    enabled: boolean;
    apiKey: string;
    logEnabled: boolean;
    cacheEnabled: boolean;
    autoSkip: boolean;
}

export type JevQuestion =
    | { type: "noul"; instructions: string; criteria?: { true: string; false: string } }
    | { type: "choice"; instructions: string; criteria: Record<string, string | null> };

export interface JevRequest {
    model: string;
    state: Record<string, unknown>;
    questions: Record<string, JevQuestion>;
}

export interface JevAnswer {
    type: string;
    noul?: number;
    choice?: string;
    probabilities?: Record<string, number>;
}

export interface JevTrace {
    stage: "coarse" | "sentences" | "full_check" | "danmaku_coarse" | "danmaku_fine";
    request: JevRequest;
    response: {
        model: string;
        answers: Record<string, JevAnswer>;
        usage?: { input_tokens: number; output_tokens?: number };
    };
    durationMs: number;
    target: [number, number];
}

export interface JevSegment { id: string; start: number; end: number; scores: number[] }

/** 按 `${bvid}:${cid}` 缓存的完整识别结果，重进同视频时直接展示并参与自动失效校验。 */
export interface JevCachedResult {
    id: string;
    bvid: string;
    cid: string;
    mode: "subtitle" | "danmaku";
    fullVideo: boolean;
    segments: JevSegment[];
    duration: number;
    model: string;
    version: number;
    cachedAt: number;
}

/** 一次进入视频的完整现场，不区分最终有没有跳过。id 形如 `7f3a9c21`：`${bvid}:${cid}` SHA-1 前 8 位。 */
export interface JevLog {
    id: string;
    createdAt: string;
    bvid: string;
    cid: string;
    title: string;
    videoUrl: string;
    mode?: "subtitle" | "danmaku";
    compacted?: boolean;
    counts?: { subtitles: number; danmaku: number };
    steps: { time: string; text: string }[];
    subtitles: SubtitleLine[];
    subtitleTrack?: Pick<SubtitleTrack, "lan" | "lan_doc">;
    danmakuSegments: Record<string, DanmakuLine[]>;
    traces: JevTrace[];
}

export interface JevTraceSummary {
    stage: JevTrace["stage"];
    target: [number, number];
    durationMs: number;
    input: Record<string, unknown>;
    response: JevTrace["response"];
}

export interface JevLogSummary {
    id: string;
    createdAt: string;
    bvid: string;
    cid: string;
    title: string;
    videoUrl: string;
    mode?: "subtitle" | "danmaku";
    compacted?: boolean;
    counts: { subtitles: number; danmaku: number };
    steps: { time: string; text: string }[];
    subtitleTrack?: Pick<SubtitleTrack, "lan" | "lan_doc">;
    traces: JevTraceSummary[];
}

/** 弹窗展示的状态文案与重检控制。 */
export interface JevStatus {
    logId: string;
    trigger: string;
    skip: string;
    canRecheck?: boolean;
    scanning?: boolean;
}
