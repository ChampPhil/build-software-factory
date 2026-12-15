import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_INSTALL_COMMAND, copyText, SETUP_REQUEST, SKILL_INSTALL_COMMAND } from "../lib/install";

/**
 * The install command is shown on the landing page, in the empty-factory note,
 * and in the README and Setup doc. These hold the pieces that can be checked
 * without a browser: which copy mechanism is tried, and that the words a person
 * is told to type are the same everywhere.
 */
const repo = join(__dirname, "..", "..");
const read = (p: string): string => readFileSync(join(repo, p), "utf8");

describe("copying the install command", () => {
  it("uses the modern clipboard when it works, and does not touch the old route", async () => {
    const written: string[] = [];
    let legacyCalled = false;
    const out = await copyText("npx x", {
      clipboard: { writeText: (t) => { written.push(t); return Promise.resolve(); } },
      legacy: () => { legacyCalled = true; return true; },
    });
    expect(out).toBe("copied");
    expect(written).toEqual(["npx x"]);
    expect(legacyCalled).toBe(false);
  });

  it("falls back to the old route when the modern clipboard refuses", async () => {
    const out = await copyText("npx x", {
      clipboard: { writeText: () => Promise.reject(new Error("denied")) },
      legacy: (t) => t === "npx x",
    });
    expect(out).toBe("copied");
  });

  it("falls back when there is no modern clipboard at all", async () => {
    expect(await copyText("a", { legacy: () => true })).toBe("copied");
  });

  it("says it failed, rather than that it copied, when nothing worked", async () => {
    expect(await copyText("a", {})).toBe("failed");
    expect(await copyText("a", { legacy: () => false })).toBe("failed");
    expect(
      await copyText("a", {
        clipboard: { writeText: () => Promise.reject(new Error("denied")) },
        legacy: () => { throw new Error("no execCommand"); },
      }),
    ).toBe("failed");
  });
});

describe("the words a person is told to use", () => {
  it("install the CLI and thin skill cleanly, not into the repository being set up", () => {
    expect(CLI_INSTALL_COMMAND).toBe("npx build-software-factory init");
    expect(SKILL_INSTALL_COMMAND).toBe("npx skills add ChampPhil/build-software-factory -g");
  });

  it("are the same in the README and the Setup doc", () => {
    for (const file of ["README.md", "docs/Setup.md"]) {
      expect(read(file), file).toContain(CLI_INSTALL_COMMAND);
      expect(read(file), file).toContain(SKILL_INSTALL_COMMAND);
    }
    expect(read("README.md")).toContain(SETUP_REQUEST.replace(/\.$/, ""));
  });

  it("no longer tell anyone to clone the repository to install", () => {
    const readme = read("README.md");
    expect(readme).not.toMatch(/git clone https:\/\/github\.com\/ChampPhil/);
    expect(readme).not.toMatch(/New-Item -ItemType Junction/);
  });

  it("are what the landing page's Set it up buttons show, not a link to the code host", () => {
    const landing = read("dashboard/components/landing.tsx");
    // Both Set it up controls are buttons that open the install dialog.
    expect(landing).not.toMatch(/<a [^>]*href=\{SETUP\}>\s*Set it up/);
    expect(landing.match(/setInstalling\(true\)/g)?.length).toBe(2);
    expect(read("dashboard/components/install-skill.tsx")).toContain("SKILL_INSTALL_COMMAND");
  });
});
