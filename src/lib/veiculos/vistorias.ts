import { Prisma, type Vistoria } from "@prisma/client";
import { prisma } from "@/lib/db";
import { lerNumero } from "@/lib/itens/tipos";
import { proximoDocLivre } from "@/lib/sequencia";
import { ITENS_VISTORIA, ESTADOS_VISTORIA, lerItensVistoria, resumoVistoria, type DadosVistoria, type ItemVistoria } from "./negocio";
import { chassiValido, normalizarChassi, normalizarPlaca, placaValida, renavamValido } from "./tipos";
import { daLojaAtual, lojaDeVeiculos } from "./precos";

const t = (s: string | undefined | null) => (s ?? "").trim() || null;
const inteiro = (s: string | undefined | null) => {
  const d = (s ?? "").split(",")[0].replace(/\D/g, "");
  return d ? Number(d) : null;
};
const dec = (s: string | undefined | null) => {
  const n = lerNumero(s ?? "");
  return n == null ? null : new Prisma.Decimal(n);
};
const n2 = (v: unknown) => (v == null ? "" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** Confere a vistoria digitada e devolve os campos do banco. */
export function lerVistoria(d: DadosVistoria) {
  if (!t(d.marca) && !t(d.modelo)) throw new Error("Informe a marca e o modelo do veículo avaliado");
  const placa = t(d.placa) ? normalizarPlaca(d.placa) : null;
  if (placa && !placaValida(placa)) throw new Error(`Placa ${d.placa} inválida: use ABC1234 ou ABC1D23 (Mercosul)`);
  const chassi = t(d.chassi) ? normalizarChassi(d.chassi) : null;
  if (chassi && chassi.length === 17 && !chassiValido(chassi)) throw new Error("Chassi inválido: o VIN tem 17 letras e números (sem I, O e Q)");
  const renavam = t(d.renavam)?.replace(/\D/g, "") || null;
  if (renavam && !renavamValido(renavam)) throw new Error(`RENAVAM ${d.renavam} inválido (dígito verificador não confere)`);
  const anoFabricacao = inteiro(d.anoFabricacao), anoModelo = inteiro(d.anoModelo);
  const limite = new Date().getFullYear() + 2;
  for (const a of [anoFabricacao, anoModelo]) if (a != null && (a < 1900 || a > limite)) throw new Error(`Ano ${a} inválido`);
  const chaves = new Set(ITENS_VISTORIA.map((i) => i.chave));
  const estados = new Set<string>(ESTADOS_VISTORIA.map((e) => e.valor));
  const itens = d.itens.filter((i) => chaves.has(i.chave)).map((i) => {
    const custo = lerNumero(i.custo ?? "") ?? 0;
    if (custo < 0) throw new Error("O custo do reparo não pode ser negativo");
    return { chave: i.chave, estado: estados.has(i.estado) ? i.estado : "", ...(t(i.obs) ? { obs: t(i.obs)! } : {}), ...(custo ? { custo } : {}) };
  }).filter((i) => i.estado || i.obs || i.custo);
  const resumo = resumoVistoria(itens);
  const valorAvaliado = dec(d.valorAvaliado);
  if (d.concluida) {
    if (!valorAvaliado || valorAvaliado.lte(0)) throw new Error("Para concluir a vistoria, informe o valor avaliado (quanto a loja paga pelo veículo)");
    if (!resumo.avaliados) throw new Error("Marque os itens avaliados antes de concluir a vistoria");
  }
  const data = t(d.data) ? new Date(`${d.data}T12:00:00-03:00`) : new Date();
  return {
    clienteId: t(d.clienteId), proprietario: t(d.proprietario), telefone: t(d.telefone), data: isNaN(data.getTime()) ? new Date() : data, tipo: t(d.tipo) ?? "AUTOMOVEL",
    marca: t(d.marca), modelo: t(d.modelo), versao: t(d.versao), anoFabricacao, anoModelo, placa, chassi, renavam, cor: t(d.cor), combustivel: t(d.combustivel), cambio: t(d.cambio), km: inteiro(d.km),
    itens: itens as Prisma.InputJsonValue, codigoFipe: t(d.codigoFipe), valorFipe: dec(d.valorFipe), valorPretendido: dec(d.valorPretendido), custoReparos: new Prisma.Decimal(resumo.reparos),
    valorAvaliado, observacoes: t(d.observacoes), situacao: d.concluida ? "CONCLUIDA" : "ABERTA",
  };
}

export async function salvarVistoria(d: DadosVistoria, u: { id: string; nome: string }, id?: string) {
  await lojaDeVeiculos();
  const dados = lerVistoria(d);
  if (id) {
    const atual = await daLojaAtual(await prisma.vistoria.findUnique({ where: { id }, select: { empresaId: true, situacao: true } }));
    if (!atual) throw new Error("Vistoria não encontrada nesta empresa");
    if (atual.situacao === "CANCELADA") throw new Error("Vistoria cancelada não pode ser alterada");
    return prisma.vistoria.update({ where: { id }, data: dados });
  }
  return prisma.$transaction(async (tx) => {
    const numero = await proximoDocLivre(tx, tx.vistoria, "VISTORIA");
    return tx.vistoria.create({ data: { ...dados, numero, avaliadorId: u.id, avaliadorNome: u.nome } });
  });
}

export async function cancelarVistoria(id: string) {
  const v = await daLojaAtual(await prisma.vistoria.findUnique({ where: { id }, select: { empresaId: true, numero: true, pagamentos: { select: { negociacao: { select: { numero: true, situacao: true } } } } } }));
  if (!v) throw new Error("Vistoria não encontrada nesta empresa");
  const em = v.pagamentos.map((p) => p.negociacao).filter((n) => !["CANCELADA", "RECUSADA"].includes(n.situacao));
  if (em.length) throw new Error(`A vistoria ${v.numero} está na proposta nº ${em.map((n) => n.numero).join(", ")}. Tire o usado da proposta antes de cancelar.`);
  await prisma.vistoria.update({ where: { id }, data: { situacao: "CANCELADA" } });
}

export const tituloVistoria = (v: { marca: string | null; modelo: string | null; versao?: string | null; anoModelo?: number | null }) =>
  [v.marca, v.modelo, v.versao, v.anoModelo].filter(Boolean).join(" ") || "Veículo";

export function vistoriaParaForm(v: Vistoria): DadosVistoria {
  const gravados = new Map(lerItensVistoria(v.itens).map((i) => [i.chave, i]));
  const itens: ItemVistoria[] = ITENS_VISTORIA.map((i) => {
    const g = gravados.get(i.chave);
    return { chave: i.chave, estado: (g?.estado ?? "") as ItemVistoria["estado"], obs: g?.obs ?? "", custo: g?.custo ? n2(g.custo) : "" };
  });
  return {
    clienteId: v.clienteId ?? "", proprietario: v.proprietario ?? "", telefone: v.telefone ?? "", data: v.data.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), tipo: v.tipo,
    marca: v.marca ?? "", modelo: v.modelo ?? "", versao: v.versao ?? "", anoFabricacao: v.anoFabricacao ? String(v.anoFabricacao) : "", anoModelo: v.anoModelo ? String(v.anoModelo) : "",
    placa: v.placa ?? "", chassi: v.chassi ?? "", renavam: v.renavam ?? "", cor: v.cor ?? "", combustivel: v.combustivel ?? "", cambio: v.cambio ?? "", km: v.km != null ? v.km.toLocaleString("pt-BR") : "",
    itens, codigoFipe: v.codigoFipe ?? "", valorFipe: n2(v.valorFipe), valorPretendido: n2(v.valorPretendido), valorAvaliado: n2(v.valorAvaliado), observacoes: v.observacoes ?? "", concluida: v.situacao === "CONCLUIDA",
  };
}

export const VISTORIA_VAZIA = (): DadosVistoria => ({
  clienteId: "", proprietario: "", telefone: "", data: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), tipo: "AUTOMOVEL",
  marca: "", modelo: "", versao: "", anoFabricacao: "", anoModelo: "", placa: "", chassi: "", renavam: "", cor: "", combustivel: "", cambio: "", km: "",
  itens: ITENS_VISTORIA.map((i) => ({ chave: i.chave, estado: "", obs: "", custo: "" })),
  codigoFipe: "", valorFipe: "", valorPretendido: "", valorAvaliado: "", observacoes: "", concluida: false,
});

export type LinhaVistoria = {
  id: string; numero: number; data: Date; situacao: string; titulo: string; placa: string | null; km: number | null; dono: string; avaliador: string | null;
  nota: number | null; problemas: number; atencao: number; reparos: number; valorFipe: number | null; valorPretendido: number | null; valorAvaliado: number | null;
  produtoId: string | null; propostas: { id: string; numero: number }[];
};

/** Vistorias da loja atual, com o resumo dos itens e as propostas em que o usado entrou. */
export async function listarVistorias(sp: Record<string, string | undefined>) {
  const and: Prisma.VistoriaWhereInput[] = [];
  const q = sp.q?.trim();
  if (q) {
    const c = { contains: q, mode: "insensitive" as const };
    const placa = normalizarPlaca(q);
    and.push({ OR: [{ marca: c }, { modelo: c }, { versao: c }, { proprietario: c }, { cliente: { is: { nome: c } } }, ...(placa.length >= 3 ? [{ placa: { contains: placa } }] : []), ...(/^\d+$/.test(q) ? [{ AND: [{ numero: Number(q) }] }] : [])] });
  }
  const todas = await prisma.vistoria.findMany({ where: { AND: and }, orderBy: [{ data: "desc" }, { numero: "desc" }], include: { cliente: { select: { nome: true } }, pagamentos: { select: { negociacao: { select: { id: true, numero: true, situacao: true } } } } } });
  const linha = (v: (typeof todas)[number]): LinhaVistoria => {
    const r = resumoVistoria(lerItensVistoria(v.itens));
    return {
      id: v.id, numero: v.numero, data: v.data, situacao: v.situacao, titulo: tituloVistoria(v), placa: v.placa, km: v.km, dono: v.cliente?.nome ?? v.proprietario ?? "", avaliador: v.avaliadorNome,
      nota: r.nota, problemas: r.PROBLEMA, atencao: r.ATENCAO, reparos: r.reparos, valorFipe: v.valorFipe == null ? null : Number(v.valorFipe), valorPretendido: v.valorPretendido == null ? null : Number(v.valorPretendido),
      valorAvaliado: v.valorAvaliado == null ? null : Number(v.valorAvaliado), produtoId: v.produtoId,
      propostas: v.pagamentos.map((p) => p.negociacao).filter((n) => n.situacao !== "CANCELADA").map((n) => ({ id: n.id, numero: n.numero })),
    };
  };
  const linhas = todas.map(linha);
  const resumo = {
    abertas: linhas.filter((l) => l.situacao === "ABERTA"), concluidas: linhas.filter((l) => l.situacao === "CONCLUIDA"),
    noEstoque: linhas.filter((l) => l.produtoId), canceladas: linhas.filter((l) => l.situacao === "CANCELADA"),
  };
  const sit = sp.sit ?? "ativas";
  const filtradas = sit === "todas" ? linhas : sit === "ativas" ? linhas.filter((l) => l.situacao !== "CANCELADA") : sit === "estoque" ? resumo.noEstoque : linhas.filter((l) => l.situacao === sit);
  return { linhas: filtradas, resumo };
}

/** Vistorias que podem entrar numa proposta como usado na troca (concluídas ou em avaliação com valor). */
export async function vistoriasParaTroca(incluirId?: string | null) {
  const vs = await prisma.vistoria.findMany({ where: { situacao: { not: "CANCELADA" }, produtoId: null }, orderBy: { data: "desc" }, take: 200, include: { cliente: { select: { nome: true } } } });
  if (incluirId && !vs.some((v) => v.id === incluirId)) {
    const v = await daLojaAtual(await prisma.vistoria.findUnique({ where: { id: incluirId }, include: { cliente: { select: { nome: true } } } }));
    if (v) vs.push(v);
  }
  return vs.map((v) => ({ id: v.id, numero: v.numero, titulo: tituloVistoria(v), placa: v.placa, dono: v.cliente?.nome ?? v.proprietario ?? "", situacao: v.situacao, valorAvaliado: v.valorAvaliado == null ? null : Number(v.valorAvaliado), valorFipe: v.valorFipe == null ? null : Number(v.valorFipe) }));
}
