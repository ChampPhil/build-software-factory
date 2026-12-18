/** Splits a server-sent-events stream into its events. Handles \r\n and \n, and a stream that ends without a blank line. */
export class SseParser {
  private buf = "";
  private readonly decoder = new TextDecoder();

  constructor(private readonly onEvent: (data: string, event: string | undefined) => void) {}

  push(chunk: Buffer): void {
    this.buf += this.decoder.decode(chunk, { stream: true });
    const parts = this.buf.split(/\r?\n\r?\n/);
    this.buf = parts.pop() ?? "";
    for (const p of parts) this.emit(p);
  }

  end(): void {
    if (this.buf.trim() !== "") this.emit(this.buf);
    this.buf = "";
  }

  private emit(raw: string): void {
    let event: string | undefined;
    const data: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length > 0) this.onEvent(data.join("\n"), event);
  }
}

export function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text) as unknown;
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
export const rec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function summarizeTool(name: string, input: unknown): string {
  if (input !== null && typeof input === "object") {
    const r = input as Record<string, unknown>;
    const detail =
      (typeof r["command"] === "string" && r["command"]) ||
      (typeof r["cmd"] === "string" && r["cmd"]) ||
      (typeof r["file_path"] === "string" && r["file_path"]) ||
      (typeof r["filePath"] === "string" && r["filePath"]) ||
      (typeof r["path"] === "string" && r["path"]) ||
      (typeof r["pattern"] === "string" && r["pattern"]) ||
      (typeof r["query"] === "string" && r["query"]) ||
      (typeof r["title"] === "string" && r["title"]) ||
      "";
    if (detail) return `${name}: ${detail.slice(0, 120)}`;
  }
  return name;
}

/** Parses a tool call's arguments, which arrive as a JSON string. A string that is not JSON stays as it is. */
export function parseArgs(text: string): unknown {
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
