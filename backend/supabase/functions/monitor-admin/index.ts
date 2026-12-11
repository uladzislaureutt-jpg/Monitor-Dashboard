import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
function versionAtLeast(current: string, minimum: string) {
  const parse = (value: string) => value.split(".").map((part) => Number(part.replace(/\D.*$/, "")) || 0);
  const a = parse(current), b = parse(minimum);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i += 1) {
    const left = a[i] || 0, right = b[i] || 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
}

async function enforceVersion(admin: any, appVersion: string) {
  const { data, error } = await admin.from("monitor_runtime_config")
    .select("minimum_allowed_version,latest_version,update_mode")
    .eq("id", true)
    .maybeSingle();
  if (error) return { ok: false, response: json({ error: "VERSION_CHECK_FAILED" }, 503) };
  const minimumSupported = String(data?.minimum_allowed_version || "0.0.0");
  const latest = String(data?.latest_version || minimumSupported);
  const updateMode = data?.update_mode === "required" ? "required" : "optional";
  const effectiveMinimum = updateMode === "required" ? latest : minimumSupported;
  if (!versionAtLeast(appVersion, effectiveMinimum)) {
    return { ok: false, response: json({
      error: "APP_UPDATE_REQUIRED",
      minimum_supported_version: minimumSupported,
      latest_version: latest,
      update_mode: updateMode,
      effective_minimum_version: effectiveMinimum,
    }, 426) };
  }
  return { ok: true, minimumSupported, latest, updateMode, effectiveMinimum };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("", { status: 204, headers });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const authHeader = req.headers.get("Authorization") ?? "";

  const caller = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  const { data: userData, error: userError } = await caller.auth.getUser();
  if (userError || !userData.user) return json({ error: "Unauthorized" }, 401);

  const actorId = userData.user.id;
  const { data: actor, error: actorError } = await caller
    .from("monitor_profiles")
    .select("id,is_admin,status")
    .eq("id", actorId)
    .maybeSingle();
  if (actorError) return json({ error: "PROFILE_CHECK_FAILED", detail: actorError.message }, 403);
  if (!actor?.is_admin || actor.status !== "active") return json({ error: "Administrator required", actor_id: actorId }, 403);

  const payload = await req.json().catch(() => ({}));
  const versionCheck = await enforceVersion(admin, String(payload?.app_version || "0.8.11"));
  if (!versionCheck.ok) return versionCheck.response;
  const action = String(payload?.action ?? "");

  async function audit(actionName: string, targetUserId: string | null = null, monitorKey: string | null = null, details: unknown = {}) {
    await admin.from("monitor_admin_audit").insert({
      actor_id: actorId,
      action: actionName,
      target_user_id: targetUserId,
      monitor_key: monitorKey,
      details,
    });
  }

  if (action === "list") {
    const [requestsResult, profilesResult, monitorResult, userMonitorResult, auditResult, authUsersResult, presenceResult, resourceResult] = await Promise.all([
      admin.from("monitor_access_requests")
        .select("id,display_name,email,locale,status,requested_at,reviewed_at,reviewed_by,registered_at")
        .order("requested_at", { ascending: false }),
      admin.from("monitor_profiles")
        .select("id,display_name,email,is_admin,status,locale,created_at,name_confirmed")
        .order("created_at", { ascending: true }),
      admin.from("monitor_access").select("*").order("monitor_key"),
      admin.from("user_monitor_access").select("user_id,monitor_key,enabled,updated_at"),
      admin.from("monitor_admin_audit").select("*").order("created_at", { ascending: false }).limit(50),
      admin.auth.admin.listUsers({ page: 1, perPage: 100 }),
      admin.from("monitor_user_presence").select("user_id,last_opened_at,last_active_at"),
      admin.rpc("monitor_resource_summary"),
    ]);
    if (requestsResult.error) return json({ error: requestsResult.error.message }, 400);
    if (profilesResult.error) return json({ error: profilesResult.error.message }, 400);
    if (monitorResult.error) return json({ error: monitorResult.error.message }, 400);
    if (userMonitorResult.error) return json({ error: userMonitorResult.error.message }, 400);
    if (auditResult.error) return json({ error: auditResult.error.message }, 400);

    const lastSignIn = new Map<string, string | null>();
    for (const user of authUsersResult.data?.users ?? []) {
      lastSignIn.set(user.id, user.last_sign_in_at ?? null);
    }
    const presence = new Map((presenceResult.data ?? []).map(row => [row.user_id, row] as const));
    const users = (profilesResult.data ?? []).map((profile) => ({
      ...profile,
      last_sign_in_at: lastSignIn.get(profile.id) ?? null,
      last_opened_at: presence.get(profile.id)?.last_opened_at ?? null,
      last_active_at: presence.get(profile.id)?.last_active_at ?? null,
    }));
    return json({
      presence_available: !presenceResult.error,
      resource_health: resourceResult.error ? null : resourceResult.data,
      requests: requestsResult.data ?? [],
      users,
      monitors: monitorResult.data ?? [],
      user_monitors: userMonitorResult.data ?? [],
      audit: auditResult.data ?? [],
    });
  }

  if (action === "review_request") {
    const requestId = String(payload?.request_id ?? "");
    const decision = payload?.decision === "approved" ? "approved" : payload?.decision === "rejected" ? "rejected" : "";
    if (!requestId || !decision) return json({ error: "INVALID_REQUEST" }, 400);
    const { data, error } = await admin.from("monitor_access_requests")
      .update({ status: decision, reviewed_at: new Date().toISOString(), reviewed_by: actorId })
      .eq("id", requestId)
      .select("id,email,status")
      .single();
    if (error) return json({ error: error.message }, 400);
    await audit("review_access_request", null, null, { request_id: requestId, decision, email: data.email });
    return json({ ok: true, request: data });
  }

  if (action === "set_user_access" || action === "set_admin") {
    const targetId = String(payload?.user_id ?? "");
    if (!targetId) return json({ error: "INVALID_USER" }, 400);
    const { data: target } = await admin.from("monitor_profiles")
      .select("id,is_admin,status").eq("id", targetId).maybeSingle();
    if (!target) return json({ error: "USER_NOT_FOUND" }, 404);

    if (action === "set_user_access") {
      const enabled = Boolean(payload?.enabled);
      if (!enabled && target.is_admin) {
        const { count } = await admin.from("monitor_profiles")
          .select("id", { count: "exact", head: true })
          .eq("is_admin", true).eq("status", "active");
        if ((count ?? 0) <= 1) return json({ error: "LAST_ADMIN" }, 409);
      }
      const status = enabled ? "active" : "suspended";
      const { error } = await admin.from("monitor_profiles").update({ status }).eq("id", targetId);
      if (error) return json({ error: error.message }, 400);
      await audit(enabled ? "user_access_enabled" : "user_access_suspended", targetId);
      return json({ ok: true });
    }

    const isAdmin = Boolean(payload?.is_admin);
    if (!isAdmin && target.is_admin) {
      const { count } = await admin.from("monitor_profiles")
        .select("id", { count: "exact", head: true })
        .eq("is_admin", true).eq("status", "active");
      if ((count ?? 0) <= 1) return json({ error: "LAST_ADMIN" }, 409);
    }
    const { error } = await admin.from("monitor_profiles").update({ is_admin: isAdmin }).eq("id", targetId);
    if (error) return json({ error: error.message }, 400);
    await audit(isAdmin ? "admin_granted" : "admin_revoked", targetId);
    return json({ ok: true });
  }

  if (action === "set_user_monitor") {
    const targetId = String(payload?.user_id ?? "");
    const monitorKey = String(payload?.monitor_key ?? "");
    const enabled = Boolean(payload?.enabled);
    if (!targetId || !monitorKey) return json({ error: "INVALID_USER_MONITOR" }, 400);

    const { data: target, error: targetError } = await admin.from("monitor_profiles")
      .select("id,is_admin,status")
      .eq("id", targetId)
      .maybeSingle();
    if (targetError) return json({ error: targetError.message }, 400);
    if (!target) return json({ error: "USER_NOT_FOUND" }, 404);
    if (target.is_admin) return json({ error: "ADMIN_HAS_ALL_MONITORS" }, 409);

    const { data: monitor, error: monitorError } = await admin.from("monitor_access")
      .select("monitor_key")
      .eq("monitor_key", monitorKey)
      .maybeSingle();
    if (monitorError) return json({ error: monitorError.message }, 400);
    if (!monitor) return json({ error: "MONITOR_NOT_FOUND" }, 404);

    const { error } = await admin.from("user_monitor_access").upsert({
      user_id: targetId,
      monitor_key: monitorKey,
      enabled,
      updated_at: new Date().toISOString(),
      updated_by: actorId,
    });
    if (error) return json({ error: error.message }, 400);
    await audit(enabled ? "user_monitor_granted" : "user_monitor_revoked", targetId, monitorKey);
    return json({ ok: true });
  }

  if (action === "delete_request") {
    const requestId = String(payload?.request_id ?? "");
    if (!requestId) return json({ error: "INVALID_REQUEST" }, 400);
    const { data: request, error: requestError } = await admin.from("monitor_access_requests")
      .select("id,email,display_name,status,registered_at")
      .eq("id", requestId)
      .maybeSingle();
    if (requestError) return json({ error: requestError.message }, 400);
    if (!request) return json({ error: "REQUEST_NOT_FOUND" }, 404);
    if (request.registered_at) return json({ error: "REQUEST_ALREADY_REGISTERED" }, 409);
    const { error } = await admin.from("monitor_access_requests").delete().eq("id", requestId);
    if (error) return json({ error: error.message }, 400);
    await audit("access_request_deleted", null, null, { request_id: requestId, email: request.email, display_name: request.display_name, previous_status: request.status });
    return json({ ok: true });
  }

  if (action === "delete_user") {
    const targetId = String(payload?.user_id ?? "");
    if (!targetId) return json({ error: "INVALID_USER" }, 400);
    if (targetId === actorId) return json({ error: "CANNOT_DELETE_SELF" }, 409);

    const { data: target, error: targetError } = await admin.from("monitor_profiles")
      .select("id,email,display_name,is_admin,status")
      .eq("id", targetId)
      .maybeSingle();
    if (targetError) return json({ error: targetError.message }, 400);
    if (!target) return json({ error: "USER_NOT_FOUND" }, 404);

    if (target.is_admin) {
      const { count } = await admin.from("monitor_profiles")
        .select("id", { count: "exact", head: true })
        .eq("is_admin", true)
        .eq("status", "active");
      if ((count ?? 0) <= 1) return json({ error: "LAST_ADMIN" }, 409);
    }

    await audit("user_deleted", targetId, null, {
      email: target.email,
      display_name: target.display_name,
      previous_status: target.status,
      was_admin: target.is_admin,
    });

    if (target.email) {
      const { error: requestDeleteError } = await admin.from("monitor_access_requests")
        .delete()
        .eq("email", target.email);
      if (requestDeleteError) return json({ error: requestDeleteError.message }, 400);
    }

    const { error: deleteError } = await admin.auth.admin.deleteUser(targetId);
    if (deleteError) return json({ error: deleteError.message }, 400);
    return json({ ok: true });
  }

  if (action === "set_monitor") {
    const monitorKey = String(payload?.monitor_key ?? "");
    if (!monitorKey) return json({ error: "INVALID_MONITOR" }, 400);
    const enabled = Boolean(payload?.enabled);
    const ru = String(payload?.maintenance_message_ru ?? "Технические работы").trim() || "Технические работы";
    const be = String(payload?.maintenance_message_be ?? "Тэхнічныя работы").trim() || "Тэхнічныя работы";
    const { error } = await admin.from("monitor_access").upsert({
      monitor_key: monitorKey,
      enabled,
      maintenance_message_ru: ru,
      maintenance_message_be: be,
      updated_at: new Date().toISOString(),
      updated_by: actorId,
    });
    if (error) return json({ error: error.message }, 400);
    await audit(enabled ? "monitor_unfrozen" : "monitor_frozen", null, monitorKey);
    return json({ ok: true });
  }

  return json({ error: "UNKNOWN_ACTION" }, 400);
});