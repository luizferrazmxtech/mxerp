import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { planilha, planilhaDeLista } from "@/lib/exportar/planilha";

/** As exportações escrevem a planilha em fluxo (sem travar o servidor): o arquivo tem de abrir com tudo no lugar. */
describe("planilha em fluxo", () => {
  it("lista: cabeçalho em negrito, tipos de célula e todas as linhas", async () => {
    const linhas = Array.from({ length: 1234 }, (_, i) => ({ numero: i + 1, cliente: `Cliente "João" & Cia <${i}>`, total: i + 0.25, obs: i % 2 ? null : "ok" }));
    const buf = await planilhaDeLista("Vendas", [
      { header: "Nº", key: "numero", width: 10 }, { header: "Cliente", key: "cliente", width: 30 }, { header: "Total", key: "total", width: 12 }, { header: "Obs", key: "obs", width: 8 },
    ], linhas);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Vendas")!;
    expect(ws.rowCount).toBe(1235);
    expect(ws.getRow(1).values).toEqual([undefined, "Nº", "Cliente", "Total", "Obs"]);
    expect(ws.getRow(1).font?.bold).toBe(true);
    expect(ws.getColumn(2).width).toBe(30);
    expect(ws.getRow(2).getCell(1).value).toBe(1);
    expect(ws.getRow(2).getCell(2).value).toBe('Cliente "João" & Cia <0>');
    expect(ws.getRow(1235).getCell(3).value).toBe(1233.25);
    expect(ws.getRow(3).getCell(4).value).toBeNull();
  });

  it("relatório: título, cabeçalho, formato de número e linhas congeladas", async () => {
    const buf = await planilha("Lucro", (ws) => {
      ws.columns = [{ width: 20 }, { width: 12, style: { numFmt: "#,##0.00" } }];
      const t = ws.addRow(["Lucro · dezembro"]); t.font = { bold: true, size: 13 }; t.commit();
      ws.addRow([]).commit();
      const c = ws.addRow(["Documento", "Receita"]); c.font = { bold: true }; c.commit();
    }, [["Venda nº 1", 10.5], ["Venda nº 2", 3]], { congelarAte: 3 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Lucro")!;
    expect(ws.getRow(1).getCell(1).value).toBe("Lucro · dezembro");
    expect(ws.getRow(3).font?.bold).toBe(true);
    expect(ws.getRow(4).getCell(2).value).toBe(10.5);
    expect(ws.getRow(4).getCell(2).numFmt).toBe("#,##0.00");
    expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 3 });
    expect(ws.rowCount).toBe(5);
  });

  it("cede a vez ao servidor enquanto escreve uma planilha grande", async () => {
    let voltas = 0, fim = false;
    const outro = (async () => { while (!fim) { await new Promise((r) => setImmediate(r)); voltas++; } })();
    await planilhaDeLista("Grande", [{ header: "N", key: "n", width: 8 }], Array.from({ length: 6000 }, (_, n) => ({ n })));
    fim = true; await outro;
    expect(voltas).toBeGreaterThanOrEqual(10); // 6000 linhas, cede a cada 500
  });
});
