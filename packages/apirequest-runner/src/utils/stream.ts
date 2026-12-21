import {
  parseSseEvents,
  workbenchLimit,
  type CaseStream,
} from "@apirequest/data";
import axios from "axios";
import type { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import WebSocket from "ws";
import type { RequestConfig } from "../interfaces/request";

// Dispatch only complete events, even when a separator spans TCP chunks.
// Returning from the async iterator destroys the HTTP stream immediately.
export async function readSseResponse(
  stream: Readable,
  status: number,
  rule: Extract<CaseStream, { type: "sse" }>
) {
  // HTTP errors have a regular response body, not an event to wait for.
  if (status < 200 || status >= 300) return buffer(stream);

  const chunks: Buffer[] = [];
  let occurrence = 0;
  let lineLength = 0;
  let afterCR = false;
  const history: Buffer[] = [];
  for await (const chunk of stream) {
    const bytes: Buffer = chunk;
    let start = 0;
    for (let i = 0; i < bytes.length; i++) {
      const ch = bytes[i];
      if (afterCR && ch === 10) {
        afterCR = false;
        if (i === 0 && !chunks.length) {
          history.push(bytes.subarray(0, 1));
          start = 1;
        }
        continue;
      }
      afterCR = ch === 13;
      if (ch !== 10 && ch !== 13) {
        lineLength++;
        continue;
      }
      if (lineLength === 0) {
        const end = i + (ch === 13 && bytes[i + 1] === 10 ? 2 : 1);
        chunks.push(bytes.subarray(start, end));
        const block = Buffer.concat(chunks);
        chunks.length = 0;
        const event = parseSseEvents(block.toString("utf8"))[0];
        history.push(block);
        if (event?.event === rule.event && ++occurrence === rule.occurrence)
          return Buffer.concat(history);
        start = end;
      }
      lineLength = 0;
    }
    if (start < bytes.length) chunks.push(bytes.subarray(start));
  }
  throw new Error("SSE stream ended before the requested event");
}

export function openSocket(
  config: RequestConfig,
  rule: Extract<CaseStream, { type: "websocket" }>,
  signal?: AbortSignal
) {
  const url = new URL(axios.getUri(config));
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol === "http:") url.protocol = "ws:";
  if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Invalid WebSocket URL");
  if (!signal) throw new Error("WebSocket cases require an execution deadline");
  signal.throwIfAborted();
  return new Promise<{
    data: Buffer;
    status: number;
    statusText: string;
    headers: Record<string, string | string[] | undefined>;
    config: RequestConfig;
  }>((resolve, reject) => {
    const limit = workbenchLimit("socketMessageKiB") * 1024;
    const socket = new WebSocket(url, rule.protocols, {
      headers: Object.fromEntries(
        Object.entries(config.headers ?? {}).filter(
          ([key]) =>
            !/^(?:content-length|transfer-encoding|connection|upgrade|sec-websocket-.*)$/i.test(
              key
            )
        )
      ),
      perMessageDeflate: false,
      maxPayload: limit,
    });
    const messages: string[] = [];
    let headers = {};
    let index = 0;
    let closing = false;
    const fail = (cause: unknown) => {
      closing = true;
      reject(cause);
      socket.terminate();
    };
    const abort = () => fail(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    socket.once("upgrade", (response) => {
      headers = response.headers;
    });
    socket.once("unexpected-response", async (_, response) => {
      // ws delegates the entire non-upgrade HTTP response to this listener.
      try {
        if (response.statusCode === undefined)
          throw new Error("Missing WebSocket handshake status");
        resolve({
          config,
          status: response.statusCode,
          statusText: response.statusMessage ?? "",
          headers: response.headers,
          data: await buffer(response),
        });
      } catch (error) {
        fail(error);
      } finally {
        signal.removeEventListener("abort", abort);
      }
    });
    socket.on("error", fail);
    const advance = () => {
      try {
        while (index < rule.steps.length) {
          const step = rule.steps[index];
          if (step.action === "receive") return;
          if (Buffer.byteLength(step.text) > limit)
            throw new Error("WebSocket message exceeds capacity");
          socket.send(step.text);
          index++;
        }
        closing = true;
        socket.close(1000);
      } catch (error) {
        fail(error);
      }
    };
    socket.once("open", advance);
    socket.on("message", (data, binary) => {
      if (closing) return;
      const bytes = Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.from(data as ArrayBuffer);
      messages.push(bytes.toString(binary ? "base64" : "utf8"));
      index++;
      advance();
    });
    socket.once("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (!closing || code !== 1000)
        return reject(new Error(`Unexpected WebSocket close (${code})`));
      resolve({
        config,
        status: 101,
        statusText: "Switching Protocols",
        headers,
        data: Buffer.from(JSON.stringify(messages)),
      });
    });
  });
}
