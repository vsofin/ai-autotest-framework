// Shared CLI utilities: parsing `--flag` and `--name=value`.

export type CliOptionValue = string | boolean;
export type CliOptions = Map<string, CliOptionValue>;

/// Parse `--flag` and `--name=value` arguments into an options map.
export function parseCliOptions(argv: readonly string[]): CliOptions {
    const options: CliOptions = new Map();
    for (const arg of argv) {
        const match = /^--([^=]+)(?:=(.*))?$/.exec(arg);
        if (match) options.set(match[1], match[2] ?? true);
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