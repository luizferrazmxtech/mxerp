import ExcelJS from "exceljs";
import { PassThrough } from "node:stream";

export const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** A cada quantas linhas a montagem da planilha cede a vez para o servidor atender os outros pedidos. */
const CEDER_A_CADA = 500;

/**
 * Monta uma planilha .xlsx de uma aba, linha por linha, sem travar o servidor.
 *
 * O Node atende todo mundo numa fila só: montar uma planilha grande de uma vez (32 mil vendas levavam perto de
 * 2 s só de planilha, fora a consulta) deixava todas as outras telas esperando. Aqui as linhas são escritas em fluxo
 * e, a cada 500, a vez volta para a fila; a maior parada fica em torno de 60 ms. O arquivo abre igual no Excel.
 *
 * `preparar` define colunas e as linhas de título/cabeçalho (o que vem antes dos dados); `linhas` são os dados, como
 * objeto (pelas chaves das colunas) ou como lista de células.
 */
export async function planilha(
  aba: string,
  preparar: (ws: ExcelJS.Worksheet) => void,
  linhas: Iterable<Record<string, unknown> | unknown[]>,
  opcoes: { congelarAte?: number } = {},
): Promise<Buffer> {
  const saida = new PassThrough();
  const partes: Buffer[] = [];
  saida.on("data", (c: Buffer) => partes.push(c));
  const fim = new Promise<void>((ok, erro) => { saida.on("end", ok); saida.on("error", erro); });
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: saida, useStyles: true, useSharedStrings: false });
  const ws = wb.addWorksheet(aba, opcoes.congelarAte ? { views: [{ state: "frozen", ySplit: opcoes.congelarAte }] } : undefined);
  preparar(ws);
  let n = 0;
  for (const l of linhas) {
    ws.addRow(l).commit();
    if (++n % CEDER_A_CADA === 0) await new Promise<void>((r) => setImmediate(r));
  }
  ws.commit();
  await wb.commit();
  await fim;
  return Buffer.concat(partes);
}

export type ColunaPlanilha = { header: string; key: string; width: number };

/** O caso comum das exportações das listas: uma linha de cabeçalho em negrito e uma linha por registro. */
export function planilhaDeLista(aba: string, colunas: ColunaPlanilha[], linhas: Iterable<Record<string, unknown>>) {
  return planilha(aba, (ws) => {
    ws.columns = colunas;
    ws.getRow(1).font = { bold: true };
  }, linhas);
}

/** Resposta de download do arquivo. */
export const baixarXlsx = (buf: Buffer, arquivo: string) =>
  new Response(new Uint8Array(buf), { headers: { "Content-Type": XLSX, "Content-Disposition": `attachment; filename="${arquivo}"` } });
