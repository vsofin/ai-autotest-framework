// Shared CLI utilities: parsing `--flag`, `--name=value` and `--name value`.

export type CliOptionValue = string | boolean;
export type CliOptions = Map<string, CliOptionValue>;

/// Flags that never take a separate value argument (`--json path` keeps `json` a flag).
const VALUELESS_FLAGS = new Set([
    "no-write",
    "text",
    "json",
    "no-verify",
    "static",
    "next",
    "check",
    "strict",
    "warnings-as-errors",
    "fix-standalone",
]);

/// Parse `--flag`, `--name=value` and `--name value` arguments into an options map.
export function parseCliOptions(argv: readonly string[]): CliOptions {
    const options: CliOptions = new Map();
    for (let index = 0; index < argv.length; index += 1) {
        const match = /^--([^=]+)(?:=(.*))?$/.exec(argv[index]);
        if (!match) continue;
        const name = match[1];
        const inline = match[2];
        if (inline !== undefined) {
            options.set(name, inline);
        } else if (
            !VALUELESS_FLAGS.has(name) &&
            index + 1 < argv.length &&
            !argv[index + 1].startsWith("--")
        ) {
            options.set(name, argv[index + 1]);
            index += 1;
        } else {
            options.set(name, true);
        }
    }
    return options;
}

/// String value of an option `--name=value`; a bare `--name` flag -> `undefined`.
export function optionString(options: CliOptions, name: string): string | undefined {
    const value = options.get(name);
    return typeof value === "string" ? value : undefined;
}

/// Boolean `--name` flag (strictly without `=value`).
export function optionFlag(options: CliOptions, name: string): boolean {
    return options.get(name) === true;
}