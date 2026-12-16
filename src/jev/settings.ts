import { JEV_SETTINGS_KEY, JevSettings } from "./types";

export const DEFAULT_JEV_SETTINGS: JevSettings = {
    enabled: true,
    apiKey: "",
    logEnabled: true,
    cacheEnabled: true,
    autoSkip: true,
};

export function loadJevSettings(): Promise<JevSettings> {
    return new Promise(resolve => chrome.storage.local.get(JEV_SETTINGS_KEY, values => {
        const saved = values[JEV_SETTINGS_KEY] as Partial<JevSettings> | undefined;
        resolve({ ...DEFAULT_JEV_SETTINGS, ...saved });
    }));
}

export function saveJevSettings(settings: JevSettings): Promise<void> {
    return new Promise(resolve => chrome.storage.local.set({ [JEV_SETTINGS_KEY]: settings }, () => resolve()));
}
