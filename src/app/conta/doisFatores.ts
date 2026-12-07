"use server";

import QRCode from "qrcode";
import { prisma } from "@/lib/db";
import { exigirUsuario } from "@/lib/auth/atual";
import { limparCacheSessoes } from "@/lib/auth/sessao";
import { registrarAuditoria } from "@/lib/auditoria/registro";
import { BloqueioLogin, conferirBloqueio, contarFalhas, limparFalhas } from "@/lib/auth/tentativas";
import { conferirCodigo, enderecoOtpauth, gerarCodigosRecuperacao, gerarSegredo, hashRecuperacao, pareceRecuperacao } from "@/lib/auth/totp";
import { cifrar, decifrar } from "@/lib/seguranca/segredos";

/**
 * Google Authenticator opcional (decisão do Luiz, 07/12/2026): cada usuário ativa ou desativa em Minha senha.
 * Gravações por SQL direto: o segredo e os códigos ficam fora da auditoria automática.
 */
export type EstadoDuasEtapas = { erro?: string; qr?: string; segredo?: string; codigos?: string[]; ativo?: boolean } | null;

const MAX_ERROS = 5;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Confere o código (ou um código de recuperação, se aceito) com o mesmo contador de erros da entrada. */
async function conferir(u: { id: string; totpSegredo: string | null; totpUltimoPasso: number | null; totpRecuperacao: string[] }, codigo: string, aceitaRecuperacao: boolean) {
  const chave = `2fa|${u.id}`;
  await conferirBloqueio([{ k: chave, max: MAX_ERROS }]);
  let ok = false;
  if (aceitaRecuperacao && pareceRecuperacao(codigo)) {
    const h = hashRecuperacao(codigo);
    ok = u.totpRecuperacao.includes(h);
    if (ok) await prisma.$executeRaw`UPDATE "Usuario" SET "totpRecuperacao" = array_remove("totpRecuperacao", ${h}) WHERE id = ${u.id}`;
  } else if (u.totpSegredo) {
    const passo = conferirCodigo(decifrar(u.totpSegredo), codigo, u.totpUltimoPasso);
    ok = passo != null;
    if (ok) await prisma.$executeRaw`UPDATE "Usuario" SET "totpUltimoPasso" = ${passo} WHERE id = ${u.id}`;
  }
  if (!ok) {
    await contarFalhas([chave]);
    throw new BloqueioLogin("Código errado. Confira o código no aplicativo.");
  }
  await limparFalhas([chave]);
}

/** Passo 1: gera o segredo (guardado cifrado, ainda desligado) e devolve o QR code. */
export async function iniciarDuasEtapas(): Promise<EstadoDuasEtapas> {
  const u = await exigirUsuario();
  if (u.totpAtivo) return { ativo: true };
  try {
    const segredo = gerarSegredo();
    await prisma.$executeRaw`UPDATE "Usuario" SET "totpSegredo" = ${cifrar(segredo)}, "totpAtivo" = false, "totpUltimoPasso" = NULL WHERE id = ${u.id}`;
    limparCacheSessoes();
    const qr = await QRCode.toDataURL(enderecoOtpauth(segredo, u.email ?? u.nome), { margin: 1, width: 220 });
    return { qr, segredo: segredo.replace(/(.{4})/g, "$1 ").trim() };
  } catch (e) {
    return { erro: msg(e) };
  }
}

/** Passo 2: o primeiro código do aplicativo confirma; liga e devolve os códigos de recuperação (mostrados uma vez). */
export async function ativarDuasEtapas(_: EstadoDuasEtapas, form: FormData): Promise<EstadoDuasEtapas> {
  const u = await exigirUsuario();
  try {
    const atual = await prisma.usuario.findUniqueOrThrow({ where: { id: u.id }, select: { id: true, totpAtivo: true, totpSegredo: true, totpUltimoPasso: true, totpRecuperacao: true } });
    if (atual.totpAtivo) return { ativo: true };
    if (!atual.totpSegredo) return { erro: "Clique em Ativar de novo para gerar o QR code." };
    await conferir(atual, String(form.get("codigo") ?? ""), false);
    const { codigos, hashes } = gerarCodigosRecuperacao();
    await prisma.$executeRaw`UPDATE "Usuario" SET "totpAtivo" = true, "totpRecuperacao" = ${hashes} WHERE id = ${u.id}`;
    limparCacheSessoes();
    await registrarAuditoria(u, { entidade: "Usuario", entidadeId: u.id, acao: "ALTERAR", descricao: `${u.nome} ativou o Google Authenticator` });
    return { codigos, ativo: true };
  } catch (e) {
    return { erro: msg(e) };
  }
}

/** Desligar (pede o código do aplicativo ou de recuperação, para quem só achou o computador aberto não desligar). */
export async function desativarDuasEtapas(_: EstadoDuasEtapas, form: FormData): Promise<EstadoDuasEtapas> {
  const u = await exigirUsuario();
  try {
    const atual = await prisma.usuario.findUniqueOrThrow({ where: { id: u.id }, select: { id: true, totpAtivo: true, totpSegredo: true, totpUltimoPasso: true, totpRecuperacao: true } });
    if (!atual.totpAtivo) return { ativo: false };
    await conferir(atual, String(form.get("codigo") ?? ""), true);
    await prisma.$executeRaw`UPDATE "Usuario" SET "totpAtivo" = false, "totpSegredo" = NULL, "totpUltimoPasso" = NULL, "totpRecuperacao" = '{}' WHERE id = ${u.id}`;
    limparCacheSessoes();
    await registrarAuditoria(u, { entidade: "Usuario", entidadeId: u.id, acao: "ALTERAR", descricao: `${u.nome} desativou o Google Authenticator` });
    return { ativo: false };
  } catch (e) {
    return { erro: msg(e) };
  }
}

/** Códigos de recuperação novos (os anteriores deixam de valer). */
export async function novosCodigosRecuperacao(_: EstadoDuasEtapas, form: FormData): Promise<EstadoDuasEtapas> {
  const u = await exigirUsuario();
  try {
    const atual = await prisma.usuario.findUniqueOrThrow({ where: { id: u.id }, select: { id: true, totpAtivo: true, totpSegredo: true, totpUltimoPasso: true, totpRecuperacao: true } });
    if (!atual.totpAtivo) return { ativo: false };
    await conferir(atual, String(form.get("codigo") ?? ""), false);
    const { codigos, hashes } = gerarCodigosRecuperacao();
    await prisma.$executeRaw`UPDATE "Usuario" SET "totpRecuperacao" = ${hashes} WHERE id = ${u.id}`;
    return { codigos, ativo: true };
  } catch (e) {
    return { erro: msg(e) };
  }
}
