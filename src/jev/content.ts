import Config from "../config";
import { getContentApp } from "../content/app";
import { CONTENT_EVENTS } from "../content/app/events";
import { contentState } from "../content/state";
import { ActionType, Category, CID, PageType, SegmentUUID, SponsorSourceType, SponsorTime } from "../types";
import { ChannelIDStatus, getChannelIDInfo, getPageType, getVideo, getVideoID } from "../utils/video";
import { parseBvidAndCidFromVideoId } from "../utils/videoIdUtils";
import {
    buildDanmakuRegions,
    buildSentenceBatches,
    COARSE_HIT_THRESHOLD,
    coarseBlockRequest,
    danmakuCoarseBlockRequest,
    danmakuFineRegionRequest,
    expandHitIntervals,
    FULL_VIDEO_SPONSOR_THRESHOLD,
    fullVideoSponsorRequest,
    hasFullVideoDanmakuConsensus,
    mergeDanmakuSegments,
    mergeIntervals,
    segmentsFromDanmakuRegion,
    segmentsFromSentences,
    sentenceBatchRequest,
    shouldCheckFullVideoSponsor,
    summarizeConfirmedSponsors,
} from "./analysis";
import { setupFullVideoBadge } from "./fullVideoBadge";
import { canonicalVideoUrl, extractVideoTitle, sanitizeSubtitleTrack } from "./logFormat";
import { jevMessage } from "./messages";
import { waitCapturedSubtitles } from "./subtitleSource";
import {
    DanmakuLine,
    JEV_CACHE_DURATION_TOLERANCE_SECONDS,
    JEV_CACHE_TTL_MS,
    JEV_CACHE_VERSION,
    JEV_MODEL,
    JevCachedResult,
    JevLog,
    JevRequest,
    JevSegment,
    JevStatus,
    JevTrace,
    SubtitleLine,
    SubtitleTrack,
} from "./types";

const BLOCK_SECONDS = 360;

interface Session {
    identity: string;
    log: JevLog;
    mode?: "subtitle" | "danmaku";
    sourceLoading?: Promise<"subtitle" | "danmaku" | null>;
    abortController: AbortController;
    danmakuLoading: Map<number, Promise<DanmakuLine[]>>;
    scanning?: Promise<void>;
    analyzed: Set<number>;
    failed: Set<number>;
    completed: boolean;
    scores: Map<number, number>;
    danmakuHits: [number, number][];
    danmakuRegions: Map<string, JevSegment[]>;
    predicted: JevSegment[];
    fullVideo?: boolean;
    cacheChecked: boolean;
    cacheHit: boolean;
    bypassCache: boolean;
    /** 至少发出过一次 Jev 请求。 */
    triggered: boolean;
    /** 数据层面的停滞原因（没有字幕且弹幕不足等），为空表示没有；不因设置变化而重试。 */
    blocked: string;
    /** 因设置停下（未配置密钥或 Jev 已关闭），设置一变就重新判断。 */
    paused: boolean;
    /** 第一处识别失败的原因。 */
    error: string;
    skips: { count: number; seconds: number; undos: number };
}

const JEV_ALLOWED_PAGE_TYPES = new Set<PageType>([PageType.Video, PageType.List]);

let session: Session | undefined;
let enabled = false;
let configured = false;
let logEnabled = true;
let cacheEnabled = true;
let autoSkip = true;

export function isJevAutoSkipEnabled(): boolean {
    return autoSkip;
}

function isAllowedPageType(pageType = getPageType()): boolean {
    return JEV_ALLOWED_PAGE_TYPES.has(pageType);
}

function whitelistState(): "allow" | "pending" | "skip" {
    if (contentState.channelWhitelisted) return "skip";
    const whitelisted = Config.config?.whitelistedChannels;
    if (!whitelisted?.length) return "allow";
    const info = getChannelIDInfo();
    if (info.status === ChannelIDStatus.Fetching) return "pending";
    if (info.status === ChannelIDStatus.Found && info.id && whitelisted.some(ch => ch.id === info.id)) {
        return "skip";
    }
    return "allow";
}

function currentIdentity(): { identity: string; bvid: string; cid: string } | undefined {
    const videoID = getVideoID();
    if (!videoID) return undefined;
    const { bvId, cid } = parseBvidAndCidFromVideoId(videoID);
    if (!cid) return undefined;
    return { identity: `${bvId}:${cid}`, bvid: bvId, cid };
}

function ensureSession(): Session | undefined {
    const current = currentIdentity();
    if (!current) return undefined;
    if (session?.identity === current.identity) return session;
    session?.abortController.abort();
    session = {
        identity: current.identity,
        abortController: new AbortController(),
        log: {
            id: newLogId(current.bvid, current.cid),
            createdAt: new Date().toISOString(),
            bvid: current.bvid,
            cid: current.cid,
            title: resolveVideoTitle(),
            videoUrl: canonicalVideoUrl(current.bvid, location.href),
            steps: [],
            subtitles: [],
            danmakuSegments: {},
            traces: [],
        },
        danmakuLoading: new Map(),
        analyzed: new Set(),
        failed: new Set(),
        completed: false,
        scores: new Map(),
        danmakuHits: [],
        danmakuRegions: new Map(),
        predicted: [],
        cacheChecked: false,
        cacheHit: false,
        bypassCache: false,
        triggered: false,
        blocked: "",
        paused: false,
        error: "",
        skips: { count: 0, seconds: 0, undos: 0 },
    };
    step(session, `进入视频 ${current.bvid}`);
    return session;
}

/** 同步 SHA-1：建会话是同步的，等不了浏览器自带的异步摘要。 */
function sha1(text: string): string {
    const bytes = new TextEncoder().encode(text);
    const length = (Math.floor((bytes.length + 8) / 64) + 1) * 64;
    const buffer = new ArrayBuffer(length);
    const data = new Uint8Array(buffer);
    data.set(bytes);
    data[bytes.length] = 0x80;
    const view = new DataView(buffer);
    view.setUint32(length - 4, bytes.length * 8, false);
    const w = new Uint32Array(80);
    const hash = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    const rotate = (value: number, bits: number) => (value << bits) | (value >>> (32 - bits));
    for (let offset = 0; offset < length; offset += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
        for (let i = 16; i < 80; i++) w[i] = rotate(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        let [a, b, c, d, e] = hash;
        for (let i = 0; i < 80; i++) {
            const f = i < 20 ? (b & c) | (~b & d) : i < 40 || i >= 60 ? b ^ c ^ d : (b & c) | (b & d) | (c & d);
            const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
            const temp = (rotate(a, 5) + f + e + k + w[i]) | 0;
            [a, b, c, d, e] = [temp, a, rotate(b, 30), c, d];
        }
        [a, b, c, d, e].forEach((value, i) => hash[i] = (hash[i] + value) | 0);
    }
    return hash.map(value => (value >>> 0).toString(16).padStart(8, "0")).join("");
}

/** `${bvid}:${cid}` SHA-1 前 8 位，避免多 P 视频不同分 P 覆盖同一份日志。 */
function newLogId(bvid: string, cid: string): string {
    return sha1(`${bvid}:${cid}`).slice(0, 8);
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function clock(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function isCurrent(value: Session): boolean {
    return session === value;
}

function step(value: Session, text: string): void {
    value.log.steps.push({ time: new Date().toISOString(), text });
}

function halt(value: Session, reason: string): void {
    value.blocked = reason;
    step(value, `${reason}，未识别`);
}

function save(value: Session): void {
    if (!logEnabled) return;
    const title = resolveVideoTitle();
    if (title) value.log.title = title;
    value.log.videoUrl = canonicalVideoUrl(value.log.bvid, location.href);
    void jevMessage("saveLog", { log: value.log }).catch(error => console.error("[BiliJev] 保存日志失败", error));
}

function pickSubtitleTrack(tracks: SubtitleTrack[]): SubtitleTrack | undefined {
    return tracks.find(track => /^(?:zh|ai-zh)(?:$|-)/i.test(track.lan)) ?? tracks[0];
}

async function prepareSource(value: Session): Promise<"subtitle" | "danmaku" | null> {
    if (value.mode) return value.mode;
    if (value.sourceLoading) return value.sourceLoading;
    value.sourceLoading = (async () => {
        const tracks = await waitCapturedSubtitles({
            cid: value.log.cid,
            signal: value.abortController.signal,
        });
        if (!tracks) return null;
        const track = pickSubtitleTrack(tracks);
        if (!track?.subtitle_url) {
            value.mode = "danmaku";
            value.log.mode = "danmaku";
            step(value, "没有可用的字幕轨道（复用播放器响应），改用纯弹幕识别");
            save(value);
            return "danmaku";
        }
        const url = new URL(track.subtitle_url, "https://www.bilibili.com").href;
        const lines = await jevMessage<SubtitleLine[]>("subtitle", { url });
        if (!lines.length) {
            value.mode = "danmaku";
            value.log.mode = "danmaku";
            step(value, "字幕正文为空，改用纯弹幕识别");
            save(value);
            return "danmaku";
        }
        value.mode = "subtitle";
        value.log.mode = "subtitle";
        value.log.subtitles = lines;
        value.log.subtitleTrack = sanitizeSubtitleTrack(track);
        step(value, `字幕：${track.lan_doc ?? track.lan}（复用播放器响应），共 ${lines.length} 句`);
        return "subtitle";
    })();
    return value.sourceLoading;
}

function loadDanmaku(value: Session, index: number): Promise<DanmakuLine[]> {
    const cached = value.log.danmakuSegments[String(index)];
    if (cached) return Promise.resolve(cached);
    const inflight = value.danmakuLoading.get(index);
    if (inflight) return inflight;
    const promise = jevMessage<DanmakuLine[]>("danmaku", { cid: value.log.cid, index }).then(lines => {
        value.log.danmakuSegments[String(index)] = lines;
        step(value, `弹幕分段 ${index}：${lines.length} 条`);
        value.danmakuLoading.delete(index);
        return lines;
    }, error => {
        value.danmakuLoading.delete(index);
        throw error;
    });
    value.danmakuLoading.set(index, promise);
    return promise;
}

async function ensureDanmakuRange(value: Session, from: number, to: number, totalBlocks: number): Promise<void> {
    const first = Math.max(0, Math.floor(from / BLOCK_SECONDS));
    const last = Math.min(totalBlocks - 1, Math.floor(Math.max(0, to - 0.01) / BLOCK_SECONDS));
    const tasks: Promise<DanmakuLine[]>[] = [];
    for (let block = first; block <= last; block++) {
        tasks.push(loadDanmaku(value, block + 1));
    }
    await Promise.all(tasks);
}

async function infer(value: Session, stage: JevTrace["stage"], request: JevRequest, target: [number, number]) {
    value.triggered = true;
    const result = await jevMessage<{ response: JevTrace["response"]; durationMs: number }>("infer", { payload: request });
    const trace: JevTrace = { stage, request, ...result, target };
    value.log.traces.push(trace);
    return trace.response.answers;
}

function describeDanmakuSegment(id: string): { description?: string } {
    if (id.startsWith("jev-dm-mark-")) return { description: "仅弹幕识别（仅标记，不自动跳过）" };
    if (id.startsWith("jev-dm-")) return { description: "仅弹幕识别（路标对齐）" };
    return {};
}

function setJevSponsorTimes(jevSegments: (SponsorTime & { description?: string })[]): void {
    const preserved = contentState.sponsorTimes.filter(s => !s.UUID.startsWith("jev-"));
    contentState.sponsorTimes = [...preserved, ...jevSegments];
    contentState.sponsorDataFound = contentState.sponsorTimes.length > 0;
    getContentApp().bus.emit(CONTENT_EVENTS.SEGMENTS_LOADED, {
        sponsorTimes: contentState.sponsorTimes,
        status: 200,
        videoID: getVideoID(),
    }, { source: "jev.publish" });
}

function clearSession(): void {
    session?.abortController.abort();
    session = undefined;
    if (contentState.sponsorTimes.some(s => s.UUID.startsWith("jev-"))) {
        setJevSponsorTimes([]);
    }
}

function emitSponsorTimes(value: Session, jevSegments: (SponsorTime & { description?: string })[]): void {
    if (!isCurrent(value)) return;
    setJevSponsorTimes(jevSegments);
}

function toSponsorTimes(cid: string, segments: JevSegment[]): (SponsorTime & { description?: string })[] {
    return segments.map(segment => ({
        cid: cid as CID,
        segment: [segment.start, segment.end],
        UUID: segment.id as SegmentUUID,
        category: "sponsor" as Category,
        actionType: ActionType.Skip,
        source: SponsorSourceType.Local,
        ...describeDanmakuSegment(segment.id),
    }));
}

function fullVideoSponsorSegment(cid: string): SponsorTime & { description?: string } {
    return {
        cid: cid as CID,
        segment: [0, 0],
        UUID: `jev-full-${cid}` as SegmentUUID,
        category: "sponsor" as Category,
        actionType: ActionType.Full,
        source: SponsorSourceType.Local,
        description: "Jev 识别：全片为商业推广内容（已标记，不自动跳过）",
    };
}

function publishSegments(value: Session, segments: JevSegment[]): void {
    value.predicted = segments;
    step(value, value.predicted.length
        ? `识别出片段：${value.predicted.map(segment => `${clock(segment.start)}–${clock(segment.end)}`).join("、")}`
        : "未形成片段");
    save(value);
    emitSponsorTimes(value, toSponsorTimes(value.log.cid, value.predicted));
}

function publishFullVideo(value: Session, score: number): void {
    value.fullVideo = true;
    value.completed = true;
    value.predicted = [];
    step(value, `识别为全片推广视频（${score.toFixed(2)}），仅标记不自动跳过`);
    save(value);
    emitSponsorTimes(value, [fullVideoSponsorSegment(value.log.cid)]);
}

function isCacheValid(entry: unknown, duration: number): entry is JevCachedResult {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const item = entry as JevCachedResult;
    if (item.model !== JEV_MODEL || item.version !== JEV_CACHE_VERSION) return false;
    if (Date.now() - item.cachedAt > JEV_CACHE_TTL_MS) return false;
    if (Math.abs(item.duration - duration) > JEV_CACHE_DURATION_TOLERANCE_SECONDS) return false;
    return true;
}

function saveCache(value: Session, duration: number, mode: "subtitle" | "danmaku"): void {
    if (!isCurrent(value) || !enabled || !cacheEnabled) return;
    const entry: JevCachedResult = {
        id: value.identity,
        bvid: value.log.bvid,
        cid: value.log.cid,
        mode,
        fullVideo: Boolean(value.fullVideo),
        segments: value.fullVideo ? [] : value.predicted,
        duration,
        model: JEV_MODEL,
        version: JEV_CACHE_VERSION,
        cachedAt: Date.now(),
    };
    void jevMessage("saveCachedSegments", { entry }).catch(error => console.error("[BiliJev] 保存片段缓存失败", error));
}

function applyCachedResult(value: Session, cached: JevCachedResult): void {
    value.cacheChecked = true;
    value.cacheHit = true;
    value.completed = true;
    value.mode = cached.mode;
    value.fullVideo = cached.fullVideo;
    value.predicted = cached.segments;
    emitSponsorTimes(
        value,
        cached.fullVideo ? [fullVideoSponsorSegment(value.log.cid)] : toSponsorTimes(value.log.cid, cached.segments)
    );
}

async function scanCoarseBlocks(
    value: Session,
    startTime: number,
    duration: number,
    options: {
        stage: "coarse" | "danmaku_coarse";
        label: string;
        contextPad: number;
        build: (danmaku: DanmakuLine[], blockStart: number, blockEnd: number) => ReturnType<typeof coarseBlockRequest>;
        onEmpty?: (block: number) => void;
        onWindow?: (win: { key: string; start: number; end: number; score: number }) => void;
        onHit: (win: { start: number; end: number }) => void;
    }
): Promise<number> {
    const totalBlocks = Math.max(1, Math.ceil(duration / BLOCK_SECONDS));
    const currentBlock = Math.min(totalBlocks - 1, Math.max(0, Math.floor(startTime / BLOCK_SECONDS)));
    const blockOrder = Array.from({ length: totalBlocks }, (_, i) => i)
        .filter(block => !value.analyzed.has(block) && !value.failed.has(block))
        .sort((a, b) => Math.abs(a - currentBlock) - Math.abs(b - currentBlock));

    await Promise.all(blockOrder.map(async block => {
        if (!isCurrent(value) || !enabled) return;
        const blockStart = block * BLOCK_SECONDS;
        const blockEnd = Math.min(blockStart + BLOCK_SECONDS, duration);
        try {
            await ensureDanmakuRange(value, blockStart - options.contextPad, blockEnd + options.contextPad, totalBlocks);
            if (!isCurrent(value) || !enabled) return;
            const danmaku = Object.values(value.log.danmakuSegments).flat();
            const coarse = options.build(danmaku, blockStart, blockEnd);
            if (!coarse) {
                options.onEmpty?.(block);
                value.analyzed.add(block);
                return;
            }
            const answers = await infer(value, options.stage, coarse.request, [blockStart, blockEnd]);
            if (!isCurrent(value) || !enabled) return;
            const hits: { start: number; end: number; score: number }[] = [];
            for (const win of coarse.windows) {
                const score = answers[win.key].noul ?? 0;
                options.onWindow?.({ key: win.key, start: win.start, end: win.end, score });
                if (score > COARSE_HIT_THRESHOLD) {
                    hits.push({ start: win.start, end: win.end, score });
                    options.onHit(win);
                }
            }
            step(value, hits.length
                ? `第 ${block + 1} 块${options.label} ${coarse.windows.length} 个窗口，命中：${hits.map(hit => `${clock(hit.start)}–${clock(hit.end)}（${hit.score.toFixed(2)}）`).join("、")}`
                : `第 ${block + 1} 块${options.label} ${coarse.windows.length} 个窗口，未命中`);
            value.analyzed.add(block);
            value.failed.delete(block);
        } catch (error) {
            const reason = describe(error);
            value.failed.add(block);
            if (!value.error) value.error = reason;
            step(value, `第 ${block + 1} 块${options.label}失败：${reason}`);
            save(value);
            console.error(`[BiliJev] ${options.label}失败`, error);
        }
    }));

    return totalBlocks;
}

async function runFullVideoCheck(value: Session, duration: number): Promise<"full" | "continue" | "failed"> {
    try {
        const danmaku = Object.values(value.log.danmakuSegments).flat();
        const request = fullVideoSponsorRequest(resolveVideoTitle(), value.log.subtitles, danmaku, duration);
        const answers = await infer(value, "full_check", request, [0, duration]);
        if (!isCurrent(value) || !enabled) return "failed";
        const score = answers.video_nature?.probabilities?.full_video_promo ?? 0;
        if (score > FULL_VIDEO_SPONSOR_THRESHOLD) {
            publishFullVideo(value, score);
            return "full";
        }
        step(value, `全片推广判定 ${score.toFixed(2)}，继续按常规流程识别`);
        return "continue";
    } catch (error) {
        const reason = describe(error);
        if (!value.error) value.error = reason;
        step(value, `全片推广判定失败：${reason}`);
        save(value);
        console.error("[BiliJev] 全片推广判定失败", error);
        return "failed";
    }
}

async function runSentenceBatches(
    value: Session,
    totalBlocks: number,
    batches: number[][],
    confirmedSponsors?: string[]
): Promise<boolean> {
    if (!batches.length) return false;
    const subtitles = value.log.subtitles;
    const label = confirmedSponsors?.length ? "补判" : "细判";
    let failed = false;

    await Promise.all(batches.map(async indices => {
        if (!isCurrent(value) || !enabled) return;
        const first = subtitles[indices[0]].from;
        const last = subtitles[indices[indices.length - 1]].to;
        try {
            await ensureDanmakuRange(value, first - 60, last + 60, totalBlocks);
            if (!isCurrent(value) || !enabled) return;
            const danmaku = Object.values(value.log.danmakuSegments).flat();
            const request = sentenceBatchRequest(subtitles, danmaku, indices, confirmedSponsors, resolveVideoTitle());
            const answers = await infer(value, "sentences", request, [first, last]);
            if (!isCurrent(value) || !enabled) return;
            const judged: { index: number; score: number }[] = [];
            for (const index of indices) {
                const score = answers[`s${index}`].noul ?? 0;
                value.scores.set(index, Math.max(value.scores.get(index) ?? 0, score));
                judged.push({ index, score });
            }
            step(value, `${label} ${clock(first)}–${clock(last)}（${indices.length} 句）：${judged.map(item => `${clock(subtitles[item.index].from)} ${item.score.toFixed(2)}`).join("、")}`);
            publishSegments(value, segmentsFromSentences(subtitles, value.scores));
        } catch (error) {
            failed = true;
            const reason = describe(error);
            if (!value.error) value.error = reason;
            step(value, `${label} ${clock(first)}–${clock(last)} 失败：${reason}`);
            save(value);
            console.error(`[BiliJev] ${label}失败`, error);
        }
    }));

    return failed;
}

async function runSubtitleRound2(
    value: Session,
    startTime: number,
    duration: number,
    totalBlocks: number,
    coarseWindows: { key: string; start: number; end: number; score: number }[],
    mergedHits: [number, number][]
): Promise<boolean> {
    if (!isCurrent(value) || !enabled) return false;
    const subtitles = value.log.subtitles;
    const confirmed = segmentsFromSentences(subtitles, value.scores);
    if (!confirmed.length) return false;

    const confirmedSponsors = summarizeConfirmedSponsors(subtitles, confirmed, value.scores);
    if (!confirmedSponsors.length) return false;

    const unhitByBlock = new Map<number, Set<string>>();
    for (const win of coarseWindows) {
        if (win.score > COARSE_HIT_THRESHOLD) continue;
        const block = Math.floor(win.start / BLOCK_SECONDS);
        const keys = unhitByBlock.get(block);
        if (keys) keys.add(win.key);
        else unhitByBlock.set(block, new Set([win.key]));
    }

    let round2Failed = false;
    const round2Hits: { start: number; end: number }[] = [];
    if (unhitByBlock.size) {
        const danmaku = Object.values(value.log.danmakuSegments).flat();
        await Promise.all([...unhitByBlock.entries()].map(async ([block, windowKeys]) => {
            if (!isCurrent(value) || !enabled) return;
            const blockStart = block * BLOCK_SECONDS;
            const blockEnd = Math.min(blockStart + BLOCK_SECONDS, duration);
            const coarse = coarseBlockRequest(subtitles, danmaku, blockStart, blockEnd, {
                confirmedSponsors,
                windowKeys,
                title: resolveVideoTitle(),
            });
            if (!coarse) return;
            try {
                const answers = await infer(value, "coarse", coarse.request, [blockStart, blockEnd]);
                if (!isCurrent(value) || !enabled) return;
                const hits: { start: number; end: number; score: number }[] = [];
                for (const win of coarse.windows) {
                    const score = answers[win.key].noul ?? 0;
                    if (score > COARSE_HIT_THRESHOLD) {
                        hits.push({ start: win.start, end: win.end, score });
                        round2Hits.push(win);
                    }
                }
                if (hits.length) {
                    step(value, `第 ${block + 1} 块关联补判命中：${hits.map(hit => `${clock(hit.start)}–${clock(hit.end)}（${hit.score.toFixed(2)}）`).join("、")}`);
                }
            } catch (error) {
                round2Failed = true;
                const reason = describe(error);
                if (!value.error) value.error = reason;
                step(value, `第 ${block + 1} 块关联补判失败：${reason}`);
                save(value);
                console.error("[BiliJev] 关联补判失败", error);
            }
        }));
    }

    if (!isCurrent(value) || !enabled) return round2Failed;

    const orphanHits = mergedHits.filter(([from, to]) => !confirmed.some(seg => seg.end > from && seg.start < to));
    const recheckIntervals = mergeIntervals([...orphanHits, ...expandHitIntervals(round2Hits, duration)]);
    if (!recheckIntervals.length) return round2Failed;

    const round2Batches = buildSentenceBatches(
        subtitles,
        recheckIntervals,
        getVideo()?.currentTime ?? startTime,
        value.scores,
        true
    );
    const fineFailed = await runSentenceBatches(value, totalBlocks, round2Batches, confirmedSponsors);
    return round2Failed || fineFailed;
}

async function scanVideo(value: Session, startTime: number, duration: number): Promise<void> {
    const subtitles = value.log.subtitles;
    const totalBlocks = Math.max(1, Math.ceil(duration / BLOCK_SECONDS));
    let fullChecked = false;

    try {
        await ensureDanmakuRange(value, 0, duration, totalBlocks);
        if (!isCurrent(value) || !enabled) return;
        const danmaku = Object.values(value.log.danmakuSegments).flat();
        if (hasFullVideoDanmakuConsensus(danmaku)) {
            fullChecked = true;
            const outcome = await runFullVideoCheck(value, duration);
            if (outcome === "full") {
                saveCache(value, duration, "subtitle");
                return;
            }
            if (outcome !== "continue") return;
        }
    } catch (error) {
        const reason = describe(error);
        if (!value.error) value.error = reason;
        step(value, `弹幕读取失败：${reason}`);
        save(value);
        console.error("[BiliJev] 弹幕读取失败", error);
        return;
    }

    const hitWindows: { start: number; end: number }[] = [];
    const coarseWindows: { key: string; start: number; end: number; score: number }[] = [];
    const title = resolveVideoTitle();
    await scanCoarseBlocks(value, startTime, duration, {
        stage: "coarse",
        label: "粗判",
        contextPad: 15,
        build: (danmaku, blockStart, blockEnd) => coarseBlockRequest(subtitles, danmaku, blockStart, blockEnd, { title }),
        onWindow: win => coarseWindows.push(win),
        onHit: win => hitWindows.push(win),
    });

    if (!isCurrent(value) || !enabled) return;

    const mergedHits = expandHitIntervals(hitWindows, duration);
    if (!mergedHits.length) {
        value.completed = true;
        publishSegments(value, segmentsFromSentences(subtitles, value.scores));
        if (value.failed.size === 0) saveCache(value, duration, "subtitle");
        return;
    }

    if (!fullChecked && shouldCheckFullVideoSponsor(coarseWindows)) {
        const outcome = await runFullVideoCheck(value, duration);
        if (outcome === "full") {
            if (value.failed.size === 0) saveCache(value, duration, "subtitle");
            return;
        }
        if (outcome !== "continue") return;
    }

    const playTime = getVideo()?.currentTime ?? startTime;
    const batches = buildSentenceBatches(subtitles, mergedHits, playTime, value.scores);
    const fineFailed = await runSentenceBatches(value, totalBlocks, batches);
    const round2Failed = await runSubtitleRound2(value, startTime, duration, totalBlocks, coarseWindows, mergedHits);

    if (isCurrent(value) && enabled) {
        value.completed = true;
        if (value.failed.size === 0 && !fineFailed && !round2Failed) saveCache(value, duration, "subtitle");
    }
}

function resolveVideoTitle(): string {
    return extractVideoTitle(document);
}

async function scanDanmakuVideo(value: Session, startTime: number, duration: number): Promise<void> {
    const title = resolveVideoTitle();
    const totalBlocks = await scanCoarseBlocks(value, startTime, duration, {
        stage: "danmaku_coarse",
        label: "纯弹幕粗判",
        contextPad: 20,
        build: (danmaku, blockStart, blockEnd) => danmakuCoarseBlockRequest(title, danmaku, blockStart, blockEnd),
        onEmpty: block => step(value, `第 ${block + 1} 块有效弹幕不足，跳过`),
        onHit: win => value.danmakuHits.push([win.start, win.end]),
    });

    if (!isCurrent(value) || !enabled) return;

    if (!value.triggered && !value.failed.size) {
        halt(value, "没有可用的字幕轨道，且有效弹幕不足");
        save(value);
        return;
    }

    const regions = buildDanmakuRegions(value.danmakuHits, duration);
    if (!regions.length) {
        value.completed = true;
        publishSegments(value, []);
        if (value.failed.size === 0) saveCache(value, duration, "danmaku");
        return;
    }

    const playTime = getVideo()?.currentTime ?? startTime;
    const pending = regions
        .map(([start, end]) => ({ key: `${Math.floor(start)}-${Math.ceil(end)}`, start, end }))
        .filter(region => !value.danmakuRegions.has(region.key))
        .sort((a, b) => Math.abs((a.start + a.end) / 2 - playTime) - Math.abs((b.start + b.end) / 2 - playTime));

    let fineFailed = false;
    await Promise.all(pending.map(async region => {
        if (!isCurrent(value) || !enabled) return;
        try {
            await ensureDanmakuRange(value, region.start - 10, region.end + 90, totalBlocks);
            if (!isCurrent(value) || !enabled) return;
            const danmaku = Object.values(value.log.danmakuSegments).flat();
            const fine = danmakuFineRegionRequest(title, danmaku, region.start, region.end, duration);
            if (!fine) {
                value.danmakuRegions.set(region.key, []);
                return;
            }
            const answers = await infer(value, "danmaku_fine", fine.request, [fine.regionStart, fine.regionEnd]);
            if (!isCurrent(value) || !enabled) return;
            const segments = segmentsFromDanmakuRegion(fine, answers);
            value.danmakuRegions.set(region.key, segments);
            const realAd = (answers.has_real_ad?.noul ?? 0).toFixed(2);
            const jumpSummary = fine.jumps.length
                ? ` · 路标 ${fine.jumps.map(j => `${j.targetClock}=${(answers[j.key]?.noul ?? 0).toFixed(2)}`).join("、")}`
                : "";
            step(value, `纯弹幕细判 ${clock(fine.regionStart)}–${clock(fine.regionEnd)}（真广告 ${realAd}${jumpSummary}）`);
            publishSegments(value, mergeDanmakuSegments(value.danmakuRegions));
        } catch (error) {
            fineFailed = true;
            const reason = describe(error);
            if (!value.error) value.error = reason;
            step(value, `纯弹幕细判 ${clock(region.start)}–${clock(region.end)} 失败：${reason}`);
            save(value);
            console.error("[BiliJev] 纯弹幕细判失败", error);
        }
    }));

    if (isCurrent(value) && enabled) {
        value.completed = true;
        if (value.failed.size === 0 && !fineFailed) saveCache(value, duration, "danmaku");
    }
}

async function runAnalysis(value: Session, time: number, duration: number): Promise<void> {
    try {
        const mode = await prepareSource(value);
        if (!isCurrent(value) || !mode || !enabled || !configured) return;
        if (mode === "subtitle") await scanVideo(value, time, duration);
        else await scanDanmakuVideo(value, time, duration);
    } catch (error) {
        // 播放进度事件在字幕请求期间会反复进来，共用同一个失败的 Promise，只记第一次。
        if (value.blocked) return;
        halt(value, `字幕读取失败：${describe(error)}`);
        save(value);
        console.error("[BiliJev] 数据准备失败", error);
    }
}

async function runSession(value: Session, time: number, duration: number): Promise<void> {
    if (cacheEnabled && !value.bypassCache && !value.cacheChecked) {
        value.cacheChecked = true;
        try {
            const cached = await jevMessage<unknown>("getCachedSegments", { id: value.identity });
            if (!isCurrent(value) || !enabled || !configured) return;
            if (isCacheValid(cached, duration)) {
                applyCachedResult(value, cached);
                return;
            }
            if (cached && typeof cached === "object" && !Array.isArray(cached)) {
                void jevMessage("deleteCachedSegments", { id: value.identity })
                    .catch(error => console.error("[BiliJev] 删除过期缓存失败", error));
            }
        } catch (error) {
            console.error("[BiliJev] 读取片段缓存失败", error);
        }
    }
    if (!isCurrent(value) || !enabled || !configured) return;
    save(value);
    await runAnalysis(value, time, duration);
}

async function processAtTime(time: number): Promise<void> {
    if (!isAllowedPageType()) return;
    if (whitelistState() !== "allow") return;
    const value = ensureSession();
    if (!value || value.blocked || value.paused || value.scanning || value.completed) return;
    if (!enabled || !configured) {
        value.paused = true;
        step(value, `${settingsReason()}，${value.triggered ? "停止识别" : "未识别"}`);
        if (!value.cacheHit) save(value);
        return;
    }
    // 时长未知时无法切分块与边界，也无法校验缓存时长，等后续播放进度更新再启动。
    const duration = getVideo()?.duration;
    if (!duration) return;
    if (value.scanning) return;
    const runner = runSession(value, time, duration);
    value.scanning = runner.finally(() => {
        value.scanning = undefined;
    });
    await value.scanning;
}

export function recheckJev(): void {
    if (!isAllowedPageType() || whitelistState() !== "allow") return;
    if (!enabled || !configured) return;
    if (!currentIdentity()) return;
    clearSession();
    const value = ensureSession();
    if (!value) return;
    value.bypassCache = true;
    value.cacheChecked = true;
    step(value, "手动重新检查，绕过缓存");
    save(value);
    const runner = (async () => {
        try {
            await jevMessage("deleteCachedSegments", { id: value.identity });
        } catch (error) {
            console.error("[BiliJev] 删除旧缓存失败", error);
        }
        if (!isCurrent(value) || !enabled || !configured) return;
        const duration = getVideo()?.duration;
        if (!duration) return;
        await runAnalysis(value, getVideo()?.currentTime ?? 0, duration);
    })();
    value.scanning = runner.finally(() => {
        value.scanning = undefined;
    });
}

async function loadSettings(): Promise<void> {
    const config = await jevMessage<{
        enabled: boolean;
        configured: boolean;
        logEnabled: boolean;
        cacheEnabled: boolean;
        autoSkip: boolean;
    }>("settings");
    enabled = config.enabled;
    configured = config.configured;
    logEnabled = config.logEnabled;
    cacheEnabled = config.cacheEnabled;
    autoSkip = config.autoSkip;
}

function settingsReason(): string {
    return enabled ? "未配置 API 密钥" : "Jev 已关闭";
}

function status(value: Session): JevStatus {
    const canRecheck = enabled && configured;
    const scanning = Boolean(value.scanning);
    const { count, seconds, undos } = value.skips;
    const skip = count ? `已跳过 ${count} 段 · 共 ${Math.round(seconds)} 秒${undos ? ` · 撤回 ${undos} 次` : ""}` : "尚未跳过";
    if (value.cacheHit) {
        const result = value.fullVideo
            ? "识别为全片推广视频（仅标记）"
            : value.predicted.length
                ? `识别出 ${value.predicted.length} 段广告`
                : "未发现广告";
        return {
            logId: logEnabled ? value.log.id : "",
            trigger: `缓存命中 · ${result}`,
            skip,
            canRecheck,
            scanning,
        };
    }
    const tail = value.failed.size ? ` · ${value.failed.size} 块识别失败` : "";
    const stopped = value.blocked || (value.paused ? settingsReason() : "");
    const result = value.fullVideo
        ? `识别为全片推广视频（仅标记）${tail}`
        : value.predicted.length
            ? `识别出 ${value.predicted.length} 段广告${tail}`
            : value.completed
                ? `已分析 ${value.analyzed.size} 块，未发现广告${tail}`
                : value.failed.size && !value.analyzed.size ? `识别失败：${value.error}` : stopped ? "分析未完成" : "正在分析";
    const trigger = value.triggered
        ? `已触发 · ${result}${stopped ? ` · ${stopped}` : ""}`
        : stopped ? `未触发 · ${stopped}` : value.mode === "danmaku" ? "处理中 · 正在分析弹幕" : "处理中 · 正在读取字幕";
    return {
        logId: logEnabled ? value.log.id : "",
        trigger,
        skip,
        canRecheck,
        scanning,
    };
}

export function getJevStatus(): JevStatus | null {
    if (session) return status(session);
    if (!getVideoID()) return null;
    if (!isAllowedPageType()) {
        return { logId: "", trigger: "未触发 · 非 UP 投稿视频已跳过", skip: "" };
    }
    const wl = whitelistState();
    if (wl === "skip") {
        return { logId: "", trigger: "未触发 · UP 主在白名单中", skip: "" };
    }
    if (wl === "pending") {
        return { logId: "", trigger: "处理中 · 正在校验 UP 主白名单", skip: "" };
    }
    return null;
}

export function setupJevContent(): void {
    setupFullVideoBadge();
    const app = getContentApp();
    // 事件监听先于设置读取完成，三个入口都等设置就绪再处理，否则会把“未就绪”误记成“已关闭”。
    const ready = loadSettings();
    app.bus.on(CONTENT_EVENTS.PAGE_CONTEXT_CHANGED, ({ pageType }) => {
        if (!isAllowedPageType(pageType)) {
            clearSession();
            return;
        }
        void ready.then(() => processAtTime(getVideo()?.currentTime ?? 0));
    });
    app.bus.on(CONTENT_EVENTS.VIDEO_RESET_REQUESTED, () => {
        session?.abortController.abort();
        session = undefined;
    });
    app.bus.on(CONTENT_EVENTS.VIDEO_ID_CHANGED, () => void ready.then(() => processAtTime(getVideo()?.currentTime ?? 0)));
    app.bus.on(CONTENT_EVENTS.VIDEO_CHANNEL_RESOLVED, ({ videoID }) => {
        if (videoID !== getVideoID()) return;
        void ready.then(() => processAtTime(getVideo()?.currentTime ?? 0));
    });
    app.bus.on(CONTENT_EVENTS.CHANNEL_WHITELIST_CHANGED, ({ videoID, whitelisted }) => {
        if (videoID !== getVideoID()) return;
        if (whitelisted) {
            clearSession();
            return;
        }
        void ready.then(() => processAtTime(getVideo()?.currentTime ?? 0));
    });
    app.bus.on(CONTENT_EVENTS.PLAYER_TIME_UPDATED, ({ time }) => void ready.then(() => processAtTime(time)));
    app.bus.on(CONTENT_EVENTS.SKIP_EXECUTED, ({ skipTime, skippingSegments }) => {
        if (!skippingSegments.some(s => s.UUID.startsWith("jev-"))) return;
        const value = ensureSession();
        if (!value) return;
        value.skips.count++;
        value.skips.seconds += skipTime[1] - skipTime[0];
        step(value, `跳过 ${clock(skipTime[0])} → ${clock(skipTime[1])}`);
        if (!value.cacheHit) save(value);
    });
    app.bus.on(CONTENT_EVENTS.SKIP_UNDONE, ({ segmentIds, returnedTo }) => {
        if (!segmentIds.some(id => id.startsWith("jev-"))) return;
        const value = ensureSession();
        if (!value) return;
        value.skips.undos++;
        step(value, `撤回跳过，回到 ${clock(returnedTo)}`);
        if (!value.cacheHit) save(value);
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes.jevSettings) return;
        // 不另起会话：同一天同一视频只留一份日志，另起的那份会把带字幕和请求记录的这份覆盖掉。
        void loadSettings().then(() => {
            if (session?.paused && enabled && configured) {
                session.paused = false;
                step(session, "设置已更新，继续识别");
                save(session);
            }
            void processAtTime(getVideo()?.currentTime ?? 0);
        });
    });
    void ready.then(() => processAtTime(getVideo()?.currentTime ?? 0));
}
