// Harness for cors.ts and rag-chunking.ts.
//
// The CORS decision is a yes or a no, so every rule is asserted in both
// directions: the same request must be ALLOWED when the headers are right and
// BLOCKED when they are not. A checker that only ever says "blocked, here is
// why" would pass a one-directional suite and be useless.
//
// The chunking arithmetic is asserted against counts worked by hand. The
// stride insight is the one that matters: 2000 tokens at 512 with 64 overlap is
// not 4 chunks, and a test that recorded whatever the function returned would
// never notice.

import { analyzeCors, SIMPLE_METHODS, SIMPLE_HEADERS, SAFELISTED_RESPONSE_HEADERS } from "./cors";
import { planChunking, chunkCount, embeddedTokens, EMBEDDING_MODELS, findEmbeddingModel } from "./rag-chunking";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

const cors = (o: Record<string, string | number | boolean>): AnalysisResult =>
  analyzeCors(Object.entries(o).map(([k, v]) => `${k}: ${v}`).join("\n"));
const allowed = (r: AnalysisResult): boolean => r.verdict.title.startsWith("Allowed");

// --- CORS: the simple, allowed case must be allowed --------------------------
{
  const r = cors({ origin: "https://app.example.com", method: "GET", "allow-origin": "*" });
  ok("a simple GET with a wildcard is allowed", allowed(r));
  silent("a simple GET", r, "CORS-PREFLIGHT");
  silent("a wildcard with no credentials", r, "CORS-WILDCARD-CREDENTIALS");
  silent("a wildcard", r, "CORS-NO-VARY-ORIGIN");
}

// --- what triggers a preflight ----------------------------------------------
ok("GET, HEAD and POST are simple", ["GET", "HEAD", "POST"].every((m) => SIMPLE_METHODS.has(m)));
ok("PUT is not", !SIMPLE_METHODS.has("PUT"));

fires("a PUT", cors({ method: "PUT", "allow-origin": "*", "allow-methods": "PUT" }), "CORS-PREFLIGHT");
fires("an Authorization header", cors({ method: "GET", "request-headers": "authorization", "allow-origin": "*", "allow-headers": "authorization" }), "CORS-PREFLIGHT");
fires("a JSON content type", cors({ method: "POST", "content-type": "application/json", "allow-origin": "*", "allow-methods": "POST" }), "CORS-PREFLIGHT");
// The same POST as a form does NOT preflight, which is the comparison that
// makes the JSON case land.
silent("a form-encoded POST", cors({ method: "POST", "content-type": "application/x-www-form-urlencoded", "allow-origin": "*" }), "CORS-PREFLIGHT");
silent("an Accept header", cors({ method: "GET", "request-headers": "accept", "allow-origin": "*" }), "CORS-PREFLIGHT");
ok("accept is safelisted", SIMPLE_HEADERS.has("accept"));
ok("authorization is not", !SIMPLE_HEADERS.has("authorization"));
// A content type with a charset parameter must still be recognised.
silent("form encoding with a charset", cors({ method: "POST", "content-type": "application/x-www-form-urlencoded; charset=utf-8", "allow-origin": "*" }), "CORS-PREFLIGHT");

// --- the wildcard and credentials conflict ----------------------------------
{
  const r = cors({ origin: "https://app.example.com", method: "GET", credentials: "yes", "allow-origin": "*", "allow-credentials": "yes" });
  fires("a wildcard with credentials", r, "CORS-WILDCARD-CREDENTIALS");
  ok("and the request is blocked", !allowed(r));
}
{
  const r = cors({ origin: "https://app.example.com", method: "GET", credentials: "yes", "allow-origin": "https://app.example.com", "allow-credentials": "yes", vary: "Origin" });
  ok("echoing the origin with credentials is allowed", allowed(r));
  silent("an echoed origin", r, "CORS-WILDCARD-CREDENTIALS");
  silent("with Vary: Origin", r, "CORS-NO-VARY-ORIGIN");
}
{
  const r = cors({ origin: "https://app.example.com", method: "GET", credentials: "yes", "allow-origin": "https://app.example.com" });
  fires("credentials without allow-credentials", r, "CORS-NO-ALLOW-CREDENTIALS");
  ok("and the request is blocked", !allowed(r));
}
fires("wildcard allow-headers with credentials",
  cors({ method: "PUT", credentials: "yes", "allow-origin": "https://app.example.com", "allow-credentials": "yes", "allow-methods": "PUT", "allow-headers": "*", vary: "Origin" }),
  "CORS-WILDCARD-HEADERS-CREDENTIALS");

// --- origin matching ---------------------------------------------------------
fires("no allow-origin", cors({ method: "GET" }), "CORS-NO-ALLOW-ORIGIN");
fires("a mismatched origin", cors({ origin: "https://a.example.com", "allow-origin": "https://b.example.com", vary: "Origin" }), "CORS-ORIGIN-MISMATCH");
silent("a matching origin", cors({ origin: "https://a.example.com", "allow-origin": "https://a.example.com", vary: "Origin" }), "CORS-ORIGIN-MISMATCH");
fires("a trailing slash", cors({ origin: "https://a.example.com", "allow-origin": "https://a.example.com/", vary: "Origin" }), "CORS-ORIGIN-TRAILING-SLASH");
fires("a list of origins", cors({ origin: "https://a.example.com", "allow-origin": "https://a.example.com, https://b.example.com", vary: "Origin" }), "CORS-MULTIPLE-ORIGINS");
fires("an echoed origin with no Vary", cors({ origin: "https://a.example.com", "allow-origin": "https://a.example.com" }), "CORS-NO-VARY-ORIGIN");

// --- preflight specifics -----------------------------------------------------
{
  const r = cors({ method: "DELETE", "allow-origin": "*", "allow-methods": "GET, POST" });
  fires("a method not in allow-methods", r, "CORS-METHOD-NOT-ALLOWED");
  ok("and the request is blocked", !allowed(r));
}
{
  const r = cors({ method: "PUT", "allow-origin": "*", "allow-methods": "PUT", "max-age": 86400 });
  ok("a permitted preflighted method is allowed", allowed(r));
  silent("with max-age", r, "CORS-NO-MAX-AGE");
}
fires("a preflight with no max-age", cors({ method: "PUT", "allow-origin": "*", "allow-methods": "PUT" }), "CORS-NO-MAX-AGE");
fires("a preflight with no allow-methods", cors({ method: "PUT", "allow-origin": "*" }), "CORS-NO-ALLOW-METHODS");
{
  const r = cors({ method: "POST", "content-type": "application/json", "request-headers": "authorization", "allow-origin": "*", "allow-methods": "POST", "max-age": 600 });
  fires("an unlisted request header", r, "CORS-HEADER-NOT-ALLOWED");
  ok("and the request is blocked", !allowed(r));
  const fixed = cors({ method: "POST", "content-type": "application/json", "request-headers": "authorization", "allow-origin": "*", "allow-methods": "POST", "allow-headers": "authorization, content-type", "max-age": 600 });
  ok("listing it makes the request allowed", allowed(fixed));
}

// --- reading response headers ------------------------------------------------
ok("content-type is readable by default", SAFELISTED_RESPONSE_HEADERS.has("content-type"));
ok("x-request-id is not", !SAFELISTED_RESPONSE_HEADERS.has("x-request-id"));
fires("reading an unexposed header", cors({ "allow-origin": "*", "read-headers": "x-request-id" }), "CORS-HEADER-NOT-EXPOSED");
silent("reading a safelisted header", cors({ "allow-origin": "*", "read-headers": "content-type" }), "CORS-HEADER-NOT-EXPOSED");
silent("reading an exposed header", cors({ "allow-origin": "*", "read-headers": "x-request-id", "expose-headers": "x-request-id" }), "CORS-HEADER-NOT-EXPOSED");

{
  const panel = cors({ method: "PUT", "allow-origin": "*", "allow-methods": "GET" }).formatted ?? "";
  ok("the panel says BLOCKED", panel.includes("BLOCKED"));
  ok("and gives the reason", panel.includes("because"));
}

// --- RAG chunking arithmetic, hand-worked ------------------------------------
//
// 2000 tokens, chunk 512, overlap 64. Stride is 448.
// 1 + ceil((2000 - 512) / 448) = 1 + ceil(3.32) = 1 + 4 = 5.
ok("2000 tokens at 512/64 is 5 chunks", chunkCount(2000, 512, 64) === 5);
// Without overlap the stride is 512: 1 + ceil(1488/512) = 1 + 3 = 4.
ok("and 4 chunks with no overlap", chunkCount(2000, 512, 0) === 4);
ok("a document shorter than a chunk is one chunk", chunkCount(100, 512, 64) === 1);
ok("a document exactly one chunk long is one chunk", chunkCount(512, 512, 64) === 1);
ok("a zero stride is refused", chunkCount(2000, 512, 512) === Infinity);
ok("embedded tokens are chunks times size", embeddedTokens(5, 512) === 2560);

{
  const r = planChunking("documents: 1\ntokens-per-document: 2000\nchunk-size: 512\noverlap: 64\ntop-k: 5\ncontext-budget: 8000");
  ok("the verdict reports 5 chunks", r.verdict.title.includes("5 chunks"));
  ok("the panel shows the stride", (r.formatted ?? "").includes("stride 448"));
  ok("the panel shows the overlap multiple", (r.formatted ?? "").includes("1.28x") || (r.formatted ?? "").includes("(1.28"));
}

// The overlap cost, which is the finding people are surprised by.
{
  const heavy = planChunking("documents: 1\ntokens-per-document: 10000\nchunk-size: 512\noverlap: 256\ntop-k: 3\ncontext-budget: 8000");
  fires("50% overlap", heavy, "RAG-OVERLAP-COST");
  ok("and it is raised above info", heavy.findings.find((x) => x.id === "RAG-OVERLAP-COST")?.severity === "high");
  const light = planChunking("documents: 1\ntokens-per-document: 10000\nchunk-size: 512\noverlap: 32\ntop-k: 3\ncontext-budget: 8000");
  ok("a small overlap stays informational", light.findings.find((x) => x.id === "RAG-OVERLAP-COST")?.severity === "info");
}
fires("no overlap", planChunking("documents: 1\ntokens-per-document: 5000\nchunk-size: 512\noverlap: 0\ntop-k: 3\ncontext-budget: 8000"), "RAG-NO-OVERLAP");

// Retrieval budget beats the model's input limit as the binding constraint.
fires("top-k times chunk over the budget",
  planChunking("documents: 1\ntokens-per-document: 5000\nchunk-size: 2000\noverlap: 100\ntop-k: 5\ncontext-budget: 8000"),
  "RAG-RETRIEVAL-OVER-BUDGET");
silent("a plan inside the budget",
  planChunking("documents: 1\ntokens-per-document: 5000\nchunk-size: 512\noverlap: 64\ntop-k: 5\ncontext-budget: 8000"),
  "RAG-RETRIEVAL-OVER-BUDGET");

// A chunk over the embedding model's input window.
fires("a chunk over the model limit",
  planChunking("model: cohere-embed-v3\ndocuments: 1\ntokens-per-document: 5000\nchunk-size: 1024\noverlap: 64\ntop-k: 2\ncontext-budget: 8000"),
  "RAG-CHUNK-OVER-MODEL-LIMIT");
silent("a chunk inside it",
  planChunking("model: cohere-embed-v3\ndocuments: 1\ntokens-per-document: 5000\nchunk-size: 256\noverlap: 32\ntop-k: 2\ncontext-budget: 8000"),
  "RAG-CHUNK-OVER-MODEL-LIMIT");

// Overlap larger than the chunk is refused rather than looping.
{
  const r = planChunking("documents: 1\ntokens-per-document: 2000\nchunk-size: 256\noverlap: 512");
  fires("an overlap bigger than the chunk", r, "RAG-OVERLAP-TOO-BIG");
  ok("and it is the only finding", r.findings.length === 1);
}

// The rate is the visitor's, and no price is invented.
{
  const withRate = planChunking("documents: 100\ntokens-per-document: 2000\nchunk-size: 512\noverlap: 64\nembedding-rate: 0.02");
  fires("a supplied rate", withRate, "RAG-EMBEDDING-COST");
  const without = planChunking("documents: 100\ntokens-per-document: 2000\nchunk-size: 512\noverlap: 64");
  fires("no rate", without, "RAG-NO-RATE");
  silent("no rate", without, "RAG-EMBEDDING-COST");
}

ok("every embedding model has dimensions or is custom",
  EMBEDDING_MODELS.every((m) => m.dimensions > 0 || m.id === "custom"));
ok("an unknown model falls back", findEmbeddingModel("nope").id === EMBEDDING_MODELS[0].id);
ok("empty input is not an error", planChunking("").findings.length === 0);

{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const rs = [cors({ "allow-origin": "*" }), planChunking("documents: 10\ntokens-per-document: 2000")];
  const all = rs.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} cors and chunking checks pass`);
