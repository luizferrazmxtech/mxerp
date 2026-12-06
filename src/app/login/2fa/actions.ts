"use server";

import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/db";
import { registrarAuditoria } from "@/lib/auditoria/registro";
import { COOKIE, confirmarSegundoFator, limparCacheSessoes, sessaoPendente } from "@/lib/auth/sessao";
import { BloqueioLogin, conferirBloqueio, contarFalhas, limparFalhas } from "@/lib/auth/tentativas";
import { conferirCodigo, gerarCodigosRecuperacao, hashRecuperacao, pareceRecuperacao } from "@/lib/auth/totp";
import { decifrar } from "@/lib/seguranca/segredos";

export type EstadoCodigo = { erro?: string; ir?: string; codigos?: string[] } | null;

const MAX_ERROS = 5;
const destinoSeguro = (v: string) => (v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/login") ? v : "/");

async function ip() {
  const h = await headers();
  return (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "local";
}

/** Sessão à espera do código e a chave do contador de erros do usuário. */
async function pendente() {
  const s = await sessaoPendente((await cookies()).get(COOKIE)?.value);
  if (!s) throw new BloqueioLogin("Sua entrada venceu (10 minutos). Volte e entre de novo com e-mail e senha.");
  const chave = `2fa|${s.usuario.id}`;
  await conferirBloqueio([{ k: chave, max: MAX_ERROS }]);
  return { s, u: s.usuario, chave };
}

async function errou(chave: string, usuario: { id: string; nome: string }, sessaoId: string) {
  await contarFalhas([chave]);
  const [t] = await prisma.$queryRaw<{ n: number }[]>`SELECT n FROM "TentativaLogin" WHERE chave = ${chave}`;
  await registrarAuditoria(null, { entidade: "Login", acao: "FALHA", descricao: `Código do Google Authenticator errado para ${usuario.nome} (IP ${await ip()})` });
  if ((t?.n ?? 0) >= MAX_ERROS) {
    await prisma.sessao.deleteMany({ where: { id: sessaoId } }); // 5 códigos errados: precisa da senha de novo (depois de 15 minutos)
    return { erro: "Muitos códigos errados. Espere 15 minutos e entre de novo com e-mail e senha." };
  }
  return { erro: `Código errado. Confira o código no aplicativo (tentativa ${t?.n ?? 1} de ${MAX_ERROS}).` };
}

/** Código do aplicativo (ou um código de recuperação) para quem já cadastrou o Google Authenticator. */
export async function verificarCodigo(_: EstadoCodigo, form: FormData): Promise<EstadoCodigo> {
  try {
    const { s, u, chave } = await pendente();
    if (!u.totpAtivo || !u.totpSegredo) return { erro: "Cadastre o aplicativo primeiro.", ir: "/login/2fa" };
    const codigo = String(form.get("codigo") ?? "").trim();
    let como = "código do aplicativo";
    if (pareceRecuperacao(codigo)) {
      const h = hashRecuperacao(codigo);
      if (!u.totpRecuperacao.includes(h)) return errou(chave, u, s.id);
      await prisma.$executeRaw`UPDATE "Usuario" SET "totpRecuperacao" = array_remove("totpRecuperacao", ${h}) WHERE id = ${u.id}`;
      como = `código de recuperação (restam ${u.totpRecuperacao.length - 1})`;
    } else {
      const passo = conferirCodigo(decifrar(u.totpSegredo), codigo, u.totpUltimoPasso);
      if (passo == null) return errou(chave, u, s.id);
      await prisma.$executeRaw`UPDATE "Usuario" SET "totpUltimoPasso" = ${passo} WHERE id = ${u.id}`;
    }
    await limparFalhas([chave]);
    await confirmarSegundoFator(s.id);
    limparCacheSessoes();
    await registrarAuditoria(u, { entidade: "Login", acao: "ENTRAR", descricao: `Entrou no sistema com ${como} (IP ${await ip()})` });
    return { ir: destinoSeguro(String(form.get("voltar") ?? "/")) };
  } catch (e) {
    return { erro: e instanceof Error ? e.message : String(e) };
  }
}

/** Primeiro acesso: confere o código do aplicativo recém-cadastrado, ativa e mostra os códigos de recuperação. */
export async function ativarDoisFatores(_: EstadoCodigo, form: FormData): Promise<EstadoCodigo> {
  try {
    const { s, u, chave } = await pendente();
    if (u.totpAtivo) return { erro: "O aplicativo já está cadastrado. Digite o código dele.", ir: "/login/2fa" };
    if (!u.totpSegredo) return { erro: "Recarregue a tela para gerar o QR code.", ir: "/login/2fa" };
    const passo = conferirCodigo(decifrar(u.totpSegredo), String(form.get("codigo") ?? ""));
    if (passo == null) return errou(chave, u, s.id);
    const { codigos, hashes } = gerarCodigosRecuperacao();
    // SQL direto: o segredo e os códigos não vão para a auditoria e gravam mesmo com o sistema em "só leitura"
    await prisma.$executeRaw`UPDATE "Usuario" SET "totpAtivo" = true, "totpUltimoPasso" = ${passo}, "totpRecuperacao" = ${hashes} WHERE id = ${u.id}`;
    await limparFalhas([chave]);
    await confirmarSegundoFator(s.id);
    limparCacheSessoes();
    await registrarAuditoria(u, { entidade: "Login", acao: "ENTRAR", descricao: `Cadastrou o Google Authenticator e entrou no sistema (IP ${await ip()})` });
    return { codigos, ir: destinoSeguro(String(form.get("voltar") ?? "/")) };
  } catch (e) {
    return { erro: e instanceof Error ? e.message : String(e) };
  }
}

/** Desistir: apaga a sessão pela metade e volta para o login. */
export async function cancelarEntrada() {
  const c = await cookies();
  const t = c.get(COOKIE)?.value;
  const s = await sessaoPendente(t);
  if (s) await prisma.sessao.deleteMany({ where: { id: s.id } });
  c.delete(COOKIE);
}
