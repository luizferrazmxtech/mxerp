import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { carregarQuadro, buscarOrdens, LIMITE_COLUNA } = await import("@/lib/os/quadro");
const { ordemOrdens, whereOrdens } = await import("@/lib/os/ordens");

beforeAll(() => execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" }));

// Situações só deste teste. As do sistema (so_aberto, so_concretizada…) vêm das migrações e os outros testes contam
// com elas: aqui nada delas é apagado nem alterado.
const aberto = "tq_aberto", pronto = "tq_pronto", cancelada = "tq_cancelada";
const MINHAS = [aberto, pronto, cancelada];
const limpar = async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "OsHistorico","OrdemServico" CASCADE`);
  await prisma.$executeRawUnsafe(`DELETE FROM "SituacaoOsConfig" WHERE id LIKE 'tq_%'`);
  await prisma.$executeRawUnsafe(`DELETE FROM "Pessoa" WHERE nome LIKE 'Quadro %'`);
};
beforeEach(async () => {
  await limpar();
  await prisma.situacaoOsConfig.create({ data: { id: aberto, nome: "Quadro em aberto", ordem: 900 } });
  await prisma.situacaoOsConfig.create({ data: { id: pronto, nome: "Quadro concretizada", ordem: 901 } });
  await prisma.situacaoOsConfig.create({ data: { id: cancelada, nome: "Quadro cancelada", ordem: 902, exibir: false } });
  const nomes = ["Quadro Zeca", "Quadro Ana", "Quadro Mara", "Quadro Bia"];
  const clientes = await Promise.all(nomes.map((nome) => prisma.pessoa.create({ data: { nome } })));
  // 3 em aberto, 7 concretizadas, 2 canceladas e 1 sem situação
  const situacaoDe = (n: number) => (n <= 3 ? aberto : n <= 10 ? pronto : n <= 12 ? cancelada : null);
  for (let n = 1; n <= 13; n++) {
    await prisma.ordemServico.create({ data: { numero: n, clienteId: clientes[n % 4].id, situacaoId: situacaoDe(n), entrada: new Date(Date.UTC(2026, 10, n, 15)), total: n * 10 + 0.1 } });
  }
});
afterAll(limpar);

const situacoes = () => prisma.situacaoOsConfig.findMany({ where: { id: { in: MINHAS } }, orderBy: { ordem: "asc" } });
const todas = { periodo: "todos" };
const numeros = (q: Awaited<ReturnType<typeof carregarQuadro>>, coluna: string) => q.cartoes.filter((o) => o.situacaoId === coluna).map((o) => o.numero);

describe("quadro das OS: cada coluna traz só os cartões que mostra", () => {
  it("coluna grande mostra as primeiras na ordem escolhida; o cabeçalho conta e soma todas", async () => {
    const q = await carregarQuadro({ where: whereOrdens(todas), orderBy: ordemOrdens(undefined), situacoes: await situacoes(), limite: 4 });
    expect(q.colunas.map((s) => s.nome)).toEqual(["Quadro em aberto", "Quadro concretizada"]);
    // nº maior primeiro (ordem padrão)
    expect(numeros(q, aberto)).toEqual([3, 2, 1]);
    expect(numeros(q, pronto)).toEqual([10, 9, 8, 7]);
    expect(q.totais.get(aberto)).toEqual({ n: 3, valor: 60.3 });
    expect(q.totais.get(pronto)).toEqual({ n: 7, valor: 490.7 });
    // os cartões vêm completos, como as linhas da lista
    expect(q.cartoes[0].cliente.nome).toBeTruthy();
    expect(q.cartoes[0].situacaoCfg?.nome).toBeTruthy();
    expect(LIMITE_COLUNA).toBeGreaterThanOrEqual(100);
  });

  it("'Mostrar todas' abre só aquela coluna inteira", async () => {
    const q = await carregarQuadro({ where: whereOrdens(todas), orderBy: ordemOrdens(undefined), situacoes: await situacoes(), limite: 2, aberta: pronto });
    expect(numeros(q, aberto)).toEqual([3, 2]);
    expect(numeros(q, pronto)).toEqual([10, 9, 8, 7, 6, 5, 4]);
    expect(q.totais.get(aberto)!.n).toBe(3);
  });

  it("respeita a ordem escolhida e os filtros, e a coluna escondida só aparece quando filtrada", async () => {
    const porCliente = await carregarQuadro({ where: whereOrdens(todas), orderBy: ordemOrdens("cliente"), situacoes: await situacoes(), limite: 3 });
    const esperado = (await buscarOrdens({ AND: [whereOrdens(todas), { situacaoId: pronto }] }, ordemOrdens("cliente"))).slice(0, 3).map((o) => o.cliente.nome);
    expect(porCliente.cartoes.filter((o) => o.situacaoId === pronto).map((o) => o.cliente.nome)).toEqual(esperado);
    expect(esperado).toEqual([...esperado].sort());
    // sem filtro de situação as canceladas (não exibir) ficam de fora, e as sem situação não têm coluna
    expect(porCliente.cartoes.some((o) => o.situacaoId === cancelada || o.situacaoId === null)).toBe(false);
    const filtrada = { ...todas, s: cancelada };
    const q = await carregarQuadro({ where: whereOrdens(filtrada), orderBy: ordemOrdens(undefined), situacoes: await situacoes(), filtrada: cancelada });
    expect(q.colunas.map((s) => s.nome)).toEqual(["Quadro em aberto", "Quadro concretizada", "Quadro cancelada"]);
    expect(numeros(q, cancelada)).toEqual([12, 11]);
    expect(q.totais.get(cancelada)).toEqual({ n: 2, valor: 230.2 });
    expect(q.cartoes.length).toBe(2);
    // busca pelo número: uma OS só, e o cabeçalho acompanha o filtro
    const um = await carregarQuadro({ where: whereOrdens({ codigo: "9" }), orderBy: ordemOrdens(undefined), situacoes: await situacoes() });
    expect(um.cartoes.map((o) => o.numero)).toEqual([9]);
    expect(um.totais.get(pronto)).toEqual({ n: 1, valor: 90.1 });
    // nada no período: quadro vazio, sem consulta dos cartões
    const vazio = await carregarQuadro({ where: whereOrdens({ periodo: "periodo", pde: "2020-01-01", pate: "2020-01-31" }), orderBy: ordemOrdens(undefined), situacoes: await situacoes() });
    expect(vazio.cartoes).toEqual([]);
    expect(vazio.totais.size).toBe(0);
  });

  it("OS empatadas na ordem escolhida ficam em ordem fixa: a coluna resumida é o começo da coluna inteira", async () => {
    const s = await situacoes();
    const daColuna = { AND: [whereOrdens(todas), { situacaoId: pronto }] };
    // concretizadas: 4 e 8 do Zeca, 5 e 9 da Ana, 6 e 10 da Mara, 7 da Bia; nenhuma tem técnico e a situação é a mesma
    const esperado: Record<string, number[]> = {
      cliente: [9, 5, 7, 10, 6, 8, 4], "-cliente": [8, 4, 10, 6, 7, 9, 5],
      tecnico: [10, 9, 8, 7, 6, 5, 4], "-situacao": [10, 9, 8, 7, 6, 5, 4], valor: [4, 5, 6, 7, 8, 9, 10],
    };
    for (const [o, ordem] of Object.entries(esperado)) {
      const base = { where: whereOrdens(todas), orderBy: ordemOrdens(o), situacoes: s };
      expect(numeros(await carregarQuadro({ ...base, limite: 2, aberta: pronto }), pronto), o).toEqual(ordem);
      // a coluna resumida mostra sempre o começo da inteira, qualquer que seja o corte
      for (const limite of [1, 2, 3, 5]) expect(numeros(await carregarQuadro({ ...base, limite }), pronto), `${o}, ${limite}`).toEqual(ordem.slice(0, limite));
      // e a lista, página por página, passa por todas uma vez só, na mesma sequência
      const paginas: number[] = [];
      for (let skip = 0; skip < 7; skip += 2) paginas.push(...(await buscarOrdens(daColuna, ordemOrdens(o), { skip, take: 2 })).map((x) => x.numero));
      expect(paginas, o).toEqual(ordem);
    }
    // a última chave é sempre o id, que não repete: não sobra empate nem com o mesmo nº em duas empresas
    for (const o of [undefined, "numero", "-numero", "cliente", "-cliente", "entrada", "saida", "valor", "tecnico", "situacao"]) {
      expect(ordemOrdens(o).at(-1), String(o)).toEqual({ id: "asc" });
    }
  });
});
