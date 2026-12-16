import { getContentApp } from "../content/app";
import { CONTENT_EVENTS } from "../content/app/events";
import { ActionType } from "../types";

const BADGE_ID = "categoryPill";
const TITLE_SELECTOR = "h1.video-title";
const BADGE_TEXT = "推广视频";
const BADGE_TOOLTIP = "Jev 识别：全片为商业推广内容，已标记不自动跳过";

function createBadgeElement(): HTMLSpanElement {
    const badge = document.createElement("span");
    badge.id = BADGE_ID;
    badge.className = "jev-full-video-badge";
    badge.title = BADGE_TOOLTIP;
    badge.setAttribute("role", "status");
    badge.setAttribute("aria-label", BADGE_TOOLTIP);

    // 参考 PiliPlus 的盾牌+播放三角图标设计，避免扩展外链 SVG 在无资源权限或 SPA 切换时闪烁。
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg");
    icon.setAttribute("class", "jev-full-video-badge-icon");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");

    const shield = document.createElementNS(ns, "path");
    shield.setAttribute("fill", "none");
    shield.setAttribute("stroke", "currentColor");
    shield.setAttribute("stroke-width", "2");
    shield.setAttribute("stroke-linejoin", "round");
    shield.setAttribute("d", "M12 2.5L4.5 5.8v5.6c0 4.9 3.2 9.4 7.5 10.6 4.3-1.2 7.5-5.7 7.5-10.6V5.8L12 2.5z");

    const play = document.createElementNS(ns, "path");
    play.setAttribute("fill", "currentColor");
    play.setAttribute("d", "M10.2 8.7v6.6l5.2-3.3-5.2-3.3z");

    icon.append(shield, play);

    const label = document.createElement("span");
    label.className = "jev-full-video-badge-text";
    label.textContent = BADGE_TEXT;

    badge.append(icon, label);
    return badge;
}

function removeBadge(): void {
    document.getElementById(BADGE_ID)?.remove();
}

export function setupFullVideoBadge(): void {
    const app = getContentApp();

    app.bus.on(CONTENT_EVENTS.SEGMENTS_LOADED, ({ sponsorTimes }) => {
        const hasFull = sponsorTimes.some(segment => segment.actionType === ActionType.Full);
        if (!hasFull) {
            removeBadge();
            return;
        }
        const titleEl = document.querySelector<HTMLElement>(TITLE_SELECTOR);
        if (!titleEl || titleEl.querySelector(`#${BADGE_ID}`)) return;
        removeBadge();
        titleEl.prepend(createBadgeElement());
    });

    app.bus.on(CONTENT_EVENTS.VIDEO_RESET_REQUESTED, removeBadge);
}
