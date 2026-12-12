import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const GRAPH_VERSION = "v19.0";
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const payload = await req.json().catch(() => ({}));
    const envAppId = (Deno.env.get("META_APP_ID") || "").trim();
    const envAppSecret = (Deno.env.get("META_APP_SECRET") || "").trim();

    // 1. Endpoint de verificação de status/configuração (nunca expõe o App Secret)
    if (payload?.action === "status") {
      return jsonResponse({
        configured: Boolean(envAppId && envAppSecret),
        has_app_id: Boolean(envAppId),
        has_app_secret: Boolean(envAppSecret),
        app_id: envAppId || null,
      });
    }

    const appId = envAppId || String(payload?.app_id || "").trim();
    if (!appId || !envAppSecret) {
      return jsonResponse(
        {
          error:
            "Configuração pendente no Supabase: defina os secrets META_APP_ID e META_APP_SECRET na Edge Function meta-oauth-exchange.",
          code: "MISSING_META_APP_SECRETS",
        },
        400
      );
    }

    let shortLivedToken = String(payload?.short_lived_token || "").trim();

    // 2. Troca do Authorization Code pelo User Access Token inicial
    if (!shortLivedToken) {
      const code = String(payload?.code || "").trim();
      const redirectUri = String(payload?.redirect_uri || "").trim();

      if (!code || !redirectUri) {
        return jsonResponse(
          { error: "Parâmetros obrigatórios ausentes: code e redirect_uri." },
          400
        );
      }

      const codeExchangeUrl =
        `${GRAPH_BASE}/oauth/access_token?` +
        new URLSearchParams({
          client_id: appId,
          client_secret: envAppSecret,
          redirect_uri: redirectUri,
          code,
        });

      const codeRes = await fetch(codeExchangeUrl);
      const codeData = await codeRes.json();

      if (!codeRes.ok || !codeData?.access_token) {
        return jsonResponse(
          {
            error:
              codeData?.error?.message ||
              "Falha ao trocar o código OAuth do Facebook por token de acesso.",
            meta_error: codeData?.error || null,
          },
          400
        );
      }

      shortLivedToken = codeData.access_token;
    }

    // 3. Converte automaticamente para Long-Lived User Token (~60 dias)
    let finalToken = shortLivedToken;
    let expiresIn = 60 * 60 * 2; // fallback 2h se troca long-lived falhar

    try {
      const longLivedUrl =
        `${GRAPH_BASE}/oauth/access_token?` +
        new URLSearchParams({
          grant_type: "fb_exchange_token",
          client_id: appId,
          client_secret: envAppSecret,
          fb_exchange_token: shortLivedToken,
        });

      const llRes = await fetch(longLivedUrl);
      const llData = await llRes.json();

      if (llRes.ok && llData?.access_token) {
        finalToken = llData.access_token;
        expiresIn = typeof llData.expires_in === "number" ? llData.expires_in : 60 * 60 * 24 * 60;
      }
    } catch (llErr) {
      console.warn("Aviso ao converter para token de 60 dias:", llErr);
    }

    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    // 4. Busca perfil conectado e permissões concedidas
    let fbUser: { id: string; name: string; avatar_url?: string } | null = null;
    let grantedPermissions: string[] = [];

    try {
      const [meRes, permRes] = await Promise.all([
        fetch(
          `${GRAPH_BASE}/me?` +
            new URLSearchParams({
              fields: "id,name,picture.type(normal)",
              access_token: finalToken,
            })
        ),
        fetch(
          `${GRAPH_BASE}/me/permissions?` +
            new URLSearchParams({
              access_token: finalToken,
            })
        ),
      ]);

      if (meRes.ok) {
        const meData = await meRes.json();
        if (meData?.id) {
          fbUser = {
            id: String(meData.id),
            name: String(meData.name || "Perfil Facebook"),
            avatar_url: meData?.picture?.data?.url || undefined,
          };
        }
      }

      if (permRes.ok) {
        const permData = await permRes.json();
        if (Array.isArray(permData?.data)) {
          grantedPermissions = permData.data
            .filter((p: any) => p?.status === "granted" && p?.permission)
            .map((p: any) => String(p.permission));
        }
      }
    } catch (metaErr) {
      console.warn("Aviso ao buscar dados do perfil conectado:", metaErr);
    }

    return jsonResponse({
      access_token: finalToken,
      token_type: "bearer",
      expires_in: expiresIn,
      expires_at: expiresAt,
      token_source: "facebook_oauth",
      fb_user: fbUser,
      granted_permissions: grantedPermissions,
    });
  } catch (err: any) {
    return jsonResponse(
      { error: err?.message || "Erro interno ao processar login com Facebook." },
      500
    );
  }
});
