import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Production must never accept Stripe test events. Only the existing isolated staging project can opt in.
const STRIPE_TEST_MODE = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "") ===
  "https://aflbijopgdiewczhtvzf.supabase.co" && Deno.env.get("WEBSITE_STRIPE_TEST_MODE") === "true";

const ALLOWED_ORIGIN =
  "https://neocliniq.maplecanadaramadan.ca";

const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "no-store",
  "Vary": "Origin",
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

Deno.serve(async (req) => {
  // Handle browser CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  // Only allow GET requests
  if (req.method !== "GET") {
    return jsonResponse(
      { error: "Method not allowed" },
      405
    );
  }

  // Check allowed website origin
  const origin = req.headers.get("origin");

  if (origin && origin !== ALLOWED_ORIGIN) {
    return jsonResponse(
      { error: "Origin not allowed" },
      403
    );
  }

  // Require Supabase authentication token
  const authorization =
    req.headers.get("authorization") || "";

  const tokenMatch =
    /^Bearer\s+(.+)$/i.exec(authorization);

  if (!tokenMatch) {
    return jsonResponse(
      { error: "Authentication required" },
      401
    );
  }

  const accessToken = tokenMatch[1];

  // Supabase server-side environment variables
  const supabaseUrl =
    Deno.env.get("SUPABASE_URL");

  const anonKey =
    Deno.env.get("SUPABASE_ANON_KEY");

  const serviceRoleKey =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse(
      { error: "Server configuration incomplete" },
      503
    );
  }

  try {
    // Step 1: Validate the signed-in user
    const authClient = createClient(
      supabaseUrl,
      anonKey,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      }
    );

    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser(accessToken);

    if (authError || !user) {
      return jsonResponse(
        { error: "Invalid or expired session" },
        401
      );
    }

    // Step 2: Create server-side database client
    const adminClient = createClient(
      supabaseUrl,
      serviceRoleKey,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      }
    );

    // Step 3: Retrieve ONLY this user's entitlements
    const { data, error } = await adminClient
      .from("program_entitlements")
      .select(
        "program, active, expires_at, extension_used"
      )
      .eq("user_id", user.id)
      .in("program", ["mcq", "osce"]);

    if (error) {
      console.error(
        "Entitlement database error:",
        error.code
      );

      return jsonResponse(
        { error: "Unable to retrieve entitlements" },
        503
      );
    }

    // Step 4: Build MCQ and OSCE access response
    const result: {
      mcq: unknown;
      osce: unknown;
      checkout?: unknown;
    } = {
      mcq: null,
      osce: null,
    };

    for (const record of data || []) {
      const program: unknown = record.program;
      if (program === "mcq" || program === "osce") {
        result[program] = {
          active: record.active === true,
          expires_at: record.expires_at,
          extension_used:
            record.extension_used === true,
        };
      }
    }

    // Tier state comes only from the server-side gate and the dedicated price registry.
    const {data: tierState, error: tierError} = await adminClient.rpc("website_mcq_tier_state", {
      p_user_id: user.id, p_livemode: !STRIPE_TEST_MODE,
    });
    if (tierError || !tierState?.capabilities || !tierState?.checkout) {
      result.mcq = null;
      result.checkout = {mcq:{initial_tiers:{simulator:false,executive:false,ultra:false,ultimate:false},extension_tiers:{simulator:false,executive:false,ultra:false,ultimate:false},extension_eligible_tier:null}};
      return jsonResponse(result, 200);
    }
    if ((result.mcq && typeof result.mcq === "object") || tierState.effective_entitlement) {
      result.mcq = {...(result.mcq&&typeof result.mcq==="object"?result.mcq:{}), ...tierState.effective_entitlement, tier:tierState.tier, capabilities:tierState.capabilities};
    }
    result.checkout = {mcq:tierState.checkout};
    return jsonResponse(result, 200);

  } catch (error) {
    console.error(
      "Unexpected entitlement error:",
      error instanceof Error
        ? error.message
        : "Unknown error"
    );

    return jsonResponse(
      { error: "Service temporarily unavailable" },
      503
    );
  }
});
