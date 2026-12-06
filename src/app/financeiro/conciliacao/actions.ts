"use server";

import { exigirUsuario } from "@/lib/auth/atual";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { conciliarLinhasTx, conciliarTx, desfazerTx, importarExtrato, lancarAvulsoTx, lerExtrato } from "@/lib/financeiro/extrato";
import { sincronizarInter } from "@/lib/financeiro/inter";
import { analisarExtrato, aprenderRegra, buscarRamos, ehDinheiro, ehPix, limparAnaliseConciliacao, tirarDaAnaliseGuardada } from "@/lib/financeiro/conciliacao";
import { normalizar } from "@/lib/migracao/planilha";
import { sincronizarBoletos } from "@/lib/financeiro/boletos";
import { mensagemDoLote, type ResultadoLote } from "@/lib/financeiro/loteConciliacao";

export type Estado = { ok: boolean; mensagem: string; feitos?: string[] } | null;
const str = (x: FormDataEntryValue | null) => String(x ?? "").trim();
const feito = (mensagem: string): Estado => { limparAnaliseConciliacao(); revalidatePath("/financeiro/conciliacao"); revalidatePath("/financeiro"); return { ok: true, mensagem }; };
const falha = (e: unknown): Estado => ({ ok: false, mensagem: e instanceof Error ? e.message : String(e) });

const resumo = (r: { novas: number; repetidas: number; baixadas: number; boletos?: number; jaBaixadas?: number }) =>
  `${r.novas} transações novas${r.repetidas ? ` (${r.repetidas} já tinham vindo antes)` : ""}, ${r.baixadas} contas baixadas automaticamente${r.boletos ? `, ${r.boletos} boleto${r.boletos > 1 ? "s" : ""} recebido${r.boletos > 1 ? "s" : ""} (já baixado${r.boletos > 1 ? "s" : ""} pela cobrança do Inter)` : ""}${r.jaBaixadas ? `, ${r.jaBaixadas} amarrada${r.jaBaixadas > 1 ? "s" : ""} a contas que já estavam baixadas` : ""}.`;

export async function enviarExtrato(_: Estado, form: FormData): Promise<Estado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const arquivo = form.get("arquivo");
  const contaId = str(form.get("contaBancariaId"));
  if (!(arquivo instanceof File) || arquivo.size === 0) return { ok: false, mensagem: "Escolha o arquivo do extrato" };
  if (!contaId) return { ok: false, mensagem: "Escolha a conta bancária do extrato" };
  try {
    const ts = await lerExtrato(arquivo.name, Buffer.from(await arquivo.arrayBuffer()));
    const r = await importarExtrato(contaId, ts);
    await buscarRamos({ limite: 10 }).catch(() => null);
    return feito(resumo(r));
  } catch (e) { return falha(e); }
}

export async function puxarInter(_: Estado, form: FormData): Promise<Estado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const dias = Number(form.get("dias") || 7);
    // extrato antigo (ex.: desde a migração do sistema anterior): só o extrato, em blocos de 90 dias
    const desdeTxt = String(form.get("desde") || "");
    const desde = /^\d{4}-\d{2}-\d{2}$/.test(desdeTxt) ? new Date(`${desdeTxt}T00:00:00Z`) : undefined;
    const b = desde ? null : await sincronizarBoletos({ dias });
    const r = await sincronizarInter(desde ? { desde } : { dias });
    await buscarRamos({ limite: 10 }).catch(() => null);
    return feito(`Inter (${r.conta}): ${resumo(r)}${b ? ` Boletos: ${b.baixados} pago(s) baixado(s)${b.erros.length ? ` · ${b.erros[0]}` : ""}.` : ""}`);
  } catch (e) { return falha(e); }
}

export type ItemLote = {
  transacaoId: string; acao: "BAIXAR" | "LANCAR"; lancamentoId?: string | null; categoriaId?: string | null; centroCustoId?: string | null;
  /** lançamento avulso: descrição e competência (AAAA-MM-DD) sugeridas, ex. "Salário 10/2026 - FULANO" */
  descricao?: string | null; competencia?: string | null;
  /** várias contas baixadas com a mesma linha (a soma tem que bater, ou aceitar a diferença como juros/desconto) */
  lancamentoIds?: string[] | null; aceitarDiferenca?: boolean;
  /** funcionário que recebeu (pagamento de pessoal): vai para a folha e o painel de mão de obra */
  funcionarioId?: string | null;
};

/**
 * Confirma várias linhas de uma vez (ou uma só, pelo botão da linha). Cada linha numa transação: uma que falhe
 * (já conciliada por outra pessoa, conta já baixada) não desfaz as outras. Com `parcial`, é uma parte de um lote
 * maior que a tela está enviando aos poucos (lib/financeiro/loteConciliacao).
 */
export async function confirmarLote(itens: ItemLote[], opts: { parcial?: boolean } = {}): Promise<{ ok: boolean; mensagem: string } & ResultadoLote> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  if (!Array.isArray(itens) || !itens.length) return { ok: false, mensagem: "Marque ao menos uma linha", baixadas: 0, lancadas: 0, erros: [], feitos: [] };
  let baixadas = 0, lancadas = 0;
  const erros: string[] = [];
  const feitos: string[] = [], contasBaixadas: string[] = [];
  for (const it of itens.slice(0, 1000)) {
    try {
      if (it.acao === "BAIXAR") {
        const ids = Array.isArray(it.lancamentoIds) && it.lancamentoIds.length ? it.lancamentoIds.map(String) : it.lancamentoId ? [String(it.lancamentoId)] : [];
        if (!ids.length) throw new Error("escolha a conta a baixar");
        await prisma.$transaction((tx) => (conciliarTx(tx, it.transacaoId, ids, { centroCustoId: it.centroCustoId || null, aceitarDiferenca: !!it.aceitarDiferenca })));
        baixadas += ids.length;
        feitos.push(String(it.transacaoId)); contasBaixadas.push(...ids);
      } else if (it.acao === "LANCAR") {
        if (!it.categoriaId) throw new Error("escolha a categoria");
        await prisma.$transaction(async (tx) => {
          const t = await lancarAvulsoTx(tx, it.transacaoId, String(it.categoriaId), it.descricao ? String(it.descricao).slice(0, 300) : undefined, it.centroCustoId || null,
            it.competencia && /^\d{4}-\d{2}-\d{2}$/.test(it.competencia) ? new Date(`${it.competencia}T00:00:00Z`) : null, it.funcionarioId || null);
          // aprende o favorecido → categoria (pagamento de funcionário já tem a regra própria, pela data)
          if (!it.funcionarioId) await aprenderRegra(tx, { descricao: t.descricao, valor: Number(t.valor), categoriaId: String(it.categoriaId), centroCustoId: it.centroCustoId || null });
        });
        lancadas++;
        feitos.push(String(it.transacaoId));
      }
    } catch (e) {
      erros.push(e instanceof Error ? e.message : String(e));
    }
  }
  // regra aprendida num avulso muda a sugestão das outras linhas: aí refaz a análise; senão só tira as linhas resolvidas
  if (lancadas) limparAnaliseConciliacao(); else await tirarDaAnaliseGuardada(feitos, contasBaixadas);
  // lote grande chega em partes (a tela mostra "120 de 400 linhas"): só a última manda a tela se atualizar, senão
  // cada parte refaria a lista inteira
  if (!opts?.parcial) { revalidatePath("/financeiro/conciliacao"); revalidatePath("/financeiro"); }
  return { ok: !erros.length, mensagem: mensagemDoLote({ baixadas, lancadas, erros }), baixadas, lancadas, erros, feitos };
}

export async function ignorarLote(ids: string[]): Promise<Estado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  if (!Array.isArray(ids) || !ids.length) return { ok: false, mensagem: "Marque ao menos uma linha" };
  const r = await prisma.transacaoBancaria.updateMany({ where: { id: { in: ids.map(String) }, situacao: "PENDENTE" }, data: { situacao: "IGNORADA" } });
  await tirarDaAnaliseGuardada(ids.map(String));
  revalidatePath("/financeiro/conciliacao"); revalidatePath("/financeiro");
  return { ok: true, mensagem: `${r.count} linha${r.count === 1 ? "" : "s"} ignorada${r.count === 1 ? "" : "s"}`, feitos: ids.map(String) };
}

export async function desfazer(form: FormData) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  await prisma.$transaction((tx) => desfazerTx(tx, str(form.get("transacaoId"))));
  feito("");
}

/** Consulta o CNPJ dos favorecidos de despesas para achar o ramo de atividade (CNAE) e sugerir a categoria. */
export async function buscarRamosAcao(): Promise<Estado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const r = await buscarRamos({ limite: 20 });
    if (!r.consultados) return feito("Nenhum favorecido novo com CNPJ conhecido. Abra a linha (⋮) e informe o CNPJ de quem recebeu.");
    return feito(`${r.consultados} CNPJ consultado(s), ${r.achados} com ramo de atividade.${r.erros.length ? ` Falhas: ${[...new Set(r.erros)].slice(0, 2).join("; ")}` : ""}`);
  } catch (e) { return falha(e); }
}

/** Grava o CNPJ que a pessoa digitou para um favorecido do extrato e consulta o ramo dele. */
export async function informarCnpjFavorecido(chave: string, documento: string): Promise<Estado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const r = await buscarRamos({ chave: String(chave), documento: String(documento) });
    if (r.erros.length) return { ok: false, mensagem: `CNPJ gravado, mas a consulta falhou: ${r.erros[0]}` };
    return feito(r.achados ? "Ramo de atividade encontrado." : "CNPJ gravado, sem CNAE na consulta.");
  } catch (e) { return falha(e); }
}

/** Várias linhas do extrato pagam uma conta só: divide a conta numa parte por linha (a soma é conferida). */
export async function juntarLinhas(transacaoIds: string[], lancamentoId: string, opts: { centroCustoId?: string | null; deixarRestante?: boolean } = {}): Promise<Estado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const r = await prisma.$transaction((tx) => (conciliarLinhasTx(tx, (transacaoIds ?? []).map(String), String(lancamentoId), { centroCustoId: opts.centroCustoId || null, deixarRestante: !!opts.deixarRestante })));
    const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    return feito(`Conta dividida em ${r.partes} partes e baixada com ${transacaoIds.length} linhas do extrato.${r.restante ? ` Ficou em aberto: ${brl(r.restante)}.` : ""}`);
  } catch (e) { return falha(e); }
}

export type ContaAberta = { lancamentoId: string; descricao: string; pessoa: string | null; valor: number; vencimento: string; centroCustoId: string | null };

/**
 * Contas em aberto para escolher à mão (várias contas numa linha, ou várias linhas numa conta). Busca por descrição,
 * nome/fantasia/CPF/CNPJ da pessoa ou valor ("1400", "1.400,00"); sem busca, as de valor mais perto do alvo.
 */
export async function buscarContasAbertas(tipo: "PAGAR" | "RECEBER", busca: string, alvo?: number, data?: string): Promise<ContaAberta[]> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const [abertas, recebidas] = await Promise.all([
    prisma.lancamento.findMany({
      where: { tipo: tipo === "RECEBER" ? "RECEBER" : "PAGAR", pagoEm: null, transferenciaId: null },
      include: { pessoa: { select: { nome: true, fantasia: true, documento: true } } },
      orderBy: { vencimento: "asc" }, take: 3000,
    }),
    // Pix de venda do PDV já sai "Recebida" e ainda falta ligar ao extrato (últimos 60 dias)
    tipo === "RECEBER" ? prisma.lancamento.findMany({
      where: { tipo: "RECEBER", pagoEm: { gte: new Date(Date.now() - 60 * 86400000) }, transacaoId: null, transferenciaId: null, origemTipo: { in: ["VENDA", "OS"] }, formaPagamentoId: { not: null } },
      include: { pessoa: { select: { nome: true, fantasia: true, documento: true } }, formaPagamento: { select: { tPag: true, nome: true } } },
      orderBy: { pagoEm: "desc" }, take: 500,
    }).then((r) => r.filter((l) => l.formaPagamento && (ehPix(l.formaPagamento) || ehDinheiro(l.formaPagamento)))
      .map((l) => ({ ...l, descricao: `${l.descricao} (já recebida ${ehPix(l.formaPagamento!) ? "no Pix" : `em ${l.formaPagamento!.nome}`})` }))) : Promise.resolve([]),
  ]);
  const ls = [...abertas, ...recebidas];
  const dia = data && /^\d{4}-\d{2}-\d{2}$/.test(data) ? new Date(`${data}T00:00:00Z`).getTime() : Date.now();
  const perto = (l: { vencimento: Date }) => Math.abs(l.vencimento.getTime() - dia);
  const q = normalizar(String(busca ?? "")).trim();
  const num = /^[\d.,\s]+$/.test(String(busca ?? "").trim()) ? Number(String(busca).trim().replace(/\./g, "").replace(",", ".")) : NaN;
  const doc = String(busca ?? "").replace(/\D/g, "");
  const filtradas = !q ? ls : ls.filter((l) => {
    if (Number.isFinite(num) && num > 0 && Math.abs(Number(l.valor) - num) < 0.01) return true;
    if (doc.length >= 5 && l.pessoa?.documento?.includes(doc)) return true;
    return normalizar([l.descricao, l.pessoa?.nome, l.pessoa?.fantasia].filter(Boolean).join(" ")).includes(q);
  });
  // valor mais perto do alvo; no empate, a de data mais perto da linha do extrato (não a mais antiga)
  const ordenadas = !q && alvo
    ? [...filtradas].sort((a, b) => Math.round(Math.abs(Number(a.valor) - alvo) * 100) - Math.round(Math.abs(Number(b.valor) - alvo) * 100) || perto(a) - perto(b))
    : q ? [...filtradas].sort((a, b) => perto(a) - perto(b)) : filtradas;
  return ordenadas.slice(0, 40).map((l) => ({
    lancamentoId: l.id, descricao: l.descricao, pessoa: l.pessoa ? [l.pessoa.nome, l.pessoa.fantasia].filter(Boolean).join(" / ") : null,
    valor: Number(l.valor), vencimento: l.vencimento.toISOString().slice(0, 10), centroCustoId: l.centroCustoId,
  }));
}

/**
 * Refaz a análise de todas as linhas pendentes com as regras atuais (ex.: Pix × venda no Pix do mesmo valor e dia)
 * e diz o que mudou. A análise é a mesma da tela; o botão só joga fora a que estava guardada.
 */
export async function reavaliarSugestoes(): Promise<Estado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const antes = await analisarExtrato();
    const sugAntes = new Map(antes.filter((l) => l.acao !== "REVISAR").map((l) => [l.transacaoId, l.lancamentoId ?? l.categoriaId ?? ""]));
    limparAnaliseConciliacao();
    const depois = await analisarExtrato();
    const sug = depois.filter((l) => l.acao !== "REVISAR");
    const novas = sug.filter((l) => !sugAntes.has(l.transacaoId)).length;
    const trocadas = sug.filter((l) => sugAntes.has(l.transacaoId) && sugAntes.get(l.transacaoId) !== (l.lancamentoId ?? l.categoriaId ?? "")).length;
    const baixar = sug.filter((l) => l.acao === "BAIXAR").length;
    const pix = sug.filter((l) => l.acao === "BAIXAR" && l.motivos.some((m) => /^venda (às|no Pix)|^conta no Pix/.test(m))).length;
    revalidatePath("/financeiro/conciliacao");
    return { ok: true, mensagem: `${depois.length} linhas pendentes reavaliadas: ${sug.length} com sugestão (${baixar} para baixar conta, ${pix} delas Pix × venda), ${depois.length - sug.length} a revisar. ${novas} sugestões novas${trocadas ? ` e ${trocadas} trocadas` : ""} desde a última análise.` };
  } catch (e) { return falha(e); }
}
