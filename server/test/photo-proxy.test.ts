import { describe, expect, it } from "vitest";
import { photoResponse } from "../src/images.js";

describe("photo proxy", () => {
  it("refuses links that are not https photo-host links, without fetching them", async () => {
    await expect(photoResponse("https://evil.example.com/a.jpg")).rejects.toThrow("not a product photo link");
    await expect(photoResponse("http://images.meesho.com/a.jpg")).rejects.toThrow("not a product photo link");
    await expect(photoResponse(null)).rejects.toThrow("not a product photo link");
  });
});
