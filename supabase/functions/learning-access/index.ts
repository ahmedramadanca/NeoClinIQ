import { createClient } from "npm:@supabase/supabase-js@2";

// NeoClinIQ: authenticated learning metadata and private media delivery.
// Deploy as Supabase Edge Function: learning-access.
// The existing google-drive-import function is not modified.

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
// Only the designated staging project may look up test-mode commerce state.
const STRIPE_TEST_MODE = supabaseUrl.replace(/\/$/, "") ===
  "https://aflbijopgdiewczhtvzf.supabase.co" && Deno.env.get("WEBSITE_STRIPE_TEST_MODE") === "true";
const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const clientId = Deno.env.get("GOOGLE_CLIENT_ID")!;
const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET")!;
const encryptionKey = Deno.env.get("GOOGLE_TOKEN_ENCRYPTION_KEY")!;

const authClient = createClient(supabaseUrl, anonKey);
const adminClient = createClient(supabaseUrl, serviceKey);

const allowedKinds = new Set([
  "pdf_infographics", "video", "quiz", "flashcards", "mind_map",
  "executive_report", "audio",
]);
const streamableKinds = new Set(["pdf_infographics", "video"]);
const executivePdfBucket = "executive-learning";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const driveIdPattern = /^[A-Za-z0-9_-]{10,200}$/;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, range",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type",
};

function respond(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function decryptToken(value: string): Promise<string> {
  const parts = value.split(":");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Unsupported token format");
  const rawKey = Uint8Array.from(atob(encryptionKey), c => c.charCodeAt(0));
  if (rawKey.length !== 32) throw new Error("Invalid encryption key");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
  const iv = Uint8Array.from(atob(parts[1]), c => c.charCodeAt(0));
  if (iv.length !== 12) throw new Error("Invalid token IV");
  const ciphertext = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(plain);
}

async function getGoogleAccessToken(): Promise<string> {
  const { data, error } = await adminClient.rpc("get_google_drive_refresh_token");
  if (error || typeof data !== "string" || !data) throw new Error("Google refresh token unavailable");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: await decryptToken(data),
      grant_type: "refresh_token",
    }),
  });
  if (!response.ok) throw new Error(`Google token refresh failed (${response.status})`);
  const tokenData = await response.json();
  if (typeof tokenData.access_token !== "string" || !tokenData.access_token) {
    throw new Error("Google access token missing");
  }
  return tokenData.access_token;
}

function executiveChapter(number: unknown): number is number {
  return typeof number === "number" && Number.isInteger(number) && number >= 139 && number <= 162;
}

async function executiveExpiry(userId: string): Promise<number | null> {
  const { data, error } = await adminClient.rpc("website_mcq_tier_state", {
    p_user_id: userId, p_livemode: !STRIPE_TEST_MODE,
  });
  if (error) throw Error("Executive library access verification failed");
  if (data?.capabilities?.executive_library !== true) return null;
  const expiresAt = Date.parse(data.effective_entitlement?.expires_at);
  return expiresAt > Date.now() ? expiresAt : null;
}

async function isEntitled(userId: string, program: "mcq" | null = null): Promise<boolean> {
  if (program === "mcq") {
    const {data,error}=await adminClient.rpc("website_mcq_has_capability",{p_user_id:userId,p_capability:"library"});
    if (error) throw new Error("MCQ library access verification failed");
    return data===true;
  }
  const { data, error } = await adminClient
    .from("entitlements")
    .select("active,expires_at")
    .eq("user_id", userId)
    .eq("active", true);
  if (error) throw new Error("Entitlement lookup failed");
  const now = Date.now();
  return (data ?? []).some(row =>
    row.active === true &&
    (row.expires_at === null ||
      (typeof row.expires_at === "string" &&
       Number.isFinite(Date.parse(row.expires_at)) &&
       Date.parse(row.expires_at) > now))
  );
}

function safeMime(kind: string, sourceMime: unknown): string | null {
  if (typeof sourceMime !== "string") return null;
  if (kind === "video" && sourceMime.startsWith("video/")) return sourceMime;
  if (kind === "pdf_infographics" &&
    (sourceMime === "application/pdf" || sourceMime.startsWith("image/"))) return sourceMime;
  return null;
}


// Short-lived signed links for native video and embedded media viewers.
const ticketEncoder = new TextEncoder();
const mediaSigningKey = await crypto.subtle.importKey(
  "raw", ticketEncoder.encode(serviceKey + ":neocliniq:media-ticket:v1"),
  { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
);
function hexSignature(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, "0")).join("");
}
async function signMedia(assetId: string, expires: number, scope: string = "legacy"): Promise<string> {
  const message = scope === "legacy" ? `${assetId}.${expires}` : `${assetId}.${expires}.${scope}`;
  return hexSignature(await crypto.subtle.sign("HMAC", mediaSigningKey, ticketEncoder.encode(message)));
}
async function verifyMedia(assetId: string, expires: number, signature: string, scope: string = "legacy"): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16));
  const message = scope === "legacy" ? `${assetId}.${expires}` : `${assetId}.${expires}.${scope}`;
  return crypto.subtle.verify("HMAC", mediaSigningKey, bytes, ticketEncoder.encode(message));
}
async function findPublishedMedia(assetId: string) {
  const { data, error } = await adminClient.from("learning_assets")
    .select("id,kind,title,published,structured_content,chapter_number")
    .eq("id", assetId).eq("published", true).maybeSingle();
  if (error) throw new Error("Media lookup failed");
  if (!data || !streamableKinds.has(data.kind)) return null;
  const sc = data.structured_content;
  if (sc?.provider === "executive_storage") {
    return data.chapter_number === 162 && data.kind === "pdf_infographics" &&
      sc.mime_type === "application/pdf" ? data : null;
  }
  if (!sc || sc.provider !== "google_drive" ||
      typeof sc.file_id !== "string" || !driveIdPattern.test(sc.file_id) ||
      !safeMime(data.kind, sc.mime_type)) return null;
  return data;
}
async function streamMedia(asset: NonNullable<Awaited<ReturnType<typeof findPublishedMedia>>>, range: string | null): Promise<Response> {
  if (range && !/^bytes=\d*-\d*$/.test(range)) return respond({ error: "Invalid byte range" }, 416);
  const sc = asset.structured_content;
  const mime = safeMime(asset.kind, sc.mime_type)!;
  const inStorage = sc.provider === "executive_storage";
  const token = inStorage ? serviceKey : await getGoogleAccessToken();
  const requestHeaders = new Headers({ Authorization: `Bearer ${token}` });
  if (inStorage) requestHeaders.set("apikey", serviceKey);
  if (range) requestHeaders.set("Range", range);
  // The private bucket and object path are fixed by the server and the validated asset UUID.
  const source = inStorage
    ? `${supabaseUrl.replace(/\/$/, "")}/storage/v1/object/authenticated/${executivePdfBucket}/${asset.id}.pdf`
    : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(sc.file_id)}?alt=media`;
  const upstream = await fetch(source, { headers: requestHeaders, redirect: inStorage ? "error" : "follow" });
  if (upstream.status === 403 || upstream.status === 404) {
    await upstream.body?.cancel();
    return respond({ error: "Resource unavailable" }, 404);
  }
  if (!upstream.ok && upstream.status !== 206 && upstream.status !== 416) {
    await upstream.body?.cancel();
    console.error("Learning resource streaming failed", upstream.status);
    return respond({ error: "Resource delivery failed" }, 502);
  }
  const responseHeaders = new Headers({
    ...cors, "Content-Type": mime, "Content-Disposition": "inline",
    "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff",
  });
  for (const name of ["Content-Length", "Content-Range", "Accept-Ranges"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  // Signed GET requests are authorized by HMAC, expiry and current published state.
  // POST requests always require a valid Supabase session and entitlement.
  if (req.method === "GET") {
    try {
      const url = new URL(req.url);
      if (url.searchParams.get("action") !== "stream") return respond({ error: "Not found" }, 404);
      const assetId = url.searchParams.get("assetId");
      const expires = Number(url.searchParams.get("expires"));
      const sig = url.searchParams.get("sig") ?? "";
      const scope = url.searchParams.get("scope") ?? "legacy";
      if (scope !== "legacy" && scope !== "mcq" && scope !== "executive") return respond({ error: "Invalid media scope" }, 403);
      const now = Date.now();
      if (!assetId || !uuidPattern.test(assetId) || !Number.isSafeInteger(expires) ||
          expires < now || expires > now + 2 * 60 * 60 * 1000 + 60_000 ||
          !(await verifyMedia(assetId, expires, sig, scope))) {
        return respond({ error: "Invalid or expired media link" }, 403);
      }
      const asset = await findPublishedMedia(assetId);
      if (!asset || (scope === "executive" && !executiveChapter(asset.chapter_number))) {
        return respond({ error: "Resource not found" }, 404);
      }
      return await streamMedia(asset, req.headers.get("Range"));
    } catch (error) {
      console.error("Signed media stream failed", error instanceof Error ? error.message : "Unknown error");
      return respond({ error: "Resource delivery failed" }, 500);
    }
  }
  if (req.method !== "POST") return respond({ error: "Method not allowed" }, 405);

  try {
    const match = (req.headers.get("Authorization") ?? "").match(/^Bearer\s+(.+)$/i);
    if (!match) return respond({ error: "Sign in required" }, 401);
    const { data: userData, error: authError } = await authClient.auth.getUser(match[1]);
    if (authError || !userData.user) return respond({ error: "Invalid session" }, 401);

    const body: Record<string, unknown> = await req.json().catch(() => ({}));
    if (body.action !== "list_assets" && body.action !== "stream_asset" && body.action !== "get_media_url" && body.action !== "list_catalogue") {
      return respond({ error: "Unsupported action" }, 400);
    }

    // Explicit website program selection; omitted program preserves legacy mobile behavior.
    const program = body.program === undefined ? null : body.program;
    if (program !== null && program !== "mcq") {
      return respond({ error: "Unsupported program" }, 400);
    }
    const fullAccess = await isEntitled(userData.user.id, program);
    const scopedExpiry = !fullAccess && program === "mcq"
      ? await executiveExpiry(userData.user.id) : null;
    const scoped = scopedExpiry !== null;
    if (!fullAccess && !scoped) {
      return respond({ error: "Subscription required" }, 403);
    }

    if (body.action === "list_catalogue") {
      let assets = adminClient.from("learning_assets")
        .select("id,chapter_number,kind,title,display_order").eq("published",true)
        .in("kind",["video","pdf_infographics"]);
      if (scoped) assets = assets.gte("chapter_number",139).lte("chapter_number",162);
      const [mr,cr,ar] = await Promise.all([
        adminClient.from("modules").select("id,title,sort_order").order("sort_order"),
        adminClient.from("chapters").select("id,module_id,title,sort_order").order("sort_order"),
        assets.order("display_order"),
      ]);
      if(mr.error||cr.error||ar.error)return respond({error:"Unable to load learning catalogue"},500);
      const modules=mr.data??[];
      const chapters=(cr.data??[]).map(c=>({...c,module_order:modules.find(m=>m.id===c.module_id)?.sort_order??999}));
      chapters.sort((a,b)=>a.module_order-b.module_order||a.sort_order-b.sort_order||a.title.localeCompare(b.title));
      const catalogue = chapters.map((c,i)=>({
        number:i+1,title:c.title,module:modules.find(m=>m.id===c.module_id)?.title??"Other",
      }));
      if (scoped && ar.data?.some(asset => asset.chapter_number === 162) &&
        !catalogue.some(chapter => chapter.number === 162)) {
        catalogue.push({number:162,title:"PEBC Syllabus",module:"PEBC Syllabus"});
      }
      return respond({
        success:true, chapters:scoped ? catalogue.filter(c => executiveChapter(c.number)) : catalogue,
        assets:ar.data??[],
      });
    }

    if (body.action === "list_assets") {
      const chapterNumber = body.chapterNumber;
      const kind = body.kind;
      if (typeof chapterNumber !== "number" || !Number.isInteger(chapterNumber) ||
          chapterNumber < 1 || chapterNumber > 162 ||
          typeof kind !== "string" || !allowedKinds.has(kind)) {
        return respond({ error: "Invalid chapter or resource type" }, 400);
      }
      if (scoped && !executiveChapter(chapterNumber)) return respond({ error: "Resource not found" }, 404);
      const { data: assets, error } = await adminClient
        .from("learning_assets")
        .select("id, chapter_number, kind, title, published, display_order")
        .eq("chapter_number", chapterNumber)
        .eq("kind", kind)
        .eq("published", true)
        .order("display_order", { ascending: true })
        .order("title", { ascending: true });
      if (error) return respond({ error: "Unable to load resources" }, 500);
      return respond({ success: true, assets: assets ?? [] });
    }

    if (body.action === "get_media_url") {
      const assetId = body.assetId;
      if (typeof assetId !== "string" || !uuidPattern.test(assetId)) return respond({ error: "Invalid asset ID" }, 400);
      const asset = await findPublishedMedia(assetId);
      if (!asset || (scoped && !executiveChapter(asset.chapter_number))) return respond({ error: "Resource not found" }, 404);
      const expires = Math.min(Date.now() + (program === "mcq" ? 15 : 120) * 60 * 1000, scopedExpiry ?? Infinity);
      const scope = scoped ? "executive" : program === "mcq" ? "mcq" : "legacy";
      const signature = await signMedia(asset.id, expires, scope);
      const mediaUrl = new URL(
  `${Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '')}/functions/v1/learning-access`
);
      mediaUrl.search = new URLSearchParams({ action: "stream", assetId: asset.id, expires: String(expires), sig: signature, ...(scope !== "legacy" ? { scope } : {}) }).toString();
      return respond({ success: true, url: mediaUrl.toString(), expiresAt: new Date(expires).toISOString(), mimeType: safeMime(asset.kind, asset.structured_content.mime_type) });
    }

    // Stream by database asset UUID only; never accept a Drive file ID or URL from the client.
    const assetId = body.assetId;
    if (typeof assetId !== "string" || !uuidPattern.test(assetId)) {
      return respond({ error: "Invalid asset ID" }, 400);
    }
    const { data: asset, error: assetError } = await adminClient
      .from("learning_assets")
      .select("id,kind,title,published,structured_content,chapter_number")
      .eq("id", assetId)
      .eq("published", true)
      .maybeSingle();
    if (assetError) return respond({ error: "Unable to load resource" }, 500);
    if (!asset || !streamableKinds.has(asset.kind) || (scoped && !executiveChapter(asset.chapter_number))) {
      return respond({ error: "Resource not found" }, 404);
    }

    const sc = asset.structured_content;
    if (sc?.provider === "executive_storage") {
      if (asset.chapter_number !== 162 || asset.kind !== "pdf_infographics" || sc.mime_type !== "application/pdf") {
        return respond({ error: "Resource not available for streaming" }, 404);
      }
      return await streamMedia(asset, req.headers.get("Range"));
    }

    if (!sc || sc.provider !== "google_drive" ||
        typeof sc.file_id !== "string" || !driveIdPattern.test(sc.file_id)) {
      return respond({ error: "Resource not available for streaming" }, 404);
    }
    const mime = safeMime(asset.kind, sc.mime_type);
    if (!mime) return respond({ error: "Unsupported resource format" }, 415);

    // Optional Range header for clients that fetch video segments with authenticated POSTs.
    // Do not accept arbitrary request headers or user-supplied URLs.
    const range = req.headers.get("Range");
    if (range && !/^bytes=\d+-\d*$/.test(range)) {
      return respond({ error: "Invalid byte range" }, 400);
    }

    const googleToken = await getGoogleAccessToken();
    const headers = new Headers({ Authorization: `Bearer ${googleToken}` });
    if (range) headers.set("Range", range);
    const driveResponse = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(sc.file_id)}?alt=media`,
      { method: "GET", headers },
    );

    if (driveResponse.status === 404 || driveResponse.status === 403) {
      await driveResponse.body?.cancel();
      return respond({ error: "Drive resource unavailable" }, 404);
    }
    if (!driveResponse.ok && driveResponse.status !== 206) {
      await driveResponse.body?.cancel();
      console.error("Google Drive media request failed", driveResponse.status);
      return respond({ error: "Resource delivery failed" }, 502);
    }

    const out = new Headers({
      ...cors,
      "Content-Type": mime,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    });
    for (const name of ["Content-Length", "Content-Range", "Accept-Ranges"]) {
      const value = driveResponse.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(driveResponse.body, {
      status: driveResponse.status === 206 ? 206 : 200,
      headers: out,
    });
  } catch (error) {
    console.error("learning-access failure", error instanceof Error ? error.message : "Unknown error");
    return respond({ error: "Unexpected server error" }, 500);
  }
});
