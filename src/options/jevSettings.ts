import { buildLogsGuide, logFileName } from "../jev/logFormat";
import { jevMessage } from "../jev/messages";
import { DEFAULT_JEV_SETTINGS, loadJevSettings, saveJevSettings } from "../jev/settings";
import { JevLog, JevLogSummary, JevSettings } from "../jev/types";
import { buildZip } from "../jev/zip";

const msg = (key: string, substitutions?: string | string[]) => chrome.i18n.getMessage(key, substitutions);

function triggerDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function setupJevSettings(element: HTMLElement): void {
    const toggleBindings: Array<[HTMLInputElement | null, keyof Omit<JevSettings, "apiKey">]> = [
        [element.querySelector<HTMLInputElement>(".jev-enabled"), "enabled"],
        [element.querySelector<HTMLInputElement>(".jev-auto-skip"), "autoSkip"],
        [element.querySelector<HTMLInputElement>(".jev-log-enabled"), "logEnabled"],
        [element.querySelector<HTMLInputElement>(".jev-cache-enabled"), "cacheEnabled"],
    ];
    const key = element.querySelector<HTMLInputElement>(".jev-api-key");
    const saveButton = element.querySelector<HTMLButtonElement>(".jev-save");
    const exportSummaryButton = element.querySelector<HTMLButtonElement>(".jev-export-summary");
    const exportFullButton = element.querySelector<HTMLButtonElement>(".jev-export-full");
    const clearLogsButton = element.querySelector<HTMLButtonElement>(".jev-clear-logs");
    const clearCacheButton = element.querySelector<HTMLButtonElement>(".jev-clear-cache");
    const logsStatus = element.querySelector<HTMLElement>(".jev-logs-status");

    let saved: JevSettings = { ...DEFAULT_JEV_SETTINGS };
    // 输入框显示的是遮罩而不是密钥：遮罩期间框里的内容不能当密钥保存，聚焦时清空才能直接输入新密钥。
    let masked = false;

    const render = () => {
        for (const [input, field] of toggleBindings) {
            if (input) input.checked = saved[field];
        }
        masked = Boolean(saved.apiKey);
        key.value = masked ? `••••••${saved.apiKey.slice(-4)}` : "";
    };

    for (const [input, field] of toggleBindings) {
        input?.addEventListener("click", () => {
            saved = { ...saved, [field]: input.checked };
            void saveJevSettings(saved);
        });
    }
    key.addEventListener("focus", () => {
        if (!masked) return;
        masked = false;
        key.value = "";
    });
    key.addEventListener("blur", () => {
        if (!key.value) render();
    });
    saveButton.addEventListener("click", () => {
        const apiKey = masked ? "" : key.value.trim();
        if (apiKey) {
            saved = { ...saved, apiKey };
            void saveJevSettings(saved);
        }
        render();
    });

    exportSummaryButton?.addEventListener("click", () => {
        void (async () => {
            try {
                const logs = await jevMessage<JevLogSummary[]>("exportSummaryLogs");
                if (!logs.length) {
                    if (logsStatus) logsStatus.textContent = msg("jevLogsEmpty");
                    return;
                }
                triggerDownload(
                    new Blob([JSON.stringify(logs)], { type: "application/json" }),
                    "bili-jev-logs-summary.json"
                );
                if (logsStatus) logsStatus.textContent = msg("jevSummaryLogsExported", [String(logs.length)]);
            } catch (error) {
                if (logsStatus) logsStatus.textContent = error instanceof Error ? error.message : String(error);
            }
        })();
    });

    exportFullButton?.addEventListener("click", () => {
        void (async () => {
            try {
                const logs = await jevMessage<JevLog[]>("exportLogs");
                if (!logs.length) {
                    if (logsStatus) logsStatus.textContent = msg("jevLogsEmpty");
                    return;
                }
                const encoder = new TextEncoder();
                const archive = await buildZip([
                    { name: "AGENTS.md", data: encoder.encode(buildLogsGuide(logs)) },
                    ...logs.map(log => ({
                        name: logFileName(log),
                        data: encoder.encode(JSON.stringify(log)),
                    })),
                ]);
                triggerDownload(new Blob([archive as BlobPart], { type: "application/zip" }), "bili-jev-logs-full.zip");
                if (logsStatus) logsStatus.textContent = msg("jevFullLogsExported", [String(logs.length)]);
            } catch (error) {
                if (logsStatus) logsStatus.textContent = error instanceof Error ? error.message : String(error);
            }
        })();
    });

    const bindClearAction = (
        button: HTMLButtonElement | null,
        confirmKey: string,
        action: string,
        successKey: string
    ) => {
        button?.addEventListener("click", () => {
            if (!confirm(msg(confirmKey))) return;
            void (async () => {
                try {
                    await jevMessage(action);
                    if (logsStatus) logsStatus.textContent = msg(successKey);
                } catch (error) {
                    if (logsStatus) logsStatus.textContent = error instanceof Error ? error.message : String(error);
                }
            })();
        });
    };

    bindClearAction(clearLogsButton, "jevConfirmClearLogs", "clearLogs", "jevLogsCleared");
    bindClearAction(clearCacheButton, "jevConfirmClearCache", "clearCachedSegments", "jevCacheCleared");

    void loadJevSettings().then(settings => {
        saved = settings;
        render();
    });
}
