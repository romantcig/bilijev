import { getCategoryGroupInfo, isFullVideoOnlyCategory } from "../config/categoryGroups";
import { ActionType, Category, SponsorTime } from "../types";

/** 组内类别名在本地拼接，例如「AIGC内容 · 配音」。 */
const GROUP_NAME_SEPARATOR = " · ";

/**
 * 组内类别（如 aigc_voiceover）把组名与子项名拼起来显示；
 * 其它类别保持原来的单键行为。
 */
export function joinCategoryGroupName(category: Category): string {
    const info = getCategoryGroupInfo(category);
    if (!info) return "";
    const groupName = chrome.i18n.getMessage("category_" + info.group);
    const subName = chrome.i18n.getMessage("category_" + category);
    if (!groupName) return subName;
    if (!subName) return groupName;
    return groupName + GROUP_NAME_SEPARATOR + subName;
}

/** 完整类别名：「AIGC内容 · 配音」/「赞助广告」。 */
export function categoryDisplayName(category: Category): string {
    return joinCategoryGroupName(category) || chrome.i18n.getMessage("category_" + category);
}

/** 短类别名：「AIGC · 配音」/「三连提醒」。 */
export function categoryShortDisplayName(category: Category): string {
    const info = getCategoryGroupInfo(category);
    if (!info) {
        return chrome.i18n.getMessage("category_" + category + "_short") || chrome.i18n.getMessage("category_" + category);
    }

    const groupName =
        chrome.i18n.getMessage("category_" + info.group + "_short") || chrome.i18n.getMessage("category_" + info.group);
    const subName = chrome.i18n.getMessage("category_" + category);
    if (!groupName) return subName;
    if (!subName) return groupName;
    return groupName + GROUP_NAME_SEPARATOR + subName;
}

/** 类别描述：子项没有自己的描述时回落到组的描述。 */
export function categoryDescription(category: Category): string {
    const info = getCategoryGroupInfo(category);
    const description = chrome.i18n.getMessage("category_" + category + "_description");
    if (description || !info) return description;
    return chrome.i18n.getMessage("category_" + info.group + "_description");
}

/** 类别角标的长描述：子项没有自己的 _pill 时回落到组的 _pill。 */
export function categoryPillDescription(category: Category): string {
    const info = getCategoryGroupInfo(category);
    const pill = chrome.i18n.getMessage(`category_${category}_pill`);
    if (pill || !info) return pill;
    return chrome.i18n.getMessage(`category_${info.group}_pill`);
}

export function getSkippingText(segments: SponsorTime[], autoSkip: boolean): string {
    const categoryName =
        segments.length > 1 ? chrome.i18n.getMessage("multipleSegments") : categoryShortDisplayName(segments[0].category);
    if (autoSkip) {
        let messageId = "";
        switch (segments[0].actionType) {
            case ActionType.Skip:
                messageId = "skipped";
                break;
            case ActionType.Mute:
                messageId = "muted";
                break;
            case ActionType.Poi:
                messageId = "skipped_to_category";
                break;
        }

        return chrome.i18n.getMessage(messageId).replace("{0}", categoryName);
    } else {
        let messageId = "";
        switch (segments[0].actionType) {
            case ActionType.Skip:
                messageId = "skip_category";
                break;
            case ActionType.Mute:
                messageId = "mute_category";
                break;
            case ActionType.Poi:
                messageId = "skip_to_category";
                break;
        }

        return chrome.i18n.getMessage(messageId).replace("{0}", categoryName);
    }
}

export function getAdvanceSkipText(segments: SponsorTime[], autoSkip: boolean): string {
    const categoryName =
        segments.length > 1 ? chrome.i18n.getMessage("multipleSegments") : categoryShortDisplayName(segments[0].category);
    if (autoSkip) {
        let messageId = "";
        switch (segments[0].actionType) {
            case ActionType.Skip:
                messageId = "autoSkipped";
                break;
            case ActionType.Mute:
                messageId = "autoMuted";
                break;
            case ActionType.Poi:
                messageId = "skipped_to_category";
                break;
        }

        return chrome.i18n.getMessage(messageId).replace("{0}", categoryName);
    } else {
        let messageId = "";
        switch (segments[0].actionType) {
            case ActionType.Skip:
                messageId = "skip_category";
                break;
            case ActionType.Mute:
                messageId = "mute_category";
                break;
            case ActionType.Poi:
                messageId = "skip_to_category";
                break;
        }

        return chrome.i18n.getMessage(messageId).replace("{0}", categoryName);
    }
}

export function getCategorySuffix(category: Category): string {
    if (category.startsWith("poi_")) {
        return "_POI";
    } else if (isFullVideoOnlyCategory(category)) {
        return "_full";
    } else {
        return "";
    }
}

export function shortCategoryName(categoryName: string): string {
    return categoryShortDisplayName(categoryName as Category);
}

export const DEFAULT_CATEGORY = "chooseACategory";
