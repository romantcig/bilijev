// 弹窗 UI 基于 antd 5.29；改组件或属性前先查 antd 5.x 文档（官网默认可能已是更高版本）。
import { ConfigProvider, message, theme } from "antd";
import * as React from "react";
import Config from "../config";
import { IsChannelWhitelistedResponse, IsInfoFoundMessageResponse, Message, PageLogsResponse, PopupMessage } from "../messageTypes";
import { waitFor } from "../utils/index";
import ControlMenu from "./ControlMenu";
import JevStatusPanel from "./JevStatus";
import PopupFooter from "./PopupFooter";
import { MessageHandler } from "./PopupMessageHandler";

function app() {
    const controlMenuRef = React.createRef<ControlMenu>();

    const [darkMode, setDarkMode] = React.useState<boolean>(() => Config.config?.darkMode ?? true);
    const [messageApi, messageContextHolder] = message.useMessage();

    React.useEffect(() => {
        document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    }, [darkMode]);

    React.useEffect(() => {
        const onDarkModeChange = (changes: { darkMode?: { newValue?: unknown } }) => {
            if ("darkMode" in changes) {
                setDarkMode(Boolean(changes.darkMode?.newValue));
            }
        };
        Config.configSyncListeners.push(onDarkModeChange);
        return () => {
            const index = Config.configSyncListeners.indexOf(onDarkModeChange);
            if (index >= 0) Config.configSyncListeners.splice(index, 1);
        };
    }, []);

    const isEmbed = window !== window.top;

    const messageHandler = new MessageHandler();
    let port: chrome.runtime.Port = null;

    // Forward click events
    if (isEmbed) {
        document.addEventListener("keydown", (e) => {
            const target = e.target as HTMLElement;
            if (
                target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                e.key === "ArrowUp" ||
                e.key === "ArrowDown"
            ) {
                return;
            }

            if (e.key === " ") {
                // No scrolling
                e.preventDefault();
            }

            sendTabMessage({
                message: "keydown",
                key: e.key,
                keyCode: e.keyCode,
                code: e.code,
                which: e.which,
                shiftKey: e.shiftKey,
                ctrlKey: e.ctrlKey,
                altKey: e.altKey,
                metaKey: e.metaKey,
            });
        });
    }

    getSegmentsFromContentScript(false);

    setupComPort();

    // For loading video info from the page
    let loadRetryCount = 0;
    function onTabs(tabs, updating: boolean): void {
        messageHandler.sendMessage(tabs[0].id, { message: "getVideoID" }, function (result) {
            if (result !== undefined && result.videoID) {
                loadTabData(tabs, updating);
            } else {
                // Handle error if it exists
                chrome.runtime.lastError;

                controlMenuRef.current?.setState({ hasVideo: false });

                // Try again in some time if a failure
                loadRetryCount++;
                if (loadRetryCount < 6) {
                    setTimeout(() => getSegmentsFromContentScript(false), 100 * loadRetryCount);
                }
            }
        });
    }

    async function loadTabData(tabs, updating: boolean): Promise<void> {
        await waitFor(() => Config.config !== null, 5000, 10);

        messageHandler.sendMessage(tabs[0].id, { message: "isInfoFound", updating }, infoFound);
    }

    function getSegmentsFromContentScript(updating: boolean): void {
        messageHandler.query({ active: true, currentWindow: true }, (tabs) => onTabs(tabs, updating));
    }

    async function infoFound(request: IsInfoFoundMessageResponse) {
        if (chrome.runtime.lastError || request.found == undefined) {
            controlMenuRef.current?.setState({ hasVideo: false });
            return;
        }

        controlMenuRef.current.setState({ hasVideo: true });

        // update whitelist status
        const response = (await sendTabMessageAsync({
            message: "isChannelWhitelisted",
        })) as IsChannelWhitelistedResponse;
        controlMenuRef.current.setState({ hasWhiteListed: response.value });
    }

    function copyToClipboard(text: string): void {
        if (!isEmbed) {
            window.navigator.clipboard.writeText(text);
        } else {
            sendTabMessage({
                message: "copyToClipboard",
                text,
            });
        }
    }

    function openOptionsAt(location: string) {
        chrome.runtime.sendMessage({ message: "openConfig", hash: location });
    }

    async function copyPageLogs(): Promise<void> {
        const response = (await sendTabMessageAsync({ message: "getLogs" })) as PageLogsResponse;
        if (!response?.page) {
            messageApi.error(chrome.i18n.getMessage("copyPageLogsFailed"));
            return;
        }

        const exportPayload = {
            exportedAt: new Date().toISOString(),
            extensionVersion: chrome.runtime.getManifest().version,
            page: response.page,
            counts: response.counts,
            lifecycleSummary: response.lifecycleSummary,
            logs: response.logs,
        };

        copyToClipboard(JSON.stringify(exportPayload, null, 2));
        messageApi.success(chrome.i18n.getMessage("copyPageLogsSuccess"));
    }

    function sendTabMessage(data: Message, callback?) {
        messageHandler.query(
            {
                active: true,
                currentWindow: true,
            },
            (tabs) => {
                messageHandler.sendMessage(tabs[0].id, data, callback);
            }
        );
    }

    function sendTabMessageAsync(data: Message): Promise<unknown> {
        return new Promise((resolve) => sendTabMessage(data, (response) => resolve(response)));
    }

    function setupComPort(): void {
        port = chrome.runtime.connect({ name: "popup" });
        port.onDisconnect.addListener(() => setupComPort());
        port.onMessage.addListener((msg) => onMessage(msg));
    }

    function onMessage(msg: PopupMessage) {
        switch (msg.message) {
            case "infoUpdated":
                infoFound(msg);
                break;
            case "videoChanged":
                controlMenuRef.current.setState({ hasWhiteListed: msg.whitelisted });
                break;
        }
    }

    return (
        <ConfigProvider
            theme={{
                algorithm: darkMode ? theme.darkAlgorithm : theme.defaultAlgorithm,
                token: {
                    colorPrimary: darkMode ? "#fb7299" : "#e85382",
                    borderRadius: 8,
                },
            }}
        >
            {messageContextHolder}
            <div id="sponsorblockPopup" className="sponsorBlockPageBody sb-preload">
                <button
                    title={chrome.i18n.getMessage("closePopup")}
                    className={"sbCloseButton" + (isEmbed ? "" : " hidden")}
                    onClick={() => sendTabMessage({ message: "closePopup" })}
                >
                    <img src="icons/close.png" width="15" height="15" alt="Close icon" />
                </button>

                <header className={"sbPopupLogo"}>
                    <div className="sbPopupBrand">
                        <img
                            src="icons/IconSponsorBlocker.svg"
                            alt="SponsorBlock"
                            width="26"
                            height="26"
                            id="sponsorBlockPopupLogo"
                        />
                        <p className="u-mZ">{chrome.i18n.getMessage("fullName")}</p>
                    </div>
                    <span className="sbPopupVersion">v{chrome.runtime.getManifest().version}</span>
                </header>

                <JevStatusPanel sendTabMessageAsync={sendTabMessageAsync} />

                <ControlMenu
                    ref={controlMenuRef}
                    messageApi={messageApi}
                    openOptionsAt={openOptionsAt}
                    sendTabMessage={sendTabMessage}
                    sendTabMessageAsync={sendTabMessageAsync}
                />

                <PopupFooter copyPageLogs={copyPageLogs} />
            </div>
        </ConfigProvider>
    );
}

export default app;
