/**
 * Transparent sharding for chrome.storage.sync values that can outgrow the
 * per-item quota (QUOTA_BYTES_PER_ITEM = 8,192 bytes, measured as the UTF-8
 * length of the key plus the JSON encoding of the value).
 *
 * Layout for an oversized value of `key`:
 *   key     → { __sbShards: 1, id, count }   (manifest)
 *   key__0  → { id, data: "<JSON slice>" }
 *   key__1  → …
 *
 * Values that fit keep the original bare layout, so small settings stay
 * readable by older versions. `id` changes on every sharded write; a reader
 * only accepts a value when the manifest and every chunk carry the same id,
 * which prevents mixing chunks from different devices or partial syncs.
 */

/** chrome.storage.sync.QUOTA_BYTES_PER_ITEM */
export const SYNC_QUOTA_BYTES_PER_ITEM = 8192;
/** chrome.storage.sync.QUOTA_BYTES */
export const SYNC_QUOTA_BYTES = 102400;
/** Bytes allowed per stored item, keeping headroom for the key and wrapper. */
export const SHARD_ITEM_BUDGET = 7200;

/** chrome.storage.sync.MAX_ITEMS */
const MAX_SHARDS = 512;
const SHARD_SEPARATOR = "__";

export interface ShardManifest {
    __sbShards: 1;
    id: string;
    count: number;
}

interface ShardChunk {
    id: string;
    data: string;
}

const encoder = new TextEncoder();

export function utf8Length(text: string): number {
    return encoder.encode(text).length;
}

/** Size chrome.storage.sync charges for one item. */
export function syncItemBytes(key: string, value: unknown): number {
    return utf8Length(key) + utf8Length(JSON.stringify(value) ?? "");
}

export function shardKey(key: string, index: number): string {
    return `${key}${SHARD_SEPARATOR}${index}`;
}

/** Returns the logical key and index if `storageKey` is a chunk of one of `keys`. */
export function parseShardKey(storageKey: string, keys: ReadonlySet<string>): { key: string; index: number } | null {
    const at = storageKey.lastIndexOf(SHARD_SEPARATOR);
    if (at <= 0) return null;
    const key = storageKey.slice(0, at);
    const index = storageKey.slice(at + SHARD_SEPARATOR.length);
    if (!keys.has(key) || !/^\d+$/.test(index)) return null;
    return { key, index: Number(index) };
}

export function isShardManifest(value: unknown): value is ShardManifest {
    if (!value || typeof value !== "object") return false;
    const manifest = value as Partial<ShardManifest>;
    return manifest.__sbShards === 1 && typeof manifest.id === "string"
        && Number.isInteger(manifest.count) && manifest.count > 0 && manifest.count <= MAX_SHARDS;
}

function newShardId(): string {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Split `json` into slices whose stored chunk item stays within `budget`.
 * Slices never split a surrogate pair.
 */
function sliceJson(key: string, id: string, json: string, budget: number): string[] {
    const slices: string[] = [];
    let current = "";
    let currentBytes = syncItemBytes(shardKey(key, 0), { id, data: "" });
    for (const char of json) {
        // JSON.stringify of the slice escapes quotes, backslashes and control characters.
        const charBytes = utf8Length(JSON.stringify(char)) - 2;
        if (current && currentBytes + charBytes > budget) {
            slices.push(current);
            current = "";
            currentBytes = syncItemBytes(shardKey(key, slices.length), { id, data: "" });
        }
        current += char;
        currentBytes += charBytes;
    }
    if (current || !slices.length) slices.push(current);
    return slices;
}

export interface EncodedShards {
    /** Items to pass to chrome.storage.sync.set. */
    items: Record<string, unknown>;
    /** Chunk keys left over from a previous, longer layout. */
    remove: string[];
    /** Number of chunks now in use (0 for the bare layout). */
    count: number;
}

/**
 * Encode one logical value. `previousCount` is the number of chunks currently
 * stored for the key, so stale chunks can be removed after the write.
 */
export function encodeShardedValue(key: string, value: unknown, previousCount = 0, budget = SHARD_ITEM_BUDGET, id = newShardId()): EncodedShards {
    const stale = (from: number) => Array.from({ length: Math.max(0, previousCount - from) }, (_, i) => shardKey(key, from + i));
    if (value === undefined || syncItemBytes(key, value) <= budget) {
        return { items: { [key]: value }, remove: stale(0), count: 0 };
    }

    const slices = sliceJson(key, id, JSON.stringify(value), budget);
    const manifest: ShardManifest = { __sbShards: 1, id, count: slices.length };
    const items: Record<string, unknown> = { [key]: manifest };
    slices.forEach((data, index) => { items[shardKey(key, index)] = { id, data } satisfies ShardChunk; });
    return { items, remove: stale(slices.length), count: slices.length };
}

export type DecodedShards = { complete: true; value: unknown } | { complete: false };

/**
 * Decode a logical value from raw storage. Bare values are returned as-is.
 * A manifest whose chunks are missing, stale or corrupt yields `complete: false`.
 */
export function decodeShardedValue(key: string, raw: Readonly<Record<string, unknown>>): DecodedShards {
    const head = raw[key];
    if (!isShardManifest(head)) return { complete: true, value: head };

    let json = "";
    for (let index = 0; index < head.count; index++) {
        const chunk = raw[shardKey(key, index)] as Partial<ShardChunk> | undefined;
        if (!chunk || chunk.id !== head.id || typeof chunk.data !== "string") return { complete: false };
        json += chunk.data;
    }
    try {
        return { complete: true, value: JSON.parse(json) };
    } catch {
        return { complete: false };
    }
}

/** Number of chunks the stored manifest references (0 for bare values). */
export function storedShardCount(key: string, raw: Readonly<Record<string, unknown>>): number {
    const head = raw[key];
    let count = isShardManifest(head) ? head.count : 0;
    // Include orphans left by an interrupted cleanup.
    while (raw[shardKey(key, count)] !== undefined) count++;
    return count;
}
