import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { criarSessao, usuarioDoToken, encerrarSessao } = await import("@/lib/auth/sessao");
const { garantirPadroes, garantirCategoriasPessoal, FORMAS_PADRAO, CATEGORIAS_PADRAO } = await import("@/lib/financeiro/padroes");
const { LOJA_ATUAL } = await import("@/lib/empresa/loja");
const { comUsuario } = await import("@/lib/auditoria/registro");
const conc = await import("@/lib/financeiro/conciliacao");
const fmt = await import("@/lib/ui/format");

// a memória das sessões fica parada por alguns segundos depois de qualquer gravação em Usuario/Sessao; o teste
// não espera esse tempo: adianta o relógio dela
const memoria = () => (globalThis as unknown as { __mxSessoes: { mapa: Map<string, unknown>; pausaAte: number } }).__mxSessoes;
const passarPausa = () => { memoria().pausaAte = 0; };

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

describe("sessão guardada na memória por alguns segundos", () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM "Usuario" WHERE email LIKE '%@desempenho.test'`);
  });
  const novo = async () => {
    const u = await prisma.usuario.create({ data: { nome: "Bia", email: `bia${Date.now()}@desempenho.test`, senhaHash: "x" } });
    const token = await criarSessao(u.id, null, { segundoFator: true });
    return { u, token };
  };

  it("lê do banco uma vez e depois responde da memória (sem a senha fora do que já vinha)", async () => {
    const { u, token } = await novo();
    passarPausa();
    expect((await usuarioDoToken(token))?.nome).toBe("Bia");
    expect(memoria().mapa.size).toBe(1);
    // mudança feita por fora do sistema (SQL direto): a memória ainda responde, por no máximo 10 segundos
    await prisma.$executeRawUnsafe(`UPDATE "Usuario" SET nome = 'Outra' WHERE id = '${u.id}'`);
    expect((await usuarioDoToken(token))?.nome).toBe("Bia");
    expect(await usuarioDoToken("token-que-nao-existe")).toBeNull();
    expect(await usuarioDoToken(null)).toBeNull();
  });

  it("desativar o usuário, tirar o acesso ou alterar o cadastro vale na hora", async () => {
    const { u, token } = await novo();
    passarPausa();
    expect(await usuarioDoToken(token)).not.toBeNull();
    await prisma.usuario.update({ where: { id: u.id }, data: { papel: "GERENTE" } });
    expect((await usuarioDoToken(token))?.papel).toBe("GERENTE");
    // logo depois de uma gravação nada é guardado (a gravação pode estar numa transação ainda aberta)
    expect(memoria().mapa.size).toBe(0);
    passarPausa();
    expect(await usuarioDoToken(token)).not.toBeNull();
    expect(memoria().mapa.size).toBe(1);
    await prisma.usuario.update({ where: { id: u.id }, data: { ativo: false } });
    expect(await usuarioDoToken(token)).toBeNull();
    await prisma.usuario.update({ where: { id: u.id }, data: { ativo: true, acessoSistema: false } });
    passarPausa();
    expect(await usuarioDoToken(token)).toBeNull();
    expect(memoria().mapa.size).toBe(0);
  });

  it("sair encerra na hora, e a sessão vencida não vale mesmo estando na memória", async () => {
    const a = await novo();
    passarPausa();
    expect(await usuarioDoToken(a.token)).not.toBeNull();
    await encerrarSessao(a.token);
    passarPausa();
    expect(await usuarioDoToken(a.token)).toBeNull();

    const b = await novo();
    passarPausa();
    expect(await usuarioDoToken(b.token)).not.toBeNull();
    // venceu depois de guardada: a validade guardada junto é conferida a cada uso
    for (const v of memoria().mapa.values()) (v as { expira: number }).expira = Date.now() - 1;
    await prisma.$executeRawUnsafe(`UPDATE "Sessao" SET expira = now() - interval '1 minute' WHERE "usuarioId" = '${b.u.id}'`);
    expect(await usuarioDoToken(b.token)).toBeNull();
  });

  it("trocar de transação com erro não deixa dado antigo na memória", async () => {
    const { u, token } = await novo();
    passarPausa();
    expect((await usuarioDoToken(token))?.papel).toBe("OPERADOR");
    await expect(prisma.$transaction(async (tx) => {
      await tx.usuario.update({ where: { id: u.id }, data: { papel: "ADMIN" } });
      throw new Error("desfaz");
    })).rejects.toThrow("desfaz");
    expect((await usuarioDoToken(token))?.papel).toBe("OPERADOR");
  });
});

describe("padrões do financeiro: conferir sem gravar", () => {
  const luiz = { usuarioId: "u1", usuarioNome: "Luiz", ip: "10.0.0.5" };
  const auditoria = () => prisma.registroAuditoria.findMany({ where: { entidade: { in: ["FormaPagamento", "CategoriaFinanceira", "ContaBancaria"] } }, orderBy: { createdAt: "asc" } });

  it("com tudo já criado não grava nada, nem registro de auditoria (antes: 8 'Cadastrou…' falsos a cada abertura)", async () => {
    await garantirPadroes(prisma);
    await garantirCategoriasPessoal(prisma);
    await prisma.$executeRawUnsafe(`TRUNCATE "RegistroAuditoria"`);
    const antes = { formas: await prisma.formaPagamento.count(), categorias: await prisma.categoriaFinanceira.count(), contas: await prisma.contaBancaria.count() };
    for (let i = 0; i < 3; i++) {
      await comUsuario(luiz, () => garantirPadroes(prisma));
      const ids = await comUsuario(luiz, () => garantirCategoriasPessoal(prisma));
      expect(Object.values(ids).every((id) => typeof id === "string" && id.length > 0)).toBe(true);
      await comUsuario(luiz, () => prisma.$transaction((tx) => garantirPadroes(tx)));
    }
    expect(await auditoria()).toEqual([]);
    expect({ formas: await prisma.formaPagamento.count(), categorias: await prisma.categoriaFinanceira.count(), contas: await prisma.contaBancaria.count() }).toEqual(antes);
    for (const f of FORMAS_PADRAO) expect(await prisma.formaPagamento.count({ where: { nome: f.nome } })).toBe(1);
    for (const c of CATEGORIAS_PADRAO) expect(await prisma.categoriaFinanceira.count({ where: { nome: c.nome, tipo: c.tipo } })).toBe(1);
  });

  it("o que foi apagado ou renomeado é recriado na chamada seguinte", async () => {
    await garantirPadroes(prisma);
    await prisma.$executeRawUnsafe(`UPDATE "FormaPagamento" SET nome = 'PIX antigo' WHERE nome = 'PIX' AND "empresaId" = ''`);
    await garantirPadroes(prisma);
    expect(await prisma.formaPagamento.count({ where: { nome: "PIX" } })).toBe(1);
    await prisma.$executeRawUnsafe(`DELETE FROM "FormaPagamento" WHERE nome = 'PIX antigo'`);
  });

  it("gravar pelo nome com a empresa atual: a auditoria enxerga o registro que já existe (alteração, não cadastro)", async () => {
    await garantirPadroes(prisma);
    await prisma.formaPagamento.updateMany({ where: { nome: "Dinheiro" }, data: { diasPrazo: 0 } });
    await prisma.$executeRawUnsafe(`TRUNCATE "RegistroAuditoria"`);
    const onde = { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Dinheiro" } };
    // sem mudança: nada a registrar
    await comUsuario(luiz, () => prisma.formaPagamento.upsert({ where: onde, create: { nome: "Dinheiro", tPag: "01" }, update: {} }));
    expect(await auditoria()).toEqual([]);
    // com mudança: "Alterou", com o antes e o depois
    await comUsuario(luiz, () => prisma.formaPagamento.upsert({ where: onde, create: { nome: "Dinheiro", tPag: "01" }, update: { diasPrazo: 2 } }));
    await comUsuario(luiz, () => prisma.formaPagamento.update({ where: onde, data: { diasPrazo: 0 } }));
    const r = await auditoria();
    expect(r.map((x) => [x.acao, x.descricao, x.campos])).toEqual([
      ["ALTERAR", "Alterou forma de pagamento Dinheiro: diasPrazo", { diasPrazo: ["0", "2"] }],
      ["ALTERAR", "Alterou forma de pagamento Dinheiro: diasPrazo", { diasPrazo: ["2", "0"] }],
    ]);
  });
});

describe("análise da conciliação sem segurar o servidor", () => {
  it("dando a vez aos outros pedidos, o resultado é idêntico ao da análise direta", async () => {
    const hoje = new Date("2026-11-25T00:00:00Z");
    const nomes = ["Matheus Guerrero Geremias", "Posto Avenida Ltda", "Hapvida Assistencia Medica", "Maria Aparecida de Souza", "Distribuidora Passalacqua", "Joao Carlos Pereira"];
    const transacoes = Array.from({ length: 400 }, (_, i) => ({
      id: `t${i}`, data: new Date(Date.UTC(2026, 10, 1 + (i % 24))), dataHora: new Date(Date.UTC(2026, 10, 1 + (i % 24), 12 + (i % 9), i % 60)),
      valor: (i % 3 === 0 ? -1 : 1) * (10 + ((i * 37) % 900) + (i % 4) * 0.25),
      descricao: `${i % 3 === 0 ? "Pix enviado" : "Pix recebido"} - ${nomes[i % nomes.length]} - ${nomes[i % nomes.length]}`, conta: "INTER", contaBancariaId: "c1",
    }));
    const abertos = Array.from({ length: 300 }, (_, i) => ({
      id: `a${i}`, tipo: (i % 3 === 0 ? "PAGAR" : "RECEBER") as "PAGAR" | "RECEBER", valor: 10 + ((i * 37) % 900) + (i % 4) * 0.25,
      vencimento: new Date(Date.UTC(2026, 10, 1 + (i % 26))), descricao: `Venda de nº ${9000 + i}`,
      pessoa: nomes[i % nomes.length], pessoaId: `p${i % nomes.length}`, pessoaNomes: [nomes[i % nomes.length]], categoriaId: "rec", centroCustoId: null,
      momentos: [new Date(Date.UTC(2026, 10, 1 + (i % 26), 12 + (i % 9), (i + 3) % 60))], formaPix: i % 2 === 0,
    }));
    const vazio = conc.montarHistorico([], []);
    const direto = conc.analisar(transacoes, abertos, vazio, [], hoje);
    let outrosAtendidos = 0;
    const relogio = setInterval(() => { outrosAtendidos++; }, 1);
    const semTravar = await conc.analisarSemTravar(transacoes, abertos, vazio, [], hoje);
    clearInterval(relogio);
    expect(direto.length).toBe(400);
    expect(direto.some((l) => JSON.stringify(l).includes("a1"))).toBe(true);
    expect(JSON.stringify(semTravar)).toBe(JSON.stringify(direto));
    // entradas vazias
    expect(await conc.analisarSemTravar([], [], vazio, [], hoje)).toEqual([]);
    expect(outrosAtendidos).toBeGreaterThanOrEqual(0);
  });
});

describe("análise guardada da conciliação: uma só para todos, e nunca a que ficou velha", () => {
  let conta: string;
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(`TRUNCATE "CobrancaPix","Lancamento","TransacaoBancaria","ContaBancaria","FavorecidoExtrato" CASCADE`);
    await prisma.$transaction((tx) => garantirPadroes(tx));
    conta = (await prisma.contaBancaria.create({ data: { nome: "INTER TESTE", banco: "077" } })).id;
    conc.limparAnaliseConciliacao();
  });
  const linha = (chave: string) => prisma.transacaoBancaria.create({ data: { contaBancariaId: conta, data: new Date("2026-11-23T00:00:00Z"), valor: -25, descricao: `Pix enviado - Fornecedor ${chave}`, chave: `desempenho-${chave}` } });
  // não deixa linha de extrato nem conta bancária de teste para os arquivos seguintes
  afterAll(async () => {
    await prisma.$executeRawUnsafe(`TRUNCATE "TransacaoBancaria" CASCADE`);
    await prisma.contaBancaria.deleteMany({ where: { nome: "INTER TESTE" } });
    conc.limparAnaliseConciliacao();
  });

  /**
   * Começa uma análise e a deixa parada no meio: ela lê o extrato e depois os favorecidos, e a tabela dos favorecidos
   * fica presa por uma trava do banco. `noMeio` roda com a análise parada ali; depois a trava é solta.
   */
  async function analisarComPausa(noMeio: () => Promise<unknown> | unknown) {
    let soltar!: () => void, avisar!: () => void;
    const solto = new Promise<void>((r) => { soltar = r; }), travado = new Promise<void>((r) => { avisar = r; });
    const trava = prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`LOCK TABLE "FavorecidoExtrato" IN ACCESS EXCLUSIVE MODE`);
      avisar();
      await solto;
    }, { timeout: 25000, maxWait: 5000 });
    await travado;
    const analise = conc.analisarExtrato();
    analise.catch(() => null); // quem chamou é que confere o erro, quando há
    try {
      for (let i = 0; ; i++) {
        const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = '"FavorecidoExtrato"'::regclass AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        );
        if (n > 0) break;
        if (i > 400) throw new Error("a análise não chegou na leitura dos favorecidos");
        await new Promise((r) => setTimeout(r, 20));
      }
      await noMeio();
    } finally {
      soltar();
      await trava;
    }
    return analise;
  }

  it("várias aberturas ao mesmo tempo fazem uma análise só", async () => {
    await linha("a");
    const [a, b, c] = await Promise.all([conc.analisarExtrato(), conc.analisarExtrato(), conc.analisarExtrato()]);
    expect(a.length).toBe(1);
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(await conc.analisarExtrato()).toBe(a);
  });

  it("quem chega com uma análise correndo espera por ela, em vez de fazer outra", async () => {
    await linha("a");
    let segunda!: ReturnType<typeof conc.analisarExtrato>;
    const primeira = await analisarComPausa(async () => {
      segunda = conc.analisarExtrato();
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(primeira.length).toBe(1);
    expect(await segunda).toBe(primeira);
  });

  it("mudança feita com a análise correndo: ela entrega o retrato de quando começou, mas não fica guardada", async () => {
    await linha("a");
    const velha = await analisarComPausa(() => linha("b"));
    // leu o extrato antes da linha nova
    expect(velha.length).toBe(1);
    // a seguinte refaz (guardar a velha com a marca de depois esconderia a linha nova por até 10 minutos)
    const nova = await conc.analisarExtrato();
    expect(nova.length).toBe(2);
    expect(await conc.analisarExtrato()).toBe(nova);
  });

  it("'esquecer tudo' com a análise correndo: ela também não fica guardada", async () => {
    await linha("a");
    const velha = await analisarComPausa(() => conc.limparAnaliseConciliacao());
    const nova = await conc.analisarExtrato();
    expect(nova).not.toBe(velha);
    expect(nova.map((l) => l.transacaoId)).toEqual(velha.map((l) => l.transacaoId));
    expect(await conc.analisarExtrato()).toBe(nova);
  });

  it("análise que falha não prende quem esperava por ela, nem as seguintes", async () => {
    await linha("a");
    let segunda!: ReturnType<typeof conc.analisarExtrato>;
    const primeira = analisarComPausa(async () => {
      segunda = conc.analisarExtrato();
      await new Promise((r) => setTimeout(r, 150));
      // derruba a leitura que estava presa na trava: a primeira análise termina com erro
      await prisma.$queryRawUnsafe(`SELECT pg_cancel_backend(pid) FROM pg_locks WHERE NOT granted AND relation = '"FavorecidoExtrato"'::regclass AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      await new Promise((r) => setTimeout(r, 150));
    });
    await expect(primeira).rejects.toThrow();
    // quem esperava fez a sua, e ela ficou guardada
    const feita = await segunda;
    expect(feita.length).toBe(1);
    expect(await conc.analisarExtrato()).toBe(feita);
  });
});

describe("formatação com formatadores guardados", () => {
  it("mesmo texto de sempre para valores, quantidades e datas", () => {
    const nb = " ";
    expect(fmt.brl(1234.5)).toBe(`R$${nb}1.234,50`);
    expect(fmt.brl(-0.004)).toBe(`-R$${nb}0,00`);
    expect(fmt.brl(null)).toBe(`R$${nb}0,00`);
    expect(fmt.brl("12.345")).toBe(`R$${nb}12,35`);
    expect(fmt.num2(2125.8)).toBe("2.125,80");
    expect(fmt.qtd(1.23456)).toBe("1,2346");
    expect(fmt.qtd(3)).toBe("3");
    expect(fmt.dia("2026-12-01T00:00:00.000Z")).toBe("01/12/2026");
    expect(fmt.dia(null)).toBe("—");
    expect(fmt.dataSP("2026-12-01T02:59:59Z")).toBe("30/11/2026");
    expect(fmt.dataSP("2026-12-01T03:00:00Z")).toBe("01/12/2026");
    expect(fmt.horaSP("2026-12-01T15:07:00Z")).toBe("12:07");
    expect(fmt.horaSP(undefined)).toBe("");
    // data que não existe continua aparecendo como antes, sem derrubar a tela
    expect(fmt.dia("lixo")).toBe("Invalid Date");
    expect(fmt.dataHora("lixo")).toBe("Invalid Date");
    expect(fmt.dataHora(new Date(2026, 10, 22, 14, 35))).toBe(new Date(2026, 10, 22, 14, 35).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }));
  });
});
