import {
    Category,
    CategorySelection,
    CategorySkipOption,
    NoticeVisibilityMode,
    PreviewBarOption,
    BVID,
    SponsorHideType,
    DynamicSponsorSelection,
    DynamicSponsorOption,
    HideFullVideoLabels,
    WhitelistedChannel,
} from "./types";
import { Keybind, ProtoConfig, SyncStorageError, keybindEquals } from "./config/config";
import { migrateSkipRulesRollout, SkipRulesRollout, SkipRulesNotice } from "./config/skipRulesRollout";
import { migrateCategorySelections } from "./config/categoryConfig";
import { getCategoryList } from "./config/categoryGroups";
import { decodeBarColors, encodeBarColors, decodeDynamicSponsorColors, encodeDynamicSponsorColors, RuntimeColors } from "./config/categoryColors";
import { HashedValue } from "./utils/hash";
import type { LanguageSetting } from "./utils/i18n";

export interface Permission {
    canSubmit: boolean;
}

interface SBConfig {
    userID: string;
    isVip: boolean;
    permissions: Partial<Record<Category, Permission | boolean>>;
    paddingCategoryMigrated: boolean;
    defaultCategory: Category;
    renderSegmentsAsChapters: boolean;
    whitelistedChannels: WhitelistedChannel[];
    minutesSaved: number;
    skipCount: number;
    sponsorTimesContributed: number;
    submissionCountSinceCategories: number; // New count used to show the "Read The Guidelines!!" message
    showTimeWithSkips: boolean;
    disableSkipping: boolean;
    enableSpeedUp: boolean;
    skipEngineMode: "legacy" | "shadow" | "rules";
    skipRulesRollout: SkipRulesRollout;
    skipRulesNotice: SkipRulesNotice;
    previewIncludeOtherSegments: boolean;
    skipResumeAction: 'continue' | 'manual';
    speedUpResumeAction: 'continue' | 'manual';
    speedUpPlaybackRate: number;
    enableDanmakuSkip: boolean;
    enableAutoSkipDanmakuSkip: boolean;
    enableClickableTimeDanmaku: boolean;
    enableMenuDanmakuSkip: boolean;
    danmakuOffsetMatchingRegexPattern: string;
    checkTimeDanmakuSkip: boolean;
    muteSegments: boolean;
    fullVideoSegments: boolean;
    fullVideoLabelsOnThumbnailsMode: number;
    manualSkipOnFullVideo: boolean;
    trackViewCount: boolean;
    trackViewCountInPrivate: boolean;
    trackDownvotes: boolean;
    trackDownvotesInPrivate: boolean;
    dontShowNotice: boolean;
    noticeVisibilityMode: NoticeVisibilityMode;
    hideVideoPlayerControls: boolean;
    hideInfoButtonPlayerControls: boolean;
    hideDeleteButtonPlayerControls: boolean;
    hideUploadButtonPlayerControls: boolean;
    hideDiscordLaunches: number;
    hideDiscordLink: boolean;
    invidiousInstances: string[];
    minDuration: number;
    skipNoticeDuration: number;
    skipNoticeDurationBefore: number;
    advanceSkipNotice: boolean;
    audioNotificationOnSkip: boolean;
    skipSoundVolume: number;
    skipSoundFadeStart: number;
    checkForUnlistedVideos: boolean;
    testingServer: boolean;
    ytInfoPermissionGranted: boolean;
    allowExperiments: boolean;
    showNewFeaturePopups: boolean;
    autoHideInfoButton: boolean;
    autoSkipOnMusicVideos: boolean;
    colorPalette: {
        red: string;
        white: string;
        locked: string;
    };
    scrollToEditTimeUpdate: boolean;
    categoryPillUpdate: boolean;
    showChapterInfoMessage: boolean;
    darkMode: boolean;
    showCategoryGuidelines: boolean;
    showShortcutPopover: boolean;
    showCategoryWithoutPermission: boolean;
    showSegmentNameInChapterBar: boolean;
    useVirtualTime: boolean;
    skipOnSeekToSegment: boolean;
    showSegmentFailedToFetchWarning: boolean;
    allowScrollingToEdit: boolean;
    showPreviewYoutubeButton: boolean;
    showPortVideoButton: boolean;
    cleanPopup: boolean;
    hideSegmentCreationInPopup: boolean;
    enableCache: boolean;
    lifecycleDebug: boolean;
    language: LanguageSetting;

    dynamicAndCommentSponsorWhitelistedChannels: boolean;
    dynamicAndCommentSponsorBlocker: boolean;
    dynamicSponsorBlock: boolean;
    dynamicSponsorBlockerDebug: boolean;
    dynamicSpaceSponsorBlocker: boolean;
    commentSponsorBlock: boolean;
    commentSponsorReplyBlock: boolean;

    showNewIcon: boolean;

    purifyHidePlayerPopups: boolean;
    purifyHidePlayerLinkCards: boolean;
    purifyHidePlayerEndingPanel: boolean;
    purifyHideSidebarAds: boolean;
    purifyHideVideoUnderBanner: boolean;
    purifyHideCommentAds: boolean;
    purifyHideRelatedVideos: boolean;

    // Used to cache calculated text color info
    categoryPillColors: {
        [key in Category]: {
            lastColor: string;
            textColor: string;
        };
    };

    skipKeybind: Keybind;
    nextSegmentKeybind: Keybind;
    previousSegmentKeybind: Keybind;
    startSponsorKeybind: Keybind;
    submitKeybind: Keybind;
    actuallySubmitKeybind: Keybind;
    previewKeybind: Keybind;
    nextFrameKeybind: Keybind;
    previousFrameKeybind: Keybind;
    closeSkipNoticeKeybind: Keybind;

    // What categories should be skipped
    categorySelections: CategorySelection[];

    // Preview bar
    barTypes: {
        "preview-chooseACategory": PreviewBarOption;
        "sponsor": PreviewBarOption;
        "preview-sponsor": PreviewBarOption;
        "selfpromo": PreviewBarOption;
        "preview-selfpromo": PreviewBarOption;
        "exclusive_access": PreviewBarOption;
        "interaction": PreviewBarOption;
        "preview-interaction": PreviewBarOption;
        "intro": PreviewBarOption;
        "preview-intro": PreviewBarOption;
        "outro": PreviewBarOption;
        "preview-outro": PreviewBarOption;
        "preview": PreviewBarOption;
        "preview-preview": PreviewBarOption;
        "music_offtopic": PreviewBarOption;
        "preview-music_offtopic": PreviewBarOption;
        "poi_highlight": PreviewBarOption;
        "preview-poi_highlight": PreviewBarOption;
        "filler": PreviewBarOption;
        "preview-filler": PreviewBarOption;
    };


    //动态主页UP主贴片广告
    dynamicSponsorSelections: DynamicSponsorSelection[];
    dynamicSponsorTypes: {
        "dynamicSponsor_sponsor": PreviewBarOption;
        "dynamicSponsor_forward_sponsor": PreviewBarOption;
        "dynamicSponsor_suspicion_sponsor": PreviewBarOption;
    };
}

export type VideoDownvotes = { segments: { uuid: HashedValue; hidden: SponsorHideType }[]; lastAccess: number };

interface SBStorage {
    /* VideoID prefixes to UUID prefixes */
    downvotedSegments: Record<BVID & HashedValue, VideoDownvotes>;
    navigationApiAvailable: boolean;

    // Used when sync storage disabled
    alreadyInstalled: boolean;

    // 自定义跳过提示音，name 用于设置页展示；null 表示使用内置 beep.ogg。
    // 放在 local 而非 sync，避免超出 chrome.storage.sync 单条 8KB 限额
    customSkipSound: { dataUrl: string; name: string } | null;

    // 最近一次 chrome.storage.sync 写入失败（如超出配额）；成功写入后清除。
    syncStorageError?: SyncStorageError;
}

class ConfigClass extends ProtoConfig<SBConfig, SBStorage> {
    protected normalizeSyncValue(key: string, value: unknown): unknown {
        if (value === undefined) return value;
        if (key === "barTypes") return decodeBarColors(value, this.syncDefaults.barTypes);
        if (key === "dynamicSponsorTypes") return decodeDynamicSponsorColors(value, this.syncDefaults.dynamicSponsorTypes);
        return value;
    }

    protected serializeSyncValue(key: string, value: unknown): unknown {
        if (value === undefined) return value;
        if (key === "barTypes") return encodeBarColors(value as RuntimeColors);
        if (key === "dynamicSponsorTypes") return encodeDynamicSponsorColors(value as RuntimeColors);
        return value;
    }

    resetToDefault() {
        const defaults = {
            ...this.syncDefaults,
            userID: this.config.userID,
            minutesSaved: this.config.minutesSaved,
            skipCount: this.config.skipCount,
            sponsorTimesContributed: this.config.sponsorTimesContributed,
        };
        // Resolve the engine default before persisting it as part of the reset.
        migrateSkipRulesRollout(defaults, new Set());
        this.writeSyncValues(this.syncStorageValues(defaults));

        chrome.storage.local.set({
            ...this.localDefaults,
        });
    }
}

function migrateOldSyncFormats(config: SBConfig, initialSyncKeys: ReadonlySet<string>) {
    migrateSkipRulesRollout(config, initialSyncKeys);
    migrateCategorySelections(config, getCategoryList());
    // Unbind key if it matches a previous one set by the user (should be ordered oldest to newest)
    const keybinds = ["skipKeybind", "startSponsorKeybind", "submitKeybind"];
    for (let i = keybinds.length - 1; i >= 0; i--) {
        for (let j = 0; j < keybinds.length; j++) {
            if (i == j) continue;
            if (keybindEquals(config[keybinds[i]], config[keybinds[j]])) config[keybinds[i]] = null;
        }
    }

    // "danmakuRegexPattern" 在 0.6.0 版本中被移除，
    // 取而代之的是 "danmakuTimeMatchingRegexPattern" 和 "danmakuOffsetMatchingRegexPattern"
    delete config["danmakuRegexPattern"];

    //"danmakuTimeMatchingRegexPattern" 在 0.6.1 版本中被移除（预计）
    delete config["danmakuTimeMatchingRegexPattern"];

    // 更新默认的弹幕偏移匹配正则表达式
    const oldDanmakuOffsetMatchingRegexPatterns = [
        "(?:^|(右|右滑|按|右下|右向|右方向|→|⇒|⇢|⇨|⮕|🡆|🠺|🠾|🢒|👉))(\\d+)(下|次)?$", // 0.6.0
    ];
    if (oldDanmakuOffsetMatchingRegexPatterns.includes(config["danmakuOffsetMatchingRegexPattern"])) {
        config["danmakuOffsetMatchingRegexPattern"] = syncDefaults.danmakuOffsetMatchingRegexPattern;
    }

    // Migrate whitelistedChannels from string[] to WhitelistedChannel[]
    if (config["whitelistedChannels"] && config["whitelistedChannels"].length > 0) {
        // Check if it's the old format (string array)
        if (typeof config["whitelistedChannels"][0] === "string") {
            config["whitelistedChannels"] = (config["whitelistedChannels"] as unknown as string[]).map((id) => ({
                id,
                name: chrome.i18n.getMessage("whitelistUnknownUploader") || "Unknown UP",
            }));
        }
    }

    //动态贴片设置变量名迁移 // 0.8.1
    if (config["dynamicSponsorBlocker"]) {
        config["dynamicAndCommentSponsorBlocker"] = config["dynamicSponsorBlocker"];
        delete config["dynamicSponsorBlocker"];
    }
    if (config["dynamicSponsorWhitelistedChannels"]) {
        config["dynamicAndCommentSponsorWhitelistedChannels"] = config["dynamicSponsorWhitelistedChannels"];
        delete config["dynamicSponsorWhitelistedChannels"];
    }
    //当整个视频都是某一类别时操作选项迁移
    if (config["fullVideoLabelsOnThumbnails"]) {
        if (config["fullVideoLabelsOnThumbnails"] === true) {
            config["fullVideoLabelsOnThumbnailsMode"] = HideFullVideoLabels.Overlay;
        } else {
            config["fullVideoLabelsOnThumbnailsMode"] = HideFullVideoLabels.Disabled;
        }
        //fullVideoLabelsOnThumbnails被移除 0.9.2
        delete config["fullVideoLabelsOnThumbnails"];
    }
}

const syncDefaults = {
    userID: null,
    isVip: false,
    permissions: {},
    paddingCategoryMigrated: false,
    defaultCategory: "chooseACategory" as Category,
    renderSegmentsAsChapters: false,
    whitelistedChannels: [],
    minutesSaved: 0,
    skipCount: 0,
    sponsorTimesContributed: 0,
    submissionCountSinceCategories: 0,
    showTimeWithSkips: true,
    disableSkipping: false,
    enableSpeedUp: false,
    skipEngineMode: "legacy" as const,
    skipRulesRollout: "pending" as SkipRulesRollout,
    skipRulesNotice: "unseen" as SkipRulesNotice,
    previewIncludeOtherSegments: false,
    skipResumeAction: 'continue' as const,
    speedUpResumeAction: 'continue' as const,
    speedUpPlaybackRate: 2,

    // danmaku skip
    enableClickableTimeDanmaku: false,
    enableDanmakuSkip: false,
    enableAutoSkipDanmakuSkip: false,
    enableMenuDanmakuSkip: false,
    danmakuOffsetMatchingRegexPattern: "(?:^|(右|右滑|按|右下|右向|右方向|→|⇒|⇢|⇨|⮕|🡆|🠺|🠾|🢒|👉))(\\d+)(下|次)?",
    checkTimeDanmakuSkip: true,

    muteSegments: true,
    fullVideoSegments: true,
    fullVideoLabelsOnThumbnailsMode: HideFullVideoLabels.Overlay,
    manualSkipOnFullVideo: false,
    trackViewCount: true,
    trackViewCountInPrivate: true,
    trackDownvotes: true,
    trackDownvotesInPrivate: false,
    dontShowNotice: false,
    noticeVisibilityMode: NoticeVisibilityMode.FadedForAutoSkip,
    hideVideoPlayerControls: false,
    hideInfoButtonPlayerControls: false,
    hideDeleteButtonPlayerControls: false,
    hideUploadButtonPlayerControls: false,
    hideDiscordLaunches: 0,
    hideDiscordLink: false,
    invidiousInstances: ["invidious.snopyta.org"], // leave as default
    minDuration: 0,
    skipNoticeDuration: 4,
    skipNoticeDurationBefore: 3,
    advanceSkipNotice: false,
    audioNotificationOnSkip: false,
    skipSoundVolume: 0.1,
    skipSoundFadeStart: 1,
    checkForUnlistedVideos: false,
    testingServer: false,
    ytInfoPermissionGranted: false,
    allowExperiments: true,
    showNewFeaturePopups: true,
    autoHideInfoButton: true,
    autoSkipOnMusicVideos: false,
    scrollToEditTimeUpdate: false, // false means the tooltip will be shown
    categoryPillUpdate: false,
    showChapterInfoMessage: true,
    darkMode: true,
    showCategoryGuidelines: true,
    showShortcutPopover: true,
    showCategoryWithoutPermission: false,
    showSegmentNameInChapterBar: true,
    useVirtualTime: true,
    skipOnSeekToSegment: false,
    showSegmentFailedToFetchWarning: true,
    allowScrollingToEdit: true,
    showPreviewYoutubeButton: true,
    showPortVideoButton: true,
    cleanPopup: false,
    hideSegmentCreationInPopup: false,
    enableCache: true,
    lifecycleDebug: false,
    language: "auto" as LanguageSetting,

    dynamicAndCommentSponsorWhitelistedChannels: false,
    dynamicAndCommentSponsorBlocker: false,
    dynamicSponsorBlock: true,
    dynamicSponsorBlockerDebug: false,
    dynamicSpaceSponsorBlocker: false,
    commentSponsorBlock: true,
    commentSponsorReplyBlock: false,

    showNewIcon: true,

    purifyHidePlayerPopups: false,
    purifyHidePlayerLinkCards: false,
    purifyHidePlayerEndingPanel: false,
    purifyHideSidebarAds: false,
    purifyHideVideoUnderBanner: false,
    purifyHideCommentAds: false,
    purifyHideRelatedVideos: false,

    categoryPillColors: {},

    /**
     * Default keybinds should not set "code" as that's gonna be different based on the user's locale. They should also only use EITHER ctrl OR alt modifiers (or none).
     * Using ctrl+alt, or shift may produce a different character that we will not be able to recognize in different locales.
     * The exception for shift is letters, where it only capitalizes. So shift+A is fine, but shift+1 isn't.
     * Don't forget to add the new keybind to the checks in "KeybindDialogComponent.isKeybindAvailable()" and in "migrateOldFormats()"!
     *      TODO: Find a way to skip having to update these checks. Maybe storing keybinds in a Map?
     */
    skipKeybind: { key: "Enter" },
    nextSegmentKeybind: { key: "]", alt: true },
    previousSegmentKeybind: { key: "[", alt: true },
    startSponsorKeybind: { key: ";" },
    submitKeybind: { key: "'" },
    actuallySubmitKeybind: { key: "'", ctrl: true },
    previewKeybind: { key: ";", ctrl: true },
    nextFrameKeybind: { key: "." },
    previousFrameKeybind: { key: "," },
    closeSkipNoticeKeybind: { key: "Backspace" },

    categorySelections: [
        { name: "jumpscare" as Category, option: CategorySkipOption.AutoSkip },
        {
            name: "filler" as Category,
            option: CategorySkipOption.Disabled,
        },
        {
            name: "sponsor" as Category,
            option: CategorySkipOption.AutoSkip,
        },
        {
            name: "selfpromo" as Category,
            option: CategorySkipOption.ManualSkip,
        },
        {
            name: "interaction" as Category,
            option: CategorySkipOption.ManualSkip,
        },
        {
            name: "intro" as Category,
            option: CategorySkipOption.ManualSkip,
        },
        {
            name: "outro" as Category,
            option: CategorySkipOption.ManualSkip,
        },
        {
            name: "preview" as Category,
            option: CategorySkipOption.ShowOverlay,
        },
        {
            name: "padding" as Category,
            option: CategorySkipOption.AutoSkip,
        },
        {
            name: "music_offtopic" as Category,
            option: CategorySkipOption.AutoSkip,
        },
        {
            name: "poi_highlight" as Category,
            option: CategorySkipOption.ManualSkip,
        },
        {
            name: "exclusive_access" as Category,
            option: CategorySkipOption.ShowOverlay,
        },
    ],

    colorPalette: {
        red: "#780303",
        white: "#ffffff",
        locked: "#ffc83d",
    },

    // Preview bar
    barTypes: {
        "preview-chooseACategory": {
            color: "#ffffff",
            opacity: "0.7",
        },
        sponsor: {
            color: "#00d400",
            opacity: "0.7",
        },
        "preview-sponsor": {
            color: "#007800",
            opacity: "0.7",
        },
        selfpromo: {
            color: "#ffff00",
            opacity: "0.7",
        },
        "preview-selfpromo": {
            color: "#bfbf35",
            opacity: "0.7",
        },
        exclusive_access: {
            color: "#008a5c",
            opacity: "0.7",
        },
        interaction: {
            color: "#cc00ff",
            opacity: "0.7",
        },
        "preview-interaction": {
            color: "#6c0087",
            opacity: "0.7",
        },
        intro: {
            color: "#00ffff",
            opacity: "0.7",
        },
        "preview-intro": {
            color: "#008080",
            opacity: "0.7",
        },
        outro: {
            color: "#0202ed",
            opacity: "0.7",
        },
        "preview-outro": {
            color: "#000070",
            opacity: "0.7",
        },
        preview: {
            color: "#008fd6",
            opacity: "0.7",
        },
        "preview-preview": {
            color: "#005799",
            opacity: "0.7",
        },
        music_offtopic: {
            color: "#ff9900",
            opacity: "0.7",
        },
        "preview-music_offtopic": {
            color: "#a6634a",
            opacity: "0.7",
        },
        poi_highlight: {
            color: "#ff1684",
            opacity: "0.7",
        },
        "preview-poi_highlight": {
            color: "#9b044c",
            opacity: "0.7",
        },
        filler: {
            color: "#7300FF",
            opacity: "0.9",
        },
        "preview-filler": {
            color: "#2E0066",
            opacity: "0.7",
        },
        jumpscare: { color: "#e53935", opacity: "0.7" },
        "preview-jumpscare": { color: "#8e2424", opacity: "0.7" },
        padding: {
            color: "#222222",
            opacity: "0.7",
        },
        "preview-padding": {
            color: "#111111",
            opacity: "0.7",
        },
        // AIGC 内容整片标签：只有整片标签色，没有预览条（整片标记不进分段条）
        aigc: { color: "#7c4dff", opacity: "0.7" },
    },

    //动态主页UP主贴片广告
    dynamicSponsorSelections: [
        {
            name: "dynamicSponsor_sponsor" as Category,
            option: DynamicSponsorOption.Hide,
        },
        {
            name: "dynamicSponsor_forward_sponsor" as Category,
            option: DynamicSponsorOption.Hide,
        },
        {
            name: "dynamicSponsor_suspicion_sponsor" as Category,
            option: DynamicSponsorOption.Disabled,
        },
    ],
    dynamicSponsorTypes: {
        dynamicSponsor_sponsor: {
            color: "#007800",
            opacity: "0.7",
        },
        dynamicSponsor_forward_sponsor: {
            color: "#bfbf35",
            opacity: "0.7",
        },
        dynamicSponsor_suspicion_sponsor: {
            color: "#a6634a",
            opacity: "0.7",
        },
    }
};

const localDefaults = {
    downvotedSegments: {},
    navigationApiAvailable: null,
    alreadyInstalled: false,
    customSkipSound: null,
};

/**
 * Sync keys that can grow without bound. Oversized values are split into
 * chunks below chrome.storage.sync's 8 KB per-item quota (#17).
 */
export const SHARDED_SYNC_KEYS = ["whitelistedChannels"] as const;

const Config = new ConfigClass(syncDefaults, localDefaults, migrateOldSyncFormats, false, SHARDED_SYNC_KEYS);
export default Config;
