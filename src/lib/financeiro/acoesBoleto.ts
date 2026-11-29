"use server";

import { revalidatePath } from "next/cache";
import type { PapelUsuario } from "@prisma/client";
import { exigirUsuario } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { atualizarBoleto, cancelarBoleto, emitirBoleto, ROTULO_BOLETO } from "./boletos";

const VENDE: PapelUsuario[] = ["ADMIN", "GERENTE", "OPERADOR", "CAIXA"];
const msg = (e: unknown) => ({ ok: false, mensagem: e instanceof Error ? e.message : String(e) });
function revalidar() {
  revalidatePath("/vendas", "layout");
  revalidatePath("/os", "layout");
  revalidatePath("/financeiro");
}

/** Emite (ou emite de novo, depois de um erro/cancelamento) o boleto da parcela. */
export async function emitirBoletoAcao(lancamentoId: string) {
  await exigirUsuario(VENDE);
  try {
    // um boleto com erro é encerrado antes de tentar de novo
    await prisma.boleto.updateMany({ where: { lancamentoId, situacao: "ERRO" }, data: { situacao: "CANCELADO" } });
    const b = await emitirBoleto(lancamentoId);
    revalidar();
    return { ok: true, mensagem: `${ROTULO_BOLETO[b.situacao] ?? b.situacao} (nº ${b.seuNumero}).` };
  } catch (e) { revalidar(); return msg(e); }
}

export async function atualizarBoletoAcao(boletoId: string) {
  await exigirUsuario(VENDE);
  try {
    const b = await atualizarBoleto(boletoId);
    revalidar();
    return { ok: true, mensagem: ROTULO_BOLETO[b.situacao] ?? b.situacao };
  } catch (e) { return msg(e); }
}

export async function cancelarBoletoAcao(boletoId: string) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const b = await cancelarBoleto(boletoId, "Cancelado pelo usuário no ERP");
    revalidar();
    if (b!.situacao === "EM_PROCESSAMENTO") return { ok: true, mensagem: "O Inter ainda está processando este boleto e não deixa cancelar agora: ele saiu da parcela e será cancelado no banco sozinho assim que o Inter terminar. A parcela já pode ter outro boleto." };
    return { ok: true, mensagem: ROTULO_BOLETO[b!.situacao] ?? b!.situacao };
  } catch (e) { return msg(e); }
}

/**
 * Boleto parado em EM_PROCESSAMENTO no Inter (que não deixa cancelar nesse estado): solta da parcela e emite
 * outro. O antigo vira órfão e a rotina de hora em hora o cancela no Inter assim que ele sair do processamento.
 */
export async function substituirBoletoTravadoAcao(boletoId: string) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const b = await atualizarBoleto(boletoId).catch(() => prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } }));
    if (b.situacao !== "EM_PROCESSAMENTO") { revalidar(); return { ok: false, mensagem: `O boleto não está mais em processamento: ${ROTULO_BOLETO[b.situacao] ?? b.situacao}.` }; }
    if (Date.now() - b.createdAt.getTime() < 30 * 60000) return { ok: false, mensagem: "O Inter costuma levar alguns minutos: espere 30 minutos desde a emissão antes de trocar o boleto." };
    if (!b.lancamentoId) return { ok: false, mensagem: "Este boleto já foi solto da parcela." };
    await prisma.boleto.update({ where: { id: b.id }, data: { lancamentoId: null, erro: "Substituído por outro boleto: será cancelado no Inter quando sair do processamento" } });
    const novo = await emitirBoleto(b.lancamentoId);
    revalidar();
    return { ok: true, mensagem: `Novo boleto: ${ROTULO_BOLETO[novo.situacao] ?? novo.situacao} (nº ${novo.seuNumero}).` };
  } catch (e) { revalidar(); return msg(e); }
}
