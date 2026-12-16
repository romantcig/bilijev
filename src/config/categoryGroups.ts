import CompileConfig from "../../config.json";
import { ActionType, Category } from "../types";

/**
 * 类别分组：一个组键加上若干子项，类别 ID 由 `<组键>_<子项>` 拼出。
 *
 * 组本身不是类别，只在下拉框里作为一个入口；组内子项只用于**整片标记**。
 * 分组定义完全来自 config.json 的 `categoryGroups`，没有内置回退。
 */
export interface CategoryGroupDefinition {
    readonly key: string;
    readonly subs: readonly string[];
}

const SUB_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function normalizeSubs(subs: unknown): readonly string[] {
    if (!Array.isArray(subs)) return [];
    const result: string[] = [];
    for (const sub of subs) {
        if (typeof sub === "string" && SUB_KEY_PATTERN.test(sub) && !result.includes(sub)) result.push(sub);
    }
    return result;
}

export function getCategoryGroups(): CategoryGroupDefinition[] {
    const configured = CompileConfig.categoryGroups as Record<string, unknown> | undefined;
    return Object.entries(configured ?? {})
        .filter(([key]) => SUB_KEY_PATTERN.test(key))
        .map(([key, subs]) => ({ key, subs: normalizeSubs(subs) }))
        .filter((group) => group.subs.length > 0);
}

/** 反解析 `<组键>_<子项>`；不是组内类别时返回 null。 */
export function getCategoryGroupInfo(category: string): { group: string; sub: string } | null {
    if (typeof category !== "string") return null;
    for (const group of getCategoryGroups()) {
        const prefix = `${group.key}_`;
        if (!category.startsWith(prefix)) continue;
        const sub = category.slice(prefix.length);
        if (group.subs.includes(sub)) return { group: group.key, sub };
    }
    return null;
}

/** 组键本身（如 aigc）不是类别，只在下拉框里作为一个入口。 */
export function isCategoryGroupKey(category: string): boolean {
    return getCategoryGroups().some((group) => group.key === category);
}

/** 组内所有类别 ID，按子项声明顺序。 */
export function getCategoryGroupIds(group: CategoryGroupDefinition): Category[] {
    return group.subs.map((sub) => `${group.key}_${sub}` as Category);
}

/** 组键对应的所有类别 ID；不是组键时返回空数组。 */
export function getCategoryGroupSubIds(groupKey: string): Category[] {
    const group = getCategoryGroups().find((candidate) => candidate.key === groupKey);
    return group ? getCategoryGroupIds(group) : [];
}

/**
 * 类别记录的键：组内子项共用组键，启用状态、颜色、动作类型都按组存储。
 */
export function getCategoryRecordKey(category: string): string {
    return getCategoryGroupInfo(category)?.group ?? category;
}

/** 界面与配置使用的类别列表，就是 config.json 里的顺序（整片标签排在最后）。 */
export function getCategoryList(): Category[] {
    return CompileConfig.categoryList as Category[];
}

/** 动作类型支持：组内子项按组键查配置。 */
export function getCategorySupport(category: Category): readonly string[] {
    return CompileConfig.categorySupport[getCategoryRecordKey(category)] ?? [];
}

export function getCategoryWikiLink(category: Category): string | undefined {
    return CompileConfig.wikiLinks[getCategoryRecordKey(category)];
}

/** 整片标签类别（例如 exclusive_access 与组内子项）：不可跳过，只用于标记视频。 */
export function isFullVideoOnlyCategory(category: Category): boolean {
    const support = getCategorySupport(category);
    return support.length === 1 && support[0] === ActionType.Full;
}

/** 显示优先级：组内整片标签最低（数值越大越靠后）。 */
export function getCategoryDisplayPriority(category: string): number {
    return getCategoryGroupInfo(category) ? 1 : 0;
}

/**
 * 多个整片标签并存时挑一个来展示：非组内标签优先，组内标签只有别无选择时才用。
 */
export function pickPreferredFullVideoCategory(categories: readonly string[]): string | undefined {
    let fallback: string | undefined;
    for (const category of categories) {
        if (!category) continue;
        if (getCategoryDisplayPriority(category) === 0) return category;
        fallback ??= category;
    }
    return fallback;
}

/** 与 {@link pickPreferredFullVideoCategory} 相同的让位规则，作用在片段上。 */
export function pickPreferredFullVideoSegment<T extends { category: string }>(
    segments: readonly T[]
): T | undefined {
    const preferred = pickPreferredFullVideoCategory(segments.map((segment) => segment?.category));
    return preferred === undefined ? undefined : segments.find((segment) => segment?.category === preferred);
}
