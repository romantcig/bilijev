// decodeDanmaku 依赖 protobufjs 8 的 Reader API；修改解码前先查 protobufjs 8.x 文档。
import { Reader } from "protobufjs/minimal";
import { DanmakuLine, JevAnswer, JevRequest, JEV_MODEL, JevSegment, SubtitleLine } from "./types";

const AD_SIGNAL_RE = new RegExp(
    "接广|打广|广告|赞助|商单|打钱|打了多少钱|砸了.{0,4}钱|软广|公关|欢迎回来|正片|零帧|要素|小剧场|该来的|" +
    "下单|空降|跳伞|跃迁|折跃|指路|路标|坐标|恰.{0,3}饭|恰.{0,2}米|甲方|\\d{1,2}[:：]\\d{2}|\\d{3,4}(?:工程|侠)|" +
    "再放送|二阶段|梅开二度|还有第|没完没了|有完没完"
);
const FULL_VIDEO_DANMAKU_RE = /商单|接广|打广|恰.{0,3}饭|恰.{0,2}米|打了多少钱|砸了.{0,4}钱|软广|公关|赞助商|金主/;
const FULL_VIDEO_DANMAKU_MIN_BUCKETS = 3;
const NOISE_RE = /^[?？!！.。…~～^+\-*/=a-zA-Z0-9\s\u115f]+$|^(?:哈+|啊+|草+|呜+|哦+|呃+|嗯+|6+|233+)$/i;

export const COARSE_HIT_THRESHOLD = 0.45;
const COARSE_WINDOW_SECONDS = 60;
const HIT_EXPAND_SECONDS = 45;
const SENTENCE_CONTEXT_SECONDS = 45;
const SENTENCE_BATCH_SIZE = 80;
const SENTENCE_BATCH_OVERLAP = 15;
const SENTENCE_BATCH_STRIDE = SENTENCE_BATCH_SIZE - SENTENCE_BATCH_OVERLAP;
const CONFIRMED_SPONSOR_EXCERPT_CHARS = 500;
// 按 30 秒分桶保留时间锚点并省掉逐句时间戳；2500 字上限在 10–15 分钟实测样本中兼顾前后端线索召回与 +18% 以内输入增量（更长命中样本边界未测）。
const OUTLINE_GROUP_SECONDS = 30;
const OUTLINE_MAX_CHARS = 2500;
const DANMAKU_CONTEXT_SECONDS = 15;
const DANMAKU_COARSE_CONTEXT_SECONDS = 20;
const DANMAKU_HIT_EXPAND_SECONDS = 30;
const DANMAKU_REGION_MAX_SECONDS = 240;
const DANMAKU_REGION_CHUNK_SECONDS = 200;
const SEGMENT_BRIDGE_SECONDS = 6;
const SENTENCE_SCORE_THRESHOLD = 0.65;
const FULL_VIDEO_MIN_WINDOWS = 2;
const FULL_VIDEO_HIT_RATIO = 0.8;
const FULL_VIDEO_AVG_SCORE = 0.68;
const FULL_VIDEO_COARSE_HIT_THRESHOLD = 0.45;
export const FULL_VIDEO_SPONSOR_THRESHOLD = 0.7;

// 由日志样本（最小成功样本块内有效弹幕 43 条，极低弹幕样本仅 0~4 条/块）定出的块级下界；含线索词的块豁免。
const MIN_DANMAKU_PER_BLOCK = 15;
const DANMAKU_COARSE_MAX_LINES = 120;
const DANMAKU_FINE_MAX_ITEMS = 120;
const DANMAKU_SLOT_SECONDS = 10;
const DANMAKU_REAL_AD_THRESHOLD = 0.45;
const DANMAKU_SLOT_THRESHOLD = 0.55;
const DANMAKU_JUMP_THRESHOLD = 0.65;
const DANMAKU_JUMP_EDGE_THRESHOLD = 0.6;
const DANMAKU_SLOT_BRIDGE_SECONDS = 20;

const COARSE_AD_CRITERIA = {
    true:
        "Contains a paid third-party commercial sponsorship or brand/product pitch (ad transition/setup, " +
        "brand intro/praise, sponsored product demo/specs/teardown, sponsored game/lore tie-in, " +
        "or commercial purchase/download/release CTA).",
    false:
        "Independent editorial/educational/news content, creator's own non-commercial/fan/contest project, " +
        "casual mentions, or general scientific/historical explanations with no paid sponsor.",
};

const SENTENCE_AD_CRITERIA = {
    true:
        "Direct paid third-party commercial pitch or product demo/showcase: ad transition/setup or comedic skit " +
        "for the pitch, introducing/praising the sponsored brand/product, demonstrating the product or its output, " +
        "product specs/hardware teardown, sponsored game/lore tie-in, or commercial purchase/download/release CTA.",
    false:
        "Independent editorial content, creator's own non-commercial/contest project, generic channel like/subscribe " +
        "reminders, or general scientific, physical, historical, or manufacturing principles/processes explained " +
        "in general (even when referenced alongside a product) rather than pitching or demoing the product.",
};

const DANMAKU_COARSE_CRITERIA = {
    true:
        "Viewer danmaku in this time window indicates an embedded commercial sponsorship/ad break is happening or starting here " +
        "(e.g., timestamp jump markers using '工程'/'跃迁'/'空降'/'跳伞', thanking sponsors like '感谢金主', " +
        "'欢迎回来' marking return from ad, or viewers suddenly discussing a promoted product/brand/buying experience unrelated to the main video topic).",
    false:
        "Normal viewer reactions to the main video topic, regular jokes/memes, or a video whose main topic itself is discussing ads/commerce " +
        "without an embedded sponsor break; or isolated opening/ending meta comments with no actual ad segment.",
};

const DANMAKU_AD_RULES = {
    start_cues: "Viewers post ad-transition cues, sponsor thanks like '感谢金主', or jump markers like 'MMSS工程'/'跃迁点 0612' (encoded MM:SS end timestamp).",
    middle_cues: "Viewers comment on the promoted product/brand/price/buying, even with sparse 10-30s silent gaps.",
    end_boundary_cues: "'欢迎回来', '正片', '感谢XXX工程', '谢谢XXX工程', '谢谢' are posted AT or right AFTER the ad ends and main content resumes. Slots strictly after these return/thank cues are NOT ad.",
    false_positives: "Isolated jokes (e.g., viewers jokingly recommending a fake/meme product for someone in the video) or viewers sarcastically saying the main video itself feels like an ad with no transition or return cues.",
};

export function decodeDanmaku(bytes: Uint8Array): DanmakuLine[] {
    const reader = Reader.create(bytes);
    const lines: DanmakuLine[] = [];
    // 使用静态字段映射，避免反射解码器在 MV3 中生成运行时代码。
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        if (tag >>> 3 === 1) {
            const end = reader.uint32() + reader.pos;
            const line: DanmakuLine = { time: 0, content: "" };
            while (reader.pos < end) {
                const field = reader.uint32();
                switch (field >>> 3) {
                    case 2: line.time = reader.int32() / 1000; break;
                    case 7: line.content = reader.string(); break;
                    default: reader.skipType(field & 7); break;
                }
            }
            lines.push(line);
        } else reader.skipType(tag & 7);
    }
    return lines;
}

function normalizeDanmakuText(raw: string): string {
    return raw.trim().replace(/\s+/g, " ");
}

function isDanmakuNoise(content: string): boolean {
    if (!content) return true;
    if (AD_SIGNAL_RE.test(content)) return false;
    return NOISE_RE.test(content);
}

function formatClock(seconds: number): string {
    const rounded = Math.max(0, Math.round(seconds));
    return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}`;
}

interface BucketedDanmaku {
    bucket: number;
    density: number;
    sorted: [string, number][];
}

function bucketDanmaku(lines: DanmakuLine[], start: number, end: number, bucketSeconds: number): BucketedDanmaku[] {
    if (end <= start) return [];
    const buckets = new Map<number, string[]>();
    for (const line of lines) {
        if (line.time < start || line.time >= end) continue;
        const content = normalizeDanmakuText(line.content);
        if (isDanmakuNoise(content)) continue;
        const bucket = Math.floor(line.time / bucketSeconds) * bucketSeconds;
        const list = buckets.get(bucket);
        if (list) list.push(content);
        else buckets.set(bucket, [content]);
    }

    return [...buckets.keys()]
        .sort((a, b) => a - b)
        .map(bucket => {
            const items = buckets.get(bucket)!;
            const counts = new Map<string, number>();
            for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
            return {
                bucket,
                density: items.length,
                sorted: [...counts.entries()].sort((a, b) => b[1] - a[1]),
            };
        });
}

/**
 * 从原始弹幕中提取广告/空降线索：先剔除纯噪音，再按 10 秒桶保留命中线索词的弹幕及桶密度，
 * 并按时长比例设上限，防止高弹幕视频撑爆输入 Token 或触发接口 400 超限。
 */
export function extractFeatureDanmaku(lines: DanmakuLine[], start: number, end: number): string[] {
    const entries: { bucket: number; density: number; line: string }[] = [];
    for (const { bucket, density, sorted } of bucketDanmaku(lines, start, end, 10)) {
        const chosen: string[] = [];
        for (const [text, count] of sorted) {
            if (!AD_SIGNAL_RE.test(text)) continue;
            chosen.push(count > 1 ? `${text}×${count}` : text);
            if (chosen.length >= 5) break;
        }
        if (chosen.length) {
            entries.push({
                bucket,
                density,
                line: `${bucket}-${bucket + 10}s(n=${density}): ${chosen.join(" | ")}`,
            });
        }
    }

    const cap = Math.max(8, Math.floor(((end - start) / 60) * 10));
    if (entries.length <= cap) return entries.map(entry => entry.line);

    return entries
        .sort((a, b) => b.density - a.density)
        .slice(0, cap)
        .sort((a, b) => a.bucket - b.bucket)
        .map(entry => entry.line);
}

function formatTranscriptLines(subtitles: SubtitleLine[], indices: number[], includeTimestamps = true): string[] {
    return indices.map(index =>
        includeTimestamps
            ? `s${index} [${subtitles[index].from.toFixed(1)}-${subtitles[index].to.toFixed(1)}] ${subtitles[index].content}`
            : `s${index} ${subtitles[index].content}`
    );
}

/** 按 30 秒分桶生成全片紧凑大纲，超限时按桶均分余量并保留首尾以防片尾品牌揭晓或引流被截断。 */
function buildCompactVideoOutline(subtitles: SubtitleLine[]): string[] {
    const groups: { prefix: string; text: string }[] = [];
    let currentBucket: number | undefined;
    let buffer: string[] = [];

    for (const line of subtitles) {
        const bucket = Math.floor(line.from / OUTLINE_GROUP_SECONDS) * OUTLINE_GROUP_SECONDS;
        if (currentBucket === undefined) currentBucket = bucket;
        if (bucket !== currentBucket && buffer.length) {
            groups.push({ prefix: `[${formatClock(currentBucket)}] `, text: buffer.join("，") });
            currentBucket = bucket;
            buffer = [];
        }
        buffer.push(line.content);
    }
    if (currentBucket !== undefined && buffer.length) {
        groups.push({ prefix: `[${formatClock(currentBucket)}] `, text: buffer.join("，") });
    }

    const lines = groups.map(group => `${group.prefix}${group.text}`);
    if (lines.reduce((sum, line) => sum + line.length, 0) <= OUTLINE_MAX_CHARS) return lines;

    const prefixChars = groups.reduce((sum, group) => sum + group.prefix.length, 0);
    const perGroupBudget = Math.floor(Math.max(0, OUTLINE_MAX_CHARS - prefixChars) / groups.length);
    const half = Math.floor(Math.max(0, perGroupBudget - 1) / 2);
    return groups.map(group => {
        if (group.text.length <= perGroupBudget) return `${group.prefix}${group.text}`;
        if (half <= 0) return `${group.prefix}${group.text.slice(0, perGroupBudget)}`;
        return `${group.prefix}${group.text.slice(0, half)}…${group.text.slice(-half)}`;
    });
}

export interface CoarseBlock {
    request: JevRequest;
    windows: { key: string; start: number; end: number }[];
}

export function coarseBlockRequest(
    subtitles: SubtitleLine[],
    danmaku: DanmakuLine[],
    blockStart: number,
    blockEnd: number,
    options?: { confirmedSponsors?: string[]; windowKeys?: Set<string>; title?: string }
): CoarseBlock | null {
    const blockIndices: number[] = [];
    for (let i = 0; i < subtitles.length; i++) {
        if (subtitles[i].to > blockStart - DANMAKU_CONTEXT_SECONDS && subtitles[i].from < blockEnd + DANMAKU_CONTEXT_SECONDS) {
            blockIndices.push(i);
        }
    }
    if (!blockIndices.length) return null;

    const confirmedSponsors = options?.confirmedSponsors;
    const hasConfirmed = Boolean(confirmedSponsors?.length);
    const continuationNote = hasConfirmed ? " or callback to `confirmed_sponsors_in_video`" : "";
    const windows: { key: string; start: number; end: number }[] = [];
    const questions: JevRequest["questions"] = {};
    for (let ws = blockStart; ws < blockEnd; ws += COARSE_WINDOW_SECONDS) {
        const we = Math.min(ws + COARSE_WINDOW_SECONDS, blockEnd);
        const inWindow = blockIndices.filter(i => subtitles[i].to > ws && subtitles[i].from < we);
        if (!inWindow.length) continue;
        const key = `w_${ws}_${Math.ceil(we)}`;
        if (options?.windowKeys && !options.windowKeys.has(key)) continue;
        windows.push({ key, start: ws, end: we });
        questions[key] = {
            type: "noul",
            instructions:
                `In \`transcript\`, \`s${inWindow[0]}\`..\`s${inWindow[inWindow.length - 1]}\` (${ws}-${Math.round(we)}s) ` +
                `contains a paid third-party sponsorship or brand/product pitch${continuationNote} per \`ad_criteria\` ` +
                `(use \`danmaku_signals\` as secondary context).`,
        };
    }
    if (!windows.length) return null;

    const state: Record<string, unknown> = {
        transcript: formatTranscriptLines(subtitles, blockIndices, false),
        danmaku_signals: extractFeatureDanmaku(danmaku, Math.max(0, blockStart - DANMAKU_CONTEXT_SECONDS), blockEnd + DANMAKU_CONTEXT_SECONDS),
        ad_criteria: COARSE_AD_CRITERIA,
    };
    if (options?.title) state.video_title = options.title;
    if (hasConfirmed) state.confirmed_sponsors_in_video = confirmedSponsors;

    return {
        request: {
            model: JEV_MODEL,
            state,
            questions,
        },
        windows,
    };
}

export function sentenceBatchRequest(
    subtitles: SubtitleLine[],
    danmaku: DanmakuLine[],
    indices: number[],
    confirmedSponsors?: string[],
    title?: string
): JevRequest {
    const first = indices[0];
    const last = indices[indices.length - 1];
    const ctxBefore: number[] = [];
    for (let i = 0; i < first; i++) {
        if (subtitles[i].to >= subtitles[first].from - SENTENCE_CONTEXT_SECONDS) ctxBefore.push(i);
    }
    const ctxAfter: number[] = [];
    for (let i = last + 1; i < subtitles.length; i++) {
        if (subtitles[i].from <= subtitles[last].to + SENTENCE_CONTEXT_SECONDS) ctxAfter.push(i);
    }

    const windowIndices = [...ctxBefore, ...indices, ...ctxAfter];
    const hasConfirmed = Boolean(confirmedSponsors?.length);
    const callbackNote = hasConfirmed ? " (including callbacks for `confirmed_sponsors_in_video`)" : "";
    const questions: JevRequest["questions"] = {};
    for (const i of indices) {
        questions[`s${i}`] = {
            type: "noul",
            instructions:
                `Using \`video_outline\` for full-video sponsor context, is \`s${i}\` in \`transcript_window\` ` +
                `direct paid third-party brand/product pitch, showcase/demo, specs, or CTA${callbackNote} per \`ad_criteria\` ` +
                `(rather than general principles or unsponsored content)?`,
        };
    }

    const state: Record<string, unknown> = {
        video_outline: buildCompactVideoOutline(subtitles),
        transcript_window: formatTranscriptLines(subtitles, windowIndices),
        danmaku_signals: extractFeatureDanmaku(
            danmaku,
            Math.max(0, subtitles[windowIndices[0]].from - DANMAKU_CONTEXT_SECONDS),
            subtitles[windowIndices[windowIndices.length - 1]].to + DANMAKU_CONTEXT_SECONDS
        ),
        ad_criteria: SENTENCE_AD_CRITERIA,
    };
    if (title) state.video_title = title;
    if (hasConfirmed) state.confirmed_sponsors_in_video = confirmedSponsors;

    return {
        model: JEV_MODEL,
        state,
        questions,
    };
}

/** 多个 10 秒区间出现明确商单/恰饭/公关弹幕共识时，前置触发全片判断以省掉粗判。 */
export function hasFullVideoDanmakuConsensus(danmaku: DanmakuLine[]): boolean {
    const buckets = new Set<number>();
    for (const line of danmaku) {
        const content = normalizeDanmakuText(line.content);
        if (!content || !FULL_VIDEO_DANMAKU_RE.test(content)) continue;
        buckets.add(Math.floor(line.time / 10));
        if (buckets.size >= FULL_VIDEO_DANMAKU_MIN_BUCKETS) return true;
    }
    return false;
}

/** 粗判几乎覆盖整片且平均分够高时，先做整片商业定制判断，避免把全片软广切碎跳过。 */
export function shouldCheckFullVideoSponsor(windows: { start: number; end: number; score: number }[]): boolean {
    if (windows.length < FULL_VIDEO_MIN_WINDOWS) return false;
    const hitCount = windows.filter(w => w.score > FULL_VIDEO_COARSE_HIT_THRESHOLD).length;
    if (hitCount / windows.length < FULL_VIDEO_HIT_RATIO) return false;
    const avg = windows.reduce((sum, w) => sum + w.score, 0) / windows.length;
    return avg >= FULL_VIDEO_AVG_SCORE;
}

function mergeTranscriptParagraphs(subtitles: SubtitleLine[]): string[] {
    const paragraphs: string[] = [];
    for (let i = 0; i < subtitles.length; i += 5) {
        paragraphs.push(subtitles.slice(i, i + 5).map(line => line.content).join("，"));
    }
    return paragraphs;
}

export function fullVideoSponsorRequest(
    title: string,
    subtitles: SubtitleLine[],
    danmaku: DanmakuLine[],
    duration: number
): JevRequest {
    return {
        model: JEV_MODEL,
        state: {
            video_title: title,
            duration_seconds: Math.round(duration),
            transcript_text: mergeTranscriptParagraphs(subtitles),
            danmaku_signals: extractFeatureDanmaku(danmaku, 0, duration),
        },
        questions: {
            video_nature: {
                type: "choice",
                instructions: "Classify the ENTIRE video based on `video_title`, `transcript_text`, and `danmaku_signals`.",
                criteria: {
                    full_video_promo:
                        "The entire video is a commercial promotion, sponsored showcase, or coordinated brand PR essay praising a single brand/platform/event (including soft-sell PR essays where opening and full-video `danmaku_signals` call it '商单' or '恰饭').",
                    embedded_ad_only:
                        "Main topic is independent editorial/news/commentary, with only an embedded sponsor break or product plug inside one portion (even if the embedded ad segment is long).",
                    no_paid_promo:
                        "Pure editorial/commentary or ad compilation/critique with no paid commercial sponsorship.",
                },
            },
        },
    };
}

export function segmentsFromSentences(subtitles: SubtitleLine[], scores: Map<number, number>): JevSegment[] {
    const raw: JevSegment[] = [];
    let current: JevSegment | undefined;
    for (let index = 0; index < subtitles.length; index++) {
        const score = scores.get(index);
        if (score === undefined || score <= SENTENCE_SCORE_THRESHOLD) { current = undefined; continue; }
        const line = subtitles[index];
        if (current) { current.end = line.to; current.scores.push(score); }
        else {
            current = { id: `jev-${index}-${line.from}`, start: line.from, end: line.to, scores: [score] };
            raw.push(current);
        }
    }

    const bridged: JevSegment[] = [];
    for (const seg of raw) {
        const prev = bridged[bridged.length - 1];
        if (prev && seg.start - prev.end <= SEGMENT_BRIDGE_SECONDS) {
            prev.end = seg.end;
            prev.scores.push(...seg.scores);
        } else {
            bridged.push(seg);
        }
    }

    return bridged;
}

function pickBucketItems(
    sorted: [string, number][],
    signalLimit: number,
    totalLimit: number
): { chosen: string[]; hasSignal: boolean } {
    const chosen: string[] = [];
    const seen = new Set<string>();
    let hasSignal = false;
    for (const [text, count] of sorted) {
        if (!AD_SIGNAL_RE.test(text)) continue;
        hasSignal = true;
        chosen.push(count > 1 ? `${text}×${count}` : text);
        seen.add(text);
        if (chosen.length >= signalLimit) break;
    }
    for (const [text, count] of sorted) {
        if (seen.has(text)) continue;
        chosen.push(count > 1 ? `${text}×${count}` : text);
        seen.add(text);
        if (chosen.length >= totalLimit) break;
    }
    return { chosen, hasSignal };
}

function compressDanmakuBlock(lines: DanmakuLine[], start: number, end: number): string[] {
    const entries: { bucket: number; hasSignal: boolean; density: number; line: string }[] = [];
    for (const { bucket, density, sorted } of bucketDanmaku(lines, start, end, 10)) {
        const { chosen, hasSignal } = pickBucketItems(sorted, 5, 6);
        if (chosen.length) {
            entries.push({
                bucket,
                hasSignal,
                density,
                line: `[${formatClock(bucket)}-${formatClock(bucket + 10)} n=${density}] ${chosen.join(" | ")}`,
            });
        }
    }

    if (entries.length <= DANMAKU_COARSE_MAX_LINES) return entries.map(entry => entry.line);
    return entries
        .sort((a, b) => Number(b.hasSignal) - Number(a.hasSignal) || b.density - a.density)
        .slice(0, DANMAKU_COARSE_MAX_LINES)
        .sort((a, b) => a.bucket - b.bucket)
        .map(entry => entry.line);
}

export function danmakuCoarseBlockRequest(
    title: string,
    danmaku: DanmakuLine[],
    blockStart: number,
    blockEnd: number
): CoarseBlock | null {
    let validCount = 0;
    let hasSignal = false;
    for (const line of danmaku) {
        if (line.time < blockStart || line.time >= blockEnd) continue;
        const content = normalizeDanmakuText(line.content);
        if (isDanmakuNoise(content)) continue;
        validCount++;
        if (AD_SIGNAL_RE.test(content)) hasSignal = true;
    }
    if (validCount < MIN_DANMAKU_PER_BLOCK && !hasSignal) return null;

    const dmLines = compressDanmakuBlock(
        danmaku,
        Math.max(0, blockStart - DANMAKU_COARSE_CONTEXT_SECONDS),
        blockEnd + DANMAKU_COARSE_CONTEXT_SECONDS
    );
    if (!dmLines.length) return null;

    const windows: { key: string; start: number; end: number }[] = [];
    const questions: JevRequest["questions"] = {};
    for (let ws = blockStart; ws < blockEnd; ws += COARSE_WINDOW_SECONDS) {
        const we = Math.min(ws + COARSE_WINDOW_SECONDS, blockEnd);
        const hasNearby = danmaku.some(line =>
            line.time >= ws - 10 && line.time < we + 10 && !isDanmakuNoise(normalizeDanmakuText(line.content))
        );
        if (!hasNearby) continue;
        const key = `w_${ws}_${Math.ceil(we)}`;
        windows.push({ key, start: ws, end: we });
        questions[key] = {
            type: "noul",
            instructions:
                `Based on \`danmaku\` (and \`video_title\` for main-topic context), is there an embedded commercial sponsor segment ` +
                `occurring inside or overlapping the window ${formatClock(ws)}-${formatClock(we)}?`,
            criteria: DANMAKU_COARSE_CRITERIA,
        };
    }
    if (!windows.length) return null;

    return {
        request: {
            model: JEV_MODEL,
            state: { video_title: title, danmaku: dmLines },
            questions,
        },
        windows,
    };
}

export interface DanmakuJumpCandidate {
    key: string;
    targetSec: number;
    targetClock: string;
    earliestTime: number;
    mentions: number;
    markerDanmaku: string[];
    danmakuAroundTarget: string[];
}

export interface DanmakuFineRegion {
    request: JevRequest;
    regionStart: number;
    regionEnd: number;
    slots: { key: string; start: number; end: number }[];
    jumps: DanmakuJumpCandidate[];
}

const JUMP_CONTEXT_RE = /工程|空降|跳伞|跃迁|折跃|指路|路标|坐标|侠|跳|计划|车次/;
const RETURN_ECHO_RE = /谢谢|感谢|欢迎回来|正片/;
const DANMAKU_JUMP_CLUSTER_SECONDS = 3;
const DANMAKU_MIN_UNANCHORED_SECONDS = 20;

function extractJumpCandidates(
    danmaku: DanmakuLine[],
    winStart: number,
    winEnd: number,
    duration: number
): DanmakuJumpCandidate[] {
    const rawHits: { sec: number; time: number; text: string }[] = [];
    const maxTarget = Math.min(duration, winEnd + 90);
    for (const line of danmaku) {
        if (line.time < winStart || line.time > winEnd) continue;
        const text = normalizeDanmakuText(line.content);
        if (!text) continue;
        for (const match of text.matchAll(/(?<!\d)(\d{1,2})[:：](\d{2})(?!\d)/g)) {
            const mm = Number(match[1]);
            const ss = Number(match[2]);
            if (ss >= 60) continue;
            const sec = mm * 60 + ss;
            if (sec >= winStart && sec <= maxTarget && sec > line.time + 10) rawHits.push({ sec, time: line.time, text });
        }
        for (const match of text.matchAll(/(?<!\d)(\d{3,4})(?!\d)/g)) {
            const raw = match[1];
            const mm = raw.length === 3 ? Number(raw[0]) : Number(raw.slice(0, 2));
            const ss = Number(raw.slice(-2));
            if (ss >= 60) continue;
            const sec = mm * 60 + ss;
            if (sec >= line.time + 15 && sec <= maxTarget && (JUMP_CONTEXT_RE.test(text) || raw.length === 4)) {
                rawHits.push({ sec, time: line.time, text });
            }
        }
    }

    if (!rawHits.length) return [];
    rawHits.sort((a, b) => a.sec - b.sec);
    const clusters: { maxSec: number; items: { sec: number; time: number; text: string }[] }[] = [];
    for (const hit of rawHits) {
        const last = clusters[clusters.length - 1];
        if (last && hit.sec - last.maxSec <= DANMAKU_JUMP_CLUSTER_SECONDS) {
            last.maxSec = hit.sec;
            last.items.push(hit);
        } else {
            clusters.push({ maxSec: hit.sec, items: [hit] });
        }
    }

    return clusters.map(cluster => {
        const counts = new Map<number, number>();
        for (const item of cluster.items) counts.set(item.sec, (counts.get(item.sec) ?? 0) + 1);
        const repSec = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
        const sortedMarkers = [...cluster.items].sort((a, b) => a.time - b.time);
        const earliestTime = sortedMarkers[0].time;
        const markerDanmaku = [...new Set(sortedMarkers.map(item => `[${formatClock(item.time)}] ${item.text}`))].slice(0, 4);

        const around = danmaku
            .map(line => ({ time: line.time, content: normalizeDanmakuText(line.content) }))
            .filter(item => item.time >= repSec - 10 && item.time <= repSec + 15 && !isDanmakuNoise(item.content))
            .sort((a, b) =>
                Number(RETURN_ECHO_RE.test(b.content) || AD_SIGNAL_RE.test(b.content)) -
                Number(RETURN_ECHO_RE.test(a.content) || AD_SIGNAL_RE.test(a.content)) ||
                Math.abs(a.time - repSec) - Math.abs(b.time - repSec) ||
                a.time - b.time
            )
            .slice(0, 6)
            .sort((a, b) => a.time - b.time)
            .map(item => `[${formatClock(item.time)}] ${item.content}`);

        return {
            key: `jump_${repSec}`,
            targetSec: repSec,
            targetClock: formatClock(repSec),
            earliestTime,
            mentions: cluster.items.length,
            markerDanmaku,
            danmakuAroundTarget: around,
        };
    });
}

function prepareWindowDanmaku(danmaku: DanmakuLine[], start: number, end: number): string[] {
    const inRange: { time: number; content: string }[] = [];
    for (const line of danmaku) {
        if (line.time < start || line.time > end) continue;
        const content = normalizeDanmakuText(line.content);
        if (isDanmakuNoise(content)) continue;
        inRange.push({ time: line.time, content });
    }
    inRange.sort((a, b) => a.time - b.time);
    if (inRange.length <= DANMAKU_FINE_MAX_ITEMS) {
        return inRange.map(item => `[${formatClock(item.time)}] ${item.content}`);
    }

    return bucketDanmaku(danmaku, start, end + 0.001, 5).map(({ bucket, density, sorted }) => {
        const { chosen } = pickBucketItems(sorted, 4, 5);
        return `[${formatClock(bucket)}-${formatClock(bucket + 5)} n=${density}] ${chosen.join(" | ")}`;
    });
}

export function danmakuFineRegionRequest(
    title: string,
    danmaku: DanmakuLine[],
    regionStart: number,
    regionEnd: number,
    duration: number
): DanmakuFineRegion | null {
    const start = Math.max(0, Math.floor(regionStart / DANMAKU_SLOT_SECONDS) * DANMAKU_SLOT_SECONDS);
    const end = Math.min(duration, regionEnd);
    if (end <= start) return null;

    const dmTimeline = prepareWindowDanmaku(danmaku, start, end);
    if (!dmTimeline.length) return null;

    const jumps = extractJumpCandidates(danmaku, start, end, duration);
    const slots: { key: string; start: number; end: number }[] = [];
    const questions: JevRequest["questions"] = {
        has_real_ad: {
            type: "noul",
            instructions:
                "Based on `danmaku_timeline` and `danmaku_ad_rules`, is there a genuine embedded commercial sponsor break " +
                "in this window (rather than isolated joke comments or sarcasm about the main video)?",
            criteria: {
                true: "Shows clear ad-break transition, sponsor/product discussion, or return/jump cues.",
                false: "Only a single unrelated joke comment or meta-sarcasm about the main topic.",
            },
        },
    };

    for (let ts = start; ts < end; ts += DANMAKU_SLOT_SECONDS) {
        const te = Math.min(ts + DANMAKU_SLOT_SECONDS, end);
        const key = `slot_${ts}`;
        slots.push({ key, start: ts, end: te });
        questions[key] = {
            type: "noul",
            instructions:
                `Per \`danmaku_ad_rules\` and \`danmaku_timeline\`, is ${formatClock(ts)}-${formatClock(te)} inside the sponsor ad break ` +
                `(before any return/thank cues like '欢迎回来'/'正片'/'谢谢' or jump-target timestamp)?`,
            criteria: {
                true: "During the ad segment (including sparse silent gaps between start cues and end/return cues).",
                false: "Before the ad begins, at/after return/thank cues, or part of a non-ad joke.",
            },
        };
    }

    for (const jc of jumps) {
        questions[jc.key] = {
            type: "noul",
            instructions:
                `On Bilibili, viewers encode the ad-end timestamp in comments like 'MMSS工程' (MM:SS), '跃迁点 0612', '545计划', '车次G546', or bare '0545' ` +
                `(and post thank-you echoes like '感谢546工程师' near that timestamp, often +/- 1-2s). ` +
                `Does \`jump_candidates\` entry \`${jc.key}\` (pointing to ${jc.targetClock}) mark the end timestamp of this ad break, ` +
                `confirmed by \`markerDanmaku\` and \`danmakuAroundTarget\` (sparse videos may have no danmaku right at the target)?`,
            criteria: {
                true: "Jump marker is posted near ad start/middle and points to the end/return boundary of the ad (may differ by 1-2s from thank-you echoes or main-topic comments).",
                false: "Unrelated number, video-topic number, or wrong timestamp far from the actual ad end.",
            },
        };
    }

    const state: Record<string, unknown> = {
        video_title: title,
        danmaku_ad_rules: DANMAKU_AD_RULES,
        danmaku_timeline: dmTimeline,
    };
    if (jumps.length) {
        state.jump_candidates = jumps.map(({ key, targetSec, targetClock, mentions, markerDanmaku, danmakuAroundTarget }) => ({
            key,
            target_sec: targetSec,
            target_clock: targetClock,
            mentions,
            markerDanmaku,
            danmakuAroundTarget,
        }));
    }

    return {
        request: { model: JEV_MODEL, state, questions },
        regionStart: start,
        regionEnd: end,
        slots,
        jumps,
    };
}

function isAcceptedJump(jump: DanmakuJumpCandidate, score: number, bridged: JevSegment[]): boolean {
    if (jump.targetSec <= jump.earliestTime) return false;
    if (score > DANMAKU_JUMP_THRESHOLD) return true;
    if (score < DANMAKU_JUMP_EDGE_THRESHOLD) return false;
    // 去样本数字后真实路标常落在 0.60–0.65 边缘带；仅当有重叠广告槽位且具备互证/返场呼应时才升格为自动跳过。
    const hasOverlap = bridged.some(seg => seg.end >= jump.earliestTime - 15 && seg.start <= jump.targetSec + 30);
    const hasCorroboration = jump.mentions >= 2 || jump.danmakuAroundTarget.some(line => RETURN_ECHO_RE.test(line));
    return hasOverlap && hasCorroboration;
}

export function segmentsFromDanmakuRegion(
    region: DanmakuFineRegion,
    answers: Record<string, JevAnswer>
): JevSegment[] {
    const realAdScore = answers.has_real_ad?.noul ?? 0;
    if (realAdScore <= DANMAKU_REAL_AD_THRESHOLD) return [];

    const raw: JevSegment[] = [];
    let current: JevSegment | undefined;
    for (const slot of region.slots) {
        const score = answers[slot.key]?.noul ?? 0;
        if (score < DANMAKU_SLOT_THRESHOLD) {
            current = undefined;
            continue;
        }
        if (current) {
            current.end = slot.end;
            current.scores.push(score);
        } else {
            current = { id: `jev-dm-mark-${slot.start}`, start: slot.start, end: slot.end, scores: [score] };
            raw.push(current);
        }
    }

    const bridged: JevSegment[] = [];
    for (const seg of raw) {
        const prev = bridged[bridged.length - 1];
        if (prev && seg.start - prev.end <= DANMAKU_SLOT_BRIDGE_SECONDS) {
            prev.end = seg.end;
            prev.scores.push(...seg.scores);
        } else {
            bridged.push(seg);
        }
    }

    const bestJump = region.jumps
        .map(jump => ({ jump, score: answers[jump.key]?.noul ?? 0 }))
        .filter(item => isAcceptedJump(item.jump, item.score, bridged))
        .sort((a, b) => b.score - a.score || b.jump.mentions - a.jump.mentions)[0];

    const validUnanchored = () => bridged.filter(seg => seg.end - seg.start >= DANMAKU_MIN_UNANCHORED_SECONDS);
    if (!bestJump) return validUnanchored();

    const anchorStart = bestJump.jump.earliestTime;
    const anchorEnd = bestJump.jump.targetSec;

    const overlapping = bridged.filter(seg => seg.end >= anchorStart - 15 && seg.start <= anchorEnd + 30);
    if (!overlapping.length) {
        return [...validUnanchored(), { id: `jev-dm-${Math.floor(anchorStart)}`, start: anchorStart, end: anchorEnd, scores: [bestJump.score] }]
            .sort((a, b) => a.start - b.start);
    }

    const rest = bridged.filter(seg => !overlapping.includes(seg) && seg.end - seg.start >= DANMAKU_MIN_UNANCHORED_SECONDS);
    const mergedStart = Math.min(anchorStart, ...overlapping.map(seg => seg.start));
    const mergedScores = [...overlapping.flatMap(seg => seg.scores), bestJump.score];
    rest.push({
        id: `jev-dm-${Math.floor(mergedStart)}`,
        start: mergedStart,
        end: anchorEnd,
        scores: mergedScores,
    });
    return rest.sort((a, b) => a.start - b.start);
}

export function mergeIntervals(intervals: [number, number][]): [number, number][] {
    const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const [start, end] of sorted) {
        const prev = merged[merged.length - 1];
        if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end);
        else merged.push([start, end]);
    }
    return merged;
}

export function expandHitIntervals(
    windows: { start: number; end: number }[],
    duration: number
): [number, number][] {
    return mergeIntervals(
        windows.map(win => [Math.max(0, win.start - HIT_EXPAND_SECONDS), Math.min(duration, win.end + HIT_EXPAND_SECONDS)])
    );
}

export function buildSentenceBatches(
    subtitles: SubtitleLine[],
    intervals: [number, number][],
    playTime: number,
    scores: Map<number, number>,
    recheckUnconfirmed = false
): number[][] {
    const batches: { indices: number[]; dist: number }[] = [];
    const seen = new Set<number>();
    for (const [from, to] of intervals) {
        const indices: number[] = [];
        for (let index = 0; index < subtitles.length; index++) {
            if (seen.has(index)) continue;
            if (subtitles[index].to <= from || subtitles[index].from >= to) continue;
            const existing = scores.get(index);
            if (recheckUnconfirmed ? (existing ?? 0) > SENTENCE_SCORE_THRESHOLD : existing !== undefined) continue;
            seen.add(index);
            indices.push(index);
        }
        // 长区间切分保留 15 句重叠：避免批边界落在软广中段时，后批丢失前批已确立的上下文锚点。
        for (let pos = 0; pos < indices.length; pos += SENTENCE_BATCH_STRIDE) {
            const slice = indices.slice(pos, pos + SENTENCE_BATCH_SIZE);
            const mid = (subtitles[slice[0]].from + subtitles[slice[slice.length - 1]].to) / 2;
            batches.push({ indices: slice, dist: Math.abs(mid - playTime) });
            if (pos + SENTENCE_BATCH_SIZE >= indices.length) break;
        }
    }
    return batches.sort((a, b) => a.dist - b.dist).map(batch => batch.indices);
}

export function summarizeConfirmedSponsors(
    subtitles: SubtitleLine[],
    segments: JevSegment[],
    scores: Map<number, number>
): string[] {
    return segments
        .map(seg => {
            // 按得分择优抽样再按时间排回，避免从头截断时只留住铺垫而丢掉片尾品牌名与引流句。
            const ranked = subtitles
                .map((line, index) => ({ index, content: line.content, from: line.from, to: line.to, score: scores.get(index) ?? 0 }))
                .filter(item => item.to > seg.start && item.from < seg.end && item.score > SENTENCE_SCORE_THRESHOLD)
                .sort((a, b) => b.score - a.score);

            const chosen: typeof ranked = [];
            let length = 0;
            for (const item of ranked) {
                if (length + item.content.length > CONFIRMED_SPONSOR_EXCERPT_CHARS && chosen.length) continue;
                chosen.push(item);
                length += item.content.length;
                if (length >= CONFIRMED_SPONSOR_EXCERPT_CHARS) break;
            }
            const text = chosen
                .sort((a, b) => a.index - b.index)
                .map(item => item.content)
                .join("")
                .slice(0, CONFIRMED_SPONSOR_EXCERPT_CHARS);
            return text ? `[${formatClock(seg.start)}-${formatClock(seg.end)}] ${text}` : "";
        })
        .filter(Boolean);
}

export function buildDanmakuRegions(hitWindows: [number, number][], duration: number): [number, number][] {
    const sorted = [...hitWindows].sort((a, b) => a[0] - b[0]);
    const grouped: [number, number][] = [];
    for (const [ws, we] of sorted) {
        const prev = grouped[grouped.length - 1];
        // 仅合并相邻或间隔 <= 1 个粗判窗的命中，防止把远处孤立误触与真广告连成大区导致分数压扁。
        if (prev && ws <= prev[1] + COARSE_WINDOW_SECONDS) prev[1] = Math.max(prev[1], we);
        else grouped.push([ws, we]);
    }

    const expanded = mergeIntervals(
        grouped.map(([gs, ge]) => [Math.max(0, gs - DANMAKU_HIT_EXPAND_SECONDS), Math.min(duration, ge + DANMAKU_HIT_EXPAND_SECONDS)])
    );

    const regions: [number, number][] = [];
    for (const [start, end] of expanded) {
        if (end - start <= DANMAKU_REGION_MAX_SECONDS) {
            regions.push([start, end]);
            continue;
        }
        for (let pos = start; pos < end; pos += DANMAKU_REGION_CHUNK_SECONDS) {
            regions.push([pos, Math.min(pos + DANMAKU_REGION_CHUNK_SECONDS, end)]);
        }
    }
    return regions;
}

function isAnchoredDanmakuSegment(seg: JevSegment): boolean {
    return seg.id.startsWith("jev-dm-") && !seg.id.startsWith("jev-dm-mark-");
}

export function mergeDanmakuSegments(regions: Map<string, JevSegment[]>): JevSegment[] {
    const all = [...regions.values()].flat().sort((a, b) => a.start - b.start);
    const merged: JevSegment[] = [];
    for (const seg of all) {
        const prev = merged[merged.length - 1];
        if (!prev || seg.start > prev.end) {
            merged.push({ ...seg, scores: [...seg.scores] });
            continue;
        }
        // 路标锚定终点优先于重叠的无路标时段估算，防止跨分块合并时被拖尾拉长或降级为不跳过。
        const prevAnchored = isAnchoredDanmakuSegment(prev);
        const segAnchored = isAnchoredDanmakuSegment(seg);
        if (!prevAnchored && segAnchored) {
            prev.id = `jev-dm-${Math.floor(prev.start)}`;
            prev.end = seg.end;
        } else if (prevAnchored === segAnchored) {
            prev.end = Math.max(prev.end, seg.end);
        }
        prev.scores = [...prev.scores, ...seg.scores];
    }
    return merged;
}
