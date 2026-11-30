import PDFDocument from "pdfkit";
import { prisma } from "@/lib/db";
import { brl } from "@/lib/ui/format";

/**
 * PDF do boleto montado pelo próprio MXERP (ficha de compensação com código de barras), a partir dos dados que o
 * Inter devolveu no registro (nosso número, linha digitável e código de barras). Usado quando o Inter registra o
 * boleto mas o PDF dele falha (HTTP 500 "Erro desconhecido", comum logo depois do registro): o código de barras é
 * o mesmo, então o boleto é pago normalmente em qualquer banco.
 */

/** Larguras do Intercalado 2 de 5 (padrão dos boletos): N = estreita, W = larga. */
const I25 = ["NNWWN", "WNNNW", "NWNNW", "WWNNN", "NNWNW", "WNWNN", "NWWNN", "NNNWW", "WNNWN", "NWNWN"];

/** Barras e espaços do código de barras (44 dígitos), em larguras alternadas começando por barra. */
export function barrasI25(codigo: string): number[] {
  const d = codigo.replace(/\D/g, "");
  if (d.length % 2) throw new Error("código de barras com quantidade ímpar de dígitos");
  const largura = (c: string) => (c === "W" ? 3 : 1);
  const el: number[] = [1, 1, 1, 1]; // início: barra, espaço, barra, espaço estreitos
  for (let i = 0; i < d.length; i += 2) {
    const barras = I25[Number(d[i])], espacos = I25[Number(d[i + 1])];
    for (let k = 0; k < 5; k++) el.push(largura(barras[k]), largura(espacos[k]));
  }
  el.push(3, 1, 1); // fim: barra larga, espaço estreito, barra estreita
  return el;
}

const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
function documento(s: string | null | undefined) {
  const d = so(s);
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
  return s ?? "";
}
const dia = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "UTC" });
const diaHoje = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const endereco = (p: { logradouro?: string | null; numero?: string | null; complemento?: string | null; bairro?: string | null; cidade?: string | null; uf?: string | null; cep?: string | null }) =>
  [[p.logradouro, p.numero].filter(Boolean).join(", "), p.complemento, p.bairro, [p.cidade, p.uf].filter(Boolean).join("/"), p.cep ? `CEP ${so(p.cep).replace(/^(\d{5})(\d{3})$/, "$1-$2")}` : ""].filter(Boolean).join(" - ");

export type DadosBoletoPdf = {
  beneficiario: { nome: string; documento: string; endereco: string };
  pagador: { nome: string; documento: string; endereco: string };
  seuNumero: string; nossoNumero: string; linhaDigitavel: string; codigoBarras: string;
  valor: number; vencimento: Date; emissao: Date; descricao: string; instrucoes: string[];
};

/** Dados do boleto gravado (precisa estar registrado: linha digitável e código de barras). */
export async function dadosBoletoPdf(boletoId: string, ajustes?: { multaPct: number; jurosMesPct: number; mensagemBoleto: string | null } | null): Promise<DadosBoletoPdf | null> {
  const b = await prisma.boleto.findUnique({ where: { id: boletoId }, include: { lancamento: { include: { pessoa: true } } } });
  if (!b || !b.linhaDigitavel || !b.codigoBarras || so(b.codigoBarras).length !== 44) return null;
  const l = b.lancamento;
  const emp = l?.empresaId ? await prisma.empresa.findUnique({ where: { id: l.empresaId } }) : await prisma.empresa.findFirst({ orderBy: { createdAt: "asc" } });
  const p = l?.pessoa;
  const instrucoes = [
    ajustes?.multaPct ? `Após o vencimento, multa de ${String(ajustes.multaPct).replace(".", ",")}%` : "",
    ajustes?.jurosMesPct ? `Após o vencimento, juros de ${String(ajustes.jurosMesPct).replace(".", ",")}% ao mês` : "",
    ajustes?.mensagemBoleto ?? "",
  ].filter(Boolean);
  return {
    beneficiario: { nome: emp?.razaoSocial ?? "", documento: documento(emp?.cnpj), endereco: emp ? endereco(emp) : "" },
    pagador: { nome: p?.nome ?? "", documento: documento(p?.documento), endereco: p ? endereco(p) : "" },
    seuNumero: b.seuNumero, nossoNumero: b.nossoNumero ?? "", linhaDigitavel: b.linhaDigitavel, codigoBarras: so(b.codigoBarras),
    valor: Number(b.valor), vencimento: b.vencimento, emissao: b.createdAt, descricao: l?.descricao ?? "", instrucoes,
  };
}

/** Monta o PDF (A4, recibo do pagador + ficha de compensação). */
export function montarPdfBoleto(d: DadosBoletoPdf): Promise<Buffer> {
  return new Promise((ok, falhou) => {
    const doc = new PDFDocument({ size: "A4", margin: 28, info: { Title: `Boleto ${d.seuNumero}` } });
    const partes: Buffer[] = [];
    doc.on("data", (c: Buffer) => partes.push(c));
    doc.on("end", () => ok(Buffer.concat(partes)));
    doc.on("error", falhou);

    const X = 28, W = 539;
    const caixa = (x: number, y: number, w: number, h: number, rotulo: string, valor: string, opts: { negrito?: boolean; direita?: boolean; tamanho?: number } = {}) => {
      doc.rect(x, y, w, h).lineWidth(0.5).stroke("#000");
      doc.font("Helvetica").fontSize(6).fillColor("#000").text(rotulo, x + 2, y + 2, { width: w - 4, lineBreak: false });
      doc.font(opts.negrito ? "Helvetica-Bold" : "Helvetica").fontSize(opts.tamanho ?? 8.5).text(valor, x + 3, y + 10, { width: w - 6, align: opts.direita ? "right" : "left", height: h - 11, ellipsis: true });
    };
    const cabecalho = (y: number) => {
      doc.font("Helvetica-Bold").fontSize(13).fillColor("#000").text("Banco Inter", X, y + 4, { width: 110, lineBreak: false });
      doc.moveTo(X + 112, y).lineTo(X + 112, y + 22).lineWidth(1).stroke();
      doc.font("Helvetica-Bold").fontSize(13).text("077-9", X + 114, y + 4, { width: 50, align: "center", lineBreak: false });
      doc.moveTo(X + 166, y).lineTo(X + 166, y + 22).lineWidth(1).stroke();
      doc.font("Helvetica-Bold").fontSize(10.5).text(d.linhaDigitavel, X + 170, y + 6, { width: W - 170, align: "right", lineBreak: false });
      doc.moveTo(X, y + 22).lineTo(X + W, y + 22).lineWidth(1.5).stroke();
    };
    const valor = brl(d.valor);

    // ---------- recibo do pagador
    let y = 28;
    doc.font("Helvetica-Bold").fontSize(9).text("RECIBO DO PAGADOR", X, y, { width: W, align: "right" });
    y += 14;
    cabecalho(y);
    y += 24;
    caixa(X, y, 300, 24, "Beneficiário", d.beneficiario.nome);
    caixa(X + 300, y, 119, 24, "CPF/CNPJ do beneficiário", d.beneficiario.documento);
    caixa(X + 419, y, 120, 24, "Vencimento", dia(d.vencimento), { negrito: true, direita: true });
    y += 24;
    caixa(X, y, 300, 24, "Pagador", d.pagador.nome);
    caixa(X + 300, y, 119, 24, "Nosso número", d.nossoNumero);
    caixa(X + 419, y, 120, 24, "Valor do documento", valor, { negrito: true, direita: true });
    y += 24;
    caixa(X, y, 539, 24, "Referente a", d.descricao);
    y += 24;
    doc.font("Helvetica").fontSize(6.5).text("Autenticação mecânica", X + 380, y + 3, { width: 159, align: "right" });

    // linha de corte
    y += 60;
    doc.moveTo(X, y).lineTo(X + W, y).dash(3, { space: 3 }).lineWidth(0.5).stroke().undash();
    doc.font("Helvetica").fontSize(6).text("Corte na linha pontilhada", X, y + 2, { width: W, align: "right" });
    y += 20;

    // ---------- ficha de compensação
    cabecalho(y);
    y += 24;
    const dir = 400; // largura da coluna da esquerda
    caixa(X, y, dir, 24, "Local de pagamento", "Pagável em qualquer banco ou lotérica até o vencimento. Após o vencimento, somente no Banco Inter.", { tamanho: 7.5 });
    caixa(X + dir, y, W - dir, 24, "Vencimento", dia(d.vencimento), { negrito: true, direita: true });
    y += 24;
    caixa(X, y, dir, 24, "Beneficiário", `${d.beneficiario.nome} - CNPJ ${d.beneficiario.documento}`);
    caixa(X + dir, y, W - dir, 24, "Nosso número", d.nossoNumero, { direita: true });
    y += 24;
    caixa(X, y, 80, 24, "Data do documento", diaHoje(d.emissao));
    caixa(X + 80, y, 110, 24, "Nº do documento", d.seuNumero);
    caixa(X + 190, y, 60, 24, "Espécie doc.", "DM");
    caixa(X + 250, y, 50, 24, "Aceite", "N");
    caixa(X + 300, y, 100, 24, "Data do processamento", diaHoje(d.emissao));
    caixa(X + dir, y, W - dir, 24, "(=) Valor do documento", valor, { negrito: true, direita: true });
    y += 24;
    caixa(X, y, 100, 24, "Carteira", "112");
    caixa(X + 100, y, 100, 24, "Espécie", "R$");
    caixa(X + 200, y, 200, 24, "Quantidade / Valor", "");
    caixa(X + dir, y, W - dir, 24, "(-) Desconto / Abatimento", "", { direita: true });
    y += 24;
    const hInstr = 72;
    doc.rect(X, y, dir, hInstr).lineWidth(0.5).stroke();
    doc.font("Helvetica").fontSize(6).text("Instruções (texto de responsabilidade do beneficiário)", X + 2, y + 2);
    doc.font("Helvetica").fontSize(8).text(d.instrucoes.join("\n") || " ", X + 3, y + 11, { width: dir - 6, height: hInstr - 12 });
    for (const [i, r] of ["(+) Mora / Multa", "(=) Valor cobrado", ""].entries()) {
      const h = hInstr / 3;
      doc.rect(X + dir, y + i * h, W - dir, h).lineWidth(0.5).stroke();
      if (r) doc.font("Helvetica").fontSize(6).text(r, X + dir + 2, y + i * h + 2);
    }
    y += hInstr;
    doc.rect(X, y, W, 40).lineWidth(0.5).stroke();
    doc.font("Helvetica").fontSize(6).text("Pagador", X + 2, y + 2);
    doc.font("Helvetica-Bold").fontSize(8.5).text(`${d.pagador.nome}${d.pagador.documento ? ` - CPF/CNPJ ${d.pagador.documento}` : ""}`, X + 3, y + 10, { width: W - 6, lineBreak: false, ellipsis: true });
    doc.font("Helvetica").fontSize(8).text(d.pagador.endereco, X + 3, y + 22, { width: W - 6, height: 16, ellipsis: true });
    y += 40;
    doc.font("Helvetica").fontSize(6.5).text("Autenticação mecânica - Ficha de Compensação", X + 300, y + 3, { width: W - 300, align: "right" });

    // código de barras (Intercalado 2 de 5, 103 mm x 13 mm)
    y += 14;
    const el = barrasI25(d.codigoBarras);
    const unidades = el.reduce((a, b) => a + b, 0);
    const modulo = (103 / 25.4 * 72) / unidades;
    let x = X;
    el.forEach((w, i) => {
      if (i % 2 === 0) doc.rect(x, y, w * modulo, 13 / 25.4 * 72).fill("#000");
      x += w * modulo;
    });
    doc.end();
  });
}
