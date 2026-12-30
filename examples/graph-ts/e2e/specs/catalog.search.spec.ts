// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: shop | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/catalog.search";
import { actions as graphActions, checks as graphChecks } from "../pages/shop_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("catalog.search", () => {
    test("catalog.search.tc1: Search by a product name", { tag: ["@catalog.search","@SHOP-CATALOG-01","@smoke"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Catalog");
        await allure.label("story", "SHOP-CATALOG-01");
        await allure.label("tc", "catalog.search.tc1");
        enterCase("catalog.search.tc1");
        const data = {
            segments: [
                {
                    name: "catalog.search.tc1",
                    steps: [
                        {
                            text: "open the Catalog section in the main menu",
                            id: "open-menu-catalog",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "fill the search field",
                            data: "Keyboard",
                            expects: [
                            ],
                        },
                        {
                            text: "submit the search",
                            data: null,
                            expects: [
                                {
                                    text: "the product list shows the found product",
                                },
                            ],
                        },
                    ],
                    actions: new Map([...graphActions, ...tableActions0]),
                    checks: new Map([...graphChecks, ...tableChecks0]),
                },
            ],
        };
        await open(customer.page ?? customer, "/");
        try {
            await runCase({ steps: data.segments[0]?.steps ?? [] }, { actions: data.segments[0]?.actions ?? actions, checks: data.segments[0]?.checks ?? checks, page: customer.page ?? customer, basePage: page, customer, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
