import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sqlDaLoja } from "@/lib/empresa/loja";
import { entrada } from "@/lib/estoque/estoque";
import { localDaLoja } from "@/lib/estoque/entrada";
import { proximoNumero } from "@/lib/sequencia";
import { lerNumero, lucroDe, type DadosProduto } from "./tipos";
import { nomeProdutoVariacao, nomeVariacao } from "./variacoes";
import { lerVeiculo, salvarVeiculo } from "@/lib/veiculos/veiculos";

export * from "./tipos";

const t = (s: string | undefined | null) => (s ?? "").trim() || null;
const D = (v: number | null) => (v == null ? null : new Prisma.Decimal(v));

/** Próximo código interno numérico (botão "Gerar"): continua do maior código numérico existente. */
export async function gerarCodigoProduto() {
  const [{ max }] = await prisma.$queryRaw<{ max: number | null }[]>`
    SELECT MAX(codigo::bigint)::int AS max FROM "Produto" WHERE codigo ~ '^[0-9]{1,9}$'`;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO "Sequencia" (chave, valor) VALUES ('PRODUTO', ${max ?? 0})
      ON CONFLICT (chave) DO UPDATE SET valor = GREATEST("Sequencia".valor, EXCLUDED.valor)`;
    return String(await proximoNumero(tx, "PRODUTO"));
  });
}

/** Cria ou altera um produto com todas as abas do formulário. */
export async function salvarProduto(d: DadosProduto, usuarioId: string | null, id?: string) {
  if (!d.nome.trim()) throw new Error(d.veiculo ? "Informe o nome do veículo (aba Dados) ou preencha marca e modelo" : "Informe o nome do produto");
  // veículo sem código: o próximo número (a placa e o chassi é que identificam)
  if (d.veiculo && !d.codigo.trim()) d = { ...d, codigo: await gerarCodigoProduto() };
  if (!d.codigo.trim()) throw new Error("Informe o código interno");
  if (!d.unidade.trim()) throw new Error("Informe a unidade de medida");
  // sem empresa cadastrada (instalação nova) não há loja para marcar: vazio = todas as lojas
  if (!d.lojas.length && (await prisma.empresa.count())) throw new Error("Selecione ao menos uma loja");
  const fator = d.converte ? lerNumero(d.fatorConversao) : 1;
  if (d.converte && (!t(d.unidadeCompra) || !fator || fator <= 0)) throw new Error("Informe a unidade de compra e quantas unidades de venda ela tem");
  if (d.possuiComposicao && !d.componentes.some((c) => c.componenteId)) throw new Error("Adicione os componentes do produto");
  if (d.componentes.some((c) => c.componenteId === id)) throw new Error("O produto não pode ser componente dele mesmo");
  if (d.possuiVariacoes && d.possuiComposicao) throw new Error("Produto com variações não pode ser kit (composição)");
  if (d.possuiVariacoes && !d.variacoes.length) throw new Error("Escolha as grades e gere as variações do produto (aba Dados)");
  if (id && (await prisma.produto.findUnique({ where: { id }, select: { paiId: true } }))?.paiId) throw new Error("Esta é uma variação: edite pelo produto principal");
  if (d.veiculo) {
    // veículo é item único de estoque: sem variações nem composição
    if (d.possuiVariacoes || d.possuiComposicao) throw new Error("Veículo não tem variações nem composição: cada veículo é um cadastro");
    lerVeiculo(d.veiculo); // confere placa, chassi, RENAVAM e anos antes de gravar
    if ((lerNumero(d.quantidadeInicial) ?? 0) > 1) throw new Error("Veículo é unitário: a quantidade inicial é 1");
  }
  const codigo = d.codigo.trim();
  const outro = await prisma.produto.findUnique({ where: { codigo }, select: { id: true } });
  if (outro && outro.id !== id) throw new Error(`Já existe produto com o código ${codigo}`);
  if (t(d.gtin)) {
    const g = await prisma.produto.findFirst({ where: { gtin: d.gtin.trim(), NOT: id ? { id } : undefined }, select: { nome: true } });
    if (g) throw new Error(`O código de barras já está no produto ${g.nome}`);
  }
  const custo = lerNumero(d.custo) ?? 0;
  const tipos = await prisma.tipoValor.findMany();
  const valores = d.valores.filter((v) => v.tipoValorId && tipos.some((x) => x.id === v.tipoValorId));
  const padrao = valores.find((v) => tipos.find((x) => x.id === v.tipoValorId)?.padrao && v.ativo) ?? valores.find((v) => v.ativo);
  const precoVenda = lerNumero(padrao?.valor) ?? 0;

  const dados = {
    nome: d.nome.trim(), codigo, gtin: t(d.gtin), grupoId: t(d.grupoId),
    controlaEstoque: d.controlaEstoque && !d.possuiComposicao, emiteNota: d.emiteNota, possuiVariacoes: d.possuiVariacoes, possuiComposicao: d.possuiComposicao,
    gradeIds: d.possuiVariacoes ? d.gradeIds ?? [] : [],
    unidade: d.unidade.trim().toUpperCase(), unidadeCompra: d.converte ? t(d.unidadeCompra)?.toUpperCase() ?? null : null, fatorConversao: D(fator ?? 1)!,
    ativo: d.ativo, vendidoSeparadamente: d.vendidoSeparadamente, vendePdv: d.vendePdv, comissao: D(lerNumero(d.comissao)),
    camposExtras: (d.camposExtras ?? {}) as Prisma.InputJsonValue,
    peso: D(lerNumero(d.peso)), largura: D(lerNumero(d.largura)), altura: D(lerNumero(d.altura)), comprimento: D(lerNumero(d.comprimento)), descricao: t(d.descricao),
    custo: D(custo)!, despesasAcessorias: D(lerNumero(d.despesasAcessorias) ?? 0)!, outrasDespesas: D(lerNumero(d.outrasDespesas) ?? 0)!, precoVenda: D(precoVenda)!,
    estoqueMinimo: D(lerNumero(d.estoqueMinimo) ?? 0)!, estoqueMaximo: D(lerNumero(d.estoqueMaximo)), localPadraoId: t(d.localId),
    ncm: t(d.ncm)?.replace(/\D/g, "") ?? null, cest: t(d.cest)?.replace(/\D/g, "") ?? null, origem: Number(d.origem) || 0,
    codigoBeneficio: t(d.codigoBeneficio), pesoLiquido: D(lerNumero(d.pesoLiquido)), pesoBruto: D(lerNumero(d.pesoBruto)), numeroFci: t(d.numeroFci),
    produtoEspecifico: d.produtoEspecifico && d.produtoEspecifico !== "Não usar" ? d.produtoEspecifico : null,
    cfopInterno: t(d.cfopInterno), cfopExterno: t(d.cfopExterno), csosn: t(d.csosn), cstIcms: t(d.cstIcms), aliquotaIcms: D(lerNumero(d.aliquotaIcms)),
    cstPis: t(d.cstPis), cstCofins: t(d.cstCofins), cClassTrib: t(d.cClassTrib), lojas: d.lojas,
    reducaoBcIcms: D(lerNumero(d.reducaoBcIcms)),
  };
  if (d.veiculo) dados.controlaEstoque = true;
  const filhos = {
    valores: { create: valores.map((v) => ({ tipoValorId: v.tipoValorId, lucroUtilizado: D(lerNumero(v.lucroUtilizado) ?? 0)!, valor: D(lerNumero(v.valor) ?? 0)!, ativo: v.ativo })) },
    fornecedores: { create: d.fornecedores.filter((f) => f.fornecedorId).map((f) => ({ fornecedorId: f.fornecedorId, codigo: t(f.codigo) })) },
    componentes: { create: d.possuiComposicao ? d.componentes.filter((c) => c.componenteId).map((c) => ({ componenteId: c.componenteId, quantidade: D(lerNumero(c.quantidade) ?? 1)! })) : [] },
  };

  return prisma.$transaction(async (tx) => {
    if (id) {
      const antes = await tx.produto.findUniqueOrThrow({ where: { id }, include: { valores: { include: { tipoValor: true } } } });
      const hist: { campo: string; anterior: number; novo: number }[] = [];
      // trocou a conversão (ex.: 1 CX = 1 MT → 1 CX = 305 MT) sem mexer no custo: o custo da caixa continua o mesmo,
      // então o custo por unidade de venda acompanha o novo fator (para corrigir compras já lançadas: Alterar conversão)
      const fa = antes.unidadeCompra ? Number(antes.fatorConversao) : 1, fn = dados.unidadeCompra ? Number(dados.fatorConversao) : 1;
      if (fa !== fn) {
        hist.push({ campo: `Conversão (${dados.unidadeCompra ?? antes.unidadeCompra} → ${dados.unidade})`, anterior: fa, novo: fn });
        if (Number(antes.custo) === custo && custo > 0) dados.custo = D(Math.round(((custo * fa) / fn) * 10000) / 10000)!;
      }
      if (Number(antes.custo) !== Number(dados.custo)) hist.push({ campo: "Valor de custo", anterior: Number(antes.custo), novo: Number(dados.custo) });
      for (const v of valores) {
        const a = antes.valores.find((x) => x.tipoValorId === v.tipoValorId);
        const novo = lerNumero(v.valor) ?? 0;
        if (Number(a?.valor ?? 0) !== novo) hist.push({ campo: tipos.find((x) => x.id === v.tipoValorId)!.nome, anterior: Number(a?.valor ?? 0), novo });
      }
      if (hist.length) await tx.historicoValor.createMany({ data: hist.map((h) => ({ ...h, produtoId: id, usuarioId })) });
      await tx.produtoValor.deleteMany({ where: { produtoId: id } });
      await tx.itemFornecedor.deleteMany({ where: { produtoId: id } });
      await tx.produtoVariacao.deleteMany({ where: { produtoId: id } });
      await tx.produtoComponente.deleteMany({ where: { produtoId: id } });
      const p = await tx.produto.update({ where: { id }, data: { ...dados, ...filhos } });
      await salvarVariacoes(tx, p.id, d, dados, valores, tipos, usuarioId, Number(antes.custo) !== Number(dados.custo));
      // o formulário só manda `veiculo` na loja de veículos (ou se o produto já é veículo); ausente = não mexe
      if (d.veiculo !== undefined) await salvarVeiculo(tx, p.id, d.veiculo);
      return p;
    }
    const p = await tx.produto.create({ data: { ...dados, ...filhos, criadoPorId: usuarioId } });
    await salvarVariacoes(tx, p.id, d, dados, valores, tipos, usuarioId, true);
    await tx.historicoValor.createMany({ data: [
      { produtoId: p.id, campo: "Valor de custo", anterior: 0, novo: custo, usuarioId },
      ...valores.map((v) => ({ produtoId: p.id, campo: tipos.find((x) => x.id === v.tipoValorId)!.nome, anterior: 0, novo: lerNumero(v.valor) ?? 0, usuarioId })),
    ] });
    if (d.veiculo) await salvarVeiculo(tx, p.id, d.veiculo);
    const qtd = lerNumero(d.quantidadeInicial) ?? 0;
    if (qtd > 0 && dados.controlaEstoque && !d.possuiVariacoes) {
      // veículo sem local escolhido: o estoque de entrada padrão da loja
      if (!dados.localPadraoId && d.veiculo) dados.localPadraoId = await localDaLoja(tx, null);
      if (!dados.localPadraoId) throw new Error("Escolha o local (prateleira) para a quantidade inicial");
      await entrada(tx, { produtoId: p.id, localId: dados.localPadraoId, quantidade: qtd, custoUnit: custo, origemTipo: "IMPLANTACAO", observacao: "Estoque inicial no cadastro", usuarioId: usuarioId ?? undefined });
    }
    return p;
  });
}

type Tx = Prisma.TransactionClient;
type DadosBase = Omit<Prisma.ProdutoUncheckedCreateInput, "id">;

/**
 * Variações (cor, tamanho…) são produtos filhos: cada uma tem código, código de barras, preço e estoque próprios,
 * e herda do pai o resto do cadastro (grupo, unidade, fiscal, lojas…). Assim venda, PDV, compra, inventário e notas
 * funcionam sem mudança. Variação que saiu do formulário: excluída, ou inativada se já teve movimento.
 */
async function salvarVariacoes(
  tx: Tx, paiId: string, d: DadosProduto, dados: DadosBase,
  valores: DadosProduto["valores"], tipos: { id: string; padrao: boolean }[], usuarioId: string | null, custoMudou: boolean,
) {
  const existentes = await tx.produto.findMany({ where: { paiId }, select: { id: true } });
  const ids = new Set(existentes.map((e) => e.id));
  const linhas = d.possuiVariacoes ? d.variacoes : [];
  const ordem = (await tx.grade.findMany({ where: { id: { in: d.gradeIds ?? [] } }, select: { id: true, nome: true } }))
    .sort((a, b) => (d.gradeIds ?? []).indexOf(a.id) - (d.gradeIds ?? []).indexOf(b.id)).map((g) => g.nome);
  const custoPai = Number(dados.custo);
  const custoFinal = custoPai + Number(dados.despesasAcessorias ?? 0) + Number(dados.outrasDespesas ?? 0);
  const tipoPadrao = tipos.find((x) => x.padrao)?.id;
  const { nome: nomePai, codigo: codigoPai, gtin: _g, precoVenda: precoPai, custo: _c, possuiVariacoes: _v, gradeIds: _gr, ...herdados } = dados;
  void _g; void _c; void _v; void _gr;

  const usados = new Set<string>(); // códigos/gtins já usados nesta gravação
  const nomes = new Set<string>();
  const mantidos = new Set<string>();
  let seq = 0;
  let localInicial: string | undefined;
  for (const l of linhas) {
    const variacao = nomeVariacao(l.atributos ?? {}, ordem) || l.nome.trim();
    if (!variacao) throw new Error("Informe o nome de todas as variações");
    if (nomes.has(variacao.toLowerCase())) throw new Error(`A variação ${variacao} está repetida`);
    nomes.add(variacao.toLowerCase());
    const id = l.id && ids.has(l.id) ? l.id : undefined;

    let codigo = t(l.codigo);
    if (codigo) {
      const outro = await tx.produto.findUnique({ where: { codigo }, select: { id: true } });
      if ((outro && outro.id !== id) || usados.has(codigo)) throw new Error(`Já existe produto com o código ${codigo} (variação ${variacao})`);
    } else {
      do codigo = `${codigoPai}-${++seq}`;
      while (usados.has(codigo) || (await tx.produto.findFirst({ where: { codigo, NOT: id ? { id } : undefined }, select: { id: true } })));
    }
    usados.add(codigo);
    const gtin = t(l.gtin);
    if (gtin) {
      if (usados.has(`gtin:${gtin}`)) throw new Error(`O código de barras ${gtin} está em duas variações`);
      const g = await tx.produto.findFirst({ where: { gtin, NOT: id ? { id } : undefined }, select: { nome: true } });
      if (g) throw new Error(`O código de barras ${gtin} (variação ${variacao}) já está no produto ${g.nome}`);
      usados.add(`gtin:${gtin}`);
    }

    const preco = t(l.preco) ? lerNumero(l.preco) : null;
    const vals = valores.map((v) => {
      const valor = preco != null && v.tipoValorId === tipoPadrao ? preco : lerNumero(v.valor) ?? 0;
      return { tipoValorId: v.tipoValorId, lucroUtilizado: D(Math.min(9999999999, lucroDe(custoFinal, valor)))!, valor: D(valor)!, ativo: v.ativo };
    });
    const base = {
      ...herdados, nome: nomeProdutoVariacao(String(nomePai), variacao), codigo, gtin, paiId, variacaoNome: variacao,
      atributos: (l.atributos ?? {}) as Prisma.InputJsonValue, precoProprio: preco != null, precoVenda: D(preco ?? Number(precoPai))!,
      possuiVariacoes: false, gradeIds: [], ativo: Boolean(dados.ativo) && l.ativo !== false,
    };
    if (id) {
      await tx.produtoValor.deleteMany({ where: { produtoId: id } });
      await tx.itemFornecedor.deleteMany({ where: { produtoId: id } });
      await tx.produto.update({ where: { id }, data: {
        ...base, ...(custoMudou ? { custo: dados.custo } : {}),
        valores: { create: vals }, fornecedores: { create: d.fornecedores.filter((f) => f.fornecedorId).map((f) => ({ fornecedorId: f.fornecedorId, codigo: t(f.codigo) })) },
      } });
      mantidos.add(id);
    } else {
      const f = await tx.produto.create({ data: {
        ...base, custo: dados.custo, criadoPorId: usuarioId,
        valores: { create: vals }, fornecedores: { create: d.fornecedores.filter((x) => x.fornecedorId).map((x) => ({ fornecedorId: x.fornecedorId, codigo: t(x.codigo) })) },
      } });
      mantidos.add(f.id);
      const qtd = lerNumero(l.quantidadeInicial) ?? 0;
      if (qtd > 0 && dados.controlaEstoque) {
        // sem local escolhido: o estoque de entrada padrão da loja (nunca o carro)
        localInicial ??= await localDaLoja(tx, dados.localPadraoId as string | null | undefined);
        await entrada(tx, { produtoId: f.id, localId: localInicial, quantidade: qtd, custoUnit: custoPai, origemTipo: "IMPLANTACAO", observacao: "Estoque inicial no cadastro", usuarioId: usuarioId ?? undefined });
      }
    }
  }
  for (const e of existentes) if (!mantidos.has(e.id)) await removerProduto(tx, e.id);
}

/** Exclui o produto ou, se já teve movimento, só inativa. Devolve true se excluiu. */
async function removerProduto(tx: Tx, id: string): Promise<boolean> {
  const p = await tx.produto.findUniqueOrThrow({
    where: { id },
    select: { _count: { select: { movimentos: true, itensOs: true, itensVenda: true, itensCompra: true, reservas: true, usadoEm: true, itensOrc: true, itensAjuste: true, itensTransferencia: true, itensInventario: true, anunciosMarketplace: true, filhos: true } } },
  });
  if (Object.values(p._count).some((n) => n > 0)) {
    await tx.produto.update({ where: { id }, data: { ativo: false } });
    return false;
  }
  await tx.saldo.deleteMany({ where: { produtoId: id } });
  await tx.anexo.deleteMany({ where: { entidade: "FOTO_PRODUTO", entidadeId: id } });
  await tx.produto.delete({ where: { id } });
  return true;
}

/** Excluir produto: com movimento (venda, OS, compra, estoque) só inativa. */
export async function excluirProduto(id: string) {
  const filhos = await prisma.produto.findMany({ where: { paiId: id }, select: { id: true } });
  if (filhos.length) {
    // produto com variações: exclui (ou inativa) cada variação e depois o principal
    const nome = (await prisma.produto.findUniqueOrThrow({ where: { id }, select: { nome: true } })).nome;
    const todas = await prisma.$transaction(async (tx) => {
      let excluidas = 0;
      for (const f of filhos) if (await removerProduto(tx, f.id)) excluidas++;
      return excluidas === filhos.length && (await removerProduto(tx, id));
    });
    return { ok: true, mensagem: todas ? `${nome} e as variações excluídos.` : `${nome}: variações com movimentações foram inativadas em vez de excluídas.` };
  }
  const p = await prisma.produto.findUniqueOrThrow({
    where: { id },
    select: { nome: true, _count: { select: { movimentos: true, itensOs: true, itensVenda: true, itensCompra: true, reservas: true, usadoEm: true } } },
  });
  const c = p._count;
  if (c.movimentos + c.itensOs + c.itensVenda + c.itensCompra + c.reservas + c.usadoEm > 0) {
    await prisma.produto.update({ where: { id }, data: { ativo: false } });
    return { ok: true, mensagem: `${p.nome} tem movimentações e foi inativado em vez de excluído.` };
  }
  await prisma.$transaction([
    prisma.saldo.deleteMany({ where: { produtoId: id } }),
    prisma.anexo.deleteMany({ where: { entidade: "FOTO_PRODUTO", entidadeId: id } }),
    prisma.produto.delete({ where: { id } }),
  ]);
  return { ok: true, mensagem: `${p.nome} excluído.` };
}

/** "Clonar produto": copia tudo menos códigos, estoque e fotos. */
export async function clonarProduto(id: string, usuarioId: string | null) {
  const inc = { valores: true, fornecedores: true, variacoes: true, componentes: true } as const;
  const p = await prisma.produto.findUniqueOrThrow({ where: { id }, include: { ...inc, filhos: { where: { ativo: true }, include: inc, orderBy: { codigo: "asc" } } } });
  const codigo = await gerarCodigoProduto();
  type ComFilhos = Prisma.ProdutoGetPayload<{ include: typeof inc }>;
  const dadosDe = (x: ComFilhos & { filhos?: unknown }, cod: string, nome: string) => {
    const { id: _i, codigo: _c, gtin: _g, idLegado: _l, createdAt: _cr, updatedAt: _u, stRetido: _st, camposExtras, valores, fornecedores, variacoes, componentes, atributos, paiId: _p, filhos: _f, ...resto } = x;
    void _i; void _c; void _g; void _l; void _cr; void _u; void _st; void _p; void _f;
    return {
      ...resto, codigo: cod, nome, criadoPorId: usuarioId, camposExtras: (camposExtras ?? undefined) as Prisma.InputJsonValue | undefined,
      atributos: (atributos ?? undefined) as Prisma.InputJsonValue | undefined,
      valores: { create: valores.map((v) => ({ tipoValorId: v.tipoValorId, lucroUtilizado: v.lucroUtilizado, valor: v.valor, ativo: v.ativo })) },
      fornecedores: { create: fornecedores.map((f) => ({ fornecedorId: f.fornecedorId, codigo: f.codigo })) },
      variacoes: { create: variacoes.map((v) => ({ ordem: v.ordem, nome: v.nome })) },
      componentes: { create: componentes.map((c) => ({ componenteId: c.componenteId, quantidade: c.quantidade })) },
    };
  };
  const nome = `${p.nome} (cópia)`;
  return prisma.$transaction(async (tx) => {
    // clonar uma variação vira produto comum; clonar o principal leva as variações (sem estoque nem códigos de barras)
    const novo = await tx.produto.create({ data: { ...dadosDe(p, codigo, nome), ...(p.paiId ? { variacaoNome: null, atributos: undefined, precoProprio: false } : {}) } });
    let n = 0;
    for (const f of p.filhos) {
      let cod: string;
      do cod = `${codigo}-${++n}`; while (await tx.produto.findUnique({ where: { codigo: cod }, select: { id: true } }));
      await tx.produto.create({ data: { ...dadosDe(f, cod, nomeProdutoVariacao(nome, f.variacaoNome ?? "")), paiId: novo.id } });
    }
    return novo;
  });
}

/**
 * "Ajustar valores em massa": aplica % sobre o valor de venda (ou recalcula pelo lucro do tipo de valor)
 * nos produtos filtrados. Registra no histórico.
 */
export async function ajustarValoresEmMassa(where: Prisma.ProdutoWhereInput, op: { tipoValorId: string; modo: "percentual" | "lucro"; percentual?: number }, usuarioId: string | null) {
  const tipo = await prisma.tipoValor.findUniqueOrThrow({ where: { id: op.tipoValorId } });
  // variações sem preço próprio acompanham o produto principal
  const ps = await prisma.produto.findMany({ where: { OR: [where, { pai: { is: where }, precoProprio: false }] }, include: { valores: { where: { tipoValorId: tipo.id } } } });
  let n = 0;
  for (const p of ps) {
    const custoFinal = Number(p.custo) + Number(p.despesasAcessorias) + Number(p.outrasDespesas);
    const atual = Number(p.valores[0]?.valor ?? (tipo.padrao ? p.precoVenda : 0));
    const novo = op.modo === "lucro"
      ? Math.round(custoFinal * (1 + Number(tipo.lucro) / 100) * 100) / 100
      : Math.round(atual * (1 + (op.percentual ?? 0) / 100) * 100) / 100;
    if (novo === atual || novo <= 0) continue;
    const lucro = custoFinal > 0 ? Math.min(9999999999, Math.round(((novo - custoFinal) / custoFinal) * 10000) / 100) : 0;
    await prisma.$transaction([
      prisma.produtoValor.upsert({
        where: { produtoId_tipoValorId: { produtoId: p.id, tipoValorId: tipo.id } },
        update: { valor: novo, lucroUtilizado: lucro }, create: { produtoId: p.id, tipoValorId: tipo.id, valor: novo, lucroUtilizado: lucro },
      }),
      ...(tipo.padrao ? [prisma.produto.update({ where: { id: p.id }, data: { precoVenda: novo } })] : []),
      prisma.historicoValor.create({ data: { produtoId: p.id, campo: tipo.nome, anterior: atual, novo, usuarioId } }),
    ]);
    n++;
  }
  return n;
}

/**
 * Estoque por produto para as listas. físico/reservado contam tudo (loja e carros das equipes);
 * `carros` é o que está livre nos carros, que não serve para venda/OS da loja: disponível = físico − reservado − carros.
 */
export async function estoquesDe(idsPedidos: string[]) {
  if (!idsPedidos.length) return new Map<string, { fisico: number; reservado: number; carros: number; fisicoCarros: number }>();
  // produto com variações: o estoque é a soma das variações (cor, tamanho…)
  const filhos = await prisma.produto.findMany({ where: { paiId: { in: idsPedidos } }, select: { id: true, paiId: true } });
  const ids = [...idsPedidos, ...filhos.map((f) => f.id)];
  const [s, r, t, fc] = await Promise.all([
    prisma.saldo.groupBy({ by: ["produtoId"], where: { produtoId: { in: ids } }, _sum: { quantidade: true } }),
    prisma.reserva.groupBy({ by: ["produtoId"], where: { produtoId: { in: ids }, status: "ATIVA", localId: { not: null } }, _sum: { quantidade: true } }),
    livreNosCarrosPorProduto(ids),
    prisma.saldo.groupBy({ by: ["produtoId"], where: { produtoId: { in: ids }, local: { deposito: { equipeId: { not: null } } } }, _sum: { quantidade: true } }),
  ]);
  const m = new Map(ids.map((i) => [i, { fisico: 0, reservado: 0, carros: 0, fisicoCarros: 0 }]));
  for (const x of s) m.get(x.produtoId)!.fisico = Number(x._sum.quantidade ?? 0);
  for (const x of r) m.get(x.produtoId)!.reservado = Number(x._sum.quantidade ?? 0);
  for (const [id, q] of t) m.get(id)!.carros = q;
  for (const x of fc) m.get(x.produtoId)!.fisicoCarros = Number(x._sum.quantidade ?? 0);
  for (const f of filhos) {
    const e = m.get(f.id)!, pai = m.get(f.paiId!)!;
    pai.fisico += e.fisico; pai.reservado += e.reservado; pai.carros += e.carros; pai.fisicoCarros += e.fisicoCarros;
    if (!idsPedidos.includes(f.id)) m.delete(f.id);
  }
  return m;
}

/** Livre nos carros das equipes (saldo − reservas de OS lá), por produto. */
export async function livreNosCarrosPorProduto(ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await prisma.$queryRaw<{ produtoId: string; livre: number }[]>`
    SELECT s."produtoId", SUM(s.quantidade - COALESCE((SELECT SUM(r.quantidade) FROM "Reserva" r
             WHERE r."produtoId" = s."produtoId" AND r."localId" = s."localId" AND r.status = 'ATIVA'), 0))::float8 AS livre
      FROM "Saldo" s JOIN "Local" l ON l.id = s."localId" JOIN "Deposito" d ON d.id = l."depositoId"
     WHERE d."equipeId" IS NOT NULL AND s."produtoId" = ANY(${ids}) ${await sqlDaLoja(`d."empresaId"`)}
     GROUP BY s."produtoId"`;
  return new Map(rows.map((x) => [x.produtoId, Number(x.livre)]));
}
