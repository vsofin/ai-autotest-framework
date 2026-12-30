// Comparison of text artifacts independent of line endings.
//
// The repository always uses LF (`.gitattributes`), but a Windows working copy
// with `core.autocrlf=true` may contain CRLF — an artifact must not appear stale
// because of that (the same check runs on Linux and Windows).

/// Normalizes line endings to LF: `\r\n` and a lone `\r` become `\n`.
export function normalizeEol(text: string): string {
    return text.replace(/\r\n?/g, "\n");
}

/// Code-point comparison for deterministic ordering shared with Python `sorted()`.
/// Unlike `localeCompare`, the result does not depend on the host locale.
export function compareCodePoints(a: string, b: string): number {
    if (a === b) return 0;
    const left = a[Symbol.iterator]();
    const right = b[Symbol.iterator]();
    for (;;) {
        const x = left.next();
        const y = right.next();
        if (x.done || y.done) return x.done ? (y.done ? 0 : -1) : 1;
        const xc = x.value.codePointAt(0) ?? 0;
        const yc = y.value.codePointAt(0) ?? 0;
        if (xc !== yc) return xc < yc ? -1 : 1;
    }
}

/// `true` if the file exists and its text matches the expected one regardless of CRLF/LF.
export function sameText(actual: string | null, expected: string): boolean {
    return actual !== null && normalizeEol(actual) === normalizeEol(expected);
}

function trimTrailingBlankLines(text: string): string {
    const lines = normalizeEol(text).split("\n");
    while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") lines.pop();
    return lines.join("\n");
}

/// Compare generated artifacts ignoring CRLF/LF and trailing blank lines (backlog M-03).
export function sameGeneratedText(actual: string | null, expected: string): boolean {
    return actual !== null && trimTrailingBlankLines(actual) === trimTrailingBlankLines(expected);
}

/// First line where the artifact diverges from the expected one: CI needs to know
/// what exactly changed, not just that it is "stale". An empty string means no divergence.
export function diffLine(actual: string | null, expected: string): string {
    if (actual === null) return "file is missing";
    const lines = (text: string) => {
        const list = normalizeEol(text).split("\n");
        // A trailing newline is not a separate line: otherwise the hint would
        // show an empty line instead of the real divergence.
        if (list[list.length - 1] === "") list.pop();
        return list;
    };
    const have = lines(actual);
    const want = lines(expected);
    const limit = Math.max(have.length, want.length);
    for (let index = 0; index < limit; index += 1) {
        if (have[index] === want[index]) continue;
        const left = index < have.length ? have[index] : "<end of file>";
        const right = index < want.length ? want[index] : "<end of file>";
        return `line ${index + 1}: file has ${left.trim()}, expected ${right.trim()}`;
    }
    return "";
}