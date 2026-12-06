import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Roda a geração do vps/mxerp.sh (Caddyfile e compose dos clientes) numa pasta de mentira, sem Docker. */
function gerar(clientes: Record<string, string>, geral = "") {
  const vps = join(mkdtempSync(join(tmpdir(), "mxerp-vps-")), "vps");
  mkdirSync(vps, { recursive: true });
  const script = readFileSync("vps/mxerp.sh", "utf8");
  // só as funções: corta antes de conferir root e despachar o comando
  writeFileSync(join(vps, "mxerp.sh"), script.slice(0, script.indexOf('[ "$(id -u)" = 0 ]')));
  writeFileSync(join(vps, ".env"), geral);
  for (const [c, env] of Object.entries(clientes)) {
    mkdirSync(join(vps, "clientes", c), { recursive: true });
    writeFileSync(join(vps, "clientes", c, "cliente.env"), env);
  }
  const recursos = execFileSync("bash", ["-c", `source "${join(vps, "mxerp.sh")}"; gerar; for c in $(clientes); do recursos "$c"; echo "$c $R_PROCS $R_HEAP"; done`], { encoding: "utf8" });
  return {
    caddy: readFileSync(join(vps, "gerado", "Caddyfile"), "utf8"),
    compose: readFileSync(join(vps, "gerado", "docker-compose.clientes.yml"), "utf8"),
    recursos: Object.fromEntries(recursos.trim().split("\n").map((l) => { const [c, p, h] = l.split(" "); return [c, { processos: Number(p), memoriaNode: Number(h) }]; })),
  };
}
const bloco = (caddy: string, dominio: string) => caddy.slice(caddy.indexOf(`\n${dominio}`)).split("\n}\n")[0];
const servico = (compose: string, c: string) => compose.slice(compose.indexOf(`  app-${c}:`)).split(/\n  app-|\n  central:/)[0];

describe("vps/mxerp.sh: processos por cliente", () => {
  const r = gerar({
    mxtech: "DOMINIOS=erp.exemplo.com.br\n",
    loja: "DOMINIOS=loja.exemplo.com.br\n",
    grande: "DOMINIOS=grande.exemplo.com.br,www.grande.exemplo.com.br\nMEMORIA=4g\nCPUS=3.5\n",
    fixo: "DOMINIOS=fixo.exemplo.com.br\nMEMORIA=4g\nCPUS=4\nPROCESSOS=1\nNODE_OPTIONS=--max-old-space-size=3000\n",
    forcado: "DOMINIOS=forcado.exemplo.com.br\nPROCESSOS=2\n",
  });

  it("a quantidade sai da memória e dos núcleos, e o cliente.env manda quando diz", () => {
    expect(r.recursos).toEqual({
      mxtech: { processos: 2, memoriaNode: 1408 }, // 2,5 GB e 3 núcleos: 3/4 da memória menos 512 MB do irmão
      loja: { processos: 1, memoriaNode: 768 }, // revenda padrão (1 GB, 1,5 núcleo): como sempre foi
      grande: { processos: 3, memoriaNode: 2048 },
      fixo: { processos: 1, memoriaNode: 3072 },
      forcado: { processos: 2, memoriaNode: 384 }, // 1 GB em dois: nunca menos que a divisão igual
    });
  });

  it("um processo: o Caddy continua com o endereço único de sempre", () => {
    expect(bloco(r.caddy, "loja.exemplo.com.br")).toBe("\nloja.exemplo.com.br {\n\tencode zstd gzip\n\treverse_proxy app-loja:3000");
    expect(bloco(r.caddy, "fixo.exemplo.com.br")).toContain("\treverse_proxy app-fixo:3000");
    expect(bloco(r.caddy, "fixo.exemplo.com.br")).not.toContain("lb_policy");
  });

  it("mais de um: pedidos para o processo menos ocupado, e a conciliação sempre no primeiro", () => {
    const m = bloco(r.caddy, "erp.exemplo.com.br");
    expect(m).toContain("@conciliacao path /financeiro/conciliacao /financeiro/conciliacao/*");
    expect(m).toMatch(/handle @conciliacao \{\n\t\treverse_proxy app-mxtech:3000 app-mxtech:3001 \{\n\t\t\tlb_policy first\n/);
    expect(m).toMatch(/\thandle \{\n\t\treverse_proxy app-mxtech:3000 app-mxtech:3001 \{\n\t\t\tlb_policy least_conn\n\t\t\tlb_try_duration 5s\n/);
    expect(bloco(r.caddy, "grande.exemplo.com.br www.grande.exemplo.com.br")).toContain("reverse_proxy app-grande:3000 app-grande:3001 app-grande:3002 {\n\t\t\tlb_policy least_conn");
  });

  it("o contêiner recebe PROCESSOS, a memória por processo, e só fica saudável com todos respondendo", () => {
    const m = servico(r.compose, "mxtech");
    expect(m).toContain('      PROCESSOS: "2"\n      NODE_OPTIONS: "--max-old-space-size=1408"\n');
    expect(m).toContain("[...Array(2)].map((_,i)=>fetch('http://localhost:'+(3000+i)+'/api/saude')");
    expect(servico(r.compose, "loja")).toContain('      PROCESSOS: "1"\n      NODE_OPTIONS: "--max-old-space-size=768"\n');
    // NODE_OPTIONS no cliente.env é respeitado (não é gerado outro)
    expect(servico(r.compose, "fixo")).toContain('      PROCESSOS: "1"\n');
    expect(servico(r.compose, "fixo")).not.toContain("NODE_OPTIONS");
  });

  it("quem comprime é o Caddy: o sistema recebe MXERP_COMPRESSAO=proxy, a não ser que o cliente.env diga outra coisa", () => {
    for (const c of ["mxtech", "loja", "fixo"]) {
      expect(servico(r.compose, c)).toContain('      MXERP_COMPRESSAO: "proxy"\n');
      expect(bloco(r.caddy, `${c === "mxtech" ? "erp" : c}.exemplo.com.br`)).toContain("\tencode zstd gzip\n");
    }
    const outro = gerar({ mxtech: "DOMINIOS=erp.exemplo.com.br\nMXERP_COMPRESSAO=next\n" });
    expect(servico(outro.compose, "mxtech")).not.toContain("MXERP_COMPRESSAO");
  });

  it("PROCESSOS_POR_CLIENTE no vps/.env vale para a revenda, não para a MXTECH", () => {
    const g = gerar({ mxtech: "DOMINIOS=a.exemplo.com.br\n", loja: "DOMINIOS=b.exemplo.com.br\n", outra: "DOMINIOS=c.exemplo.com.br\nPROCESSOS=1\n" }, "PROCESSOS_POR_CLIENTE=2\nMEMORIA_POR_CLIENTE=2g\n");
    expect(Object.fromEntries(Object.entries(g.recursos).map(([c, v]) => [c, v.processos]))).toEqual({ mxtech: 2, loja: 2, outra: 1 });
  });
});
