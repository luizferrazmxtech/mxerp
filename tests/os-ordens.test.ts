import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const ord = await import("@/lib/os/ordens");
const { gerarParcelas } = await import("@/lib/orcamentos/orcamentos");
const { equipamentoVazio } = await import("@/lib/os/tipos");
type Dados = import("@/lib/os/tipos").DadosOs;

let prod = "", serv = "", cli = "", loc = "";
let u = { id: "", nome: "Caue", papel: "OPERADOR" as const };

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Orcamento","Anotacao","Lancamento","VendaPagamento","VendaItem","Venda","OrdemServico","Reserva","MovimentoEstoque","Saldo","Produto","Servico","Local","Deposito","Pessoa","Sequencia" CASCADE`);
  await prisma.situacaoOsConfig.updateMany({ data: { bloqueados: [] } });
  await prisma.situacaoOsConfig.update({ where: { id: "so_aberto" }, data: { permiteEdicao: true } });
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "FON", nome: "Fonte ATX", precoVenda: 200, custo: 120, localPadraoId: loc } })).id;
  serv = (await prisma.servico.create({ data: { codigo: "MO", nome: "Mão de obra", preco: 150 } })).id;
  cli = (await prisma.pessoa.create({ data: { nome: "Escritório Central", cliente: true } })).id;
  const usuario = await prisma.usuario.upsert({ where: { email: "os@local.test" }, update: {}, create: { nome: "Caue", email: "os@local.test", papel: "OPERADOR" } });
  u = { id: usuario.id, nome: usuario.nome, papel: "OPERADOR" };
  await prisma.$transaction((tx) => est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 5, origemTipo: "IMPLANTACAO" }));
});

const estoque = () => prisma.$transaction((tx) => est.resumoProduto(tx, prod));
const recebiveis = (osId: string) => prisma.lancamento.findMany({ where: { origemTipo: "OS", origemId: osId }, orderBy: { parcela: "asc" } });

const dados = (m: Partial<Dados> = {}): Dados => ({
  tipo: "SERVICO", numero: "", clienteId: cli, clienteNome: "", data: "2026-11-16", validade: "", vendedorId: "", prazoEntrega: "", aosCuidados: "",
  canal: "Presencial", centroCusto: "", introducao: "", situacaoId: "so_aberto",
  produtos: [{ produtoId: prod, nome: "Fonte", codigo: "FON", unidade: "UN", detalhes: "", quantidade: "1", tipoValorId: "", valorUnit: "200,00", desconto: "0", descontoPct: false }],
  servicos: [{ servicoId: serv, nome: "Mão de obra", codigo: "MO", detalhes: "", quantidade: "1", valorUnit: "150,00", desconto: "0", descontoPct: false }],
  transportadoraId: "", transportadoraNome: "", frete: "0", mostrarEntrega: false, enderecoEntregaId: "",
  desconto: "", descontoPct: false, exibirTotal: true,
  gerarCondicoes: true, condicao: "PARCELADO", formaPagamentoId: "", vencimento: "", intervaloDias: "30", numParcelas: "2", primeiraParcela: "2026-12-01",
  parcelas: gerarParcelas(350, 2, "2026-12-01", 30, ""),
  observacoes: "", observacaoInterna: "", camposExtras: {},
  entrada: "2026-11-16T09:30", saida: "", prioridade: "ALTA", tecnicoIds: [], outros: "0",
  equipamentos: [{ ...equipamentoVazio(), equipamento: "Computador", marca: "Dell", defeitos: "Não liga" }],
  ...m,
});

describe("ordens de serviço (situações configuráveis)", () => {
  it("em aberto reserva; concretizada baixa, lança o financeiro e preenche a saída; cancelada estorna", async () => {
    await prisma.sequencia.create({ data: { chave: "OS", valor: 7083 } });
    const o = await ord.salvarOrdem(dados(), u);
    expect(o.numero).toBe(7084);
    expect(o.situacao).toBe("ABERTA");
    expect(Number(o.total)).toBe(350);
    expect(await prisma.osEquipamento.count({ where: { osId: o.id } })).toBe(1);
    expect(await estoque()).toMatchObject({ fisico: 5, reservado: 1 });
    expect(await recebiveis(o.id)).toHaveLength(0);

    await ord.alterarSituacaoOrdem(o.id, "so_andamento", u);
    expect((await prisma.ordemServico.findUniqueOrThrow({ where: { id: o.id } })).situacao).toBe("EM_ANDAMENTO");
    expect(await estoque()).toMatchObject({ reservado: 1 });

    await ord.alterarSituacaoOrdem(o.id, "so_concretizada", u);
    const fechada = await prisma.ordemServico.findUniqueOrThrow({ where: { id: o.id } });
    expect(fechada.situacao).toBe("FATURADA");
    expect(fechada.saida).not.toBeNull();
    expect(await estoque()).toMatchObject({ fisico: 4, reservado: 0 });
    expect((await recebiveis(o.id)).map((x) => Number(x.valor))).toEqual([175, 175]);

    await ord.alterarSituacaoOrdem(o.id, "so_cancelada", u);
    expect(await estoque()).toMatchObject({ fisico: 5, reservado: 0 });
    expect(await recebiveis(o.id)).toHaveLength(0);
    expect(await prisma.osHistorico.count({ where: { osId: o.id } })).toBeGreaterThanOrEqual(4);
  });

  it("CONCLUIDA - FATURAR baixa sem lançar financeiro; trava a edição", async () => {
    const o = await ord.salvarOrdem(dados({ condicao: "AVISTA", parcelas: [] }), u);
    await ord.alterarSituacaoOrdem(o.id, "so_faturar", u);
    expect(await estoque()).toMatchObject({ fisico: 4 });
    expect(await recebiveis(o.id)).toHaveLength(0);
    expect((await prisma.ordemServico.findUniqueOrThrow({ where: { id: o.id } })).situacao).toBe("CONCLUIDA");
    await expect(ord.salvarOrdem(dados({ situacaoId: "so_faturar", condicao: "AVISTA", parcelas: [] }), u, o.id)).rejects.toThrow(/não podem ser editadas|não pode ser editada/);
  });

  it("editar a quantidade refaz a reserva; parcelas que não fecham são recusadas", async () => {
    const o = await ord.salvarOrdem(dados({ condicao: "AVISTA", parcelas: [] }), u);
    await ord.salvarOrdem(dados({ produtos: [{ ...dados().produtos[0], quantidade: "3" }], condicao: "AVISTA", parcelas: [] }), u, o.id);
    expect(await estoque()).toMatchObject({ reservado: 3 });
    // o histórico diz o que mudou
    const alt = await prisma.osHistorico.findFirst({ where: { osId: o.id, descricao: { startsWith: "OS alterada" } } });
    expect(alt?.descricao).toMatch(/quantidade \d+ → 3/);
    expect(alt?.descricao).toMatch(/total R\$/);
    await expect(ord.salvarOrdem(dados({ parcelas: gerarParcelas(300, 2, "2026-12-01", 30, "") }), u)).rejects.toThrow(/não fecha/);
  });

  it("OS migrada já concretizada no Gestão Click devolve as peças ao ser cancelada", async () => {
    const o = await prisma.ordemServico.create({
      data: {
        numero: 6500, idLegado: "os:6500", clienteId: cli, situacaoId: "so_concretizada", situacao: "FATURADA", total: 400, totalProdutos: 400,
        produtos: { create: [{ produtoId: prod, quantidade: 2, valorUnit: 200, subtotal: 400 }] },
      },
    });
    await ord.alterarSituacaoOrdem(o.id, "so_cancelada", u);
    expect(await estoque()).toMatchObject({ fisico: 7, reservado: 0 });
  });

  it("item avulso: entra na OS sem reservar estoque e conclui/fatura sem baixar estoque (como na venda)", async () => {
    const avulso = { produtoId: "", avulso: true, nome: "Cabo HDMI 3m", codigo: "", unidade: "UN", detalhes: "", quantidade: "2", tipoValorId: "", valorUnit: "25,00", desconto: "0", descontoPct: false };
    const base = dados({ condicao: "AVISTA", parcelas: [] });
    const o = await ord.salvarOrdem({ ...base, produtos: [...base.produtos, avulso] }, u);
    expect(Number(o.total)).toBe(400);
    const linhas = await prisma.osItemProduto.findMany({ where: { osId: o.id }, include: { produto: true }, orderBy: { ordem: "asc" } });
    expect(linhas.map((l) => l.descricao)).toEqual([null, "Cabo HDMI 3m"]);
    expect(linhas[1].produto.codigo).toBe("ITEM-AVULSO");
    expect(await estoque()).toMatchObject({ fisico: 5, reservado: 1 });
    expect(await prisma.reserva.count({ where: { origemItemId: linhas[1].id } })).toBe(0);

    // trocar sem escolher o produto cadastrado é recusado
    await expect(ord.salvarOrdem({ ...base, produtos: [...base.produtos, { ...avulso, avulso: false, nome: "", eraAvulso: "Cabo HDMI 3m" }] }, u, o.id)).rejects.toThrow(/Escolha o produto cadastrado no lugar do item avulso "Cabo HDMI 3m"/);

    // conclui com o avulso: baixa só o produto cadastrado e lança o financeiro com o total todo
    await ord.alterarSituacaoOrdem(o.id, "so_concretizada", u);
    expect(await estoque()).toMatchObject({ fisico: 4, reservado: 0 });
    const contas = await recebiveis(o.id);
    expect(contas).toHaveLength(1);
    expect(Number(contas[0].valor)).toBe(400);

    // OS já concluída: acrescentar outro item avulso pelo formulário também funciona
    await ord.salvarOrdem({ ...base, situacaoId: "so_concretizada", produtos: [...base.produtos, avulso, { ...avulso, nome: "Suporte de parede", valorUnit: "10,00", quantidade: "1" }] }, u, o.id);
    expect(Number((await prisma.ordemServico.findUniqueOrThrow({ where: { id: o.id } })).total)).toBe(410);
    expect(await estoque()).toMatchObject({ fisico: 4, reservado: 0 });

    // OS nova já concluída só com avulso também
    const n = await ord.salvarOrdem({ ...base, situacaoId: "so_faturar", produtos: [avulso] }, u);
    expect(await prisma.osItemProduto.count({ where: { osId: n.id, descricao: "Cabo HDMI 3m" } })).toBe(1);
  });

  it("item avulso: conserta o produto de sistema se ele foi marcado para controlar estoque", async () => {
    await prisma.produto.upsert({ where: { codigo: "ITEM-AVULSO" }, update: { controlaEstoque: true, ativo: true }, create: { codigo: "ITEM-AVULSO", nome: "Item avulso", controlaEstoque: true, ativo: true } });
    const avulso = { produtoId: "", avulso: true, nome: "Cabo HDMI 3m", codigo: "", unidade: "UN", detalhes: "", quantidade: "2", tipoValorId: "", valorUnit: "25,00", desconto: "0", descontoPct: false };
    const base = dados({ condicao: "AVISTA", parcelas: [] });
    await ord.salvarOrdem({ ...base, situacaoId: "so_concretizada", produtos: [avulso] }, u);
    expect(await prisma.produto.findUniqueOrThrow({ where: { codigo: "ITEM-AVULSO" } })).toMatchObject({ controlaEstoque: false, ativo: false });
  });

  it("gerar cópia cria uma nova OS em aberto com os mesmos itens e equipamentos", async () => {
    const o = await ord.salvarOrdem(dados({ situacaoId: "so_concretizada" }), u);
    const c = await ord.clonarOrdem(o.id, u);
    expect(c.numero).not.toBe(o.numero);
    expect(c.situacaoId).toBe("so_aberto");
    expect(await prisma.osItemProduto.count({ where: { osId: c.id } })).toBe(1);
    expect(await prisma.osItemServico.count({ where: { osId: c.id } })).toBe(1);
    expect(await prisma.osEquipamento.count({ where: { osId: c.id } })).toBe(1);
  });

  it("visita técnica no local: exige a descrição, não guarda equipamento e é achada pelo tipo e pela descrição", async () => {
    await expect(ord.salvarOrdem(dados({ tipoAtendimento: "" }), u)).rejects.toThrow(/visita técnica no local ou equipamento/);
    await expect(ord.salvarOrdem(dados({ tipoAtendimento: "VISITA", descricaoVisita: "  " }), u)).rejects.toThrow(/descrição da visita/);
    const v = await ord.salvarOrdem(dados({ tipoAtendimento: "VISITA", descricaoVisita: "Instalar câmeras no galpão" }), u);
    expect(v.tipoAtendimento).toBe("VISITA");
    expect(await prisma.osEquipamento.count({ where: { osId: v.id } })).toBe(0);
    const m = await ord.salvarOrdem(dados({ tipoAtendimento: "MANUTENCAO", descricaoVisita: "não vale" }), u);
    expect(m).toMatchObject({ tipoAtendimento: "MANUTENCAO", descricaoVisita: null });
    expect(await prisma.osEquipamento.count({ where: { osId: m.id } })).toBe(1);
    // período "todos": sem ele a lista é só a do mês corrente, e as OS deste teste são de novembro/2026
    const ids = async (sp: Record<string, string>) => (await prisma.ordemServico.findMany({ where: ord.whereOrdens({ periodo: "todos", ...sp }), select: { id: true } })).map((o) => o.id);
    expect(await ids({ tipo: "VISITA" })).toEqual([v.id]);
    expect(await ids({ tipo: "MANUTENCAO" })).toEqual([m.id]);
    expect(await ids({ q: "galpão" })).toEqual([v.id]);
    expect(await ids({ visita: "câmeras" })).toEqual([v.id]);
    // cópia continua visita
    const c = await ord.clonarOrdem(v.id, u);
    expect(c).toMatchObject({ tipoAtendimento: "VISITA", descricaoVisita: "Instalar câmeras no galpão" });
  });
});
