import { describe, expect, it } from "vitest";
import { extract } from "../src/extract.js";

const PAGE = "https://sellercentral.amazon.in/orders-v3/order/407-1234567-1234567";

describe("Amazon order page tracking number", () => {
  it("takes the tracking number from the first package", () => {
    const body = { order: { amazonOrderId: "407-1234567-1234567", packages: [{ TrackingId: "376000000001" }] } };
    const { patches } = extract(body, PAGE);
    expect(patches).toEqual([{ platform: "Amazon", subOrderId: "407-1234567-1234567", awb: "376000000001" }]);
  });

  it("gives nothing when the page has no package", () => {
    const body = { order: { amazonOrderId: "407-1234567-1234567", packages: [] } };
    expect(extract(body, PAGE).patches).toEqual([]);
  });
});
