/**
 * Written guidance the agents receive for each kind of surface: what it is,
 * what a person using it sees, and what is worth looking at when it changes.
 * It limits no tool, sets no requirement and gates nothing. Every agent keeps
 * every tool on every repo; this is only something to read.
 */
import type { Surface, SurfaceKind } from "./surfaces.js";

export const SURFACE_GUIDANCE: Readonly<Record<Exclude<SurfaceKind, "other">, string>> = {
  web_page:
    "A page in a browser. A person sees the rendered page at the width of their window, scrolls it, and clicks, types and tabs through it. When it changes, look at the whole page at the sizes the repo's own breakpoints use, at what is empty or cut off, at text that is hard to read, at focus and keyboard use, and at how it looks next to an existing page of the same product.",
  mobile_screen:
    "A screen in a phone or tablet app. A person sees one screen at a time at their device's size, touches and swipes it, and rotates it. When it changes, look at the screen at the device sizes the repo targets, at touch targets, at text that is clipped or too small, at the keyboard covering a field, and at how it sits next to an existing screen.",
  desktop_window:
    "A window in a desktop app. A person sees the window at the size they leave it, resizes it, and uses the mouse, keyboard and menus. When it changes, look at the window when it is small and when it is large, at menus and shortcuts, at what happens when it is resized, and at how it sits next to an existing window.",
  terminal_session:
    "A session in a terminal, either a command that prints and exits or a full-screen interface. A person sees text in a grid of columns, in their own colours, with no mouse to rely on. When it changes, look at the exact output as printed, at lines that wrap or are cut at a narrow width, at colour and its absence, at the help text, at exit codes and error messages, and at how it sits next to an existing command.",
  generated_document:
    "A document the product produces, such as a PDF, a spreadsheet or a typeset file. A person opens it in a viewer, reads it, and may print it. When it changes, open the produced file itself, look at page breaks, tables that run off the page, fonts, missing data and long values, and compare it with an earlier output.",
  api_only:
    "An interface used by other programs and no screen. A person meets it through the requests and responses their code makes. When it changes, look at the request and response as sent, at status codes, error bodies, field names and types that existing callers depend on, and at behaviour on empty and unexpected input.",
  none:
    "Nothing a person looks at. When it changes, there is no picture to take; say so plainly, and look at the behaviour through whatever the change touches, such as tests, logs or the data produced.",
};

/** The guidance for one surface; an `other` surface brings its own sentence. */
export function guidanceFor(surface: Pick<Surface, "kind" | "description">): string {
  if (surface.kind === "other") {
    return surface.description ?? "A surface of a kind the factory has no written guidance for. Look at it the way the person who uses it would.";
  }
  return SURFACE_GUIDANCE[surface.kind];
}

/** The guidance for a whole profile, one paragraph per surface, for an agent's briefing. */
export function guidanceForProfile(surfaces: readonly Surface[]): string {
  if (surfaces.length === 0) return guidanceFor({ kind: "none" });
  return surfaces.map((s) => `${s.name} (${s.kind.replace(/_/g, " ")}): ${guidanceFor(s)}`).join("\n\n");
}
