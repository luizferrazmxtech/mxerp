import { prisma } from "@/lib/db";
import { lerNumero } from "@/lib/itens/tipos";
import { chaveCoef, lerCoeficientes, lerRetornos, type TabelaFinanceira } from "./negocio";
import { daLojaAtual, lojaDeVeiculos } from "./precos";

export type DadosFinanceira = {
  nome: string; cnpj: string; contato: string; telefone: string; email: string; ativo: boolean; observacoes: string;
  retornos: { codigo: string; percentual: string }[];
  prazos: string[];
  /** coeficiente digitado por chave "retorno|prazo" */
  coeficientes: Record<string, string>;
};

const t = (s: string | undefined | null) => (s ?? "").trim() || null;

/** Confere a tabela da financeira digitada e devolve os campos do banco. */
export function lerFinanceira(d: DadosFinanceira) {
  const nome = d.nome.trim();
  if (!nome) throw new Error("Informe o nome da financeira");
  const retornos = d.retornos.map((r) => ({ codigo: r.codigo.trim().toUpperCase(), percentual: lerNumero(r.percentual) ?? 0, vazio: !r.percentual.trim() })).filter((r) => r.codigo);
  if (!retornos.length) throw new Error("Cadastre ao menos um retorno (ex.: R0)");
  const codigos = new Set<string>();
  for (const r of retornos) {
    if (codigos.has(r.codigo)) throw new Error(`O retorno ${r.codigo} está repetido`);
    codigos.add(r.codigo);
    if (r.percentual < 0 || r.percentual > 30) throw new Error(`Retorno ${r.codigo}: o percentual que a loja recebe deve ficar entre 0 e 30%`);
  }
  const prazos = [...new Set(d.prazos.map((p) => Number(String(p).replace(/\D/g, ""))).filter((p) => p > 0))].sort((a, b) => a - b);
  if (!prazos.length) throw new Error("Cadastre ao menos um prazo (ex.: 12, 24, 36 meses)");
  if (prazos.some((p) => p > 120)) throw new Error("Prazo acima de 120 meses: confira os planos");
  const coeficientes: Record<string, number> = {};
  for (const r of retornos) for (const p of prazos) {
    const bruto = (d.coeficientes[chaveCoef(r.codigo, p)] ?? "").trim();
    if (!bruto) continue;
    const c = lerNumero(bruto);
    // a parcela é o valor financiado vezes o coeficiente: abaixo de 1/prazo o cliente pagaria menos do que financiou
    if (c == null || c <= 0 || c >= 2) throw new Error(`Coeficiente do ${r.codigo} em ${p} meses inválido: digite o fator da tabela da financeira (ex.: 0,03456)`);
    if (c < 1 / p - 1e-9) throw new Error(`Coeficiente do ${r.codigo} em ${p} meses (${bruto}) é menor que 1/${p}: o cliente pagaria menos do que financiou. Confira a tabela.`);
    coeficientes[chaveCoef(r.codigo, p)] = c;
  }
  return {
    nome, cnpj: t(d.cnpj)?.replace(/\D/g, "") || null, contato: t(d.contato), telefone: t(d.telefone), email: t(d.email), ativo: d.ativo, observacoes: t(d.observacoes),
    retornos: retornos.map(({ codigo, percentual }) => ({ codigo, percentual })), prazos, coeficientes,
  };
}

export async function salvarFinanceira(d: DadosFinanceira, id?: string) {
  await lojaDeVeiculos();
  const dados = lerFinanceira(d);
  const outra = (await prisma.financeira.findMany({ where: { nome: { equals: dados.nome, mode: "insensitive" } }, select: { id: true } })).find((f) => f.id !== id);
  if (outra) throw new Error(`Já existe a financeira ${dados.nome}`);
  if (id) {
    if (!(await daLojaAtual(await prisma.financeira.findUnique({ where: { id }, select: { empresaId: true } })))) throw new Error("Financeira não encontrada nesta empresa");
    return prisma.financeira.update({ where: { id }, data: dados });
  }
  return prisma.financeira.create({ data: dados });
}

export async function excluirFinanceira(id: string) {
  const f = await daLojaAtual(await prisma.financeira.findUnique({ where: { id }, select: { empresaId: true, nome: true, _count: { select: { pagamentos: true } } } }));
  if (!f) throw new Error("Financeira não encontrada nesta empresa");
  if (f._count.pagamentos) {
    // já usada em proposta: fica inativa para não perder o histórico
    await prisma.financeira.update({ where: { id }, data: { ativo: false } });
    return { ok: true, mensagem: `${f.nome} já aparece em ${f._count.pagamentos} proposta(s): ficou inativa em vez de excluída.` };
  }
  await prisma.financeira.delete({ where: { id } });
  return { ok: true, mensagem: "Financeira excluída" };
}

export function financeiraParaForm(f: { nome: string; cnpj: string | null; contato: string | null; telefone: string | null; email: string | null; ativo: boolean; observacoes: string | null; retornos: unknown; prazos: number[]; coeficientes: unknown }): DadosFinanceira {
  const br = (n: number, casas: number, minimo = 0) => n.toLocaleString("pt-BR", { minimumFractionDigits: minimo, maximumFractionDigits: casas });
  return {
    nome: f.nome, cnpj: f.cnpj ?? "", contato: f.contato ?? "", telefone: f.telefone ?? "", email: f.email ?? "", ativo: f.ativo, observacoes: f.observacoes ?? "",
    retornos: lerRetornos(f.retornos).map((r) => ({ codigo: r.codigo, percentual: br(r.percentual, 4) })),
    prazos: f.prazos.map(String),
    coeficientes: Object.fromEntries(Object.entries(lerCoeficientes(f.coeficientes)).map(([k, v]) => [k, br(v, 8, 5)])),
  };
}

/** Financeiras ativas da loja com a tabela pronta para a tela da proposta. */
export async function tabelasDasFinanceiras(incluirId?: string | null): Promise<TabelaFinanceira[]> {
  const fs = await prisma.financeira.findMany({ where: { ativo: true }, orderBy: { nome: "asc" } });
  if (incluirId && !fs.some((f) => f.id === incluirId)) {
    const f = await daLojaAtual(await prisma.financeira.findUnique({ where: { id: incluirId } }));
    if (f) fs.push(f);
  }
  return fs.map((f) => ({ id: f.id, nome: f.nome, retornos: lerRetornos(f.retornos), prazos: f.prazos, coeficientes: lerCoeficientes(f.coeficientes) }));
}
