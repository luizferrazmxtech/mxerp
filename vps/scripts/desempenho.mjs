// Tempo real de cada tela, por empresa, desde que o sistema do cliente subiu (./vps/mxerp.sh diagnostico).
// Roda DENTRO do contêiner do cliente e só lê: pergunta ao próprio sistema (/api/desempenho) e mostra em tabela.
//   ./vps/mxerp.sh diagnostico          mostra
//   ./vps/mxerp.sh diagnostico zerar    mostra e recomeça a contagem (para medir só o que acontecer a partir de agora)
const zerar = process.argv.includes("zerar");
const porta = process.env.PORT || 3000;
const segredo = process.env.CRON_SECRET;
if (!segredo) { console.log("  (sem CRON_SECRET no cliente.env: não dá para ler o medidor)"); process.exit(0); }

let r;
try {
  const resp = await fetch(`http://localhost:${porta}/api/desempenho${zerar ? "?zerar=1" : ""}`, { headers: { authorization: `Bearer ${segredo}` }, redirect: "manual", signal: AbortSignal.timeout(10000) });
  if (resp.status === 401) { console.log("  (o sistema recusou o CRON_SECRET do cliente.env: reinicie o sistema do cliente para ele reler o arquivo)"); process.exit(0); }
  if (resp.status !== 200) { console.log(`  (o medidor chega com a próxima versão: rode ./vps/mxerp.sh atualizar) [http ${resp.status}]`); process.exit(0); }
  r = await resp.json();
} catch (e) {
  console.log(`  (não consegui ler o medidor: ${e instanceof Error ? e.message : e})`);
  process.exit(0);
}

const ms = (n) => (n >= 10000 ? `${(n / 1000).toFixed(0)} s` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(".", ",")} s` : `${n} ms`);
const seg = (s) => `${s.toFixed(1).replace(".", ",")} s`;
const quando = (t) => new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const corta = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

console.log(`  medindo desde ${quando(r.desde)} (${r.minutos} min): ${r.pedidos} pedidos; maior parada do servidor ${ms(r.maiorTravadaMs)}${zerar ? "  [contagem zerada agora]" : ""}`);
if (!r.linhas.length) { console.log("  (nenhum pedido medido ainda)"); process.exit(0); }

// "busca antecipada" são as cargas que o navegador faz sem ninguém clicar; ficam à parte para não esconder as telas
const telas = r.linhas.filter((l) => l.tipo !== "busca antecipada").slice(0, 25);
const antecipadas = r.linhas.filter((l) => l.tipo === "busca antecipada");
const larg = Math.min(46, Math.max(12, ...telas.map((l) => l.rota.length)));
const lemp = Math.min(22, Math.max(7, ...telas.map((l) => l.empresa.length)));
console.log(`\n  O que mais pesou (pela soma do tempo). "metade" e "95%" = tempo dentro do qual ficaram metade e 95% dos pedidos.`);
console.log(`  ${"tela".padEnd(larg)}  ${"empresa".padEnd(lemp)}  ${"tipo".padEnd(9)}  ${"vezes".padStart(6)}  ${"metade".padStart(7)}  ${"95%".padStart(7)}  ${"pior".padStart(7)}  ${"soma".padStart(7)}`);
for (const l of telas) {
  console.log(`  ${corta(l.rota, larg).padEnd(larg)}  ${corta(l.empresa, lemp).padEnd(lemp)}  ${l.tipo.padEnd(9)}  ${String(l.n).padStart(6)}  ${ms(l.p50).padStart(7)}  ${ms(l.p95).padStart(7)}  ${ms(l.maxMs).padStart(7)}  ${seg(l.totalS).padStart(7)}${l.erros ? `  (${l.erros} com erro)` : ""}`);
}
if (antecipadas.length) {
  const n = antecipadas.reduce((s, l) => s + l.n, 0), t = antecipadas.reduce((s, l) => s + l.totalS, 0);
  console.log(`  + ${n} buscas antecipadas do navegador (${seg(t)} no total)`);
}
if (r.lentos.length) {
  console.log(`\n  Últimos pedidos acima de 1 segundo:`);
  for (const p of r.lentos.slice(0, 15)) console.log(`    ${quando(p.quando)}  ${ms(p.ms).padStart(7)}  ${p.tipo.padEnd(9)}  ${corta(p.empresa, lemp).padEnd(lemp)}  ${p.rota}${p.status >= 500 ? `  [erro ${p.status}]` : ""}`);
}
if (r.travadas.length) {
  // com mais de um processo no cliente (PROCESSOS), a parada é de um deles: os outros seguiram atendendo
  const varios = r.travadas.some((t) => t.processo);
  console.log(`\n  Últimas paradas do servidor acima de 150 ms (${varios ? "só o processo indicado parou; os outros seguiram atendendo" : "nesse intervalo ninguém foi atendido"}):`);
  console.log("    " + r.travadas.slice(0, 15).map((t) => `${quando(t.quando)} ${ms(t.ms)}${t.processo ? ` (processo ${t.processo})` : ""}`).join("  |  "));
}
