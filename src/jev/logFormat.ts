import { DanmakuLine, JevLog, JevLogSummary, JevTrace, SubtitleTrack } from "./types";

export const FULL_LOG_RETENTION_COUNT = 20;

const BLOATED_STATE_KEYS = new Set([
    "transcript",
    "transcript_window",
    "transcript_excerpt",
    "transcript_text",
    "video_outline",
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

type LogVerdict =
    | { kind: "full"; score: string; failed: boolean }
    | { kind: "segments"; segments: string; failed: boolean }
    | { kind: "none" }
    | { kind: "unfinished"; reason: string };

/** 从 steps 的最后一条结果性记录判定本次会话结论；失败步骤会让「未形成片段」降级为未完成。 */
function classifyLog(log: JevLog): LogVerdict {
    let verdict: LogVerdict | undefined;
    for (const { text } of log.steps) {
        if (text.startsWith("识别为全片推广视频")) {
            verdict = { kind: "full", score: text.match(/（([\d.]+)）/)![1], failed: false };
        } else if (text.startsWith("识别出片段：")) {
            verdict = { kind: "segments", segments: text.slice("识别出片段：".length), failed: false };
        } else if (text.startsWith("未形成片段")) {
            verdict = { kind: "none" };
        } else if (text.endsWith("未识别")) {
            verdict = { kind: "unfinished", reason: text };
        }
    }
    const failed = log.steps.some(step => step.text.includes("失败："));
    if (!verdict) {
        const failure = log.steps.find(step => step.text.includes("失败："))?.text;
        return {
            kind: "unfinished",
            reason: failure ? failure : "没有结果记录（可能提前离开页面或识别中断）",
        };
    }
    if (verdict.kind === "none" && failed) return { kind: "unfinished", reason: "识别过程中有失败步骤，未形成片段" };
    if ((verdict.kind === "full" || verdict.kind === "segments") && failed) return { ...verdict, failed: true };
    return verdict;
}

function logSource(log: JevLog): "subtitle" | "danmaku" | "unknown" {
    if (log.mode) return log.mode;
    if (log.steps.some(step => step.text.includes("改用纯弹幕识别"))) return "danmaku";
    if (log.steps.some(step => step.text.startsWith("字幕："))) return "subtitle";
    return "unknown";
}

function sourceLabel(source: ReturnType<typeof logSource>): string {
    if (source === "danmaku") return "仅弹幕（无字幕）";
    if (source === "subtitle") return "字幕+弹幕";
    return "来源未知";
}

function verdictLabel(verdict: LogVerdict): string {
    if (verdict.kind === "full") return "全片推广";
    if (verdict.kind === "segments") return "检出广告片段";
    if (verdict.kind === "none") return "未发现广告";
    return "未识别/未完成";
}

function displayTitle(title: string): string {
    return title.startsWith("《") && title.endsWith("》") ? title : `《${title}》`;
}

function entryHead(log: JevLog): string {
    const part = Number(new URL(log.videoUrl).searchParams.get("p"));
    const suffix = Number.isInteger(part) && part > 1 ? `（第 ${part} P）` : "";
    return `\`${log.bvid}\` ${displayTitle(log.title)}${suffix}`;
}

function entryDetail(log: JevLog, verdict: LogVerdict): string {
    if (verdict.kind === "full") return `全片推广置信度 ${verdict.score}`;
    if (verdict.kind === "segments") return `片段 ${verdict.segments}`;
    if (verdict.kind === "none") return "未形成片段";
    return verdict.reason;
}

/** 生成完整现场压缩包内的 AGENTS.md：说明日志结构与读法，并按 BV 汇总每份日志的判定结果。 */
export function buildLogsGuide(logs: JevLog[]): string {
    const entries = logs.map(log => {
        const verdict = classifyLog(log);
        return { log, verdict, source: logSource(log), filename: logFileName(log) };
    });
    const full = entries.filter(entry => entry.verdict.kind === "full");
    const segments = entries.filter(entry => entry.verdict.kind === "segments");
    const none = entries.filter(entry => entry.verdict.kind === "none");
    const unfinished = entries.filter(entry => entry.verdict.kind === "unfinished");
    const danmakuOnly = entries.filter(entry => entry.source === "danmaku");

    const section = (title: string, items: typeof entries): string[] => [
        `### ${title} — ${items.length} 份`,
        ...(items.length
            ? items.map(entry => {
                const failed = entry.verdict.kind === "full" || entry.verdict.kind === "segments"
                    ? entry.verdict.failed ? "（存在失败步骤，结果可能不完整）" : ""
                    : "";
                return `- ${entryHead(entry.log)} — ${entryDetail(entry.log, entry.verdict)}${failed} · ${sourceLabel(entry.source)} · \`${entry.filename}\``;
            })
            : ["（无）"]),
        "",
    ];

    return [
        "# BiliJev 日志导出说明",
        "",
        `本目录由 BiliJev 扩展「导出完整现场」生成，共 ${entries.length} 份视频识别日志（每次进入视频一份 JSON）与本说明文件。下方索引列出每份日志的判定与文件名。`,
        "",
        "## 判定怎么读",
        "",
        "- 判定取每份日志 `steps` 中最后一条结果性记录。",
        "- `识别为全片推广视频（置信度）`：全片为商业推广（俗称「全广」），只挂标记、不自动跳过，没有可跳片段。",
        "- `识别出片段：m:ss–m:ss、…`：判出的广告片段；该步骤可能多次出现，最后一次包含后续批次修正后的完整片段。",
        "- `未形成片段`：未发现广告。",
        "- `未识别` 结尾，或没有结果记录：未完成判定，不等于未发现广告。",
        "- `跳过 …`、`撤回跳过，回到 …` 是播放动作，不是判定。",
        "- `mode: \"subtitle\"` 为字幕+弹幕链路，`mode: \"danmaku\"` 为无可用字幕时的仅弹幕链路（步骤含「改用纯弹幕识别」）。纯弹幕链路中未获路标锚定的片段只标注、不自动跳过；日志只记片段起止时间，不区分标注与跳过。仅弹幕与判定结果相互独立。",
        "",
        "## JSON 字段",
        "",
        "每个文件是一个对象，字段如下（`?` 表示可能不存在）：",
        "",
        "| 字段 | 类型 | 说明 |",
        "| --- | --- | --- |",
        "| `id` | string | `sha1(\"${bvid}:${cid}\")` 前 8 位；文件名为 `${id}_${bvid}.json` |",
        "| `createdAt` | string | ISO 8601 时间 |",
        "| `bvid` / `cid` | string | BV 号、cid；多 P 视频每个分 P 一份文件，`videoUrl` 带 `?p=N` |",
        "| `title` | string | 视频标题 |",
        "| `videoUrl` | string | `https://www.bilibili.com/video/{bvid}`，分 P 追加 `?p=N` |",
        "| `mode`? | `\"subtitle\"` \\| `\"danmaku\"` | 数据链路 |",
        "| `compacted`? | `true` | 超出完整保留条数后压缩，见下 |",
        "| `counts`? | `{subtitles, danmaku}` | 压缩前的字幕、弹幕条数（仅压缩日志有） |",
        "| `steps` | `{time, text}[]` | 按时间顺序的执行记录；`time` 为分析发生的现实时间，不是视频内时间 |",
        "| `subtitles` | `{from, to, content, ...}[]` | B 站字幕句；`from`/`to` 为视频内秒，其余字段来自字幕接口（如 `sid`、`location`、`music`） |",
        "| `subtitleTrack`? | `{lan, lan_doc}` | 所选字幕轨 |",
        "| `danmakuSegments` | `{[块号]: {time, content}[]}` | 按 6 分钟分段的原始弹幕，键为 `\"1\"` 起的块号，`time` 为视频内秒 |",
        "| `traces` | Trace[] | 每次模型请求一条 |",
        "",
        "`traces[]`：",
        "",
        "| 字段 | 类型 | 说明 |",
        "| --- | --- | --- |",
        "| `stage` | string | `coarse` 粗判、`sentences` 逐句细判、`full_check` 全片推广判定、`danmaku_coarse` 纯弹幕粗判、`danmaku_fine` 纯弹幕细判 |",
        "| `target` | `[number, number]` | 视频内秒区间 |",
        "| `durationMs` | number | 请求耗时 |",
        "| `request` | `{model, state, questions}` | `state` 为请求上下文，键随 stage 变化（如 `transcript`、`danmaku_signals`、`ad_criteria`、`video_title`、`duration_seconds`、`transcript_text`、`danmaku`）；压缩后 `questions` 为 `{}` |",
        "| `response` | `{model, answers, usage?}` | `answers` 键为问题名，如 `w_0_60`、`s114`、`video_nature` |",
        "",
        "`response.answers` 的值有两种：",
        "",
        "- `{\"type\": \"noul\", \"noul\": 0.01}`：0–1 的广告概率。",
        "- `{\"type\": \"choice\", \"choice\": \"...\", \"confidence\": 1, \"probabilities\": {...}}`：分类结果；`full_check` 的 `video_nature` 取值为 `full_video_promo` / `embedded_ad_only` / `no_paid_promo`。",
        "",
        "`compacted: true` 的日志：`subtitles` 为 `[]`、`danmakuSegments` 为 `{}`、`traces[].request.questions` 为 `{}`，`state` 中体积大的键（`transcript`、`transcript_window`、`transcript_excerpt`、`transcript_text`、`video_outline`、`ad_criteria`、`danmaku_ad_rules`）被移除，`counts` 给出原始条数；`steps`、`traces` 的 `stage`/`target`/`response` 保留。",
        "",
        "## Python 读取示例",
        "",
        "```python",
        "import glob, json",
        "",
        "for path in sorted(glob.glob(\"*.json\")):",
        "    log = json.load(open(path, encoding=\"utf-8\"))",
        "    for step in reversed(log[\"steps\"]):",
        "        if step[\"text\"].startswith((\"识别为全片推广视频\", \"识别出片段：\", \"未形成片段\")):",
        "            print(log[\"bvid\"], step[\"text\"])",
        "            break",
        "```",
        "",
        "## 判定索引",
        "",
        ...section("全片推广（全广，仅标记不自动跳过）", full),
        ...section("检出广告片段（判为广告）", segments),
        ...section("未发现广告（没有被判）", none),
        ...section("未识别 / 未完成（不代表没有广告）", unfinished),
        "## 仅弹幕无字幕的视频",
        "",
        ...(danmakuOnly.length
            ? danmakuOnly.map(entry =>
                `- ${entryHead(entry.log)} — 判定：${verdictLabel(entry.verdict)} · \`${entry.filename}\``)
            : ["（无）"]),
        "",
    ].join("\n");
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
