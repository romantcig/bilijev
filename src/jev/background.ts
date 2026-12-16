import { decodeDanmaku } from "./analysis";
import { compactLog, FULL_LOG_RETENTION_COUNT, summarizeLog } from "./logFormat";
import { loadJevSettings } from "./settings";
import { JevCachedResult, JevLog, JevLogSummary, JevRequest } from "./types";

function database(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open("bili-jev", 3);
        request.onupgradeneeded = () => {
            const db = request.result;
            // 第 1 版的 skips 表是旧结构，升级时整表丢弃。
            if (db.objectStoreNames.contains("skips")) db.deleteObjectStore("skips");
            if (!db.objectStoreNames.contains("logs")) db.createObjectStore("logs", { keyPath: "id" });
            if (!db.objectStoreNames.contains("segments")) db.createObjectStore("segments", { keyPath: "id" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function withStore<T>(
    storeName: "logs" | "segments",
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
    const db = await database();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const request = run(transaction.objectStore(storeName));
        transaction.oncomplete = () => { db.close(); resolve(request.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
        transaction.onerror = () => { db.close(); reject(transaction.error ?? request.error); };
    });
}

async function saveLog(log: JevLog): Promise<void> {
    const db = await database();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction("logs", "readwrite");
        const store = transaction.objectStore("logs");
        store.put(log);
        const countReq = store.count();
        countReq.onsuccess = () => {
            if (countReq.result <= FULL_LOG_RETENTION_COUNT) return;
            const allReq = store.getAll() as IDBRequest<JevLog[]>;
            allReq.onsuccess = () => {
                const sorted = allReq.result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
                for (const older of sorted.slice(FULL_LOG_RETENTION_COUNT)) {
                    if (!older.compacted && older.id !== log.id) store.put(compactLog(older));
                }
            };
        };
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
        transaction.onerror = () => { db.close(); reject(transaction.error ?? countReq.error); };
    });
}

async function exportLogs(): Promise<JevLog[]> {
    const logs = await withStore("logs", "readonly", store => store.getAll() as IDBRequest<JevLog[]>);
    return logs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function exportSummaryLogs(): Promise<JevLogSummary[]> {
    const logs = await exportLogs();
    return logs.map(summarizeLog);
}

async function clearLogs(): Promise<void> {
    await withStore("logs", "readwrite", store => store.clear());
}

async function getCachedSegments(id: string): Promise<JevCachedResult | null> {
    const result = await withStore("segments", "readonly", store => store.get(id) as IDBRequest<JevCachedResult | undefined>);
    return result ?? null;
}

async function saveCachedSegments(entry: JevCachedResult): Promise<void> {
    await withStore("segments", "readwrite", store => store.put(entry));
}

async function deleteCachedSegments(id: string): Promise<void> {
    await withStore("segments", "readwrite", store => store.delete(id));
}

async function clearCachedSegments(): Promise<void> {
    await withStore("segments", "readwrite", store => store.clear());
}

async function fetchJson(url: string) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`数据请求失败：HTTP ${response.status}`);
    return response.json();
}

interface BackgroundMessage {
    action?: string;
    id?: string;
    cid?: string;
    url?: string;
    index?: number;
    payload?: JevRequest;
    log?: JevLog;
    entry?: JevCachedResult;
}

async function handle(request: BackgroundMessage) {
    switch (request.action) {
        case "settings": {
            const config = await loadJevSettings();
            return {
                enabled: config.enabled,
                configured: Boolean(config.apiKey),
                logEnabled: config.logEnabled,
                cacheEnabled: config.cacheEnabled,
                autoSkip: config.autoSkip,
            };
        }
        case "subtitle": {
            const url = new URL(request.url, "https://www.bilibili.com");
            const result = await fetchJson(url.href);
            if (!Array.isArray(result.body)) throw new Error("字幕响应缺少正文");
            return result.body;
        }
        case "danmaku": {
            const url = new URL("https://api.bilibili.com/x/v2/dm/web/seg.so");
            url.searchParams.set("type", "1");
            url.searchParams.set("oid", String(request.cid));
            url.searchParams.set("segment_index", String(request.index));
            const response = await fetch(url.href, { credentials: "include" });
            if (!response.ok) throw new Error(`弹幕获取失败：HTTP ${response.status}`);
            return decodeDanmaku(new Uint8Array(await response.arrayBuffer()));
        }
        case "infer": {
            const config = await loadJevSettings();
            if (!config.enabled || !config.apiKey) throw new Error("请先启用识别并设置 Jev API 密钥");
            const payload: JevRequest = request.payload;
            const started = performance.now();
            const response = await fetch("https://api.typesafe.ai/v1/systemone", {
                method: "POST",
                headers: { "Authorization": `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            if (!response.ok) throw new Error(`Jev 请求失败：HTTP ${response.status}`);
            const result = await response.json();
            for (const [key, q] of Object.entries(payload.questions)) {
                const ans = result.answers?.[key];
                if (q.type === "noul") {
                    if (!Number.isFinite(ans?.noul) || ans.noul < 0 || ans.noul > 1) {
                        throw new Error(`Jev 未返回有效答案：${key}`);
                    }
                } else if (ans?.type !== "choice" || !ans.probabilities || typeof ans.probabilities !== "object") {
                    throw new Error(`Jev 未返回有效答案：${key}`);
                }
            }
            return { response: result, durationMs: Math.round(performance.now() - started) };
        }
        case "saveLog":
            await saveLog(request.log);
            return { saved: true };
        case "exportLogs":
            return exportLogs();
        case "exportSummaryLogs":
            return exportSummaryLogs();
        case "clearLogs":
            await clearLogs();
            return { cleared: true };
        case "getCachedSegments":
            return getCachedSegments(String(request.id));
        case "saveCachedSegments":
            await saveCachedSegments(request.entry);
            return { saved: true };
        case "deleteCachedSegments":
            await deleteCachedSegments(String(request.id));
            return { deleted: true };
        case "clearCachedSegments":
            await clearCachedSegments();
            return { cleared: true };
        default:
            throw new Error("未知的 Jev 操作");
    }
}

export function setupJevBackground(): void {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request.message !== "biliJev") return false;
        void handle(request).then(value => sendResponse({ ok: true, value }), error => {
            console.error("[BiliJev]", error);
            sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        });
        return true;
    });
}
