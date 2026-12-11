import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultHowToUse, ensureHowToUse, HOW_TO_USE_PATH } from "../src/lib/how-to-use.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bsf-how-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const web = { app_url: "http://localhost:3000/", commands: { run: "npm start" } };
const tool = {
  commands: { run: null },
  use: { how_users_reach_it: "a command", ways: [{ name: "the command line", start: null, ready_when: null, reach: "./bin/tool --help", tools: ["a shell"], proof: "the printed output" }] },
};

describe("the page that says how to use the product", () => {
  it("tells a verifier how to see another setting, so it never has to say it cannot", () => {
    const text = defaultHowToUse(web);
    expect(text).toContain("sandbox restart --set NAME=value");
    expect(text).toContain("never a reason to leave such a promise unchecked");
    expect(text).toContain("Sign in");
  });
  it("fits a product that is not a web page, and names no stack or product", () => {
    const text = defaultHowToUse(tool);
    expect(text).toContain("the command line");
    expect(text).toContain("./bin/tool --help");
    expect(text).not.toContain("Sign in");
    expect(text).not.toContain("sandbox restart");
    expect(text).not.toMatch(/npm|python|next|waitlist/i);
  });
  it("is written when the repository has none, and kept out of commits", () => {
    const kept: string[] = [];
    expect(ensureHowToUse(root, web, (_r, p) => void kept.push(p))).toBe(true);
    expect(readFileSync(join(root, HOW_TO_USE_PATH), "utf8")).toContain("# How to use this product");
    expect(kept).toEqual([HOW_TO_USE_PATH]);
  });
  it("never touches a page the repository has", () => {
    mkdirSync(join(root, ".factory/sandbox"), { recursive: true });
    writeFileSync(join(root, HOW_TO_USE_PATH), "mine\n");
    expect(ensureHowToUse(root, web, () => {})).toBe(false);
    expect(readFileSync(join(root, HOW_TO_USE_PATH), "utf8")).toBe("mine\n");
    expect(existsSync(join(root, HOW_TO_USE_PATH))).toBe(true);
  });
});
