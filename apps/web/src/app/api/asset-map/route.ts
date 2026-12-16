/**
 * /api/asset-map — the latest AssetMapSnapshot (see lib/assetmap/types.ts).
 *
 * Production path: the single row of `asset_map_snapshots` (migration 009),
 * rewritten by the worker every 30 minutes. The document is stored
 * gzip-compressed (about 0.25 MB for 4.6 MB of JSON) and is sent to the
 * browser as stored, with `Content-Encoding: gzip`. It is validated with zod
 * once per snapshot per server instance, before the first time it is served.
 *
 * The response carries an ETag made from the snapshot's `generated_at`. A
 * request for an unchanged snapshot is answered with 304 after one small
 * query, without reading the document.
 *
 * Development only: while the table is missing or empty, falls back to a
 * snapshot file on disk:
 *   apps/web/.local/asset-map.snapshot.json       (real, built by the worker CLI)
 *   apps/web/.local/asset-map.dev-standin.json    (registry-only, all live fields null;
 *                                                  read only when the real file is absent)
 * Production without a database row returns 503.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import { assetMapSnapshotSchema } from "@/lib/assetmap/schema";
import { createServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=60, stale-while-revalidate=600",
};

const LOCAL_FILES = ["asset-map.snapshot.json", "asset-map.dev-standin.json"] as const;

type Verified = { generatedAt: string; gz: Buffer };

type DbResult =
  | { kind: "head"; generatedAt: string }
  | { kind: "missing"; reason: string }
  | { kind: "error"; reason: string };

/**
 * The last document this server instance validated. Purely an optimisation:
 * a cold instance reads and validates the row again.
 */
let verified: Verified | null = null;

function db(): SupabaseClient {
  // The generated DB types do not include this table yet.
  return createServerClient() as unknown as SupabaseClient;
}

function relationMissing(error: { code?: string; message: string }): boolean {
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /does not exist|could not find the table/i.test(error.message)
  );
}

/** One small query: is there a snapshot, and which one? */
async function readHead(): Promise<DbResult> {
  try {
    const { data, error } = await db()
      .from("asset_map_snapshots")
      .select("generated_at")
      .eq("id", "latest")
      .maybeSingle();
    if (error) {
      return relationMissing(error)
        ? { kind: "missing", reason: "table asset_map_snapshots does not exist" }
        : { kind: "error", reason: error.message };
    }
    const generatedAt = (data as { generated_at?: unknown } | null)?.generated_at;
    if (typeof generatedAt !== "string") {
      return { kind: "missing", reason: "asset_map_snapshots has no rows" };
    }
    return { kind: "head", generatedAt };
  } catch (e) {
    return { kind: "error", reason: e instanceof Error ? e.message : String(e) };
  }
}

/** PostgREST returns `bytea` as a hex string: `\\x1f8b...`. */
function decodeBytea(v: unknown): Buffer | null {
  if (typeof v !== "string" || !v.startsWith("\\x")) return null;
  const buf = Buffer.from(v.slice(2), "hex");
  return buf.length > 0 && buf.length * 2 === v.length - 2 ? buf : null;
}

/** Read the document, check it, and remember it for this instance. */
async function loadVerified(): Promise<Verified | { failure: string }> {
  const { data, error } = await db()
    .from("asset_map_snapshots")
    .select("generated_at, payload_gz")
    .eq("id", "latest")
    .maybeSingle();
  if (error) return { failure: error.message };
  const row = data as { generated_at?: unknown; payload_gz?: unknown } | null;
  const gz = decodeBytea(row?.payload_gz);
  if (!row || typeof row.generated_at !== "string" || !gz) {
    return { failure: "the stored snapshot is not readable (payload_gz is not a bytea value)" };
  }
  let json: unknown;
  try {
    json = JSON.parse(gunzipSync(gz).toString("utf8"));
  } catch (e) {
    return { failure: `the stored snapshot could not be decompressed: ${e instanceof Error ? e.message : String(e)}` };
  }
  const parsed = assetMapSnapshotSchema.safeParse(json);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { failure: `validation failed at ${first?.path.join(".") ?? "?"}: ${first?.message ?? "invalid"}` };
  }
  if (parsed.data.served_from !== "database") {
    return { failure: "the stored snapshot is not marked as a database snapshot" };
  }
  verified = { generatedAt: row.generated_at, gz };
  return verified;
}

function etagFor(generatedAt: string): string {
  return `"am-${Date.parse(generatedAt)}"`;
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((t) => t.trim().replace(/^W\//, "") === etag);
}

async function serveDatabase(request: Request, generatedAt: string): Promise<Response> {
  if (etagMatches(request.headers.get("if-none-match"), etagFor(generatedAt))) {
    return new Response(null, {
      status: 304,
      headers: { ...CACHE_HEADERS, ETag: etagFor(generatedAt), Vary: "Accept-Encoding" },
    });
  }
  const doc = verified?.generatedAt === generatedAt ? verified : await loadVerified();
  if ("failure" in doc) {
    console.error("asset-map: database snapshot rejected:", doc.failure);
    return NextResponse.json({ error: "snapshot_invalid", detail: doc.failure }, { status: 502 });
  }
  const headers = {
    ...CACHE_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    ETag: etagFor(doc.generatedAt),
    Vary: "Accept-Encoding",
  };
  const acceptsGzip = /\bgzip\b/i.test(request.headers.get("accept-encoding") ?? "");
  if (!acceptsGzip) {
    return new Response(new Uint8Array(gunzipSync(doc.gz)), { headers });
  }
  return new Response(new Uint8Array(doc.gz), { headers: { ...headers, "Content-Encoding": "gzip" } });
}

async function readLocalSnapshot(): Promise<{ file: string; json: unknown } | null> {
  // process.cwd() is apps/web under `next dev`; also accept the repo root.
  const dirs = [path.join(process.cwd(), ".local"), path.join(process.cwd(), "apps/web/.local")];
  for (const name of LOCAL_FILES) {
    for (const dir of dirs) {
      const file = path.join(dir, name);
      try {
        const text = await readFile(file, "utf8");
        return { file: name, json: JSON.parse(text) as unknown };
      } catch {
        /* try next */
      }
    }
  }
  return null;
}

/** A local file is always labelled as one, whatever it says about itself. */
function validatedLocal(payload: unknown) {
  const candidate =
    payload && typeof payload === "object"
      ? { ...(payload as Record<string, unknown>), served_from: "local-snapshot" }
      : payload;
  return assetMapSnapshotSchema.safeParse(candidate);
}

export async function GET(request: Request) {
  const head = await readHead();

  if (head.kind === "head") {
    return serveDatabase(request, head.generatedAt);
  }

  if (head.kind === "error") {
    console.error("asset-map: database read failed:", head.reason);
  }
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json(
      {
        error: "snapshot_unavailable",
        detail:
          head.kind === "missing"
            ? `No asset-map snapshot has been published yet (${head.reason}).`
            : "The asset-map snapshot could not be read from the database.",
      },
      { status: 503 },
    );
  }

  const local = await readLocalSnapshot();
  if (!local) {
    return NextResponse.json(
      {
        error: "snapshot_unavailable",
        detail: `No database snapshot (${head.reason}) and no local file in apps/web/.local/ (${LOCAL_FILES.join(", ")}).`,
      },
      { status: 503 },
    );
  }
  const parsed = validatedLocal(local.json);
  if (!parsed.success) {
    console.error(`asset-map: ${local.file} failed validation`, parsed.error.issues.slice(0, 5));
    return NextResponse.json(
      { error: "snapshot_invalid", file: local.file, detail: parsed.error.issues.slice(0, 5) },
      { status: 502 },
    );
  }
  return NextResponse.json(parsed.data, {
    headers: { ...CACHE_HEADERS, "X-Asset-Map-File": local.file },
  });
}
