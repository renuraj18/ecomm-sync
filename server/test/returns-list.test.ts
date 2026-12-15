import { describe, expect, it } from "vitest";
import { kindOf, lateDays, reasonOf, shapeReturn, stageOf, type ReturnRow } from "../src/returns-list.js";

const TODAY = "15-Dec-2026";

describe("returns list", () => {
  it("tells customer returns from courier returns", () => {
    expect(kindOf("Customer return (Have size / fit related issues)")).toBe("customer");
    expect(kindOf("Courier return (RTO)")).toBe("rto");
    expect(kindOf(null)).toBe("other");
  });

  it("puts reasons in a few words", () => {
    expect(reasonOf("Customer return (Received wrong product (different color / size / product))")).toBe("Received wrong product");
    expect(reasonOf("Customer return (AMZ-PG-APP-STYLE)")).toBe("Didn't like the style");
    expect(reasonOf("Customer return (CR-QUALITY_UNACCEPTABLE)")).toBe("Quality not good");
    expect(reasonOf("Customer return (SOME_NEW_CODE)")).toBe("SOME_NEW_CODE");
    expect(reasonOf("Customer return")).toBeNull();
    expect(reasonOf("Courier return (RTO)")).toBe("Not delivered");
    expect(reasonOf(null)).toBeNull();
  });

  it("puts each status in a stage", () => {
    expect(stageOf("Return in transit")).toBe("coming");
    expect(stageOf("Return requested")).toBe("coming");
    expect(stageOf("Returned")).toBe("back");
    expect(stageOf("Return lost")).toBe("lost");
    expect(stageOf("Claim open")).toBe("lost");
  });

  it("counts a return late after its expected day, or long after it was raised", () => {
    expect(lateDays({ status: "Return in transit", expected_date: "12-Dec-2026", raised_date: null }, TODAY)).toBe(3);
    expect(lateDays({ status: "Return in transit", expected_date: "08-Jan-2027", raised_date: "01-Nov-2026" }, TODAY)).toBeNull();
    expect(lateDays({ status: "Return requested", expected_date: null, raised_date: "24-Nov-2026" }, TODAY)).toBe(21);
    expect(lateDays({ status: "Return requested", expected_date: null, raised_date: "05-Dec-2026" }, TODAY)).toBeNull();
    expect(lateDays({ status: "Returned", expected_date: "01-Dec-2026", raised_date: null }, TODAY)).toBeNull();
  });

  it("adds up the charge, and keeps it empty when the site gave none", () => {
    const row: ReturnRow = {
      platform: "Meesho", firm: "F", sub_order_id: "1", sku: "S", product: null, size: "M", qty: 1, status: "Returned",
      return_type: "Customer return (Have size / fit related issues)", value: 650, courier_return_charge: null, customer_return_charge: 157,
      courier: "Valmo", awb: "VLR1", image: null, master: null, claim_status: null, raised_date: "30-Nov-2026", expected_date: null, received_date: "08-Dec-2026",
      received_at: null, received_by: null, note: null, tags: "[\"Damaged\"]", note_by: null,
    };
    expect(shapeReturn(row, TODAY)).toMatchObject({ tags: ["Damaged"], kind: "customer", reason: "Have size / fit related issues", stage: "back", late: null, charge: 157 });
    expect(shapeReturn({ ...row, customer_return_charge: null }, TODAY).charge).toBeNull();
    expect(shapeReturn({ ...row, return_type: "Courier return (RTO)", customer_return_charge: null, courier_return_charge: 0 }, TODAY).charge).toBe(0);
  });
});
