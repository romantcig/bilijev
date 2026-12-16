/**
 * Lightweight toast messages for content scripts and the options page.
 * Replaces antd's `message` so pages no longer load antd and its CSS-in-JS
 * runtime just to show a short notification.
 */

export type MessageNoticeType = "info" | "success" | "error" | "warning" | "loading";

export const MESSAGE_HOST_ID = "sbMessageHost";
const STYLE_ID = "sbMessageStyle";
const DURATION_MS = 3000;
const FADE_MS = 200;

let darkTheme = false;

const ICON_COLORS: Record<MessageNoticeType, string> = {
    info: "#00aeec",
    success: "#52c41a",
    error: "#ff4d4f",
    warning: "#faad14",
    loading: "#00aeec",
};

const STYLE = `
#${MESSAGE_HOST_ID} {
    position: fixed;
    top: 74px;
    left: 0;
    right: 0;
    z-index: 2147483000;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    pointer-events: none;
}
.bpx-player-container > #${MESSAGE_HOST_ID} { position: absolute; }
#${MESSAGE_HOST_ID} .sb-message {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: min(560px, calc(100% - 32px));
    padding: 9px 12px;
    border-radius: 8px;
    background: #ffffff;
    color: rgba(0, 0, 0, 0.88);
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.08), 0 3px 6px -4px rgba(0, 0, 0, 0.12), 0 9px 28px 8px rgba(0, 0, 0, 0.05);
    font: 14px/1.5714 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    overflow-wrap: anywhere;
    pointer-events: auto;
    transition: opacity ${FADE_MS}ms ease, transform ${FADE_MS}ms ease;
    animation: sbMessageIn ${FADE_MS}ms ease-out;
}
#${MESSAGE_HOST_ID}.sb-message-dark .sb-message {
    background: #1f1f1f;
    color: rgba(255, 255, 255, 0.85);
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.32);
}
#${MESSAGE_HOST_ID} .sb-message-leaving { opacity: 0; transform: translateY(-8px); }
#${MESSAGE_HOST_ID} .sb-message-icon {
    flex: 0 0 auto;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    color: #ffffff;
    font: bold 11px/16px sans-serif;
    text-align: center;
}
@keyframes sbMessageIn { from { opacity: 0; transform: translateY(-8px); } }
@media (prefers-reduced-motion: reduce) {
    #${MESSAGE_HOST_ID} .sb-message { animation: none; transition: none; }
}
`;

const ICON_TEXT: Record<MessageNoticeType, string> = { info: "i", success: "✓", error: "✕", warning: "!", loading: "…" };

function messageHost(doc: Document): HTMLElement {
    if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement("style");
        style.id = STYLE_ID;
        style.textContent = STYLE;
        (doc.head ?? doc.documentElement).appendChild(style);
    }
    // Inside the player the message stays visible in fullscreen.
    const parent = doc.querySelector<HTMLElement>("#bilibili-player .bpx-player-container") ?? doc.body;
    let host = doc.getElementById(MESSAGE_HOST_ID);
    if (!host || host.parentElement !== parent) {
        host?.remove();
        host = doc.createElement("div");
        host.id = MESSAGE_HOST_ID;
        host.setAttribute("role", "status");
        host.setAttribute("aria-live", "polite");
        parent.appendChild(host);
    }
    host.classList.toggle("sb-message-dark", darkTheme);
    return host;
}

/** Choose the light or dark appearance (options page follows its theme). */
export async function setMessageNotice(dark = false): Promise<void> {
    darkTheme = dark;
    document.getElementById(MESSAGE_HOST_ID)?.classList.toggle("sb-message-dark", dark);
}

export function showMessage(message: string, type: MessageNoticeType = "info", doc: Document = document): HTMLElement | null {
    if (!doc.body) return null;
    const host = messageHost(doc);
    const toast = doc.createElement("div");
    toast.className = `sb-message sb-message-${type}`;

    const icon = doc.createElement("span");
    icon.className = "sb-message-icon";
    icon.textContent = ICON_TEXT[type];
    icon.style.background = ICON_COLORS[type];
    icon.setAttribute("aria-hidden", "true");

    const text = doc.createElement("span");
    text.className = "sb-message-text";
    text.textContent = String(message);

    toast.append(icon, text);
    host.appendChild(toast);

    setTimeout(() => {
        toast.classList.add("sb-message-leaving");
        setTimeout(() => {
            toast.remove();
            if (!host.childElementCount) host.remove();
        }, FADE_MS);
    }, DURATION_MS);
    return toast;
}
