// Injected into the browser bundle before any Solana code runs.
import { Buffer } from "buffer";
globalThis.Buffer = globalThis.Buffer || Buffer;
export { Buffer };
export const process = globalThis.process || { env: {}, browser: true, version: "", versions: {} };
