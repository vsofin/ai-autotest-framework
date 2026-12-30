// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: shop | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/product.view";
import { actions as graphActions, checks as graphChecks } from "../pages/shop_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("product.view", () => {
    test("product.view.tc1: Open a product from the catalog", { tag: ["@product.view","@SHOP-PRODUCT-01","@SHOP-PRODUCT-04","@smoke"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Product");
        await allure.label("story", "SHOP-PRODUCT-01");
        await allure.label("story", "SHOP-PRODUCT-04");
        await allure.label("tc", "product.view.tc1");
        enterCase("product.view.tc1");
        const data = {
            segments: [
                {
                    name: "product.view.tc1",
                    steps: [
                        {
                            text: "open the Catalog section in the main menu",
                            id: "open-menu-catalog",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "open the first product",
                            data: null,
                            expects: [
                                {
                                    text: "the product title is visible",
                                },
                                {
                                    text: "the product price is visible",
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

    test("product.view.tc2: Open a product from the cart", { tag: ["@product.view","@SHOP-PRODUCT-03"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Product");
        await allure.label("story", "SHOP-PRODUCT-03");
        await allure.label("tc", "product.view.tc2");
        enterCase("product.view.tc2");
        const data = {
            segments: [
                {
                    name: "product.view.tc2",
                    steps: [
                        {
                            text: "open the Cart section in the main menu",
                            id: "open-menu-cart",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "open the product from the cart",
                            data: null,
                            expects: [
                                {
                                    text: "the product title is visible",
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
