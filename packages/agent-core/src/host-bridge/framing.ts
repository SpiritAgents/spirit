import { Buffer } from "node:buffer";

import { describeError } from "../errors.js";
import type {
  JsonRpcErrorResponse,
  JsonRpcMessage,
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcSuccessResponse,
} from "./protocol.js";

type Handler = (params: unknown, method: string) => Promise<unknown> | unknown;

const EMPTY_BUFFER = Buffer.alloc(0);

export class JsonRpcPeer {
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly handlers = new Map<string, Handler>();
  private readonly pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();
  private nextId = 1;
  private chunks: Buffer[] = [];
  private chunkHead = 0;
  private headOffset = 0;
  private bufferedBytes = 0;
  private expectedBodyLength: number | undefined;

  constructor(input: NodeJS.ReadableStream, output: NodeJS.WritableStream) {
    this.input = input;
    this.output = output;
  }

  start(): void {
    this.input.on("data", (chunk: Buffer | string) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      this.onData(bytes);
    });

    this.input.on("end", () => {
      this.resetBuffer();
      for (const [id, pending] of this.pending) {
        pending.reject(
          new Error(`JSON-RPC connection closed before a response to request ${id} was received.`),
        );
      }
      this.pending.clear();
    });
  }

  on(method: string, handler: Handler): void {
    this.handlers.set(method, handler);
  }

  async call<T>(method: string, params?: unknown): Promise<T> {
    const id = this.nextId;
    this.nextId += 1;

    const payload: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
    });

    this.writeMessage(payload);
    return promise;
  }

  notify(method: string, params?: unknown): void {
    const payload: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    };

    this.writeMessage(payload);
  }

  private onData(chunk: Buffer): void {
    if (chunk.length === 0) {
      return;
    }

    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;

    while (true) {
      if (this.expectedBodyLength === undefined) {
        const headerEnd = this.findHeaderEndOffset();
        if (headerEnd < 0) {
          return;
        }

        const headerText = this.consumeUtf8(headerEnd);
        this.skipBytes(4);
        const contentLength = this.parseContentLength(headerText);
        if (contentLength === undefined) {
          throw new Error(`JSON-RPC framing missing Content-Length: ${headerText}`);
        }
        this.expectedBodyLength = contentLength;
      }

      if (this.bufferedBytes < this.expectedBodyLength) {
        return;
      }

      const bodyLength = this.expectedBodyLength;
      this.expectedBodyLength = undefined;
      const body = this.consumeUtf8(bodyLength);
      const message = JSON.parse(body) as JsonRpcMessage;
      void this.handleMessage(message);
    }
  }

  private findHeaderEndOffset(): number {
    const first = this.chunks[this.chunkHead];
    if (!first) {
      return -1;
    }

    const inFirst = first.indexOf("\r\n\r\n", this.headOffset);
    if (inFirst >= 0) {
      return inFirst - this.headOffset;
    }

    if (this.chunkHead + 1 >= this.chunks.length) {
      return -1;
    }

    // \r\n\r\n was not inside the first chunk, so any match spanning chunk boundaries must
    // start within its last 3 bytes or in a subsequent chunk.
    let matched = 0;
    let offset = Math.max(0, first.length - this.headOffset - 3);
    const firstScanStart = this.headOffset + offset;
    for (let ci = this.chunkHead; ci < this.chunks.length; ci += 1) {
      const buf = this.chunks[ci]!;
      const start = ci === this.chunkHead ? firstScanStart : 0;
      for (let i = start; i < buf.length; i += 1) {
        const byte = buf[i]!;
        if (
          (matched === 0 && byte === 13) ||
          (matched === 1 && byte === 10) ||
          (matched === 2 && byte === 13) ||
          (matched === 3 && byte === 10)
        ) {
          matched += 1;
          if (matched === 4) {
            return offset - 3;
          }
        } else {
          matched = byte === 13 ? 1 : 0;
        }
        offset += 1;
      }
    }

    return -1;
  }

  private consumeUtf8(byteLength: number): string {
    if (byteLength === 0) {
      return "";
    }

    const first = this.chunks[this.chunkHead]!;
    const availableInFirst = first.length - this.headOffset;
    if (availableInFirst >= byteLength) {
      const text = first.toString("utf8", this.headOffset, this.headOffset + byteLength);
      this.advanceHead(byteLength);
      return text;
    }

    const combined = Buffer.allocUnsafe(byteLength);
    let remaining = byteLength;
    let targetOffset = 0;
    while (remaining > 0) {
      const current = this.chunks[this.chunkHead]!;
      const available = current.length - this.headOffset;
      const toCopy = Math.min(available, remaining);
      current.copy(combined, targetOffset, this.headOffset, this.headOffset + toCopy);
      targetOffset += toCopy;
      remaining -= toCopy;
      this.advanceHead(toCopy);
    }
    return combined.toString("utf8");
  }

  private skipBytes(byteLength: number): void {
    let remaining = byteLength;
    while (remaining > 0) {
      const current = this.chunks[this.chunkHead]!;
      const available = current.length - this.headOffset;
      const step = Math.min(available, remaining);
      remaining -= step;
      this.advanceHead(step);
    }
  }

  private advanceHead(bytes: number): void {
    this.bufferedBytes -= bytes;
    if (this.bufferedBytes === 0) {
      this.chunks = [];
      this.chunkHead = 0;
      this.headOffset = 0;
      return;
    }

    const current = this.chunks[this.chunkHead]!;
    this.headOffset += bytes;
    if (this.headOffset >= current.length) {
      // Drop reference immediately so consumed slabs are eligible for GC.
      this.chunks[this.chunkHead] = EMPTY_BUFFER;
      this.chunkHead += 1;
      this.headOffset = 0;
      if (this.chunkHead >= 32 && this.chunkHead * 2 >= this.chunks.length) {
        this.chunks = this.chunks.slice(this.chunkHead);
        this.chunkHead = 0;
      }
    }
  }

  private resetBuffer(): void {
    this.chunks = [];
    this.chunkHead = 0;
    this.headOffset = 0;
    this.bufferedBytes = 0;
    this.expectedBodyLength = undefined;
  }

  private parseContentLength(headerText: string): number | undefined {
    for (const line of headerText.split("\r\n")) {
      const [name, value] = line.split(":", 2);
      if (name?.trim().toLowerCase() !== "content-length") {
        continue;
      }

      const parsed = Number.parseInt(value?.trim() ?? "", 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return parsed;
      }
    }

    return undefined;
  }

  private async handleMessage(message: JsonRpcMessage): Promise<void> {
    if ("method" in message) {
      await this.handleRequest(message);
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }

    this.pending.delete(message.id);
    if ("error" in message) {
      pending.reject(new Error(message.error.message));
      return;
    }

    pending.resolve(message.result);
  }

  private async handleRequest(message: JsonRpcRequest | JsonRpcNotification): Promise<void> {
    const handler = this.handlers.get(message.method);
    if (!handler) {
      if ("id" in message) {
        this.writeMessage({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32601,
            message: `Unknown JSON-RPC method: ${message.method}`,
          },
        } satisfies JsonRpcErrorResponse);
      }
      return;
    }

    try {
      const result = await handler(message.params, message.method);
      if ("id" in message) {
        this.writeMessage({
          jsonrpc: "2.0",
          id: message.id,
          result: result ?? null,
        } satisfies JsonRpcSuccessResponse);
      }
    } catch (error) {
      if ("id" in message) {
        this.writeMessage({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32000,
            message: describeError(error),
          },
        } satisfies JsonRpcErrorResponse);
      }
    }
  }

  private writeMessage(message: JsonRpcMessage): void {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8");
    this.output.write(header);
    this.output.write(body);
  }
}
