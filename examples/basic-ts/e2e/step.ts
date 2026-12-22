// Minimal case runner used by the generated specs.
// The framework runner creates Allure steps when the spec passes `step`.

import { NotImplemented, runCase as runCaseCore, type CaseData, type RunCaseContext } from "../../../typescript/src/step.js";

export { NotImplemented, type CaseData, type RunCaseContext };

export async function runCase(data: CaseData, context: RunCaseContext): Promise<void> {
    return runCaseCore(data, context);
}
