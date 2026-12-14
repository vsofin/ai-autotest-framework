// Step keys of the test model: text slug and collision resolution.
//
// A Page-function key is the slug of the step or expectation text
// (`Open the login page` → `open-the-login-page`). An explicit `id:` label in
// the model overrides the key. Use it only where code references the key or
// where the text cannot be made unambiguous.
//
// The same text gets one key. Different texts with the same slug are
// disambiguated with `-2`, `-3` suffixes in table traversal order. The suffix
// depends on order: inserting a step above may renumber keys, so `id:` remains
// the stable reference for code. An `id:` label on one occurrence is an
// exception for that occurrence: the same text may then have two functions.
//
// Cyrillic transliteration data lives in `translit.json` so the source stays
// ASCII-only; projects written in other scripts can supply explicit `id:` keys.

import translitData from "./translit.json" with { type: "json" };

/// Lowercase Cyrillic letters → Latin, stored as Unicode code points so the
/// source tree stays ASCII-only. Keys are lowercased before lookup, so the
/// table contains only lowercase entries.
const TRANSLIT: Record<string, string> = Object.fromEntries(
    (translitData as Array<[number, string]>).map(([codePoint, latin]) => [
        String.fromCodePoint(codePoint),
        latin,
    ]),
);

/// Transliterate a string: `Open /mentor` → `open-mentor`.
/// Non-Latin characters other than transliterated letters and digits are
/// dropped by `slug`.
export function transliterate(text: string) {
    let out = "";
    for (const char of String(text ?? "").toLowerCase()) out += TRANSLIT[char] ?? char;
    return out;
}

/// Slug of step text: lowercase, Latin letters and digits, words joined by dashes.
///
/// `Open the login page` → `open-the-login-page`
/// `counter 1` → `counter-1`
export function slug(text: string) {
    return transliterate(text)
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

/// Page-function key for a model step or expectation: explicit `id`, else the text slug.
export function keyOf(
    entry: string | { id?: string | null; text?: string | null } | null | undefined,
): string {
    if (typeof entry === "string") return slug(entry);
    return entry?.id ?? slug(entry?.text ?? "");
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/// Does the `id:` label merely repeat the text slug or its suffixed form
/// (`slug-2`)? Such a label adds nothing: the key is derived from the text.
export function isRedundantId(text: string, id: string | null | undefined) {
    const base = slug(text);
    if (!base || !id) return false;
    return id === base || new RegExp(`^${escapeRegExp(base)}-\\d+$`).test(id);
}

/// Assign keys to the steps or expectations of one table.
///
/// `entries` are `{ text, override }` in traversal order. `override` is the
/// value of an `id:` label, if present. Returns `{ keys, problems }`: keys in
/// the same order and problem texts for `parse`.
///
/// The same text without a label gets one key. Different texts with one slug
/// get `-2`, `-3`; suffix order follows the first appearance of the text.
///
/// An `id:` label is an exception for one occurrence: that step gets its own
/// key and does not merge with identically named steps. Thus the same text can
/// describe two different checks.
export function resolveKeys(entries: Array<{ text: string; override?: string | null }>) {
    const problems: string[] = [];
    const owners = new Map<string, string>();
    const keyByText = new Map<string, string>();
    const keys: string[] = [];

    for (const entry of entries) {
        const { text, override } = entry;
        if (override) {
            const owner = owners.get(override);
            if (owner !== undefined && owner !== text) {
                problems.push(`key "${override}" is already used by another text`);
            }
            owners.set(override, text);
            keys.push(override);
            continue;
        }
        if (!keyByText.has(text)) {
            const base = slug(text);
            if (!base) {
                problems.push(`cannot derive a key from text "${text}": add an id: label`);
                keyByText.set(text, text);
                keys.push(text);
                continue;
            }
            let key = base;
            let number = 1;
            while (owners.has(key) && owners.get(key) !== text) {
                number += 1;
                key = `${base}-${number}`;
            }
            owners.set(key, text);
            keyByText.set(text, key);
        }
        const key = keyByText.get(text);
        if (key === undefined) throw new Error(`no key found for text "${text}"`);
        keys.push(key);
    }

    return { keys, problems };
}