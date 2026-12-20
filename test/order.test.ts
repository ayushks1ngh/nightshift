import { describe, expect, it } from "vitest";
import { byCodeUnit } from "../src/order.js";

describe("byCodeUnit", () => {
  it("sorts like a bare sort, by UTF-16 code unit and not by locale", () => {
    const paths = ["tests/b.py", "tests/Z.py", "tests/a.py", "tests/_x.py", "tests/é.py", "tests/a.py"];
    expect([...paths].sort(byCodeUnit)).toEqual(["tests/Z.py", "tests/_x.py", "tests/a.py", "tests/a.py", "tests/b.py", "tests/é.py"]);
    expect(byCodeUnit("a", "a")).toBe(0);
  });
});
