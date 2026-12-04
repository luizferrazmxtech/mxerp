"use server";

import { avisoAutomaticoOs } from "@/lib/whatsapp/os";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { exigirAcao, exigirUsuario } from "@/lib/auth/atual";
import { configOs } from "./config";
import { definirOrigemItens } from "./itensCarro";
import { carroDoTecnico } from "@/lib/estoque/carro";
import { alterarSituacaoOrdem } from "./ordens";
import { duracao, iniciarTrabalho, pararTrabalho } from "./trabalho";
import { cancelarPercurso, encerrarPercurso, iniciarPercurso, km, posicaoValida } from "./deslocamento";
import { pode } from "@/lib/auth/permissoesAcao";
import { anexarFoto, anotarTecnico, excluirFoto, lancarItemTecnico, marcarInstalado, podeMexerNaOs, removerItemTecnico } from "./tecnico";

/** Ações da tela do técnico (/tecnico). Cada uma confere login, a permissão por ação e se o usuário é técnico/equipe da OS. */

export type RespostaTecnico = { ok: boolean; mensagem: string };
const erro = (e: unknown): RespostaTecnico => ({ ok: false, mensagem: e instanceof Error ? e.message : String(e) });
const atualizar = (osId: string) => { revalidatePath(`/tecnico/${osId}`); revalidatePath("/tecnico"); revalidatePath(`/os/${osId}`); };

export async function lancarItemAcao(osId: string, item: { tipo: "produto" | "servico"; id: string; quantidade: number; detalhes?: string; instalado?: boolean; doCarro?: boolean }): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try {
    const r = await lancarItemTecnico(u, osId, item);
    atualizar(osId);
    if (item.tipo === "servico") return { ok: true, mensagem: "Serviço lançado na OS." };
    if (!r.alocacoes.length) return { ok: true, mensagem: "Produto lançado na OS." };
    const locais = await prisma.local.findMany({ where: { id: { in: r.alocacoes.map((a) => a.localId).filter((x): x is string => !!x) } }, select: { id: true, codigo: true } });
    const onde = r.alocacoes.map((a) => `${a.localId ? locais.find((l) => l.id === a.localId)?.codigo ?? "?" : "EM FALTA"} (${a.quantidade.toLocaleString("pt-BR")})`).join(", ");
    return { ok: true, mensagem: `Produto lançado e reservado. Pegar em: ${onde}.` };
  } catch (e) { return erro(e); }
}

/** "Saiu do carro": troca de onde sai a peça (carro da equipe ou loja) e refaz a reserva. */
export async function origemItemAcao(osId: string, itemId: string, doCarro: boolean): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try {
    if (!(await podeMexerNaOs(prisma, u, osId))) throw new Error("Você não é técnico desta OS nem da equipe dela");
    const carro = await carroDoTecnico(prisma, u.id, osId);
    if (!carro) throw new Error("Sua equipe não tem carro com estoque cadastrado");
    await definirOrigemItens(osId, [{ itemId, localId: doCarro ? carro : null }], u, { membro: u.id });
    atualizar(osId);
    return { ok: true, mensagem: doCarro ? "Marcado: a peça sai do carro." : "A peça volta a sair do estoque da loja." };
  } catch (e) { return erro(e); }
}

export async function removerItemAcao(osId: string, tipo: "produto" | "servico", itemId: string): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try { await removerItemTecnico(u, osId, tipo, itemId); atualizar(osId); return { ok: true, mensagem: "Item retirado da OS." }; } catch (e) { return erro(e); }
}

export async function marcarInstaladoAcao(osId: string, tipo: "produto" | "servico", itemId: string, instalado: boolean): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try { await marcarInstalado(u, osId, tipo, itemId, instalado); atualizar(osId); return { ok: true, mensagem: instalado ? "Marcado." : "Desmarcado." }; } catch (e) { return erro(e); }
}

export async function enviarFotoAcao(form: FormData): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoFotos");
  const osId = String(form.get("osId") ?? "");
  try {
    const f = form.get("foto");
    if (!(f instanceof File) || !f.size) throw new Error("Tire ou escolha uma foto");
    await anexarFoto(u, osId, { nome: f.name, tipo: f.type, dados: Buffer.from(await f.arrayBuffer()) }, String(form.get("itemId") ?? "") || null);
    atualizar(osId);
    return { ok: true, mensagem: "Foto anexada à OS." };
  } catch (e) { return erro(e); }
}

export async function excluirFotoAcao(osId: string, anexoId: string): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoFotos");
  try { await excluirFoto(u, osId, anexoId); atualizar(osId); return { ok: true, mensagem: "Foto apagada." }; } catch (e) { return erro(e); }
}

export async function anotarAcao(osId: string, texto: string): Promise<RespostaTecnico> {
  const u = await exigirUsuario();
  try { await anotarTecnico(u, osId, texto); atualizar(osId); return { ok: true, mensagem: "Anotação salva." }; } catch (e) { return erro(e); }
}

/** Troca de situação pela tela do técnico: mesma regra da OS (permissão "os.situacao" e grupos bloqueados) e só nas OS dele. */
export async function situacaoTecnicoAcao(osId: string, situacaoId: string): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.situacao");
  try {
    if (!(await podeMexerNaOs(prisma, u, osId))) throw new Error("Você não é técnico desta OS nem da equipe dela");
    const antes = (await prisma.ordemServico.findUnique({ where: { id: osId }, select: { situacaoId: true } }))?.situacaoId ?? null;
    const r = await alterarSituacaoOrdem(osId, situacaoId, u, { permitirNegativo: (await configOs()).estoqueNegativo });
    const zap = await avisoAutomaticoOs(osId, antes, u);
    atualizar(osId);
    return { ok: true, mensagem: `Situação: ${r.para.nome}.${zap ? ` ${zap}` : ""}` };
  } catch (e) { return erro(e); }
}

// ---------- tempo de mão de obra

const SIT_ANDAMENTO = /andamento|execu[cç][aã]o|executando/i;

/** Iniciar/Retomar. No primeiro início, se a OS está na situação inicial e existe "Em andamento", já passa para ela. */
export async function iniciarTrabalhoAcao(osId: string, chegada?: unknown): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try {
    const { primeiro, percurso } = await iniciarTrabalho(u, osId, new Date(), posicaoValida(chegada));
    let extra = "";
    if (primeiro) {
      const os = await prisma.ordemServico.findUnique({ where: { id: osId }, select: { situacaoCfg: { select: { padrao: true } } } });
      const andamento = (await prisma.situacaoOsConfig.findMany({ where: { padrao: false }, orderBy: { ordem: "asc" } })).find((s) => SIT_ANDAMENTO.test(s.nome));
      if (os?.situacaoCfg?.padrao && andamento && (await pode(u.papel, "os.situacao"))) {
        try {
          await alterarSituacaoOrdem(osId, andamento.id, u, { permitirNegativo: (await configOs()).estoqueNegativo });
          extra = ` OS em ${andamento.nome}.`;
        } catch { /* a situação não pôde mudar (ex.: estoque): o tempo já está correndo */ }
      }
    }
    atualizar(osId);
    return { ok: true, mensagem: `${percurso ? `${percurso}. ` : ""}${primeiro ? "Trabalho iniciado" : "Trabalho retomado"}: o tempo está contando.${extra}` };
  } catch (e) { return erro(e); }
}

export async function pausarTrabalhoAcao(osId: string, motivo: string): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try {
    const r = await pararTrabalho(u, osId, { motivo });
    atualizar(osId);
    return { ok: true, mensagem: `Pausado. Até agora: ${duracao(r.fechadoMs)} de trabalho.` };
  } catch (e) { return erro(e); }
}

export async function finalizarTrabalhoAcao(osId: string): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try {
    const r = await pararTrabalho(u, osId, { finalizar: true });
    atualizar(osId);
    return { ok: true, mensagem: `Trabalho finalizado: ${duracao(r.fechadoMs)} de mão de obra. Agora mude a situação da OS.` };
  } catch (e) { return erro(e); }
}

// ---------- deslocamento até o cliente

/** Iniciar percurso: o relógio do deslocamento corre separado da mão de obra (pausa o trabalho, se estava correndo). */
export async function iniciarPercursoAcao(osId: string, origem?: unknown): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try {
    const p = posicaoValida(origem);
    const r = await iniciarPercurso(u, osId, p);
    atualizar(osId);
    return { ok: true, mensagem: `${r.pausouTrabalho ? "Trabalho pausado. " : ""}Percurso iniciado: o tempo de deslocamento está contando.${p ? "" : " (sem localização do celular)"}` };
  } catch (e) { return erro(e); }
}

export async function encerrarPercursoAcao(osId: string, destino?: unknown): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try {
    const r = await encerrarPercurso(u, osId, posicaoValida(destino));
    atualizar(osId);
    const ultimo = r.trechos[r.trechos.length - 1];
    const ms = ultimo?.fim ? new Date(ultimo.fim).getTime() - new Date(ultimo.inicio).getTime() : 0;
    return { ok: true, mensagem: `Percurso encerrado: ${duracao(ms)}${ultimo?.distanciaKm != null ? ` · ${km(ultimo.distanciaKm)}` : ""}.` };
  } catch (e) { return erro(e); }
}

export async function cancelarPercursoAcao(osId: string): Promise<RespostaTecnico> {
  const u = await exigirAcao("os.tecnicoItens");
  try { await cancelarPercurso(u, osId); atualizar(osId); return { ok: true, mensagem: "Percurso cancelado." }; } catch (e) { return erro(e); }
}
