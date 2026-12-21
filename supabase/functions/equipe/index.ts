// Gerencia a equipe do painel: adicionar e remover funcionário (cargo "user").
// SÓ o dono (cargo "admin") pode chamar. A senha é criada direto no login do Supabase (guardada com hash), nunca fica no banco em texto.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const svc = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "METODO" }, 405);

  // quem está chamando? valida o login e confere que é o dono
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ error: "SEM_LOGIN" }, 401);
  const { data: u } = await svc.auth.getUser(jwt);
  const caller = u?.user?.id;
  if (!caller) return json({ error: "SEM_LOGIN" }, 401);
  const { data: me } = await svc.from("admins").select("role").eq("user_id", caller).maybeSingle();
  if (me?.role !== "admin") return json({ error: "SOMENTE_DONO" }, 403);

  const body = await req.json().catch(() => ({}));
  const action = body?.action;

  if (action === "list") {
    const { data: rows } = await svc.from("admins").select("user_id, role").order("role");
    const { data: list } = await svc.auth.admin.listUsers({ perPage: 200 });
    const byId: Record<string, string> = {};
    (list?.users || []).forEach((x: any) => { byId[x.id] = x.email || ""; });
    return json({ ok: true, equipe: (rows || []).map(r => ({ user_id: r.user_id, role: r.role, email: byId[r.user_id] || "", eu: r.user_id === caller })) });
  }

  if (action === "create") {
    const email = String(body?.email || "").trim().toLowerCase();
    const senha = String(body?.password || "");
    if (!EMAIL.test(email)) return json({ error: "EMAIL_INVALIDO" }, 400);
    if (senha.length < 6) return json({ error: "SENHA_CURTA" }, 400);
    const { data: novo, error } = await svc.auth.admin.createUser({ email, password: senha, email_confirm: true });
    if (error || !novo?.user) {
      const msg = String(error?.message || "");
      if (/already|exist|registered/i.test(msg)) return json({ error: "EMAIL_JA_USADO" }, 409);
      return json({ error: "FALHA_CRIAR", detail: msg }, 400);
    }
    const { error: e2 } = await svc.from("admins").insert({ user_id: novo.user.id, role: "user" });
    if (e2) { await svc.auth.admin.deleteUser(novo.user.id).catch(() => {}); return json({ error: "FALHA_CRIAR", detail: e2.message }, 400); }
    return json({ ok: true, email, role: "user" });
  }

  if (action === "remove") {
    const target = String(body?.user_id || "");
    if (!target) return json({ error: "SEM_ALVO" }, 400);
    if (target === caller) return json({ error: "NAO_REMOVA_VOCE" }, 400);
    const { data: alvo } = await svc.from("admins").select("role").eq("user_id", target).maybeSingle();
    if (!alvo) return json({ error: "NAO_ACHOU" }, 404);
    if (alvo.role === "admin") return json({ error: "NAO_REMOVA_DONO" }, 400); // dono não é removido por aqui
    await svc.from("admins").delete().eq("user_id", target);
    await svc.auth.admin.deleteUser(target).catch(() => {});
    return json({ ok: true });
  }

  return json({ error: "ACAO_DESCONHECIDA" }, 400);
});
