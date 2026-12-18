import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PRIMARY_ADMIN_EMAILS = new Set([
  "viniciusmarinhods@gmail.com",
  "antonio.neto@dottech.ai",
]);

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isUserActive(user: any): boolean {
  if (!user?.banned_until) return true;
  const bannedMs = new Date(user.banned_until).getTime();
  if (Number.isNaN(bannedMs)) return true;
  return bannedMs <= Date.now();
}

function resolveUserRole(user: any): "admin" | "manager" {
  const email = String(user?.email || "").trim().toLowerCase();
  if (PRIMARY_ADMIN_EMAILS.has(email)) return "admin";

  const appRole = String(user?.app_metadata?.role || "").trim().toLowerCase();
  if (appRole === "admin" || appRole === "supervisor") return "admin";
  if (appRole === "manager") return "manager";

  const metaRole = String(user?.user_metadata?.role || "").trim().toLowerCase();
  if (metaRole === "admin" || metaRole === "supervisor") return "admin";
  return "manager";
}

function resolveAssignedManager(user: any): string | null {
  const fromApp = String(user?.app_metadata?.manager_name || "").trim();
  if (fromApp) return fromApp;
  const fromMeta = String(user?.user_metadata?.manager_name || "").trim();
  if (fromMeta) return fromMeta;
  return null;
}

function formatManagedUser(user: any) {
  const email = String(user?.email || "").trim().toLowerCase();
  const role = resolveUserRole(user);
  const meta = user?.user_metadata || {};
  const managerName = resolveAssignedManager(user);
  const name =
    String(meta.display_name || meta.name || "").trim() ||
    (email ? email.split("@")[0] : "Usuário");

  return {
    id: String(user.id),
    email,
    name,
    role,
    manager_name: managerName,
    role_title:
      String(meta.role_title || "").trim() ||
      (email === "viniciusmarinhods@gmail.com"
        ? "Supervisor"
        : role === "admin"
        ? "Administrador"
        : "Gestor de Tráfego"),
    avatar_url: typeof meta.avatar_url === "string" && meta.avatar_url.trim() ? meta.avatar_url.trim() : null,
    avatar_initials: typeof meta.avatar_initials === "string" ? meta.avatar_initials.trim() : null,
    avatar_preset_id: typeof meta.avatar_preset_id === "string" ? meta.avatar_preset_id.trim() : null,
    is_active: isUserActive(user),
    is_primary_admin: PRIMARY_ADMIN_EMAILS.has(email),
    email_confirmed_at: user?.email_confirmed_at || null,
    last_sign_in_at: user?.last_sign_in_at || null,
    created_at: user?.created_at || null,
  };
}

function translateAuthError(rawMsg: string): string {
  const lower = (rawMsg || "").toLowerCase();
  if (lower.includes("already been registered") || lower.includes("already exists") || lower.includes("duplicate")) {
    return "Já existe um usuário cadastrado no Supabase com este e-mail.";
  }
  if (lower.includes("password") && (lower.includes("6") || lower.includes("short") || lower.includes("weak"))) {
    return "A senha precisa ter pelo menos 6 caracteres.";
  }
  if (lower.includes("invalid email") || lower.includes("unable to validate email")) {
    return "E-mail inválido. Verifique o endereço informado.";
  }
  return rawMsg || "Não foi possível concluir a operação no Supabase Auth.";
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").trim();
    const serviceRoleKey = (
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
      Deno.env.get("SUPABASE_SECRET_KEY") ||
      ""
    ).trim();

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(
        { ok: false, error: "SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY não configurados." },
        500
      );
    }

    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!jwt) {
      return jsonResponse({ ok: false, error: "Sessão não autenticada. Faça login novamente." }, 401);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: callerData, error: callerErr } = await supabaseAdmin.auth.getUser(jwt);
    const caller = callerData?.user;
    if (callerErr || !caller) {
      return jsonResponse(
        { ok: false, error: "Token de sessão inválido ou expirado. Faça login novamente." },
        401
      );
    }

    if (!isUserActive(caller)) {
      return jsonResponse(
        { ok: false, error: "Seu acesso está desativado. Fale com o supervisor." },
        403
      );
    }

    const callerRole = resolveUserRole(caller);
    const callerIsAdmin = callerRole === "admin";
    const payload = await req.json().catch(() => ({}));
    const action = String(payload?.action || "").trim().toLowerCase();

    // =========================================================================
    // AÇÃO PARA GESTORES E ADMINS: Herdar token Meta OAuth ativo da agência
    // =========================================================================
    if (action === "get_workspace_meta_token") {
      const assignedManager = resolveAssignedManager(caller);
      if (!callerIsAdmin && !assignedManager) {
        return jsonResponse(
          { ok: false, error: "Usuário sem carteira de gestor vinculada." },
          403
        );
      }

      const { data: integrations, error: intErr } = await supabaseAdmin
        .from("user_integrations")
        .select("meta_access_token, token_source, token_expires_at, updated_at")
        .not("meta_access_token", "is", null)
        .order("updated_at", { ascending: false })
        .limit(15);

      if (intErr) {
        return jsonResponse(
          { ok: false, error: `Falha ao consultar integração da agência: ${intErr.message}` },
          500
        );
      }

      const validRows = (integrations || []).filter(
        (r: any) => typeof r?.meta_access_token === "string" && r.meta_access_token.trim().length > 20
      );

      const nowMs = Date.now();
      const nonExpiredOAuth = validRows.find((r: any) => {
        if (r.token_source !== "facebook_oauth") return false;
        if (!r.token_expires_at) return true;
        const expMs = new Date(r.token_expires_at).getTime();
        return Number.isNaN(expMs) || expMs > nowMs;
      });
      const anyOAuth = validRows.find((r: any) => r.token_source === "facebook_oauth");
      const chosen = nonExpiredOAuth || anyOAuth || validRows[0] || null;

      if (!chosen) {
        return jsonResponse({ ok: true, integration: null });
      }

      return jsonResponse({
        ok: true,
        integration: {
          meta_access_token: String(chosen.meta_access_token).trim(),
          token_source: chosen.token_source || "facebook_oauth",
          token_expires_at: chosen.token_expires_at || null,
          updated_at: chosen.updated_at || null,
        },
      });
    }

    // =========================================================================
    // AÇÕES ADMINISTRATIVAS (SOMENTE SUPERVISOR / ADMIN)
    // =========================================================================
    if (!callerIsAdmin) {
      return jsonResponse(
        { ok: false, error: "Acesso restrito: apenas supervisores podem gerenciar usuários." },
        403
      );
    }

    // 1. LISTAR USUÁRIOS DO SUPABASE AUTH + CARTEIRAS DE GESTORES ATIVAS
    if (action === "list") {
      const [usersRes, settingsRes, portfolioRes] = await Promise.all([
        supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 200 }),
        supabaseAdmin.from("account_settings").select("account_id, manager_name"),
        supabaseAdmin.from("agency_portfolio").select("account_id, is_active").eq("is_active", true),
      ]);

      if (usersRes.error) {
        return jsonResponse(
          { ok: false, error: translateAuthError(usersRes.error.message) },
          500
        );
      }

      const activePortfolioIds = new Set(
        (portfolioRes.data || []).map((r: any) => String(r.account_id))
      );
      const usePortfolioFilter = activePortfolioIds.size > 0;

      const managerCounts = new Map<string, number>();
      let totalActiveAccounts = 0;

      for (const row of settingsRes.data || []) {
        const accId = String(row.account_id || "");
        if (usePortfolioFilter && !activePortfolioIds.has(accId)) continue;
        totalActiveAccounts++;
        const mgr = String(row.manager_name || "").trim();
        if (mgr) {
          managerCounts.set(mgr, (managerCounts.get(mgr) || 0) + 1);
        }
      }

      const managerPortfolios = Array.from(managerCounts.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

      const formattedUsers = (usersRes.data?.users || [])
        .map(formatManagedUser)
        .sort((a, b) => {
          if (a.is_primary_admin !== b.is_primary_admin) return a.is_primary_admin ? -1 : 1;
          if (a.role !== b.role) return a.role === "admin" ? -1 : 1;
          return a.name.localeCompare(b.name, "pt-BR");
        });

      return jsonResponse({
        ok: true,
        users: formattedUsers,
        manager_portfolios: managerPortfolios,
        total_active_accounts: totalActiveAccounts,
      });
    }

    // 2. CADASTRAR NOVO USUÁRIO DIRETO NO SUPABASE AUTH (JÁ CONFIRMADO)
    if (action === "create") {
      const name = String(payload?.name || "").trim();
      const email = String(payload?.email || "").trim().toLowerCase();
      const password = String(payload?.password || "");
      const role: "admin" | "manager" = payload?.role === "admin" ? "admin" : "manager";
      const managerName = String(payload?.manager_name || "").trim() || null;

      if (!name || name.length < 2) {
        return jsonResponse({ ok: false, error: "Informe o nome do usuário." }, 400);
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return jsonResponse({ ok: false, error: "Informe um e-mail válido." }, 400);
      }
      if (!password || password.length < 6) {
        return jsonResponse(
          { ok: false, error: "A senha inicial deve ter pelo menos 6 caracteres." },
          400
        );
      }
      if (role === "manager" && !managerName) {
        return jsonResponse(
          { ok: false, error: "Selecione a carteira de gestor vinculada (ex.: Jhonattan, Wilhian ou Maisa)." },
          400
        );
      }

      const roleTitle = role === "admin" ? "Administrador" : "Gestor de Tráfego";
      const { data, error } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        app_metadata: {
          role,
          manager_name: role === "manager" ? managerName : managerName,
        },
        user_metadata: {
          name,
          display_name: name,
          role,
          role_title: roleTitle,
          manager_name: role === "manager" ? managerName : managerName,
        },
      });

      if (error || !data?.user) {
        return jsonResponse(
          { ok: false, error: translateAuthError(error?.message || "Erro ao criar usuário.") },
          400
        );
      }

      return jsonResponse({
        ok: true,
        user: formatManagedUser(data.user),
      });
    }

    // 3. ATUALIZAR USUÁRIO (NOME, E-MAIL, CARTEIRA, SENHA, PAPEL OU STATUS ATIVO/DESATIVADO)
    if (action === "update") {
      const userId = String(payload?.user_id || "").trim();
      if (!userId) {
        return jsonResponse({ ok: false, error: "user_id obrigatório." }, 400);
      }

      const { data: existingRes, error: getErr } = await supabaseAdmin.auth.admin.getUserById(userId);
      const existing = existingRes?.user;
      if (getErr || !existing) {
        return jsonResponse({ ok: false, error: "Usuário não encontrado no Supabase." }, 404);
      }

      const existingEmail = String(existing.email || "").trim().toLowerCase();
      const isPrimaryTarget = PRIMARY_ADMIN_EMAILS.has(existingEmail);
      const isSelf = existing.id === caller.id;

      const nextRole: "admin" | "manager" =
        payload?.role === "admin" || payload?.role === "manager"
          ? payload.role
          : resolveUserRole(existing);

      if ((isPrimaryTarget || isSelf) && nextRole !== "admin") {
        return jsonResponse(
          { ok: false, error: "Não é permitido remover permissão de supervisor deste usuário." },
          400
        );
      }

      if (payload?.is_active === false && (isPrimaryTarget || isSelf)) {
        return jsonResponse(
          { ok: false, error: "Não é permitido desativar o próprio acesso ou o supervisor principal." },
          400
        );
      }

      const nextName =
        typeof payload?.name === "string" && payload.name.trim()
          ? payload.name.trim()
          : String(existing.user_metadata?.display_name || existing.user_metadata?.name || "").trim();

      const nextEmail =
        typeof payload?.email === "string" && payload.email.trim()
          ? payload.email.trim().toLowerCase()
          : existingEmail;

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
        return jsonResponse({ ok: false, error: "E-mail inválido." }, 400);
      }

      const nextManagerName =
        payload?.manager_name !== undefined
          ? String(payload.manager_name || "").trim() || null
          : resolveAssignedManager(existing);

      if (nextRole === "manager" && !nextManagerName) {
        return jsonResponse(
          { ok: false, error: "Gestores precisam ter uma carteira vinculada." },
          400
        );
      }

      const updateAttrs: Record<string, unknown> = {
        app_metadata: {
          ...(existing.app_metadata || {}),
          role: nextRole,
          manager_name: nextManagerName,
        },
        user_metadata: {
          ...(existing.user_metadata || {}),
          name: nextName,
          display_name: nextName,
          role: nextRole,
          manager_name: nextManagerName,
          role_title:
            existing.user_metadata?.role_title ||
            (nextRole === "admin" ? "Administrador" : "Gestor de Tráfego"),
        },
      };

      if (nextEmail !== existingEmail) {
        updateAttrs.email = nextEmail;
        updateAttrs.email_confirm = true;
      }

      if (typeof payload?.password === "string" && payload.password.length > 0) {
        if (payload.password.length < 6) {
          return jsonResponse(
            { ok: false, error: "A nova senha deve ter pelo menos 6 caracteres." },
            400
          );
        }
        updateAttrs.password = payload.password;
      }

      if (typeof payload?.is_active === "boolean") {
        updateAttrs.ban_duration = payload.is_active ? "none" : "876000h";
      }

      const { data: updatedData, error: updateErr } =
        await supabaseAdmin.auth.admin.updateUserById(userId, updateAttrs as any);

      if (updateErr || !updatedData?.user) {
        return jsonResponse(
          { ok: false, error: translateAuthError(updateErr?.message || "Erro ao atualizar usuário.") },
          400
        );
      }

      return jsonResponse({
        ok: true,
        user: formatManagedUser(updatedData.user),
      });
    }

    // 4. EXCLUIR USUÁRIO DO SUPABASE AUTH
    if (action === "delete") {
      const userId = String(payload?.user_id || "").trim();
      if (!userId) {
        return jsonResponse({ ok: false, error: "user_id obrigatório." }, 400);
      }

      const { data: existingRes } = await supabaseAdmin.auth.admin.getUserById(userId);
      const existing = existingRes?.user;
      if (!existing) {
        return jsonResponse({ ok: false, error: "Usuário não encontrado no Supabase." }, 404);
      }

      const existingEmail = String(existing.email || "").trim().toLowerCase();
      if (existing.id === caller.id || PRIMARY_ADMIN_EMAILS.has(existingEmail)) {
        return jsonResponse(
          { ok: false, error: "Não é permitido excluir o próprio acesso ou o supervisor principal." },
          400
        );
      }

      const { error: delErr } = await supabaseAdmin.auth.admin.deleteUser(userId);
      if (delErr) {
        return jsonResponse(
          { ok: false, error: translateAuthError(delErr.message) },
          400
        );
      }

      return jsonResponse({ ok: true, deleted_id: userId });
    }

    return jsonResponse({ ok: false, error: `Ação inválida: "${action}".` }, 400);
  } catch (err: any) {
    return jsonResponse(
      { ok: false, error: err?.message || "Erro interno na função manage-users." },
      500
    );
  }
});
