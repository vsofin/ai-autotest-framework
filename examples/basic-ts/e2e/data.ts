// Data generators for `Data.<name>(...)` cells in the model.

import { randomUUID } from "node:crypto";

export const Data = {
    email(prefix = "user"): string {
        return `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
    },
    uuid(): string {
        return randomUUID();
    },
    phone(): string {
        return `+1555${String(Math.floor(Math.random() * 10_000_000)).padStart(7, "0")}`;
    },
};