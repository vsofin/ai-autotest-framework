// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: guest | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/search.query";
import { actions as graphActions, checks as graphChecks } from "../pages/guest_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("search.query", () => {
    test("search.query.tc1 [guest]: Search by a product name", { tag: ["@search.query","@SHOP-SEARCH-01","@smoke"] }, async ({ page, guest, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Search");
        await allure.label("story", "SHOP-SEARCH-01");
        await allure.label("tc", "search.query.tc1 [guest]");
        enterCase("search.query.tc1 [guest]");
        const data = {
            segments: [
                {
                    name: "search.query.tc1",
                    steps: [
                        {
                            text: "open the Search section in the main menu",
                            id: "open-menu-search",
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
                                    text: "the search results show the found product",
                                },
                            ],
                        },
                    ],
                    actions: new Map([...graphActions, ...tableActions0]),
                    checks: new Map([...graphChecks, ...tableChecks0]),
                },
            ],
        };
        await open(guest.page ?? guest, "/");
        try {
            await runCase({ steps: data.segments[0]?.steps ?? [] }, { actions: data.segments[0]?.actions ?? actions, checks: data.segments[0]?.checks ?? checks, page: guest.page ?? guest, basePage: page, guest, customer, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

    test("search.query.tc1 [customer]: Search by a product name", { tag: ["@search.query","@SHOP-SEARCH-01","@smoke"] }, async ({ page, guest, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Search");
        await allure.label("story", "SHOP-SEARCH-01");
        await allure.label("tc", "search.query.tc1 [customer]");
        enterCase("search.query.tc1 [customer]");
        const data = {
            segments: [
                {
                    name: "search.query.tc1",
                    steps: [
                        {
                            text: "open the Search section in the main menu",
                            id: "open-menu-search",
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
                                    text: "the search results show the found product",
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
            await runCase({ steps: data.segments[0]?.steps ?? [] }, { actions: data.segments[0]?.actions ?? actions, checks: data.segments[0]?.checks ?? checks, page: customer.page ?? customer, basePage: page, guest, customer, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
