import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { LOJA_ATUAL } from "@/lib/empresa/loja";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { garantirPadroes } = await import("@/lib/financeiro/padroes");
const { ClienteInter, ESCOPOS_PADRAO } = await import("@/lib/financeiro/inter");
const bol = await import("@/lib/financeiro/boletos");
const ext = await import("@/lib/financeiro/extrato");
const avisos = await import("@/lib/financeiro/avisosBoleto");
const { diaSP, somarDias } = await import("@/lib/datas");

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

const iso = (d: Date) => d.toISOString().slice(0, 10);
const hoje = diaSP();
const venc = somarDias(hoje, 10);

/** Banco Inter de mentira: guarda as cobranças e responde como a API de Cobrança v3. */
function interFalso() {
  const cobrancas = new Map<string, { cobranca: Record<string, unknown>; boleto: Record<string, unknown>; pix: Record<string, unknown> }>();
  const chamadas: { metodo: string; caminho: string; corpo: unknown; escopo?: string }[] = [];
  const escopos: string[] = [];
  let n = 0;
  const estado = { nova: "A_RECEBER", tempoEsgotado: false, pdf500: false, demoraMs: 0 }; // situação em que o Inter deixa a cobrança logo depois de emitir
  const fake = async (metodo: string, url: string, headers: Record<string, string>, corpo: string | null) => {
    const u = new globalThis.URL(url);
    if (u.pathname === "/oauth/v2/token") {
      escopos.push(new URLSearchParams(corpo!).get("scope")!);
      return { status: 200, corpo: JSON.stringify({ access_token: `tok-${escopos.length}`, expires_in: 3600 }) };
    }
    chamadas.push({ metodo, caminho: u.pathname, corpo: corpo ? JSON.parse(corpo) : null });
    if (estado.demoraMs) await new Promise((ok) => setTimeout(ok, estado.demoraMs));
    const p = u.pathname.replace("/cobranca/v3/cobrancas", "");
    if (metodo === "POST" && p === "") {
      const c = JSON.parse(corpo!);
      const cs = `cs-${++n}`;
      cobrancas.set(cs, {
        cobranca: { codigoSolicitacao: cs, seuNumero: c.seuNumero, situacao: estado.nova, valorNominal: c.valorNominal, dataVencimento: c.dataVencimento, dataSituacao: iso(hoje) },
        boleto: { nossoNumero: `0000${n}`, linhaDigitavel: `07790.00116 ${n}`, codigoBarras: `0779${n}` },
        pix: { txid: `TX${n}`, pixCopiaECola: `00020101PIX${n}` },
      });
      if (estado.tempoEsgotado) throw new Error("Tempo esgotado na comunicação com o Banco Inter");
      return { status: 200, corpo: JSON.stringify({ codigoSolicitacao: cs }) };
    }
    if (metodo === "GET" && p === "") {
      const lista = [...cobrancas.values()].filter((c) => !u.searchParams.get("seuNumero") || c.cobranca.seuNumero === u.searchParams.get("seuNumero"));
      return { status: 200, corpo: JSON.stringify({ totalPaginas: 1, ultimaPagina: true, cobrancas: lista }) };
    }
    const [, cs, acao] = p.split("/");
    const c = cobrancas.get(cs);
    if (!c) return { status: 404, corpo: "{}" };
    if (metodo === "GET" && !acao) return { status: 200, corpo: JSON.stringify(c) };
    if (metodo === "GET" && acao === "pdf" && estado.pdf500) return { status: 500, corpo: '{"title":"Erro desconhecido"}' };
    if (metodo === "GET" && acao === "pdf") return { status: 200, corpo: JSON.stringify({ pdf: Buffer.from("%PDF-1.4 boleto").toString("base64") }) };
    if (metodo === "POST" && acao === "cancelar") {
      if (c.cobranca.situacao === "RECEBIDO") return { status: 409, corpo: '{"title":"Cobrança já paga"}' };
      if (c.cobranca.situacao === "EM_PROCESSAMENTO") return { status: 400, corpo: '{"title":"Requisição inválida","detail":"A cobrança não pode ser cancelada, pois se encontra na situação EM_PROCESSAMENTO."}' };
      c.cobranca.situacao = "CANCELADO";
      return { status: 202, corpo: "" };
    }
    return { status: 400, corpo: "{}" };
  };
  const pagar = (cs: string, valor: number, data: string, origem = "BOLETO") => Object.assign(cobrancas.get(cs)!.cobranca, { situacao: "RECEBIDO", dataSituacao: data, valorTotalRecebido: valor, origemRecebimento: origem });
  const cliente = () => new ClienteInter({ clientId: "id", clientSecret: "s", cert: "", key: "", conta: null, base: "https://inter.teste", contaErp: "INTER MXTECH", escopos: ESCOPOS_PADRAO }, fake);
  return { fake, chamadas, escopos, cobrancas, pagar, cliente, estado };
}

let boleto: string, pix: string, cat: string, cliente: string;
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "AvisoBoleto","Boleto","Lancamento","TransacaoBancaria","Pessoa","FormaPagamento","CategoriaFinanceira","ContaBancaria","IntegracaoInter" CASCADE`);
  await prisma.$executeRawUnsafe(`DELETE FROM "Sequencia" WHERE chave = 'BOLETO'`);
  await prisma.$transaction((tx) => garantirPadroes(tx));
  boleto = (await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Boleto" } } })).id;
  pix = (await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "PIX" } } })).id;
  cat = (await prisma.categoriaFinanceira.findFirstOrThrow({ where: { nome: "Venda de produtos" } })).id;
  cliente = (await prisma.pessoa.create({ data: {
    nome: "FOLK COMERCIO LTDA", documento: "12345678000195", tipoPessoa: "JURIDICA", logradouro: "Rua das Flores", numero: "10", bairro: "Centro",
    cidade: "São Paulo", uf: "SP", cep: "01001-000", email: "financeiro@folk.com", celular: "(11) 98765-4321",
  } })).id;
});

const parcela = (o: { valor?: number; forma?: string; pessoaId?: string | null; vencimento?: Date; origemId?: string; parcela?: number; idLegado?: string } = {}) =>
  prisma.lancamento.create({ data: {
    tipo: "RECEBER", descricao: "Venda de nº 77", valor: o.valor ?? 100, vencimento: o.vencimento ?? venc, competencia: hoje, categoriaId: cat,
    pessoaId: o.pessoaId === undefined ? cliente : o.pessoaId, formaPagamentoId: o.forma ?? boleto, origemTipo: "VENDA", origemId: o.origemId ?? "venda-77",
    parcela: o.parcela ?? 1, totalParcelas: 2, idLegado: o.idLegado,
  } });

describe("boletos do Inter", () => {
  it("a forma Boleto vem marcada para gerar boleto no Inter", async () => {
    expect((await prisma.formaPagamento.findUniqueOrThrow({ where: { id: boleto } })).boletoInter).toBe(true);
    expect((await prisma.formaPagamento.findUniqueOrThrow({ where: { id: pix } })).boletoInter).toBe(false);
  });

  it("registra um boleto por parcela de boleto, com pagador, multa e juros; token de cobrança separado do extrato", async () => {
    const f = interFalso();
    const p1 = await parcela();
    const p2 = await parcela({ parcela: 2, vencimento: somarDias(venc, 30) });
    await parcela({ forma: pix, parcela: 3 }); // Pix não vira boleto
    const r = await bol.boletosDoDocumento({ origemTipo: "VENDA", origemId: "venda-77" }, { cliente: f.cliente() });
    expect(r).toEqual({ emitidos: 2, erros: [] });
    expect(f.escopos).toEqual(["boleto-cobranca.read boleto-cobranca.write"]);

    const post = f.chamadas.find((c) => c.metodo === "POST")!.corpo as Record<string, unknown>;
    expect(post).toMatchObject({
      seuNumero: "1", valorNominal: 100, dataVencimento: iso(venc), numDiasAgenda: 30,
      multa: { codigo: "PERCENTUAL", taxa: 2 }, mora: { codigo: "TAXAMENSAL", taxa: 1 },
      mensagem: { linha1: "Venda de no 77 (1/2)" },
      pagador: { cpfCnpj: "12345678000195", tipoPessoa: "JURIDICA", nome: "FOLK COMERCIO LTDA", endereco: "Rua das Flores", cidade: "Sao Paulo", uf: "SP", cep: "01001000", ddd: "11", telefone: "987654321" },
    });
    const b1 = await prisma.boleto.findFirstOrThrow({ where: { lancamentoId: p1.id } });
    expect(b1).toMatchObject({ situacao: "A_RECEBER", codigoSolicitacao: "cs-1", nossoNumero: "00001", linhaDigitavel: "07790.00116 1", pixCopiaECola: "00020101PIX1" });
    expect(b1.token.length).toBeGreaterThanOrEqual(20);
    expect(await prisma.boleto.count({ where: { lancamentoId: p2.id } })).toBe(1);

    // de novo: não duplica
    expect(await bol.boletosDoDocumento({ origemTipo: "VENDA", origemId: "venda-77" }, { cliente: f.cliente() })).toEqual({ emitidos: 0, erros: [] });
    expect(f.cobrancas.size).toBe(2);
    expect((await bol.pdfBoleto(b1.id, await bol.contextoBoletos(f.cliente()))).toString()).toContain("%PDF");
  });

  it("Inter lento não prende o salvar: devolve aviso no limite e o boleto termina em segundo plano", async () => {
    const f = interFalso();
    f.estado.demoraMs = 400;
    const l = await parcela();
    const t0 = Date.now();
    const r = await bol.boletosDoDocumento({ lancamentoIds: [l.id] }, { cliente: f.cliente(), esperaMs: 100 });
    expect(Date.now() - t0).toBeLessThan(350);
    expect(r).toEqual({ emitidos: 0, erros: [expect.stringMatching(/demorando para responder/)] });
    await new Promise((ok) => setTimeout(ok, 1500));
    expect((await prisma.boleto.findFirstOrThrow({ where: { lancamentoId: l.id } })).situacao).toBe("A_RECEBER");
  });

  it("cadastro incompleto vira erro claro no boleto e não é repetido sozinho", async () => {
    const f = interFalso();
    const semEnd = await prisma.pessoa.create({ data: { nome: "JOAO", documento: "123" } });
    const l = await parcela({ pessoaId: semEnd.id });
    const r = await bol.boletosDoDocumento({ lancamentoIds: [l.id] }, { cliente: f.cliente() });
    expect(r.erros[0]).toMatch(/Complete o cadastro de JOAO.*CPF\/CNPJ, endereço, cidade, UF, CEP/);
    expect((await prisma.boleto.findFirstOrThrow({ where: { lancamentoId: l.id } })).situacao).toBe("ERRO");
    expect((await bol.boletosDoDocumento({ lancamentoIds: [l.id] }, { cliente: f.cliente() })).emitidos).toBe(0);
    expect(f.chamadas.filter((c) => c.metodo === "POST")).toHaveLength(0);
  });

  it("não emite para contas migradas nem para as lançadas antes de ligar os boletos", async () => {
    const f = interFalso();
    const antiga = await parcela({ idLegado: "gc:1" });
    const antes = await parcela({ parcela: 2 });
    await prisma.integracaoInter.create({ data: { clientId: "x", clientSecretCifrado: "x", certificado: "x", chaveCifrada: "x", boletosDesde: new Date(Date.now() + 1000) } });
    const r = await bol.boletosDoDocumento({ lancamentoIds: [antiga.id, antes.id] }, { cliente: f.cliente() });
    expect(r.emitidos).toBe(0);
    // o botão "Emitir boleto" continua funcionando para qualquer uma
    await bol.emitirBoleto(antes.id, { cliente: f.cliente() });
    expect(f.cobrancas.size).toBe(1);
  });

  it("cliente trocado na venda depois de lançada: o boleto sai no nome do cliente atual", async () => {
    const f = interFalso();
    const antigo = await prisma.pessoa.create({ data: { nome: "Marilia Sem Cadastro", cliente: true } });
    const v = await prisma.venda.create({ data: { numero: 9263, clienteId: cliente, data: hoje, canal: "Presencial" } });
    const l = await parcela({ pessoaId: antigo.id, origemId: v.id });
    const b = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    expect(b.situacao).not.toBe("ERRO");
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id } })).pessoaId).toBe(cliente);
    const doc = (f.chamadas.find((c) => c.metodo === "POST")!.corpo as { pagador: { nome: string } }).pagador.nome;
    expect(doc).not.toContain("Marilia");
  });

  it("baixa a conta quando o boleto é pago, na data do pagamento, com juros, e amarra o extrato", async () => {
    const f = interFalso();
    const l = await parcela();
    const b = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    f.pagar(b.codigoSolicitacao!, 103.5, iso(somarDias(hoje, -1)), "PIX");

    const r = await bol.sincronizarBoletos({ cliente: f.cliente() });
    expect(r).toMatchObject({ baixados: 1, erros: [] });
    const pago = await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id }, include: { contaBancaria: true } });
    expect(iso(pago.pagoEm!)).toBe(iso(somarDias(hoje, -1)));
    expect(Number(pago.valorPago)).toBeCloseTo(103.5);
    expect(Number(pago.juros)).toBeCloseTo(3.5);
    expect(pago.contaBancaria?.nome).toBe("INTER MXTECH");
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b.id } })).origemRecebimento).toBe("PIX");

    // rodar de novo não baixa duas vezes
    expect((await bol.sincronizarBoletos({ cliente: f.cliente() }))!.baixados).toBe(0);

    // a entrada do extrato com o txid do Pix é amarrada à conta (sem casar por valor/data)
    await ext.importarExtrato(pago.contaBancariaId!, [{ data: somarDias(hoje, -1), valor: 103.5, descricao: "PIX RECEBIDO FOLK", documento: "TX1", chave: "inter:Z9" }]);
    const t = await prisma.transacaoBancaria.findFirstOrThrow({ where: { chave: "inter:Z9" } });
    expect(t.situacao).toBe("CONCILIADA");
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id } })).transacaoId).toBe(t.id);
  });

  it("extrato com o nosso número baixa a conta do boleto mesmo antes da consulta de boletos", async () => {
    const f = interFalso();
    const l = await parcela();
    await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    const conta = await prisma.contaBancaria.create({ data: { nome: "INTER MXTECH" } });
    const outra = await parcela({ origemId: "venda-78" }); // mesma pessoa e valor: não é baixada
    const r = await ext.importarExtrato(conta.id, [{ data: hoje, valor: 100, descricao: "BOLETO RECEBIDO FOLK", documento: "00001", chave: "inter:B1" }]);
    expect(r.baixadas).toBe(1);
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id } })).pagoEm).not.toBeNull();
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: outra.id } })).pagoEm).toBeNull();
  });

  it("cancela no Inter o boleto de parcela apagada e o de conta recebida à mão", async () => {
    const f = interFalso();
    const l1 = await parcela();
    const l2 = await parcela({ parcela: 2 });
    const b1 = await bol.emitirBoleto(l1.id, { cliente: f.cliente() });
    const b2 = await bol.emitirBoleto(l2.id, { cliente: f.cliente() });

    await prisma.lancamento.delete({ where: { id: l1.id } }); // venda editada: parcela refeita
    await bol.boletosDoDocumento({ lancamentoIds: [] }, { cliente: f.cliente() });
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b1.id } })).situacao).toBe("CANCELADO");
    expect(f.cobrancas.get(b1.codigoSolicitacao!)!.cobranca.situacao).toBe("CANCELADO");

    expect(await bol.cancelarBoletosDoLancamento(l2.id, "Recebido em dinheiro", { cliente: f.cliente() })).toBe(1);
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b2.id } })).situacao).toBe("CANCELADO");
  });

  it("cancelar boleto em processamento: solta da parcela (que pode ter outro) e cancela no Inter quando ele terminar", async () => {
    const f = interFalso();
    const l = await parcela();
    const b = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    const c = f.cobrancas.get(b.codigoSolicitacao!)!;
    c.cobranca.situacao = "EM_PROCESSAMENTO";
    const ctx = await bol.contextoBoletos(f.cliente());

    const r = await bol.cancelarBoleto(b.id, "Cancelado pelo usuário no ERP", ctx);
    expect(r!.situacao).toBe("EM_PROCESSAMENTO");
    expect(r!.lancamentoId).toBeNull();
    const novo = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    expect(novo.id).not.toBe(b.id);

    await bol.boletosDoDocumento({ lancamentoIds: [] }, { cliente: f.cliente() }); // ainda processando: fica pendente
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b.id } })).erro).toMatch(/Cancelamento pendente/);
    c.cobranca.situacao = "A_RECEBER"; // o Inter terminou
    await bol.boletosDoDocumento({ lancamentoIds: [] }, { cliente: f.cliente() });
    expect(c.cobranca.situacao).toBe("CANCELADO");
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b.id } })).situacao).toBe("CANCELADO");
  });

  it("boleto travado é trocado sozinho; o que o Inter registrar primeiro fica na parcela e o outro é cancelado", async () => {
    const f = interFalso();
    f.estado.nova = "EM_PROCESSAMENTO";
    const l = await parcela();
    const ctx = await bol.contextoBoletos(f.cliente());
    const b1 = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    expect(b1.situacao).toBe("EM_PROCESSAMENTO");

    // antes dos 10 minutos não troca
    await bol.cuidarDosTravados([l.id], ctx);
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b1.id } })).lancamentoId).toBe(l.id);

    await prisma.boleto.update({ where: { id: b1.id }, data: { createdAt: new Date(Date.now() - 11 * 60000) } });
    await bol.cuidarDosTravados([l.id], ctx);
    const solto = await prisma.boleto.findUniqueOrThrow({ where: { id: b1.id } });
    expect(solto.lancamentoId).toBeNull();
    expect(solto.lancamentoPendenteId).toBe(l.id);
    const b2 = await prisma.boleto.findFirstOrThrow({ where: { lancamentoId: l.id } });
    expect(b2.id).not.toBe(b1.id);
    expect(b2.situacao).toBe("EM_PROCESSAMENTO");

    // o Inter termina o primeiro: ele volta para a parcela e o segundo sai
    f.cobrancas.get(b1.codigoSolicitacao!)!.cobranca.situacao = "A_RECEBER";
    await bol.cuidarDosTravados([l.id], ctx);
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b1.id } })).lancamentoId).toBe(l.id);
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b1.id } })).situacao).toBe("A_RECEBER");
    const s2 = await prisma.boleto.findUniqueOrThrow({ where: { id: b2.id } });
    expect(s2.lancamentoId).toBeNull();
    expect(s2.lancamentoPendenteId).toBe(l.id);

    // o segundo termina depois: a parcela já tem boleto bom, então ele é cancelado no Inter
    f.cobrancas.get(b2.codigoSolicitacao!)!.cobranca.situacao = "A_RECEBER";
    await bol.boletosDoDocumento({ lancamentoIds: [] }, { cliente: f.cliente() });
    expect(f.cobrancas.get(b2.codigoSolicitacao!)!.cobranca.situacao).toBe("CANCELADO");
    expect(f.cobrancas.get(b1.codigoSolicitacao!)!.cobranca.situacao).toBe("A_RECEBER");
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b1.id } })).lancamentoId).toBe(l.id);
  });

  it("tempo esgotado na emissão mas o Inter registrou: o boleto é achado pelo seu número", async () => {
    const f = interFalso();
    f.estado.tempoEsgotado = true;
    const l = await parcela();
    const b = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    expect(b.situacao).toBe("A_RECEBER");
    expect(b.codigoSolicitacao).toBeTruthy();
    expect(b.linhaDigitavel).toBeTruthy();
  });

  it("boleto dado como não emitido e trocado depois, mas registrado no Inter: volta para a parcela", async () => {
    const f = interFalso();
    f.estado.nova = "EM_PROCESSAMENTO";
    const l = await parcela();
    const ctx = await bol.contextoBoletos(f.cliente());
    const b1 = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    // como ficou o nº 53: o sistema perdeu o código e marcou como não emitido/encerrado
    await prisma.boleto.update({ where: { id: b1.id }, data: { codigoSolicitacao: null, situacao: "CANCELADO", erro: "Tempo esgotado" } });
    const b2 = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    expect(b2.situacao).toBe("EM_PROCESSAMENTO");
    const cs1 = [...f.cobrancas.values()].find((c) => c.cobranca.seuNumero === b1.seuNumero)!;
    cs1.cobranca.situacao = "A_RECEBER";
    await bol.cuidarDosTravados([l.id], ctx);
    const v1 = await prisma.boleto.findUniqueOrThrow({ where: { id: b1.id } });
    expect(v1.lancamentoId).toBe(l.id);
    expect(v1.situacao).toBe("A_RECEBER");
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b2.id } })).lancamentoId).toBeNull();
  });

  it("PDF do Inter com erro 500 num boleto registrado: o MXERP monta o boleto com o mesmo código de barras", async () => {
    const f = interFalso();
    f.estado.pdf500 = true;
    const l = await parcela();
    const b = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    const cod = "07791123400000079800001112345678901234567890";
    f.cobrancas.get(b.codigoSolicitacao!)!.boleto.codigoBarras = cod;
    await prisma.boleto.update({ where: { id: b.id }, data: { codigoBarras: cod } });
    const pdf = await bol.pdfBoleto(b.id, await bol.contextoBoletos(f.cliente()));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await prisma.boleto.findUniqueOrThrow({ where: { id: b.id } })).pdf).toBeNull(); // não guarda: na próxima tenta o do Inter
  });

  it("troca automática para em MAX_TENTATIVAS boletos por parcela", async () => {
    const f = interFalso();
    f.estado.nova = "EM_PROCESSAMENTO";
    const l = await parcela();
    const ctx = await bol.contextoBoletos(f.cliente());
    await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    for (let i = 0; i < 6; i++) {
      await prisma.boleto.updateMany({ where: { lancamentoId: l.id }, data: { createdAt: new Date(Date.now() - 11 * 60000) } });
      await bol.cuidarDosTravados([l.id], ctx);
    }
    expect(await bol.tentativasDaParcela(l.id)).toBe(bol.MAX_TENTATIVAS);
  });

  it("webhook não confia no aviso: consulta o Inter antes de baixar", async () => {
    const f = interFalso();
    const l = await parcela();
    const b = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    // aviso forjado dizendo que pagou
    await bol.receberWebhook([{ codigoSolicitacao: b.codigoSolicitacao, situacao: "RECEBIDO", valorTotalRecebido: 100 }], { cliente: f.cliente() });
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id } })).pagoEm).toBeNull();
    // pagou de verdade
    f.pagar(b.codigoSolicitacao!, 100, iso(hoje));
    expect(await bol.receberWebhook([{ codigoSolicitacao: b.codigoSolicitacao }, { codigoSolicitacao: "de-outro-sistema" }], { cliente: f.cliente() })).toBe(1);
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id } })).pagoEm).not.toBeNull();
  });

  it("recupera boleto que ficou no meio do registro e emite as parcelas que ficaram sem boleto", async () => {
    const f = interFalso();
    const l = await parcela();
    const b = await bol.emitirBoleto(l.id, { cliente: f.cliente() });
    // simula queda do servidor: a resposta do Inter não foi gravada
    await prisma.boleto.update({ where: { id: b.id }, data: { codigoSolicitacao: null, situacao: "EMITINDO", nossoNumero: null, linhaDigitavel: null, createdAt: new Date(Date.now() - 3600000) } });
    const sem = await parcela({ parcela: 2 }); // lançada por outro caminho, sem boleto
    const r = await bol.sincronizarBoletos({ cliente: f.cliente() });
    expect(r!.emitidos).toBe(1);
    expect(await prisma.boleto.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ codigoSolicitacao: "cs-1", situacao: "A_RECEBER", nossoNumero: "00001" });
    expect(await prisma.boleto.count({ where: { lancamentoId: sem.id, situacao: "A_RECEBER" } })).toBe(1);
  });

  it("vencimento no passado e valor abaixo do mínimo não vão ao banco", async () => {
    const f = interFalso();
    const vencida = await parcela({ vencimento: somarDias(hoje, -2) });
    await expect(bol.emitirBoleto(vencida.id, { cliente: f.cliente() })).rejects.toThrow(/já passou/);
    const pouco = await parcela({ valor: 2, parcela: 2 });
    await expect(bol.emitirBoleto(pouco.id, { cliente: f.cliente() })).rejects.toThrow(/2,50/);
    expect(f.chamadas.filter((c) => c.metodo === "POST")).toHaveLength(0);
  });

  it("boleto pago sem conta no sistema vira aviso, uma vez só, e é resolvido lançando ou baixando", async () => {
    const f = interFalso();
    // 1) boleto emitido fora do MXERP (app do banco) e pago
    f.cobrancas.set("externo-1", {
      cobranca: { codigoSolicitacao: "externo-1", seuNumero: "A9", situacao: "RECEBIDO", valorNominal: 80, valorTotalRecebido: 80, dataSituacao: iso(hoje), origemRecebimento: "BOLETO", pagador: { nome: "FOLK COMERCIO LTDA", cpfCnpj: "12.345.678/0001-95" } },
      boleto: { nossoNumero: "99901" }, pix: {},
    });
    // 2) conta excluída depois de emitir o boleto
    const l1 = await parcela();
    const b1 = await bol.emitirBoleto(l1.id, { cliente: f.cliente() });
    await prisma.lancamento.delete({ where: { id: l1.id } });
    await prisma.boleto.update({ where: { id: b1.id }, data: { situacao: "A_RECEBER" } });
    f.pagar(b1.codigoSolicitacao!, 100, iso(hoje));
    // 3) conta recebida à mão e o cliente pagou o boleto também
    const l2 = await parcela({ parcela: 2 });
    const b2 = await bol.emitirBoleto(l2.id, { cliente: f.cliente() });
    const caixa = await prisma.contaBancaria.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Caixa" } } });
    await prisma.lancamento.update({ where: { id: l2.id }, data: { pagoEm: hoje, valorPago: 100, contaBancariaId: caixa.id } });
    f.pagar(b2.codigoSolicitacao!, 100, iso(hoje));
    // 4) boleto normal pago: baixa sem aviso
    const l3 = await parcela({ origemId: "venda-90" });
    const b3 = await bol.emitirBoleto(l3.id, { cliente: f.cliente() });
    f.pagar(b3.codigoSolicitacao!, 100, iso(hoje));

    const r = await bol.sincronizarBoletos({ cliente: f.cliente() });
    expect(r).toMatchObject({ avisos: 3, baixados: 1, erros: [] });
    const lista = await prisma.avisoBoleto.findMany({ orderBy: { motivo: "asc" } });
    expect(lista.map((a) => a.motivo)).toEqual(["CONTA_JA_PAGA", "NAO_EMITIDO", "SEM_CONTA"]);
    expect(lista[0].lancamentoId).toBe(l2.id);
    expect(lista[1]).toMatchObject({ pagadorDocumento: "12345678000195", nossoNumero: "99901" });
    expect((await bol.sincronizarBoletos({ cliente: f.cliente() }))!.avisos).toBe(0); // não duplica
    expect(await prisma.avisoBoleto.count()).toBe(3);
    expect(await avisos.avisosPendentes()).toBe(3);

    // resolve: lança o externo como recebimento (pessoa achada pelo CNPJ), baixa uma conta em aberto com o da conta excluída
    const cat = (await prisma.categoriaFinanceira.findFirstOrThrow({ where: { nome: "Venda de produtos" } })).id;
    await avisos.lancarRecebimentoDoAviso(lista[1].id, { categoriaId: cat }, "Luiz");
    const lancado = await prisma.lancamento.findFirstOrThrow({ where: { avisosBoleto: { some: { id: lista[1].id } } }, include: { contaBancaria: true } });
    expect([Number(lancado.valorPago), lancado.pessoaId, lancado.contaBancaria?.nome, iso(lancado.pagoEm!)]).toEqual([80, cliente, "INTER MXTECH", iso(hoje)]);
    const nova = await parcela({ origemId: "venda-91", forma: pix, valor: 95 });
    expect((await avisos.candidatasDoAviso(lista[2])).map((l) => l.id)).toContain(nova.id);
    await avisos.baixarContaDoAviso(lista[2].id, nova.id, "Luiz");
    expect(Number((await prisma.lancamento.findUniqueOrThrow({ where: { id: nova.id } })).juros)).toBeCloseTo(5);
    await expect(avisos.encerrarAviso(lista[0].id, "ok", "Luiz")).rejects.toThrow(/pelo menos/);
    await avisos.encerrarAviso(lista[0].id, "Devolvido ao cliente por Pix", "Luiz");
    expect(await avisos.avisosPendentes()).toBe(0);
    await expect(avisos.baixarContaDoAviso(lista[2].id, nova.id, "Luiz")).rejects.toThrow(/já foi resolvido/);
  });

  it("boleto de fora (Gestão Click) cujo recebimento já está lançado não fica como aviso pendente", async () => {
    const f = interFalso();
    const pago = somarDias(hoje, -2);
    // a conta veio da migração já recebida (vence um dia antes, recebida um dia depois do pagamento no Inter)
    const conta = await parcela({ valor: 1080.96, vencimento: somarDias(pago, -1), idLegado: "gc:receber:1" });
    await prisma.lancamento.update({ where: { id: conta.id }, data: { pagoEm: somarDias(pago, 1), valorPago: 1080.96 } });
    // parcela anterior do mesmo cliente, quase o mesmo valor, longe da data: não pode ser a escolhida
    const antiga = await parcela({ valor: 1080.98, vencimento: somarDias(pago, -92), idLegado: "gc:receber:2", parcela: 2 });
    await prisma.lancamento.update({ where: { id: antiga.id }, data: { pagoEm: somarDias(pago, -92), valorPago: 1080.98 } });
    f.cobrancas.set("gc-1", {
      cobranca: { codigoSolicitacao: "gc-1", seuNumero: "4736", situacao: "RECEBIDO", valorNominal: 1080.96, valorTotalRecebido: 1080.96, dataSituacao: iso(pago), origemRecebimento: "BOLETO", pagador: { nome: "FOLK COMERCIO LTDA", cpfCnpj: "12.345.678/0001-95" } },
      boleto: { nossoNumero: "90802908999" }, pix: {},
    });
    // outro boleto de fora, sem nada lançado: continua pendente
    f.cobrancas.set("gc-2", {
      cobranca: { codigoSolicitacao: "gc-2", seuNumero: "4740", situacao: "RECEBIDO", valorNominal: 333, valorTotalRecebido: 333, dataSituacao: iso(pago), pagador: { nome: "FOLK COMERCIO LTDA", cpfCnpj: "12.345.678/0001-95" } },
      boleto: { nossoNumero: "90802909000" }, pix: {},
    });
    const r = await bol.sincronizarBoletos({ cliente: f.cliente() });
    expect(r).toMatchObject({ avisos: 1, erros: [] });
    const a = await prisma.avisoBoleto.findUniqueOrThrow({ where: { codigoSolicitacao: "gc-1" } });
    expect(a).toMatchObject({ lancamentoId: conta.id, resolvidoPor: "MXERP (automático)" });
    expect(a.resolucao).toMatch(/Já estava lançado: "Venda de nº 77"/);
    expect(await avisos.avisosPendentes()).toBe(1);

    // aviso antigo, criado antes de o recebimento ser lançado: encerra quando a conta aparece
    const nova = await parcela({ valor: 333, vencimento: pago, idLegado: "gc:receber:3", parcela: 3 });
    await prisma.lancamento.update({ where: { id: nova.id }, data: { pagoEm: pago, valorPago: 333 } });
    expect(await avisos.avisosPendentes()).toBe(0);
    expect((await prisma.avisoBoleto.findUniqueOrThrow({ where: { codigoSolicitacao: "gc-2" } })).lancamentoId).toBe(nova.id);
  });

  it("boleto do Gestão Click pago antes do vencimento baixa a parcela do mesmo cliente, valor e vencimento e amarra o extrato", async () => {
    const f = interFalso();
    const pago = somarDias(hoje, -1);
    const vence = somarDias(hoje, 3);
    // duas parcelas de R$ 2.500 do mesmo cliente: só a do vencimento do boleto é a certa
    const certa = await parcela({ valor: 2500, vencimento: vence, origemId: "venda-7291" });
    const outra = await parcela({ valor: 2500, vencimento: somarDias(vence, 30), origemId: "venda-7300" });
    // a parcela também tinha boleto do MXERP em aberto: tem de ser cancelado (o cliente já pagou o do GC)
    const bMx = await bol.emitirBoleto(certa.id, { cliente: f.cliente() });
    const conta = await bol.contaDoInter(null);
    // a linha do extrato já chegou e saiu como "Boleto (cobrança Inter)", sem conta
    const t = await prisma.transacaoBancaria.create({ data: { contaBancariaId: conta.id, data: pago, valor: 2500, descricao: "Boleto de cobrança recebido - FOLK COMERCIO LTDA", chave: "t-gc-1", situacao: "IGNORADA", motivo: "BOLETO_INTER" } });
    f.cobrancas.set("gc-9", {
      cobranca: { codigoSolicitacao: "gc-9", seuNumero: "GC1", situacao: "RECEBIDO", valorNominal: 2500, valorTotalRecebido: 2500, dataVencimento: iso(vence), dataSituacao: iso(pago), origemRecebimento: "BOLETO", pagador: { nome: "FOLK COMERCIO LTDA", cpfCnpj: "12.345.678/0001-95" } },
      boleto: { nossoNumero: "77700" }, pix: {},
    });
    const r = await bol.sincronizarBoletos({ cliente: f.cliente() });
    expect(r).toMatchObject({ avisos: 0, erros: [] });
    const l = await prisma.lancamento.findUniqueOrThrow({ where: { id: certa.id } });
    expect([iso(l.pagoEm!), Number(l.valorPago), l.contaBancariaId, l.transacaoId]).toEqual([iso(pago), 2500, conta.id, t.id]);
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: outra.id } })).pagoEm).toBeNull();
    expect((await prisma.transacaoBancaria.findUniqueOrThrow({ where: { id: t.id } })).situacao).toBe("CONCILIADA");
    const a = await prisma.avisoBoleto.findUniqueOrThrow({ where: { codigoSolicitacao: "gc-9" } });
    expect(a).toMatchObject({ lancamentoId: certa.id, resolvidoPor: "MXERP (automático)", interId: "inter" });
    expect(iso(a.vencimento!)).toBe(iso(vence));
    expect(f.cobrancas.get(bMx.codigoSolicitacao!)!.cobranca.situacao).toBe("CANCELADO");
  });

  it("boleto de fora com o vencimento diferente não baixa sozinho; a busca retroativa mostra a prévia e só baixa o confirmado", async () => {
    const f = interFalso();
    const pago = somarDias(hoje, -20);
    const conta = await parcela({ valor: 300, vencimento: somarDias(pago, 3), origemId: "venda-7286" });
    f.cobrancas.set("gc-10", {
      cobranca: { codigoSolicitacao: "gc-10", situacao: "RECEBIDO", valorNominal: 300, valorTotalRecebido: 300, dataVencimento: iso(somarDias(pago, 5)), dataSituacao: iso(pago), pagador: { nome: "FOLK COMERCIO LTDA", cpfCnpj: "12345678000195" } },
      boleto: { nossoNumero: "77701" }, pix: {},
    });
    // aviso antigo (de antes desta versão): sem vencimento e sem empresa
    await prisma.avisoBoleto.create({ data: { codigoSolicitacao: "gc-10", motivo: "NAO_EMITIDO", pagadorNome: "FOLK COMERCIO LTDA", pagadorDocumento: "12345678000195", valor: 300, valorRecebido: 300, pagoEm: pago } });
    const extrato = await prisma.transacaoBancaria.create({ data: { contaBancariaId: (await bol.contaDoInter(null)).id, data: somarDias(pago, 1), valor: 300, descricao: "Boleto de cobrança recebido - FOLK COMERCIO LTDA", chave: "t-gc-2", situacao: "IGNORADA", motivo: "BOLETO_INTER" } });

    const busca = await bol.buscarBoletosPagosDeFora(somarDias(hoje, -40), { cliente: f.cliente() });
    expect(busca).toEqual({ lidos: 1, novos: 0 });
    const a = await prisma.avisoBoleto.findUniqueOrThrow({ where: { codigoSolicitacao: "gc-10" } });
    expect(iso(a.vencimento!)).toBe(iso(somarDias(pago, 5)));
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: conta.id } })).pagoEm).toBeNull(); // a busca não baixa

    const fora = await import("@/lib/financeiro/boletoDeFora");
    const previa = await fora.previaBoletosDeFora();
    expect(previa).toEqual([expect.objectContaining({ avisoId: a.id, tipo: "provavel", conta: expect.objectContaining({ id: conta.id }) })]);
    expect(await fora.baixarBoletosDeFora(null, { soCertas: true })).toBe(0);
    // par que não é o da prévia: ignorado
    expect(await fora.baixarBoletosDeFora(null, { pares: [{ avisoId: a.id, lancamentoId: "outra" }] })).toBe(0);
    expect(await fora.baixarBoletosDeFora(null, { pares: [{ avisoId: a.id, lancamentoId: conta.id }], usuario: "Luiz" })).toBe(1);
    const l = await prisma.lancamento.findUniqueOrThrow({ where: { id: conta.id } });
    expect([iso(l.pagoEm!), l.transacaoId]).toEqual([iso(pago), extrato.id]);
    expect(await prisma.avisoBoleto.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ resolvidoPor: "Luiz", lancamentoId: conta.id });
  });

  it("boleto de fora com duas parcelas iguais no mesmo vencimento não escolhe nenhuma", async () => {
    const f = interFalso();
    await parcela({ valor: 179, vencimento: venc, origemId: "venda-a" });
    await parcela({ valor: 179, vencimento: venc, origemId: "venda-b" });
    f.cobrancas.set("gc-11", {
      cobranca: { codigoSolicitacao: "gc-11", situacao: "RECEBIDO", valorNominal: 179, valorTotalRecebido: 179, dataVencimento: iso(venc), dataSituacao: iso(hoje), pagador: { nome: "FOLK", cpfCnpj: "12345678000195" } },
      boleto: {}, pix: {},
    });
    expect(await bol.sincronizarBoletos({ cliente: f.cliente() })).toMatchObject({ avisos: 1 });
    expect(await prisma.lancamento.count({ where: { pagoEm: { not: null } } })).toBe(0);
  });

  it("contas em aberto do aviso: a do mesmo pagador e valor vem primeiro", async () => {
    const outro = await prisma.pessoa.create({ data: { nome: "OUTRO", documento: "99999999000191" } });
    const longe = await parcela({ valor: 50, pessoaId: outro.id, vencimento: somarDias(hoje, -1) });
    const certa = await parcela({ valor: 50, vencimento: somarDias(hoje, 20), parcela: 2 });
    const lista = await avisos.candidatasDoAviso({ pagadorDocumento: "12345678000195", valor: null, valorRecebido: new (await import("@prisma/client")).Prisma.Decimal(50), pagoEm: hoje });
    expect(lista.map((l) => l.id).slice(0, 2)).toEqual([certa.id, longe.id]);
  });

  it("webhook de boleto que não é nosso: consulta e avisa só se foi pago", async () => {
    const f = interFalso();
    f.cobrancas.set("ext-2", { cobranca: { codigoSolicitacao: "ext-2", situacao: "A_RECEBER", valorNominal: 50 }, boleto: {}, pix: {} });
    await bol.receberWebhook([{ codigoSolicitacao: "ext-2" }], { cliente: f.cliente() });
    expect(await prisma.avisoBoleto.count()).toBe(0);
    Object.assign(f.cobrancas.get("ext-2")!.cobranca, { situacao: "RECEBIDO", valorTotalRecebido: 50, dataSituacao: iso(hoje) });
    await bol.receberWebhook([{ codigoSolicitacao: "ext-2" }, { codigoSolicitacao: "../../x" }], { cliente: f.cliente() });
    expect(await prisma.avisoBoleto.findMany()).toEqual([expect.objectContaining({ motivo: "NAO_EMITIDO", codigoSolicitacao: "ext-2" })]);
  });
});
