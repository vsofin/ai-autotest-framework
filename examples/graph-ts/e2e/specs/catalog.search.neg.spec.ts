// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: shop | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/catalog.search.neg";
import { actions as graphActions, checks as graphChecks } from "../pages/shop_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";
import { Data } from "ai-autotest-framework/runtime";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("catalog.search.neg", () => {
    test("catalog.search.neg.tc1: An empty search query shows a message", { tag: ["@catalog.search.neg","@SHOP-CATALOG-02"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Catalog");
        await allure.label("story", "SHOP-CATALOG-02");
        await allure.label("tc", "catalog.search.neg.tc1");
        enterCase("catalog.search.neg.tc1");
        const data = {
            segments: [
                {
                    name: "catalog.search.neg.tc1",
                    steps: [
                        {
                            text: "open the Catalog section in the main menu",
                            id: "open-menu-catalog",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "submit the search without a query",
                            data: null,
                            expects: [
                                {
                                    text: "the empty query message is visible",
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

    test("catalog.search.neg.tc2: A 41 character name is rejected", { tag: ["@catalog.search.neg","@SHOP-CATALOG-03"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Catalog");
        await allure.label("story", "SHOP-CATALOG-03");
        await allure.label("tc", "catalog.search.neg.tc2");
        enterCase("catalog.search.neg.tc2");
        const data = {
            segments: [
                {
                    name: "catalog.search.neg.tc2",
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
                            data: Data.text(41),
                            expects: [
                            ],
                        },
                        {
                            text: "submit the search",
                            data: null,
                            expects: [
                                {
                                    text: "the name length error is visible",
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
