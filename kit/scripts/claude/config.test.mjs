import { describe, it } from "node:test";
import { hostname } from "node:os";
import { expect } from "../lib/expect.mjs";
import { machine } from "./config.mjs";

describe("machine()", () => {
  it("uses the friendly name from harness.json, matched case-insensitively", () => {
    // Same lookup as machine(): COMPUTERNAME on Windows, hostname elsewhere (CI runs on Linux).
    const host = process.env.COMPUTERNAME || hostname();
    const m = machine({ machines: { [host.toLowerCase()]: "เครื่อง Ducker" } });
    expect(m).toMatchObject({ label: "เครื่อง Ducker", slug: "ducker" });
  });
  it("falls back to the hostname for an unknown machine", () => {
    const m = machine({ machines: {} });
    expect(m.label).toContain("เครื่อง ");
    expect(m.slug).toMatch(/^[a-z0-9-]+$/);
  });
});
