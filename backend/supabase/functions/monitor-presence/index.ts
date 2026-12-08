import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return json({ error: "UNAUTHORIZED" }, 401);
  const url = Deno.env.get("SUPABASE_URL")!;
  const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } });
  const { data, error } = await caller.auth.getUser();
  if (error || !data.user) return json({ error: "UNAUTHORIZED" }, 401);
  const body = await req.json().catch(() => null);
  const event = body?.event;
  if (event !== "open" && event !== "activity") return json({ error: "INVALID_EVENT" }, 400);
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: profile, error: profileError } = await admin.from("monitor_profiles").select("status").eq("id", data.user.id).maybeSingle();
  if (profileError) return json({ error: "PROFILE_CHECK_FAILED" }, 503);
  if (profile?.status !== "active") return json({ error: "ACTIVE_PROFILE_REQUIRED" }, 403);
  const { error: recordError } = await admin.rpc("monitor_record_presence", { p_user_id: data.user.id, p_event: event });
  if (recordError) { console.error("Presence write failed", recordError.code); return json({ error: "PRESENCE_WRITE_FAILED" }, 503); }
  return json({ ok: true });
});
