import { setupJevContent } from "./jev/content";
import { registerSkipRules } from "./content/skipRules/runtime";
import { recordSkippedSegments } from "./content/skipScheduler";
import Config from "./config";
import { createContentApp } from "./content/app";
import { CONTENT_EVENTS } from "./content/app/events";
import { registerPopupManager } from "./content/popupManager";
import { registerPlayerUiLifecycle } from "./content/playerUi";
import { setupPageLoadingListener } from "./content/pageReadiness";
import {
    getPreviewBar,
    registerPreviewBarManager,
    removeDurationAfterSkip,
} from "./content/previewBarManager";
import { registerSkipUIManager } from "./content/skipUIManager";
import {
    contentState,
    getPageLoaded,
    syncContentStateStore,
} from "./content/state";
import {
    registerSkipScheduler,
    resetSchedulerState,
    resetSponsorSkipped,
} from "./content/skipScheduler";
import { registerSpeedUpManager, resetSpeedUpState } from "./content/speedUpManager";
import { setupMessageListener } from "./content/messageHandler";
import { addHotkeyListener } from "./content/hotkeyHandler";
import { registerVideoListeners } from "./content/videoListeners";
import {
    ChannelIDInfo,
    ChannelIDStatus,
    PageType,
} from "./types";
import { addCleanupListener, cleanPage } from "./utils/cleanup";
import { getPlayerSurfaces, observePlayerSurfaces } from "./player/PlayerSurface";
import contentStyles from "../public/content.css";
import sharedStyles from "../public/shared.css";
import { GenericUtils } from "./utils/genericUtils";
import { initI18n } from "./utils/i18n";
import { logDebug, logUiLifecycle } from "./utils/logger";
import {
    detectPageType,
    getPageType,
    getVideoID,
    setupVideoModule,
} from "./utils/video";

const app = createContentApp();
let lifecycleRegistered = false;

setupPageLoadingListener();
contentState.pageType = detectPageType();
contentState.pageUrl = document.URL;
syncContentStateStore("content.bootstrap");

if (getPageType() === PageType.Unsupported || getPageType() === PageType.Live) {
    logDebug(`Skipping content initialization on unsupported page: ${window.location.href}`);
} else {
    void Config.ready
        .then(() => initI18n())
        .then(init)
        .catch(error => console.error("[SponsorBlock] Content initialization failed", error));
}



function init(): void {
    cleanPage();
    addCleanupListener(observePlayerSurfaces(surface => surface.mountStyles(contentStyles + "\n" + sharedStyles)));
    logUiLifecycle("content", "state", {
        action: "init",
        pageType: getPageType(),
        pageLoaded: getPageLoaded(),
        controls: document.querySelector(".bpx-player-control-bottom-right"),
        progress: document.querySelector(".bpx-player-progress-schedule"),
    });

    if (!lifecycleRegistered) {
        lifecycleRegistered = true;
        setupJevContent();
        app.bus.on(CONTENT_EVENTS.VIDEO_RESET_REQUESTED, () => resetValues());
        app.bus.on(CONTENT_EVENTS.VIDEO_ID_CHANGED, () => {
            void videoIDChange();
        });
        app.bus.on(CONTENT_EVENTS.PAGE_CONTEXT_CHANGED, ({ pageType, url }) => {
            contentState.pageType = pageType;
            contentState.pageUrl = url;
        });
        app.bus.on(CONTENT_EVENTS.VIDEO_CHANNEL_RESOLVED, ({ channelIDInfo }) => {
            void channelIDChange(channelIDInfo);
        });
    }

    registerPreviewBarManager();
    registerPopupManager();
    registerSkipUIManager();
    registerSkipRules({
        stopLegacy: () => { resetSchedulerState(true); resetSpeedUpState(); },
        startLegacy: () => { void app.commands.execute("skip/startSchedule", { includeIntersectingSegments: true }); },
        record: (segments, saved) => recordSkippedSegments(segments, () => saved),
    });
    registerSkipScheduler();
    registerSpeedUpManager();
    app.commands.register("config/applyCategoryColors", () => setCategoryColorCSSVariables());

    setCategoryColorCSSVariables();

    registerVideoListeners();
    registerPlayerUiLifecycle();

    setupVideoModule();

    addHotkeyListener();
    setupMessageListener();
}

function resetValues() {
    resetSchedulerState();
    resetSpeedUpState();

    contentState.previewedSegment = false;
    contentState.sponsorTimes = [];
    contentState.rawSegments = undefined;
    resetSponsorSkipped();
    contentState.shownSegmentFailedToFetchWarning = false;

    contentState.videoInfo = null;
    contentState.channelWhitelisted = false;
    contentState.lockedCategories = [];

    if (getPreviewBar() !== null) {
        getPreviewBar().clear();
    }

    removeDurationAfterSkip();
    contentState.sponsorDataFound = false;

    if (contentState.switchingVideos === null) {
        contentState.switchingVideos = false;
    } else {
        contentState.switchingVideos = true;
        logDebug("Setting switching videos to true (reset data)");
    }

    app.ui.patchState({
        selectedSegment: null,
        lastPreviewBarUpdate: null,
    });

    void app.commands.execute("skip/closeNotices", { includeAdvance: true });

    contentState.activeSkipKeybindElement = null;

    syncContentStateStore("content.resetValues");
}

async function videoIDChange(): Promise<void> {
    logUiLifecycle("content", "wait", {
        action: "videoIDChange",
        videoID: getVideoID(),
        previewBarPresent: getPreviewBar() !== null,
        controls: document.querySelector(".bpx-player-control-bottom-right"),
        progress: document.querySelector(".bpx-player-progress-schedule"),
    });

    chrome.runtime.sendMessage({
        message: "videoChanged",
        videoID: getVideoID(),
        whitelisted: contentState.channelWhitelisted,
    });
}

async function channelIDChange(channelIDInfo: ChannelIDInfo) {
    const whitelistedChannels = Config.config.whitelistedChannels;

    if (
        whitelistedChannels != undefined &&
        channelIDInfo.status === ChannelIDStatus.Found &&
        whitelistedChannels.some((ch) => ch.id === channelIDInfo.id)
    ) {
        contentState.channelWhitelisted = true;
        syncContentStateStore("content.channelIDChange");
        app.bus.emit(
            CONTENT_EVENTS.CHANNEL_WHITELIST_CHANGED,
            {
                videoID: getVideoID(),
                whitelisted: true,
                reason: "channelResolved",
            },
            { source: "content.channelIDChange" }
        );
    }
}

function setCategoryColorCSSVariables() {
    let css = ":root {";
    for (const [category, config] of Object.entries(Config.config.barTypes)) {
        css += `--sb-category-${category}: ${config.color};`;
        css += `--darkreader-bg--sb-category-${category}: ${config.color};`;

        const luminance = GenericUtils.getLuminance(config.color);
        css += `--sb-category-text-${category}: ${luminance > 128 ? "black" : "white"};`;
        css += `--darkreader-text--sb-category-text-${category}: ${luminance > 128 ? "black" : "white"};`;
    }
    css += "}";

    for (const surface of getPlayerSurfaces()) {
        const doc = surface.document;
        let style = doc.getElementById("sbCategoryColorStyle");
        if (!style) {
            style = doc.createElement("style");
            style.id = "sbCategoryColorStyle";
            (doc.head || doc.documentElement).appendChild(style);
        }
        style.textContent = css;
    }
}
