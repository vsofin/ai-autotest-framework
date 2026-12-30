// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: shop | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/product.view.neg";
import { actions as graphActions, checks as graphChecks } from "../pages/shop_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("product.view.neg", () => {
    test("product.view.neg.tc1: An unknown product shows an error", { tag: ["@product.view.neg","@SHOP-PRODUCT-02"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Product");
        await allure.label("story", "SHOP-PRODUCT-02");
        await allure.label("tc", "product.view.neg.tc1");
        enterCase("product.view.neg.tc1");
        const data = {
            segments: [
                {
                    name: "product.view.neg.tc1",
                    steps: [
                        {
                            text: "open the Catalog section in the main menu",
                            id: "open-menu-catalog",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "open a product with an unknown id",
                            data: null,
                            expects: [
                                {
                                    text: "the not found error is visible",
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
