import { getRuleRuntime, isRuleEngineEnabled } from "./skipRules/bridge";
import { SponsorHideType } from "../types";
import Config from "../config";
import { StorageChangesObject } from "../config/config";
import { Message, MessageResponse } from "../messageTypes";
import Utils from "../utils";
import { getLogsSnapshot } from "../utils/logger";
import { getBilibiliVideoID } from "../utils/parseVideoID";
import { checkVideoIDChange, getChannelIDInfo, getVideo, getVideoID } from "../utils/video";
import { getContentApp } from "./app";
import { CONTENT_EVENTS } from "./app/events";
import { getJevStatus, recheckJev } from "../jev/content";
import { handlePopupInfoRequest } from "./popupManager";
import { contentState, syncContentStateStore } from "./state";
import { refreshMinimumDuration } from "./segmentVisibility";

const utils = new Utils();

export function setupMessageListener(): void {
    chrome.runtime.onMessage.addListener(handleContentMessage);
    if (!Config.configSyncListeners.includes(contentConfigUpdateListener)) {
        Config.configSyncListeners.push(contentConfigUpdateListener);
    }
}

export function handleContentMessage(
    request: Message,
    sender: unknown,
    sendResponse: (response: MessageResponse) => void
): void | boolean {
    const app = getContentApp();
    switch (request.message) {
        case "update":
            checkVideoIDChange();
            break;
        case "isInfoFound":
            sendResponse({
                found: contentState.sponsorDataFound,
                sponsorTimes: isRuleEngineEnabled() ? contentState.sponsorTimes.map(segment =>
                    getRuleRuntime().isExcluded(segment.UUID) ? { ...segment, hidden: SponsorHideType.Hidden } : segment
                ) : contentState.sponsorTimes,
                portVideo: contentState.portVideo,
                time: getVideo()?.currentTime ?? 0,
            });

            handlePopupInfoRequest(request.updating);
            return;
        case "getVideoID":
            (async () => {
                let id = getVideoID();
                if (!id) {
                    id = await getBilibiliVideoID();
                    if (id) {
                        await checkVideoIDChange();
                    }
                    id = getVideoID();
                }
                return {
                    videoID: id,
                };
            })()
                .then(sendResponse)
                .catch((e) => {
                    console.error("get video id failed: ", e);
                });
            return true;
        case "getChannelID":
            sendResponse({
                channelID: getChannelIDInfo().id,
            });

            return;
        case "getChannelInfo":
            {
                const channelID = getChannelIDInfo().id;
                let channelName = chrome.i18n.getMessage("whitelistUnknownUploader") || "Unknown UP";

                const upNameElement = document.querySelector("a.up-name");
                if (upNameElement && upNameElement.textContent) {
                    channelName = upNameElement.textContent.trim();
                }

                sendResponse({
                    channelID,
                    channelName,
                });
            }
            return;
        case "isChannelWhitelisted":
            sendResponse({
                value: contentState.channelWhitelisted,
            });

            return;
        case "whitelistChange":
            contentState.channelWhitelisted = request.value;
            syncContentStateStore("messageHandler.whitelistChange");
            app.bus.emit(
                CONTENT_EVENTS.CHANNEL_WHITELIST_CHANGED,
                {
                    videoID: getVideoID(),
                    whitelisted: request.value,
                    reason: "popupToggle",
                },
                { source: "messageHandler.whitelistChange" }
            );

            break;
        case "getLogs": {
            const logs = getLogsSnapshot();
            sendResponse({
                page: {
                    url: document.URL,
                    title: document.title,
                    hidden: document.hidden,
                    readyState: document.readyState,
                    capturedAt: new Date().toISOString(),
                },
                counts: {
                    debug: logs.debug.length,
                    warn: logs.warn.length,
                    lifecycle: logs.lifecycle.length,
                },
                lifecycleSummary: logs.lifecycleSummary,
                logs,
            });
            return;
        }
        case "getJevStatus":
            sendResponse(getJevStatus());
            return;
        case "recheckJev":
            recheckJev();
            break;
        case "unskip":
            void app.commands.execute("skip/unskip", {
                segment: contentState.sponsorTimes.find((segment) => segment.UUID === request.UUID),
                unskipTime: null,
                forceSeek: true,
            });
            break;
        case "reskip":
            void app.commands.execute("skip/reskip", {
                segment: contentState.sponsorTimes.find((segment) => segment.UUID === request.UUID),
                forceSeek: true,
            });
            break;
        case "selectSegment":
            void app.commands.execute("segments/select", { UUID: request.UUID });
            break;
        case "hideSegment":
            {
                const segment = utils.getSponsorTimeFromUUID(contentState.sponsorTimes, request.UUID);
                if (!segment) return;
                if (isRuleEngineEnabled() && segment.hidden === undefined &&
                    (request.type === SponsorHideType.Hidden || request.type === SponsorHideType.Visible)) {
                    getRuleRuntime().action({ kind: request.type === SponsorHideType.Hidden ? "dismiss" : "allow", id: segment.UUID });
                    sendResponse({});
                    return;
                }
                segment.hidden = request.type;
                utils.addHiddenSegment(getVideoID(), request.UUID, request.type);
                syncContentStateStore("messageHandler.hideSegment");
                app.bus.emit(
                    CONTENT_EVENTS.SEGMENT_UPDATED,
                    {
                        videoID: getVideoID(),
                        UUID: request.UUID,
                        segment,
                        reason: "popupHide",
                    },
                    { source: "messageHandler.hideSegment" }
                );
            }
            break;
        case "closePopup":
            void app.commands.execute("popup/closeInfoMenu", undefined);
            break;
        case "copyToClipboard":
            navigator.clipboard.writeText(request.text);
            break;
        case "keydown":
            (document.body || document).dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: request.key,
                    keyCode: request.keyCode,
                    code: request.code,
                    which: request.which,
                    shiftKey: request.shiftKey,
                    ctrlKey: request.ctrlKey,
                    altKey: request.altKey,
                    metaKey: request.metaKey,
                })
            );
            break;
    }

    sendResponse({});
}

function contentConfigUpdateListener(changes: StorageChangesObject) {
    const app = getContentApp();
    if ("minDuration" in changes) {
        refreshMinimumDuration(contentState.sponsorTimes, Config.config.minDuration);
        syncContentStateStore("messageHandler.minimumDuration");
    }
    app.bus.emit(CONTENT_EVENTS.CONFIG_CHANGED, { changes }, { source: "messageHandler.configSyncListener" });

    for (const key in changes) {
        switch (key) {
            case "minDuration":
            case "showTimeWithSkips":
                void app.commands.execute("ui/updatePreviewBar", undefined);
                break;
            case "barTypes":
                void app.commands.execute("config/applyCategoryColors", undefined);
                void app.commands.execute("ui/updatePreviewBar", undefined);
                break;
        }
    }
}
