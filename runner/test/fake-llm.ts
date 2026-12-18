import { createServer, type IncomingMessage, type Server } from "node:http";

export interface FakeRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

export interface FakeLlm {
  readonly port: number;
  readonly requests: FakeRequest[];
  readonly close: () => Promise<void>;
}

/**
 * A stand-in for a model service that speaks the three wire protocols the factory's proxy counts (OpenAI Responses,
 * OpenAI Chat Completions and Gemini), answering every call with the same words and a fixed usage.
 */
export async function startFakeLlm(reply = "hello from the fake model"): Promise<FakeLlm> {
  const requests: FakeRequest[] = [];
  const server: Server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      const url = req.url ?? "";
      let parsed: Record<string, unknown> = {};
      try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { /* not JSON */ }
      if (/\/responses$/.test(url)) {
        const ev = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
        const message = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: reply, annotations: [] }] };
        const response = { id: "resp_1", object: "response", status: "completed", model: parsed["model"], output: [message], usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 10 }, total_tokens: 1050 } };
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(ev("response.created", { response: { ...response, status: "in_progress", output: [], usage: null } }));
        res.write(ev("response.output_item.added", { output_index: 0, item: { ...message, status: "in_progress", content: [] } }));
        res.write(ev("response.content_part.added", { item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }));
        res.write(ev("response.output_text.delta", { item_id: "msg_1", output_index: 0, content_index: 0, delta: reply }));
        res.write(ev("response.output_text.done", { item_id: "msg_1", output_index: 0, content_index: 0, text: reply }));
        res.write(ev("response.content_part.done", { item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text: reply, annotations: [] } }));
        res.write(ev("response.output_item.done", { output_index: 0, item: message }));
        res.write(ev("response.completed", { response }));
        res.end();
      } else if (/\/chat\/completions$/.test(url)) {
        const usage = { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 400 }, completion_tokens: 50, total_tokens: 1050 };
        const base = { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: parsed["model"] };
        if (parsed["stream"] === true) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: reply } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
          // Real services send usage only when the request asked for it.
          if ((parsed["stream_options"] as { include_usage?: boolean } | undefined)?.include_usage === true) res.write(`data: ${JSON.stringify({ ...base, choices: [], usage })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }], usage }));
        }
      } else if (/:streamGenerateContent/.test(url)) {
        // Gemini's real shape: each event is `data: {json}` ended by \r\n\r\n; usage rides on the last chunk.
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: reply }] }, index: 0 }], modelVersion: "gemini-fake" })}\r\n\r\n`);
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "" }] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 400, candidatesTokenCount: 50, thoughtsTokenCount: 10, totalTokenCount: 1060 }, modelVersion: "gemini-fake" })}\r\n\r\n`);
        res.end();
      } else if (/:generateContent/.test(url)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: reply }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 50 } }));
      } else {
        res.writeHead(404, { "content-type": "application/json" });
        res.end("{}");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  return {
    port: typeof addr === "object" && addr !== null ? addr.port : 0,
    requests,
    close: async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); },
  };
}
