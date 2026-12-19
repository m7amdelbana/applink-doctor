import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MAX_SIZE = 5_000_000;
const PROBLEMS = {
  ENOTFOUND: "the domain doesn't exist",
  EAI_AGAIN: "the domain couldn't be looked up",
  ECONNREFUSED: "the server refused the connection",
  ECONNRESET: "the server closed the connection",
  CERT_HAS_EXPIRED: "the HTTPS certificate has expired",
  DEPTH_ZERO_SELF_SIGNED_CERT: "the HTTPS certificate is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "the HTTPS certificate is self-signed",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "the HTTPS certificate chain is incomplete",
  ERR_TLS_CERT_ALTNAME_INVALID: "the HTTPS certificate is for another domain",
  UND_ERR_CONNECT_TIMEOUT: "the server took too long to answer",
};

/** Downloads one file without following redirects. */
export async function download(url, { fetch = globalThis.fetch, timeout = 10_000 } = {}) {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
      headers: { "user-agent": "applink-doctor", accept: "application/json, */*" },
    });
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > MAX_SIZE) break;
      chunks.push(chunk);
    }
    return {
      url,
      status: response.status,
      type: response.headers.get("content-type") ?? "",
      location: response.headers.get("location"),
      body: Buffer.concat(chunks).toString("utf8"),
      size,
    };
  } catch (error) {
    const code = error.cause?.code ?? error.code;
    const problem = error.name === "TimeoutError" ? PROBLEMS.UND_ERR_CONNECT_TIMEOUT : PROBLEMS[code];
    return { url, error: problem ?? `the request failed (${code ?? error.message})` };
  }
}

/** Reads a file from a folder instead of a server, to check it before it's deployed. */
export function readLocal(folder, name) {
  const path = [join(folder, name), join(folder, ".well-known", name)].find((candidate) => existsSync(candidate));
  if (!path) return { url: join(folder, name), status: 404, local: true };
  const body = readFileSync(path, "utf8");
  return { url: path, status: 200, local: true, body, size: Buffer.byteLength(body) };
}
