import assert from "node:assert/strict";
import { test } from "node:test";
import { FREE_SHIPPING_FROM, SHIPPING, shipping } from "../src/shipping.js";

test("large orders ship for free", () => assert.equal(shipping(FREE_SHIPPING_FROM), 0));
test("small orders pay for shipping", () => assert.equal(shipping(FREE_SHIPPING_FROM - 1), SHIPPING));
