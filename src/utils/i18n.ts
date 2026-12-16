import Config from "../config";
import type { StorageChangesObject } from "../config/config";

export const SUPPORTED_LANGUAGES = ["auto", "zh_CN", "zh_TW", "en"] as const;
export type LanguageSetting = (typeof SUPPORTED_LANGUAGES)[number];
export type ExplicitLocale = Exclude<LanguageSetting, "auto">;

export interface LocaleMessageEntry {
    message: string;
    placeholders?: Record<string, { content: string }>;
}

export type LocaleCatalog = Record<string, LocaleMessageEntry>;

const EXPLICIT_LOCALES = new Set<string>(["zh_CN", "zh_TW", "en"]);
const catalogCache = new Map<ExplicitLocale, LocaleCatalog>();

let activeLocale: ExplicitLocale | null = null;
let activeCatalog: LocaleCatalog | null = null;
let installed = false;
let syncListenerRegistered = false;
let nativeGetMessage: ((messageName: string, substitutions?: string | string[]) => string) | null = null;
let nativeGetUILanguage: (() => string) | null = null;

export function normalizeLanguageSetting(value: unknown): LanguageSetting {
    return typeof value === "string" && (SUPPORTED_LANGUAGES as readonly string[]).includes(value)
        ? (value as LanguageSetting)
        : "auto";
}

export function isExplicitLocale(value: unknown): value is ExplicitLocale {
    return typeof value === "string" && EXPLICIT_LOCALES.has(value);
}

export function formatLocaleMessage(
    entry: LocaleMessageEntry,
    substitutions?: string | string[]
): string {
    const subs =
        substitutions === undefined
            ? []
            : Array.isArray(substitutions)
              ? substitutions.map(String)
              : [String(substitutions)];

    let result = entry.message;
    if (entry.placeholders) {
        const placeholderMap = new Map<string, string>();
        for (const [key, value] of Object.entries(entry.placeholders)) {
            if (value && typeof value.content === "string") {
                placeholderMap.set(key.toLowerCase(), value.content);
            }
        }
        result = result.replace(/\$([A-Za-z0-9_@]+)\$/g, (match, name: string) => {
            const template = placeholderMap.get(name.toLowerCase());
            return template !== undefined ? template : match;
        });
    }

    return result.replace(/\$\$|\$([1-9])/g, (_match, index?: string) => {
        if (!index) return "$";
        return subs[Number(index) - 1] ?? "";
    });
}

function installI18nOverride(): void {
    if (installed || typeof chrome === "undefined" || !chrome.i18n?.getMessage) return;

    nativeGetMessage = chrome.i18n.getMessage.bind(chrome.i18n);
    nativeGetUILanguage = chrome.i18n.getUILanguage?.bind(chrome.i18n) ?? null;

    chrome.i18n.getMessage = (messageName: string, substitutions?: string | string[]): string => {
        if (activeCatalog && Object.prototype.hasOwnProperty.call(activeCatalog, messageName)) {
            return formatLocaleMessage(activeCatalog[messageName], substitutions);
        }
        return nativeGetMessage ? nativeGetMessage(messageName, substitutions) : "";
    };

    if (typeof chrome.i18n.getUILanguage === "function") {
        chrome.i18n.getUILanguage = (): string => {
            if (activeLocale) return activeLocale.replace("_", "-");
            return nativeGetUILanguage ? nativeGetUILanguage() : "en";
        };
    }

    installed = true;
}

function isExtensionContext(): boolean {
    if (typeof location !== "undefined" && typeof location.protocol === "string") {
        return location.protocol.endsWith("-extension:");
    }
    return typeof window === "undefined";
}

export async function loadLocaleCatalog(locale: ExplicitLocale): Promise<LocaleCatalog | null> {
    const cached = catalogCache.get(locale);
    if (cached) return cached;

    try {
        let catalog: LocaleCatalog | null = null;
        if (isExtensionContext()) {
            if (typeof chrome === "undefined" || !chrome.runtime?.getURL || typeof fetch !== "function") {
                return null;
            }
            const response = await fetch(chrome.runtime.getURL(`_locales/${locale}/messages.json`));
            if (!response.ok) return null;
            catalog = (await response.json()) as LocaleCatalog;
        } else if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
            catalog = await new Promise<LocaleCatalog | null>((resolve) => {
                chrome.runtime.sendMessage(
                    { message: "getLocaleMessages", locale },
                    (response?: { catalog?: LocaleCatalog | null }) => {
                        if (chrome.runtime.lastError) {
                            resolve(null);
                            return;
                        }
                        resolve(response?.catalog ?? null);
                    }
                );
            });
        }

        if (catalog && typeof catalog === "object") {
            catalogCache.set(locale, catalog);
            return catalog;
        }
        return null;
    } catch {
        return null;
    }
}

export async function applyLanguageSetting(setting: unknown): Promise<void> {
    installI18nOverride();
    const normalized = normalizeLanguageSetting(setting);
    if (normalized === "auto") {
        activeLocale = null;
        activeCatalog = null;
        return;
    }

    const catalog = await loadLocaleCatalog(normalized);
    if (catalog) {
        activeLocale = normalized;
        activeCatalog = catalog;
    }
}

export async function initI18n(): Promise<void> {
    await Config.ready;
    await applyLanguageSetting(Config.config?.language);

    if (!syncListenerRegistered && Array.isArray(Config.configSyncListeners)) {
        syncListenerRegistered = true;
        Config.configSyncListeners.push((changes: StorageChangesObject) => {
            if ("language" in changes) {
                void applyLanguageSetting(changes.language.newValue);
            }
        });
    }
}

export function resetI18nForTests(): void {
    if (installed && typeof chrome !== "undefined" && chrome.i18n) {
        if (nativeGetMessage) chrome.i18n.getMessage = nativeGetMessage;
        if (nativeGetUILanguage) chrome.i18n.getUILanguage = nativeGetUILanguage;
    }
    catalogCache.clear();
    activeLocale = null;
    activeCatalog = null;
    installed = false;
    syncListenerRegistered = false;
    nativeGetMessage = null;
    nativeGetUILanguage = null;
}
