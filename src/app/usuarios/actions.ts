"use server";

import { revalidatePath } from "next/cache";
import { Prisma, type PapelUsuario } from "@prisma/client";
import { prisma } from "@/lib/db";
import { exigirUsuario } from "@/lib/auth/atual";
import { hashSenha } from "@/lib/auth/senha";
import { conferirLimiteUsuarios } from "@/lib/licenca/licenca";
import { limparCacheSessoes } from "@/lib/auth/sessao";
import { registrarAuditoria } from "@/lib/auditoria/registro";
import { lerPapelPorLoja } from "@/lib/auth/papelLoja";
import { limparCacheLojas } from "@/lib/empresa/loja";

export type Estado = { ok: boolean; mensagem: string } | null;
const str = (x: FormDataEntryValue | null) => String(x ?? "").trim();
const PAPEIS: PapelUsuario[] = ["ADMIN", "GERENTE", "OPERADOR", "TECNICO", "CAIXA"];
const papel = (x: string) => (PAPEIS.includes(x as PapelUsuario) ? (x as PapelUsuario) : "OPERADOR");

/** Empresas marcadas no "Novo usuário": todas marcadas (ou nenhuma) = [] (todas). */
async function lojasDoFormulario(form: FormData) {
  const marcadas = form.getAll("loja").map(String);
  if (!marcadas.length) return [];
  const ativas = await prisma.empresa.findMany({ where: { ativa: true }, select: { id: true } });
  const validas = marcadas.filter((x) => ativas.some((e) => e.id === x));
  return validas.length && validas.length < ativas.length ? validas : [];
}

export async function criarUsuario(_: Estado, form: FormData): Promise<Estado> {
  await exigirUsuario(["ADMIN"]);
  try {
    const email = str(form.get("email")).toLowerCase();
    if (!email.includes("@")) throw new Error("E-mail inválido");
    if (await prisma.usuario.findUnique({ where: { email } })) throw new Error("Já existe usuário com esse e-mail");
    await conferirLimiteUsuarios();
    await prisma.usuario.create({
      data: {
        nome: str(form.get("nome")) || email, email, papel: papel(str(form.get("papel"))),
        tecnico: form.get("tecnico") === "on", vendedor: form.get("vendedor") === "on",
        // sem empresa marcada (ou com todas) = todas, inclusive as cadastradas depois
        lojas: await lojasDoFormulario(form),
        senhaHash: await hashSenha(str(form.get("senha"))),
      },
    });
    revalidatePath("/usuarios");
    return { ok: true, mensagem: "Usuário criado. Passe a senha para a pessoa e peça para ela trocar em Minha senha." };
  } catch (e) {
    return { ok: false, mensagem: e instanceof Error ? e.message : String(e) };
  }
}

export async function alterarUsuario(form: FormData) {
  const eu = await exigirUsuario(["ADMIN"]);
  const id = str(form.get("id"));
  const ativo = form.get("ativo") === "on";
  const novo = papel(str(form.get("papel")));
  if (id === eu.id && (!ativo || novo !== "ADMIN")) throw new Error("Você não pode tirar o seu próprio acesso de administrador");
  if (ativo) {
    const antes = await prisma.usuario.findUnique({ where: { id }, select: { ativo: true, acessoSistema: true } });
    if (antes?.acessoSistema && !antes.ativo) await conferirLimiteUsuarios(id);
  }
  await prisma.usuario.update({ where: { id }, data: { papel: novo, ativo, tecnico: form.get("tecnico") === "on", vendedor: form.get("vendedor") === "on" } });
  if (!ativo) await prisma.sessao.deleteMany({ where: { usuarioId: id } });
  revalidatePath("/usuarios");
}

export async function redefinirSenha(_: Estado, form: FormData): Promise<Estado> {
  await exigirUsuario(["ADMIN"]);
  try {
    const id = str(form.get("id"));
    await prisma.usuario.update({ where: { id }, data: { senhaHash: await hashSenha(str(form.get("senha"))) } });
    await prisma.sessao.deleteMany({ where: { usuarioId: id } });
    return { ok: true, mensagem: "Senha redefinida" };
  } catch (e) {
    return { ok: false, mensagem: e instanceof Error ? e.message : String(e) };
  }
}

export async function salvarPermissoesAcao(_: { ok: boolean; mensagem: string; ir?: string } | null, form: FormData) {
  await exigirUsuario(["ADMIN"]);
  const { salvarPermissoes } = await import("@/lib/auth/permissoesAcao");
  try {
    await salvarPermissoes(new Set(form.getAll("p").map(String)), form.get("padrao") === "1");
  } catch (e) {
    return { ok: false, mensagem: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/usuarios/permissoes");
  return { ok: true, mensagem: form.get("padrao") === "1" ? "Permissões voltaram ao padrão" : "Permissões salvas" };
}

/**
 * Zera o Google Authenticator de um usuário (celular perdido ou trocado): ele entra só com a senha e pode ativar de
 * novo em Minha senha. As sessões abertas dele caem.
 */
export async function zerarDoisFatores(form: FormData) {
  const eu = await exigirUsuario(["ADMIN"]);
  const id = str(form.get("id"));
  const u = await prisma.usuario.findUnique({ where: { id }, select: { nome: true } });
  if (!u) return;
  // SQL direto: o segredo não passa pela auditoria automática
  await prisma.$executeRaw`UPDATE "Usuario" SET "totpAtivo" = false, "totpSegredo" = NULL, "totpUltimoPasso" = NULL, "totpRecuperacao" = '{}' WHERE id = ${id}`;
  await prisma.sessao.deleteMany({ where: { usuarioId: id } });
  limparCacheSessoes();
  await registrarAuditoria(eu, { entidade: "Usuario", entidadeId: id, acao: "ALTERAR", descricao: `Zerou o Google Authenticator de ${u.nome}` });
  revalidatePath("/usuarios");
}

/**
 * Empresas em que o usuário entra e o papel dele em cada uma (Usuários › Empresas). "Todas" grava lojas vazio:
 * entra também nas empresas cadastradas depois. Papel igual ao geral não é gravado.
 */
export async function salvarEmpresasUsuario(_: Estado, form: FormData): Promise<Estado> {
  const eu = await exigirUsuario(["ADMIN"]);
  try {
    const id = str(form.get("id"));
    const u = await prisma.usuario.findUnique({ where: { id }, select: { nome: true, papel: true, lojas: true, papelPorLoja: true } });
    if (!u) throw new Error("Usuário não encontrado");
    const empresas = await prisma.empresa.findMany({ select: { id: true, ativa: true } });
    const existe = new Set(empresas.map((e) => e.id));
    const todas = form.get("modo") === "todas";
    const marcadas = form.getAll("loja").map(String).filter((x) => existe.has(x));
    if (!todas && !marcadas.length) throw new Error("Marque no mínimo uma empresa");
    if (!todas && !empresas.some((e) => e.ativa && marcadas.includes(e.id))) throw new Error("Marque no mínimo uma empresa ativa");
    const papelPorLoja: Record<string, PapelUsuario> = {};
    for (const e of empresas) {
      const p = str(form.get(`papel_${e.id}`));
      if (!p || !PAPEIS.includes(p as PapelUsuario) || p === u.papel) continue;
      if (!todas && !marcadas.includes(e.id)) continue;
      papelPorLoja[e.id] = p as PapelUsuario;
    }
    const lojas = todas ? [] : marcadas;
    if (id === eu.id) {
      // ninguém se tranca para fora: o administrador não muda o próprio acesso nem o próprio papel por empresa
      const mesmo = JSON.stringify([...lojas].sort()) === JSON.stringify([...u.lojas].sort())
        && JSON.stringify(papelPorLoja) === JSON.stringify(lerPapelPorLoja(u.papelPorLoja));
      if (!mesmo) throw new Error("Você não pode mudar as suas próprias empresas nem o seu papel nelas. Peça a outro administrador.");
    }
    await prisma.usuario.update({ where: { id }, data: { lojas, papelPorLoja: Object.keys(papelPorLoja).length ? papelPorLoja : Prisma.DbNull } });
    limparCacheLojas();
    await registrarAuditoria(eu, {
      entidade: "Usuario", entidadeId: id, acao: "ALTERAR",
      descricao: `Empresas de ${u.nome}: ${todas ? "todas" : `${lojas.length} marcada(s)`}${Object.keys(papelPorLoja).length ? `, papel diferente em ${Object.keys(papelPorLoja).length}` : ""}`,
    });
    revalidatePath("/usuarios");
    return { ok: true, mensagem: "Empresas do usuário salvas. Vale a partir da próxima tela que ele abrir." };
  } catch (e) {
    return { ok: false, mensagem: e instanceof Error ? e.message : String(e) };
  }
}
