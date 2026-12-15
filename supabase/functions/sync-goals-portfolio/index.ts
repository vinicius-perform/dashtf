import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-goals-sync-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizeAccountId(raw: unknown): string {
  return String(raw || "").trim().replace(/^act_/i, "").replace(/\D/g, "");
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const expectedSecret = (Deno.env.get("GOALS_SYNC_SECRET") || "").trim();
    if (expectedSecret) {
      const provided = (req.headers.get("x-goals-sync-secret") || "").trim();
      if (provided !== expectedSecret) {
        return jsonResponse({ error: "Não autorizado (x-goals-sync-secret inválido)." }, 401);
      }
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: "SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY ausentes." }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const payload = await req.json().catch(() => ({}));

    const githubPat = (Deno.env.get("GITHUB_PAT") || "").trim();
    const githubRepo = (Deno.env.get("GITHUB_REPO") || "vinicius-perform/dashtf").trim();
    const workflowFile = (Deno.env.get("GITHUB_WORKFLOW_FILE") || "sync-goals-portfolio.yml").trim();
    const workflowUrl = `https://github.com/${githubRepo}/actions/workflows/${workflowFile}`;

    if (payload?.action === "status") {
      const { data: latest } = await supabase
        .from("goals_sync_runs")
        .select("*")
        .order("synced_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      return jsonResponse({
        ok: true,
        cloud_trigger_configured: Boolean(githubPat),
        workflow_url: workflowUrl,
        latest_run: latest || null,
      });
    }

    if (payload?.action === "trigger") {
      if (!githubPat) {
        return jsonResponse(
          {
            ok: false,
            error:
              "Secret GITHUB_PAT não configurado no Supabase. Adicione GITHUB_PAT nos Secrets das Edge Functions para disparar o robô em nuvem em 1 clique.",
            workflow_url: workflowUrl,
          },
          400
        );
      }

      const isSalesOnly = payload?.workflow === "sales";
      const targetWorkflowFile = isSalesOnly ? "sync-goals-sales.yml" : workflowFile;
      const targetWorkflowUrl = `https://github.com/${githubRepo}/actions/workflows/${targetWorkflowFile}`;
      const skipCpl = payload?.skip_cpl === true ? "true" : "false";
      const dispatchBody = isSalesOnly
        ? { ref: "main" }
        : { ref: "main", inputs: { skip_cpl: skipCpl } };

      const dispatchRes = await fetch(
        `https://api.github.com/repos/${githubRepo}/actions/workflows/${targetWorkflowFile}/dispatches`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${githubPat}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json",
            "User-Agent": "DashTF-Goals-Sync",
          },
          body: JSON.stringify(dispatchBody),
        }
      );

      if (!dispatchRes.ok) {
        const errBody = await dispatchRes.text().catch(() => "");
        return jsonResponse(
          {
            ok: false,
            error: `GitHub Actions recusou o disparo (HTTP ${dispatchRes.status}): ${errBody || "verifique o token GITHUB_PAT e se o workflow já foi enviado ao branch main."}`,
            workflow_url: targetWorkflowUrl,
          },
          400
        );
      }

      return jsonResponse({
        ok: true,
        triggered: true,
        workflow_url: targetWorkflowUrl,
        triggered_at: new Date().toISOString(),
      });
    }

    const rawAccounts: any[] = Array.isArray(payload?.accounts) ? payload.accounts : [];
    const unmatchedProjects: string[] = Array.isArray(payload?.unmatched_projects)
      ? payload.unmatched_projects.map((v: any) => String(v))
      : [];
    const replacePortfolio = payload?.replace_portfolio !== false;
    const source = String(payload?.source || "goals_agent");
    const notes = payload?.notes ? String(payload.notes) : null;
    const now = new Date().toISOString();

    const deduped = new Map<
      string,
      {
        account_id: string;
        client_name: string;
        manager_name: string;
        bm_name: string | null;
        meta_cpl: number | null;
      }
    >();

    for (const item of rawAccounts) {
      const accId = normalizeAccountId(item?.account_id || item?.meta_account_id || item?.id);
      if (accId.length < 8) {
        if (item?.client_name) {
          unmatchedProjects.push(
            `${item.client_name} (${item.manager_name || "Sem gestor"})`
          );
        }
        continue;
      }
      const rawCpl = Number(item?.meta_cpl);
      deduped.set(accId, {
        account_id: accId,
        client_name: String(item?.client_name || item?.name || `Conta ${accId}`).trim(),
        manager_name: String(item?.manager_name || item?.gestor || "Sem gestor").trim(),
        bm_name: item?.bm_name ? String(item.bm_name).trim() : null,
        meta_cpl: !isNaN(rawCpl) && rawCpl > 0 ? Number(rawCpl.toFixed(2)) : null,
      });
    }

    const matched = Array.from(deduped.values());
    const managersSummary: Record<string, number> = {};
    for (const m of matched) {
      managersSummary[m.manager_name] = (managersSummary[m.manager_name] || 0) + 1;
    }

    // 1. Atualiza agency_portfolio (marca contas ativas dos gestores e desmarca as removidas)
    if (matched.length > 0) {
      const activeIds = new Set(matched.map((m) => m.account_id));

      if (replacePortfolio) {
        const { data: existingRows } = await supabase
          .from("agency_portfolio")
          .select("account_id, is_active");

        const toDeactivate = (existingRows || [])
          .filter((r: any) => r.is_active && !activeIds.has(String(r.account_id)))
          .map((r: any) => r.account_id);

        if (toDeactivate.length > 0) {
          await supabase
            .from("agency_portfolio")
            .update({ is_active: false })
            .in("account_id", toDeactivate);
        }
      }

      const portfolioRows = matched.map((m) => ({
        account_id: m.account_id,
        account_name: m.client_name,
        is_active: true,
        added_at: now,
      }));

      await supabase
        .from("agency_portfolio")
        .upsert(portfolioRows, { onConflict: "account_id" });

      // 2. Atualiza account_settings PRESERVANDO claude_project_url, meta_cpl, meta_cps e payment_mode
      const { data: existingSettings } = await supabase
        .from("account_settings")
        .select("*")
        .in(
          "account_id",
          matched.map((m) => m.account_id)
        );

      const settingsById = new Map<string, any>();
      (existingSettings || []).forEach((row: any) => {
        settingsById.set(String(row.account_id), row);
      });

      const settingsRows = matched.map((m) => {
        const prev = settingsById.get(m.account_id) || {};
        return {
          account_id: m.account_id,
          display_name: m.client_name || prev.display_name || null,
          bm_id: prev.bm_id || null,
          bm_name: m.bm_name || prev.bm_name || null,
          manager_name: m.manager_name,
          goals_project_name: m.client_name,
          goals_synced_at: now,
          payment_mode: prev.payment_mode || "auto",
          meta_cpl: m.meta_cpl !== null ? m.meta_cpl : (prev.meta_cpl ?? null),
          meta_cps: prev.meta_cps ?? null,
          alert_days_threshold: prev.alert_days_threshold ?? 3,
          claude_project_url: prev.claude_project_url ?? null,
          updated_at: now,
        };
      });

      await supabase
        .from("account_settings")
        .upsert(settingsRows, { onConflict: "account_id" });
    }

    // 3. Grava histórico da sincronização em goals_sync_runs
    const status =
      matched.length === 0 ? "ERROR" : unmatchedProjects.length > 0 ? "PARTIAL" : "SUCCESS";

    const runPayload = {
      status,
      source,
      total_projects: rawAccounts.length,
      matched_accounts: matched.length,
      unmatched_projects: unmatchedProjects,
      managers_summary: managersSummary,
      schedule_label: "Domingo e Quarta às 23:59",
      notes,
      synced_at: now,
    };

    await supabase.from("goals_sync_runs").insert(runPayload);

    return jsonResponse({
      ok: true,
      ...runPayload,
    });
  } catch (err: any) {
    return jsonResponse(
      { error: err?.message || "Erro interno ao processar sincronização do Goals." },
      500
    );
  }
});
