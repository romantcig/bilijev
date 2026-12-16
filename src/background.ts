import { setupJevBackground } from "./jev/background";
// 动态内容脚本注册依赖 content-scripts-register-polyfill 4.0.2（webext-content-scripts 经 package.json overrides 锁在 2.5.5）；改注册逻辑前先查该库文档。
import "content-scripts-register-polyfill";
import Config from "./config";
import { Registration } from "./types";
import { chromeP } from "./utils/browserApi";
import { getHash } from "./utils/hash";
import { initI18n, isExplicitLocale, loadLocaleCatalog } from "./utils/i18n";
import { generateUserID } from "./utils/setup";
import { setupTabUpdates } from "./utils/tab-updates";

const popupPort: Record<string, chrome.runtime.Port> = {};
setupJevBackground();

// Used only on Firefox, which does not support non persistent background pages.
const contentScriptRegistrations = {};

setupBackgroundRequestProxy();
setupTabUpdates(Config);

void initI18n().catch((error) => console.warn("[BSB] i18n init failed", error));

if (chrome.runtime.getManifest().manifest_version === 3) {
    // Dynamic MAIN-world injection supports Chromium 102+, unlike the static manifest entry (111+).
    void (async () => {
        const script: chrome.scripting.RegisteredContentScript = {
            id: "bsb-document-main",
            js: ["js/document.js"],
            matches: ["https://*.bilibili.com/*"],
            excludeMatches: ["https://live.bilibili.com/*"],
            allFrames: true,
            runAt: "document_start",
            world: "MAIN",
            persistAcrossSessions: true,
        };
        const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [script.id] });
        if (existing.length) {
            await chrome.scripting.updateContentScripts([script]);
        } else {
            await chrome.scripting.registerContentScripts([script]);
        }
    })().catch((error) => console.error("[BSB] Failed to register page script", error));
}

chrome.runtime.onMessage.addListener(function (request, sender, callback) {
    switch (request.message) {
        case "openConfig":
            chrome.tabs.create({
                url: chrome.runtime.getURL("options/options.html" + (request.hash ? "#" + request.hash : "")),
            });
            return false;
        case "openPage":
            chrome.tabs.create({ url: chrome.runtime.getURL(request.url) });
            return false;
        case "registerContentScript":
            registerFirefoxContentScript(request);
            return false;
        case "unregisterContentScript":
            unregisterFirefoxContentScript(request.id);
            return false;
        case "tabs": {
            chrome.tabs.query(
                {
                    active: true,
                    currentWindow: true,
                },
                (tabs) => {
                    chrome.tabs.sendMessage(tabs[0].id, request.data, (response) => {
                        callback(response);
                    });
                }
            );
            return true;
        }
        case "time":
        case "infoUpdated":
        case "videoChanged":
            if (sender.tab) {
                try {
                    popupPort[sender.tab.id]?.postMessage(request);
                } catch (e) {
                    // This can happen if the popup is closed
                }
            }
            return false;
        default:
            return false;
    }
});

chrome.runtime.onConnect.addListener((port) => {
    if (port.name === "popup") {
        chrome.tabs.query(
            {
                active: true,
                currentWindow: true,
            },
            (tabs) => {
                popupPort[tabs[0].id] = port;
            }
        );
    }
});

//add help page on install
chrome.runtime.onInstalled.addListener(function () {
    // This let's the config sync to run fully before checking.
    // This is required on Firefox
    setTimeout(async () => {
        const userID = Config.config.userID;

        // If there is no userID, then it is the first install.
        if (!userID && !Config.local.alreadyInstalled) {
            //generate a userID
            const newUserID = generateUserID();
            //save this UUID
            Config.config.userID = newUserID;
            Config.local.alreadyInstalled = true;

            // Don't show update notification
            Config.config.categoryPillUpdate = true;
        }
    }, 1500);
});

/**
 * Only works on Firefox.
 * Firefox requires that it be applied after every extension restart.
 *
 * @param {JSON} options
 */
async function registerFirefoxContentScript(options: Registration) {
    if ("scripting" in chrome && "getRegisteredContentScripts" in chrome.scripting) {
        const existingRegistrations = await chromeP.scripting
            .getRegisteredContentScripts({
                ids: [options.id],
            })
            .catch(() => []);

        if (
            existingRegistrations &&
            existingRegistrations.length > 0 &&
            options.matches.every((match) => existingRegistrations[0].matches.includes(match))
        ) {
            // No need to register another script, already registered
            return;
        }
    }

    await unregisterFirefoxContentScript(options.id);

    if ("scripting" in chrome && "getRegisteredContentScripts" in chrome.scripting) {
        await chromeP.scripting.registerContentScripts([
            {
                id: options.id,
                runAt: "document_start",
                matches: options.matches,
                allFrames: options.allFrames,
                js: options.js,
                css: options.css,
                persistAcrossSessions: true,
            },
        ]);
    } else {
        chrome.contentScripts
            .register({
                allFrames: options.allFrames,
                js: options.js?.map?.((file) => ({ file })),
                css: options.css?.map?.((file) => ({ file })),
                matches: options.matches,
            })
            .then((registration) => void (contentScriptRegistrations[options.id] = registration));
    }
}

/**
 * Only works on Firefox.
 * Firefox requires that this is handled by the background script
 */
async function unregisterFirefoxContentScript(id: string) {
    if ("scripting" in chrome && "getRegisteredContentScripts" in chrome.scripting) {
        try {
            await chromeP.scripting.unregisterContentScripts({
                ids: [id],
            });
        } catch (e) {
            // Not registered yet
        }
    } else {
        if (contentScriptRegistrations[id]) {
            contentScriptRegistrations[id].unregister();
            delete contentScriptRegistrations[id];
        }
    }
}

function setupBackgroundRequestProxy() {
    chrome.runtime.onMessage.addListener((request, sender, callback) => {
        if (request.message === "getLocaleMessages") {
            if (!isExplicitLocale(request.locale)) {
                callback({ catalog: null });
                return false;
            }
            loadLocaleCatalog(request.locale)
                .then((catalog) => callback({ catalog }))
                .catch(() => callback({ catalog: null }));
            return true;
        }
        if (request.message === "getHash") {
            getHash(request.value, request.times)
                .then(callback)
                .catch((e) => {
                    callback({ error: e?.message });
                });
            return true;
        }

        return false;
    });
}
