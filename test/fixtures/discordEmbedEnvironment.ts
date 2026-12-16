import { TextDecoder, TextEncoder } from "node:util";
import {
  ReadableStream,
  TransformStream,
  WritableStream,
} from "node:stream/web";

// discord.js loads undici, which expects web streams at import time.
Object.assign(globalThis, {
  TextEncoder: globalThis.TextEncoder || TextEncoder,
  TextDecoder: globalThis.TextDecoder || TextDecoder,
  ReadableStream: globalThis.ReadableStream || ReadableStream,
  WritableStream: globalThis.WritableStream || WritableStream,
  TransformStream: globalThis.TransformStream || TransformStream,
});

const undici = jest.requireActual<typeof import("undici")>("undici");
Object.assign(globalThis, {
  fetch: globalThis.fetch || undici.fetch,
  Headers: globalThis.Headers || undici.Headers,
  Request: globalThis.Request || undici.Request,
  Response: globalThis.Response || undici.Response,
});
