import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { estoquesDe } from "@/lib/itens/produtos";
import { normalizarPlaca } from "./tipos";
import { doisPrecos, precosDosProdutos, tabelasDeUso } from "./precos";
import { propostasPorVeiculo } from "./negociacoes";

export type ParamsVeiculos = Record<string, string | undefined>;
export type SituacaoVeiculo = "estoque" | "reservado" | "vendido" | "sem";

export type LinhaVeiculo = {
  produtoId: string; codigo: string; nome: string; preco: number; custo: number; ativo: boolean; foto: string | null;
  condicao: string; tipo: string; marca: string | null; modelo: string | null; versao: string | null; anoFabricacao: number | null; anoModelo: number | null;
  placa: string | null; chassi: string | null; cor: string | null; combustivel: string | null; cambio: string | null; km: number | null;
  opcionais: string[]; valorFipe: number | null; entrada: Date; dias: number; situacao: SituacaoVeiculo;
  /** preço à vista (tabela "à vista" ou, sem ela, o preço padrão) e parcelado (null = sem tabela/valor parcelado) */
  avista: number; parcelado: number | null;
  /** propostas em análise, com contraproposta ou aprovadas */
  propostas: number;
};

const DIA = 86_400_000;

/**
 * Veículos da loja atual (o filtro de loja dos produtos vale aqui também) com a situação do estoque:
 * em estoque (livre), reservado (venda/OS em aberto), vendido (saiu por venda) ou sem estoque.
 */
export async function listarVeiculos(sp: ParamsVeiculos) {
  const and: Prisma.ProdutoWhereInput[] = [{ veiculo: { isNot: null } }];
  const q = sp.q?.trim();
  if (q) {
    const c = { contains: q, mode: "insensitive" as const };
    const placa = normalizarPlaca(q);
    and.push({ OR: [
      { nome: c }, { codigo: c },
      { veiculo: { is: { OR: [{ marca: c }, { modelo: c }, { versao: c }, { chassi: c }, { renavam: c }, ...(placa.length >= 3 ? [{ placa: { contains: placa } }] : [])] } } },
    ] });
  }
  if (sp.cond) and.push({ veiculo: { is: { condicao: sp.cond } } });
  if (sp.tipo) and.push({ veiculo: { is: { tipo: sp.tipo } } });
  if (sp.marca) and.push({ veiculo: { is: { marca: { equals: sp.marca, mode: "insensitive" } } } });
  if (sp.comb) and.push({ veiculo: { is: { combustivel: sp.comb } } });
  if (sp.cambio) and.push({ veiculo: { is: { cambio: sp.cambio } } });
  const anoDe = Number(sp.anoDe) || 0, anoAte = Number(sp.anoAte) || 0;
  if (anoDe) and.push({ veiculo: { is: { anoModelo: { gte: anoDe } } } });
  if (anoAte) and.push({ veiculo: { is: { anoModelo: { lte: anoAte } } } });
  const precoAte = Number(String(sp.precoAte ?? "").replace(/\./g, "").replace(",", ".")) || 0;
  if (precoAte) and.push({ precoVenda: { lte: precoAte } });
  if (sp.ativo !== "todos") and.push({ ativo: sp.ativo !== "nao" });

  const produtos = await prisma.produto.findMany({
    where: { AND: and },
    select: { id: true, codigo: true, nome: true, precoVenda: true, custo: true, ativo: true, createdAt: true, veiculo: true },
  });
  const ids = produtos.map((p) => p.id);
  const tabelas = await tabelasDeUso();
  const [est, precos, propostas, fotos, vendidos] = await Promise.all([
    estoquesDe(ids), precosDosProdutos(ids, tabelas), propostasPorVeiculo(ids),
    ids.length ? prisma.anexo.findMany({ where: { entidade: "FOTO_PRODUTO", entidadeId: { in: ids } }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }], select: { id: true, entidadeId: true } }) : [],
    ids.length ? prisma.movimentoEstoque.groupBy({ by: ["produtoId"], where: { produtoId: { in: ids }, origemTipo: "VENDA", tipo: "SAIDA" }, _max: { createdAt: true } }) : [],
  ]);
  const foto = new Map<string, string>();
  for (const f of fotos) if (!foto.has(f.entidadeId)) foto.set(f.entidadeId, f.id);
  const vendidoEm = new Map(vendidos.map((v) => [v.produtoId, v._max.createdAt]));
  const agora = Date.now();

  let linhas: LinhaVeiculo[] = produtos.map((p) => {
    const v = p.veiculo!;
    const e = est.get(p.id) ?? { fisico: 0, reservado: 0 };
    const situacao: SituacaoVeiculo = e.fisico > 0 ? (e.reservado >= e.fisico ? "reservado" : "estoque") : vendidoEm.has(p.id) ? "vendido" : "sem";
    const entrada = v.dataEntrada ?? p.createdAt;
    const fim = situacao === "vendido" ? vendidoEm.get(p.id)?.getTime() ?? agora : agora;
    return {
      produtoId: p.id, codigo: p.codigo, nome: p.nome, preco: Number(p.precoVenda), custo: Number(p.custo), ativo: p.ativo, foto: foto.get(p.id) ?? null,
      condicao: v.condicao, tipo: v.tipo, marca: v.marca, modelo: v.modelo, versao: v.versao, anoFabricacao: v.anoFabricacao, anoModelo: v.anoModelo,
      placa: v.placa, chassi: v.chassi, cor: v.cor, combustivel: v.combustivel, cambio: v.cambio, km: v.km, opcionais: v.opcionais,
      valorFipe: v.valorFipe == null ? null : Number(v.valorFipe), entrada, dias: Math.max(0, Math.floor((fim - entrada.getTime()) / DIA)), situacao,
      ...doisPrecos(Number(p.precoVenda), precos.get(p.id), tabelas), propostas: propostas.get(p.id) ?? 0,
    };
  });

  const resumo = {
    estoque: linhas.filter((l) => l.situacao === "estoque"),
    reservado: linhas.filter((l) => l.situacao === "reservado"),
    vendido: linhas.filter((l) => l.situacao === "vendido"),
    parados: linhas.filter((l) => l.situacao === "estoque" && l.dias > 90),
  };
  // padrão: o que está no pátio (livre ou reservado)
  const sit = sp.sit ?? "patio";
  if (sit === "patio") linhas = linhas.filter((l) => l.situacao === "estoque" || l.situacao === "reservado");
  else if (sit === "parados") linhas = resumo.parados;
  else if (sit !== "todos") linhas = linhas.filter((l) => l.situacao === sit);

  const o = sp.o ?? "recentes";
  const cmp: Record<string, (a: LinhaVeiculo, b: LinhaVeiculo) => number> = {
    recentes: (a, b) => b.entrada.getTime() - a.entrada.getTime(),
    antigos: (a, b) => a.entrada.getTime() - b.entrada.getTime(),
    preco: (a, b) => a.avista - b.avista,
    "-preco": (a, b) => b.avista - a.avista,
    ano: (a, b) => (b.anoModelo ?? 0) - (a.anoModelo ?? 0),
    km: (a, b) => (a.km ?? 0) - (b.km ?? 0),
    nome: (a, b) => a.nome.localeCompare(b.nome, "pt-BR"),
  };
  linhas.sort(cmp[o] ?? cmp.recentes);
  const marcas = [...new Set(produtos.map((p) => p.veiculo?.marca?.trim()).filter((m): m is string => !!m))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  return { linhas, resumo, marcas };
}
