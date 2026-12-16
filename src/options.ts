import * as React from "react";
import { createRoot } from "react-dom/client";

import Config from "./config";

// Make the config public for debugging purposes
window.SB = Config;

import KeybindComponent from "./components/options/KeybindComponent";
import { StorageChangesObject } from "./config/config";
import { setMessageNotice, showMessage } from "./render/MessageNotice";
import WhitelistManager from "./render/WhitelistManager";
import { waitFor } from "./utils/";
import { localizeHtmlPage } from "./utils/setup";
import { applyLanguageSetting, initI18n, normalizeLanguageSetting } from "./utils/i18n";
import { applyFadeOut, clamp01 } from "./utils/soundFade";
import { JEV_SETTINGS_KEY } from "./jev/types";
import { DEFAULT_JEV_SETTINGS, loadJevSettings, saveJevSettings } from "./jev/settings";

import { setupJevSettings } from "./options/jevSettings";
import { refreshNoticeAppearance, setupNoticeAppearance } from "./options/noticeAppearance";

let embed = false;

const whitelistManagers: WhitelistManager[] = [];
const dependentOptionTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

if (document.readyState === "complete") {
    init();
} else {
    document.addEventListener("DOMContentLoaded", init);
}

const RETIRED_LOCAL_KEYS = [
    "uploaderSkipRules",
    "contributionCalendarNewDismissed",
    "wrappedDismissedYear",
    "serverMetadata",
    "videoPageCidMap",
    "unsubmittedSegments",
];

function getExportableLocalData<T extends Record<string, unknown>>(data: T): T {
    if (!data) return data;
    const copy = { ...data };
    for (const key of [JEV_SETTINGS_KEY, "webdavSettings", ...RETIRED_LOCAL_KEYS]) delete copy[key];
    return copy;
}

async function init() {
    await waitFor(() => Config.config !== null, 5000, 10);

    await Config.ready;
    await initI18n();
    localizeHtmlPage();

    // setup message component
    void setMessageNotice(Config.config.darkMode);

    if (location.hash === "#skip-rules") {
        const url = new URL(location.href);
        url.hash = "behavior";
        window.history.replaceState(null, "", url.toString());
    }
    if (Config.config.skipEngineMode === "shadow") Config.config.skipEngineMode = "legacy";

    // selected tab
    if (location.hash != "") {
        const substr = location.hash.slice(1);
        let menuItem = document.querySelector(`[data-for='${substr}']`);
        if (menuItem == null) menuItem = document.querySelector(`[data-for='jev']`);
        menuItem.classList.add("selected");
    } else {
        document.querySelector(`[data-for='jev']`).classList.add("selected");
    }

    document.getElementById("version").innerText = "v" + chrome.runtime.getManifest().version;

    // Remove header if needed
    if (window.location.hash === "#embed") {
        embed = true;
        for (const element of document.getElementsByClassName("titleBar")) {
            element.classList.add("hidden");
        }

        document.getElementById("options").classList.add("embed");
        createStickyHeader();
    }

    if (!Config.configSyncListeners.includes(optionsConfigUpdateListener)) {
        Config.configSyncListeners.push(optionsConfigUpdateListener);
    }

    await waitFor(() => Config.config !== null);

    if (!Config.config.darkMode) {
        document.documentElement.setAttribute("data-theme", "light");
    }

    // Set all of the toggle options to the correct option
    const optionsContainer = document.getElementById("options");
    const optionsElements = optionsContainer.querySelectorAll("*");

    for (let i = 0; i < optionsElements.length; i++) {
        const dependentOnName = optionsElements[i].getAttribute("data-dependent-on");
        const dependentOn = optionsContainer.querySelector(`[data-sync='${dependentOnName}']`);
        let isDependentOnReversed = false;
        if (dependentOn)
            isDependentOnReversed =
                dependentOn.getAttribute("data-toggle-type") === "reverse" ||
                optionsElements[i].getAttribute("data-dependent-on-inverted") === "true";

        if (
            (await shouldHideOption(optionsElements[i])) ||
            (dependentOn && (isDependentOnReversed ? Config.config[dependentOnName] : !Config.config[dependentOnName]))
        ) {
            optionsElements[i].classList.add("hidden", "hiding");
            if (!dependentOn) continue;
        }

        const option = optionsElements[i].getAttribute("data-sync");

        switch (optionsElements[i].getAttribute("data-type")) {
            case "toggle": {
                const optionResult = Config.config[option];

                const checkbox = optionsElements[i].querySelector("input");
                const reverse = optionsElements[i].getAttribute("data-toggle-type") === "reverse";

                const confirmMessage = optionsElements[i].getAttribute("data-confirm-message");
                const confirmOnTrue = optionsElements[i].getAttribute("data-confirm-on") !== "false";

                if (optionResult != undefined) checkbox.checked = reverse ? !optionResult : optionResult;

                // Add click listener
                checkbox.addEventListener("click", async () => {
                    if (
                        confirmMessage &&
                        ((confirmOnTrue && checkbox.checked) || (!confirmOnTrue && !checkbox.checked)) &&
                        !confirm(chrome.i18n.getMessage(confirmMessage))
                    ) {
                        checkbox.checked = !checkbox.checked;
                        return;
                    }

                    Config.config[option] = reverse ? !checkbox.checked : checkbox.checked;

                    if (option === "darkMode") {
                        document.documentElement.setAttribute("data-theme", checkbox.checked ? "dark" : "light");
                    }

                    // If other options depend on this, hide/show them
                    void updateDependentOptions(optionsContainer, option);
                });
                break;
            }
            case "private-text-change": {
                const button = optionsElements[i].querySelector(".trigger-button");
                button.addEventListener("click", () => activatePrivateTextChange(<HTMLElement>optionsElements[i]));

                if (option == "*") {
                    const downloadButton = optionsElements[i].querySelector(".download-button");
                    downloadButton.addEventListener("click", () => void downloadConfig(optionsElements[i]));

                    const uploadButton = optionsElements[i].querySelector(".upload-button");
                    uploadButton.addEventListener("change", (e) => uploadConfig(e, optionsElements[i] as HTMLElement));
                }

                break;
            }
            case "button-press": {
                const actionButton = optionsElements[i].querySelector(".trigger-button");
                const confirmMessage = optionsElements[i].getAttribute("data-confirm-message");

                actionButton.addEventListener("click", () => {
                    if (confirmMessage !== null && !confirm(chrome.i18n.getMessage(confirmMessage))) {
                        return;
                    }
                    switch (optionsElements[i].getAttribute("data-sync")) {
                        case "copyDebugInformation":
                            copyDebugOutputToClipboard();
                            break;
                        case "resetToDefault":
                            void (async () => {
                                Config.resetToDefault();
                                const jevSettings = await loadJevSettings();
                                await saveJevSettings({ ...DEFAULT_JEV_SETTINGS, apiKey: jevSettings.apiKey });
                                setTimeout(() => window.location.reload(), 200);
                            })();
                            break;
                    }
                });

                break;
            }
            case "keybind-change": {
                const root = createRoot(optionsElements[i].querySelector("div"));
                root.render(React.createElement(KeybindComponent, { option: option }));
                break;
            }
            case "custom-skip-sound": {
                setupCustomSkipSound(optionsElements[i] as HTMLElement);
                break;
            }
            case "skip-sound-volume": {
                setupSkipSoundVolume(optionsElements[i] as HTMLElement);
                break;
            }
            case "skip-sound-fade": {
                setupSkipSoundFade(optionsElements[i] as HTMLElement);
                break;
            }
            case "number-change": {
                const configValue = Config.config[option];
                const numberInput = optionsElements[i].querySelector("input");

                if (isNaN(configValue) || configValue < 0) {
                    numberInput.value = Config.syncDefaults[option];
                } else {
                    numberInput.value = configValue;
                }

                numberInput.addEventListener("input", () => {
                    Config.config[option] = numberInput.value;
                });

                break;
            }
            case "selector": {
                const configValue = Config.config[option];
                const selectorElement = optionsElements[i].querySelector(".selector-element") as HTMLSelectElement;
                selectorElement.value = option === "language" ? normalizeLanguageSetting(configValue) : configValue;

                selectorElement.addEventListener("change", async () => {
                    let value: string | number = selectorElement.value;
                    if (!isNaN(Number(value))) value = Number(value);

                    const selectedOption = selectorElement.selectedOptions[0];
                    const confirmMessage = selectedOption.getAttribute("data-confirm-message");

                    if (confirmMessage && !confirm(chrome.i18n.getMessage(confirmMessage))) {
                        selectorElement.value = Config.config[option];
                        return;
                    }

                    Config.config[option] = value;
                    if (option === "language") {
                        await applyLanguageSetting(value);
                        location.reload();
                    }
                });
                break;
            }
            case "notice-appearance":
                setupNoticeAppearance(optionsElements[i]);
                break;
            case "react-WhitelistManagerComponent":
                whitelistManagers.push(new WhitelistManager(optionsElements[i]));
                break;
            case "jev-settings":
                setupJevSettings(optionsElements[i] as HTMLElement);
                break;
        }
    }

    // Tab interaction
    const tabElements = document.getElementsByClassName("tab-heading");
    for (let i = 0; i < tabElements.length; i++) {
        const tabFor = tabElements[i].getAttribute("data-for");

        if (tabElements[i].classList.contains("selected")) {
            document.getElementById(tabFor).classList.remove("hidden");
            tabElements[i].setAttribute("aria-current", "page");
        }

        tabElements[i].addEventListener("click", () => {
            if (!embed) location.hash = tabFor;

            createStickyHeader();

            document.querySelectorAll(".tab-heading").forEach((element) => {
                element.classList.remove("selected");
                element.removeAttribute("aria-current");
            });
            optionsContainer.querySelectorAll(".option-group").forEach((element) => {
                element.classList.add("hidden");
            });

            tabElements[i].classList.add("selected");
            tabElements[i].setAttribute("aria-current", "page");
            document.getElementById(tabFor).classList.remove("hidden");
            optionsContainer.scrollTop = 0;
        });
    }

    window.addEventListener("scroll", () => createStickyHeader());

    optionsContainer.classList.add("animated");
}

function createStickyHeader() {
    const container = document.getElementById("options-container");
    const options = document.getElementById("options");

    if (!embed && window.pageYOffset > 90 && (window.innerHeight <= 770 || window.innerWidth <= 1200)) {
        if (!container.classList.contains("sticky")) {
            options.style.marginTop = options.offsetTop.toString() + "px";
            container.classList.add("sticky");
        }
    } else {
        options.style.marginTop = "unset";
        container.classList.remove("sticky");
    }
}

async function shouldHideOption(element: Element): Promise<boolean> {
    return (
        (element.getAttribute("data-private-only") === "true" && !(await isIncognitoAllowed())) ||
        (element.getAttribute("data-no-safari") === "true" && navigator.vendor === "Apple Computer, Inc.")
    );
}

/** Local clicks and storage updates share one cancellable visibility transition. */
async function updateDependentOptions(container: Element, key: string): Promise<void> {
    for (const dependent of container.querySelectorAll(`[data-dependent-on='${key}']`)) {
        const forceHide = await shouldHideOption(dependent);
        const source = container.querySelector(`[data-sync='${key}']`);
        const reverse = source?.getAttribute("data-toggle-type") === "reverse" || dependent.getAttribute("data-dependent-on-inverted") === "true";
        const hidden = forceHide || (reverse ? !!Config.config[key] : !Config.config[key]);
        clearTimeout(dependentOptionTimers.get(dependent));
        if (hidden) dependent.classList.add("hiding");
        else dependent.classList.remove("hidden");
        dependentOptionTimers.set(dependent, setTimeout(() => {
            if (hidden) dependent.classList.add("hidden");
            else dependent.classList.remove("hiding");
            dependentOptionTimers.delete(dependent);
        }, hidden ? 400 : 1));
    }
}

function optionsConfigUpdateListener(changes: StorageChangesObject) {
    const optionsContainer = document.getElementById("options");
    const optionsElements = optionsContainer.querySelectorAll("*");

    for (let i = 0; i < optionsElements.length; i++) {
        const key = optionsElements[i].getAttribute("data-sync");
        if (key && key in changes) {
            const element = optionsElements[i];
            const type = element.getAttribute("data-type");
            if (type === "toggle") {
                const input = element.querySelector("input") as HTMLInputElement;
                if (input) input.checked = element.getAttribute("data-toggle-type") === "reverse" ? !Config.config[key] : !!Config.config[key];
            } else if (type === "selector") {
                const select = element.querySelector("select") as HTMLSelectElement;
                if (select) select.value = String(Config.config[key]);
            } else if (type === "notice-appearance") {
                refreshNoticeAppearance(element);
            } else if (type === "number-change") {
                const input = element.querySelector("input") as HTMLInputElement;
                if (input && document.activeElement !== input) input.value = String(Config.config[key]);
            }
        }
    }

    for (const key of Object.keys(changes)) void updateDependentOptions(optionsContainer, key);

    if ("darkMode" in changes) {
        document.documentElement.setAttribute("data-theme", Config.config.darkMode ? "dark" : "light");
    }

    if (changes.whitelistedChannels) {
        for (const manager of whitelistManagers) {
            manager.update();
        }
    }
}

async function getExportData(optionType: string | null): Promise<Record<string, unknown>> {
    if (optionType === "local") {
        return getExportableLocalData(Config.cachedLocalStorage as unknown as Record<string, unknown>);
    }
    // API 密钥属于用户自行保管的凭据，不进入备份文件。
    const { enabled, logEnabled, cacheEnabled, autoSkip } = await loadJevSettings();
    return {
        ...(Config.cachedSyncConfig as unknown as Record<string, unknown>),
        [JEV_SETTINGS_KEY]: { enabled, logEnabled, cacheEnabled, autoSkip },
    };
}

async function activatePrivateTextChange(element: HTMLElement) {
    const button = element.querySelector(".trigger-button");
    if (button.classList.contains("disabled")) return;

    button.classList.add("disabled");

    const textBox = <HTMLInputElement>element.querySelector(".option-text-box");
    const option = element.getAttribute("data-sync");
    const optionType = element.getAttribute("data-sync-type");

    let result = Config.config[option];
    if (option === "*") {
        result = JSON.stringify(await getExportData(optionType));
    }

    textBox.value = result;

    const setButton = element.querySelector(".text-change-set");
    setButton.addEventListener("click", async () => {
        setTextOption(option, element, textBox.value);
    });

    element.querySelector(".option-hidden-section").classList.remove("hidden");
}

async function setTextOption(option: string, element: HTMLElement, value: string, callbackOnError?: () => void) {
    const confirmMessage = element.getAttribute("data-confirm-message");
    const optionType = element.getAttribute("data-sync-type");

    if (confirmMessage === null || confirm(chrome.i18n.getMessage(confirmMessage))) {
        switch (option) {
            case "*":
                try {
                    const newConfig = JSON.parse(value);
                    if (optionType === "local") {
                        for (const key in newConfig) {
                            Config.local[key] = newConfig[key];
                        }
                    } else {
                        const { [JEV_SETTINGS_KEY]: jevSettings, ...syncConfig } = newConfig;
                        for (const key in syncConfig) {
                            Config.config[key] = syncConfig[key];
                        }
                        // 备份只恢复开关配置；密钥始终沿用本机已保存的值。
                        if (jevSettings && typeof jevSettings === "object") {
                            const next = await loadJevSettings();
                            for (const field of ["enabled", "logEnabled", "cacheEnabled", "autoSkip"] as const) {
                                if (typeof jevSettings[field] === "boolean") next[field] = jevSettings[field];
                            }
                            await saveJevSettings(next);
                        }
                    }

                    setTimeout(() => window.location.reload(), 200);
                } catch (e) {
                    showMessage(chrome.i18n.getMessage("incorrectlyFormattedOptions", "error"));
                }

                break;
            default:
                Config.config[option] = value;
        }
    } else {
        if (typeof callbackOnError == "function") callbackOnError();
    }
}

async function downloadConfig(element: Element) {
    const optionType = element.getAttribute("data-sync-type");

    const file = document.createElement("a");
    const jsonData = JSON.parse(JSON.stringify(await getExportData(optionType)));
    const dateTimeString = new Date().toJSON().replace("T", "_").replace(/:/g, ".").replace(/.\d+Z/g, "");
    file.setAttribute("href", `data:text/json;charset=utf-8,${encodeURIComponent(JSON.stringify(jsonData))}`);
    file.setAttribute(
        "download",
        `BiliJev${optionType === "local" ? "OtherData" : "Config"}_${dateTimeString}.json`
    );
    document.body.append(file);
    file.click();
    file.remove();
}

function uploadConfig(e: Event, element: HTMLElement) {
    const target = e.target as HTMLInputElement;
    if (target.files.length == 1) {
        const file = target.files[0];
        const reader = new FileReader();
        reader.onload = function (ev) {
            setTextOption("*", element, ev.target.result as string, () => {
                target.value = null;
            });
        };
        reader.readAsText(file);
    }
}

function copyDebugOutputToClipboard() {
    const output = {
        debug: {
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            language: navigator.language,
            extensionVersion: chrome.runtime.getManifest().version,
        },
        config: JSON.parse(JSON.stringify(Config.cachedSyncConfig)),
    };

    delete output.config.userID;
    output.config.whitelistedChannels = output.config.whitelistedChannels.length;

    navigator.clipboard
        .writeText(JSON.stringify(output, null, 4))
        .then(() => {
            showMessage(chrome.i18n.getMessage("copyDebugInformationComplete"), "success");
        })
        .catch(() => {
            showMessage(chrome.i18n.getMessage("copyDebugInformationFailed"), "error");
        });
}

function isIncognitoAllowed(): Promise<boolean> {
    return new Promise((resolve) => chrome.extension.isAllowedIncognitoAccess(resolve));
}

const MAX_CUSTOM_SKIP_SOUND_SIZE = 2 * 1024 * 1024;
const MAX_CUSTOM_SKIP_SOUND_DURATION = 10;

class SoundTooLongError extends Error {}

function getSkipSoundVolume(): number {
    return clamp01(Config.config.skipSoundVolume, 0.1);
}

function getSkipSoundFadeStart(): number {
    return clamp01(Config.config.skipSoundFadeStart, 1);
}

function setupSkipSoundVolume(element: HTMLElement) {
    const slider = element.querySelector<HTMLInputElement>(".volume-slider");
    const valueDisplay = element.querySelector<HTMLElement>(".volume-value");

    const updateDisplay = () => {
        valueDisplay.innerText = `${Math.round(getSkipSoundVolume() * 100)}%`;
    };

    slider.value = String(Math.round(getSkipSoundVolume() * 100));
    updateDisplay();

    slider.addEventListener("input", () => {
        Config.config.skipSoundVolume = Number(slider.value) / 100;
        updateDisplay();
    });
    Config.configSyncListeners.push(changes => {
        if (!changes.skipSoundVolume) return;
        slider.value = String(Math.round(getSkipSoundVolume() * 100));
        updateDisplay();
    });
}

function setupSkipSoundFade(element: HTMLElement) {
    const slider = element.querySelector<HTMLInputElement>(".fade-slider");
    const valueDisplay = element.querySelector<HTMLElement>(".fade-value");

    const updateDisplay = () => {
        valueDisplay.innerText = `${Math.round(getSkipSoundFadeStart() * 100)}%`;
    };

    slider.value = String(Math.round(getSkipSoundFadeStart() * 100));
    updateDisplay();

    slider.addEventListener("input", () => {
        Config.config.skipSoundFadeStart = Number(slider.value) / 100;
        updateDisplay();
    });
    Config.configSyncListeners.push(changes => {
        if (!changes.skipSoundFadeStart) return;
        slider.value = String(Math.round(getSkipSoundFadeStart() * 100));
        updateDisplay();
    });
}

function setupCustomSkipSound(element: HTMLElement) {
    const fileInput = element.querySelector<HTMLInputElement>(".custom-sound-file-input");
    const chooseButton = element.querySelector<HTMLElement>(".custom-sound-choose");
    const playButton = element.querySelector<HTMLElement>(".custom-sound-play");
    const resetButton = element.querySelector<HTMLElement>(".custom-sound-reset");
    const status = element.querySelector<HTMLElement>(".custom-sound-status");

    const updateStatus = () => {
        const customSound = Config.local?.customSkipSound;
        status.innerText = customSound?.dataUrl
            ? chrome.i18n.getMessage("customSkipSoundEnabled", [customSound.name])
            : chrome.i18n.getMessage("customSkipSoundDefault");
        status.title = customSound?.dataUrl ? customSound.name : "";
    };

    let previewAudio: HTMLAudioElement | null = null;
    let stopPreviewFade: (() => void) | null = null;
    const stopPreview = () => {
        if (!previewAudio) return;
        stopPreviewFade?.();
        stopPreviewFade = null;
        previewAudio.pause();
        previewAudio.removeAttribute("src");
        previewAudio = null;
        playButton.innerText = chrome.i18n.getMessage("customSkipSoundPlay");
    };

    const preview = () => {
        if (previewAudio) {
            stopPreview();
            return;
        }

        const audio = new Audio(Config.local?.customSkipSound?.dataUrl || chrome.runtime.getURL("icons/beep.ogg"));
        const baseVolume = getSkipSoundVolume();
        audio.volume = baseVolume;
        stopPreviewFade = applyFadeOut(audio, baseVolume, getSkipSoundFadeStart());
        audio.addEventListener("ended", () => {
            if (previewAudio === audio) stopPreview();
        });
        previewAudio = audio;
        audio.play();
        playButton.innerText = chrome.i18n.getMessage("customSkipSoundStop");
    };

    const validateAudioDataUrl = (dataUrl: string) =>
        new Promise<number>((resolve, reject) => {
            const test = new Audio();
            test.preload = "auto";
            const cleanup = () => {
                clearTimeout(timeout);
                test.removeEventListener("loadedmetadata", onMetadata);
                test.removeEventListener("canplaythrough", onOk);
                test.removeEventListener("error", onFail);
                test.removeAttribute("src");
                test.load();
            };
            const onMetadata = () => {
                if (!isFinite(test.duration) || test.duration > MAX_CUSTOM_SKIP_SOUND_DURATION) {
                    cleanup();
                    reject(new SoundTooLongError(`audio duration ${test.duration}s`));
                }
            };
            const onOk = () => {
                cleanup();
                resolve(test.duration);
            };
            const onFail = () => {
                cleanup();
                reject(new Error("audio decode failed"));
            };
            const timeout = setTimeout(() => {
                cleanup();
                reject(new Error("audio validation timed out"));
            }, 5000);
            test.addEventListener("loadedmetadata", onMetadata);
            test.addEventListener("canplaythrough", onOk);
            test.addEventListener("error", onFail);
            test.src = dataUrl;
        });

    const onFileChosen = async () => {
        const file = fileInput.files?.[0];
        if (!file) return;

        stopPreview();

        if (file.size > MAX_CUSTOM_SKIP_SOUND_SIZE) {
            alert(chrome.i18n.getMessage("customSkipSoundTooLarge"));
        } else {
            const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as string);
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(file);
            });

            try {
                await validateAudioDataUrl(dataUrl);
                Config.local.customSkipSound = { dataUrl, name: file.name };
                updateStatus();
            } catch (error) {
                alert(
                    error instanceof SoundTooLongError
                        ? chrome.i18n.getMessage("customSkipSoundTooLong", [String(MAX_CUSTOM_SKIP_SOUND_DURATION)])
                        : chrome.i18n.getMessage("customSkipSoundInvalid")
                );
            }
        }

        fileInput.value = "";
    };

    chooseButton.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => void onFileChosen());
    playButton.addEventListener("click", preview);
    resetButton.addEventListener("click", () => {
        stopPreview();
        Config.local.customSkipSound = null;
        updateStatus();
    });
    Config.configLocalListeners.push(changes => {
        if (!changes.customSkipSound) return;
        stopPreview();
        updateStatus();
    });
    Config.configSyncListeners.push(changes => {
        if (changes.audioNotificationOnSkip && !Config.config.audioNotificationOnSkip) stopPreview();
    });

    updateStatus();
}
