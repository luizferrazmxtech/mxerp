// Mede o tempo de cada tela e o trabalho que ela dá ao banco, para comparar "antes" e "depois" de uma mudança.
// Como usar e como ler: docs/desempenho.md.
//
//   node scripts/medir-telas.mjs PORTA rotas.txt saida.json [repetições=7]
//
// rotas.txt: uma rota por linha ("/vendas", "/api/produtos?q=cabo"; linha começada por # é ignorada).
// Para cada rota: mediana do tempo de resposta, tamanho do HTML, nº de consultas, tempo somado no banco, consulta
// repetida 4 vezes ou mais e linhas lidas em leitura de tabela inteira (por tabela).
//
// Só serve em banco de TESTE no próprio computador (scripts/volume-teste.sql): liga o registro de todas as consultas
// e dos planos (auto_explain) e lê o arquivo de log do PostgreSQL. Precisa uma vez, como administrador do banco:
//   alter system set log_min_duration_statement = 0;
//   alter system set log_line_prefix = '%m [%p] %d ';
//   alter system set session_preload_libraries = 'auto_explain';   -- e reiniciar o PostgreSQL
// Variáveis: PGLOG (arquivo de log), PGADMIN (comando psql de administrador), COOKIE (sessão de teste).
import fs from "node:fs";
import { execSync } from "node:child_process";

const [porta, arqRotas, saida, nArg] = process.argv.slice(2);
if (!porta || !arqRotas || !saida) { console.error("uso: node scripts/medir-telas.mjs PORTA rotas.txt saida.json [repetições]"); process.exit(1); }
const N = Number(nArg || 7);
const LOG = process.env.PGLOG || "/var/log/postgresql/postgresql-16-main.log";
const PSQL = process.env.PGADMIN || "PGPASSWORD=mxerp psql -q -h localhost -U mxerp postgres";
const H = { Cookie: process.env.COOKIE || "mxerp_sessao=perf-token; mxerp_loja=emp1", "Accept-Encoding": "identity" };
// -1 desliga o registro dos planos (para medir tempo sem esse peso); 0 registra o plano de toda consulta
const planos = (v) => execSync(`${PSQL} -c "load 'auto_explain'" -c "alter system set auto_explain.log_min_duration=${v}" -c "alter system set auto_explain.log_analyze=on" -c "alter system set auto_explain.log_timing=off" -c "select pg_reload_conf()"`);
const rotas = fs.readFileSync(arqRotas, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedir(rota) {
  const t = performance.now();
  const r = await fetch(`http://localhost:${porta}${rota}`, { headers: H, redirect: "manual" });
  const corpo = await r.text();
  return { ms: performance.now() - t, status: r.status, bytes: Buffer.byteLength(corpo), loc: r.headers.get("location") };
}

/** O que o banco registrou desde a posição `desde` do log: consultas, tempo e linhas lidas em leitura inteira. */
function lerLog(desde) {
  const txt = fs.readFileSync(LOG).subarray(desde).toString("utf8");
  let n = 0, ms = 0, m; const todas = [];
  const re = /duration: ([\d.]+) ms\s+(execute [^:]*|statement): ([^\n]*(?:\n\t[^\n]*)*)/g;
  while ((m = re.exec(txt))) { n++; const d = Number(m[1]); ms += d; todas.push([d, m[3].replace(/\s+/g, " ").slice(0, 600)]); }
  const re2 = /duration: ([\d.]+) ms\s+(parse|bind)/g; // preparar a consulta também custa
  while ((m = re2.exec(txt))) ms += Number(m[1]);
  const seq = {};
  const linhas = txt.split("\n");
  for (let i = 0; i < linhas.length; i++) {
    const mm = /Seq Scan on "?(\w+)"?.*\(actual rows=(\d+) loops=(\d+)\)/.exec(linhas[i]);
    if (!mm) continue;
    let fora = 0;
    for (let j = i + 1; j < Math.min(i + 4, linhas.length); j++) { const r = /Rows Removed by Filter: (\d+)/.exec(linhas[j]); if (r) { fora = Number(r[1]); break; } if (/->/.test(linhas[j])) break; }
    seq[mm[1]] = (seq[mm[1]] || 0) + (Number(mm[2]) + fora) * Number(mm[3]);
  }
  todas.sort((a, b) => b[0] - a[0]);
  return { n, ms, lentas: todas.slice(0, 4), todas, seq };
}

const res = [];
planos(-1);
for (const rota of rotas) {
  try {
    let r = await pedir(rota); await pedir(rota); // aquece
    const tempos = [];
    for (let i = 0; i < N; i++) tempos.push((await pedir(rota)).ms);
    tempos.sort((a, b) => a - b);
    await dorme(120);
    const ini = fs.statSync(LOG).size;
    r = await pedir(rota);
    await dorme(200);
    const log = lerLog(ini);
    const vezes = new Map();
    for (const [, q] of log.todas) vezes.set(q.slice(0, 200), (vezes.get(q.slice(0, 200)) || 0) + 1);
    const repetidas = [...vezes.entries()].filter(([, c]) => c >= 4).sort((a, b) => b[1] - a[1]).slice(0, 3);
    res.push({ rota, status: r.status, loc: r.loc, p50: Math.round(tempos[Math.floor(N / 2)]), kb: Math.round(r.bytes / 1024), consultas: log.n, bancoMs: Math.round(log.ms), lentas: log.lentas, repetidas });
  } catch (e) { res.push({ rota, erro: e.message }); }
}
// segunda passada, com o plano de cada consulta: quantas linhas cada tela leu varrendo tabela inteira
planos(0); await dorme(500);
for (const l of res) {
  if (l.erro) { console.log("ERRO", l.rota, l.erro); continue; }
  const ini = fs.statSync(LOG).size;
  await pedir(l.rota); await dorme(250);
  const log = lerLog(ini);
  l.seq = Object.fromEntries(Object.entries(log.seq).filter(([, v]) => v >= 300).sort((a, b) => b[1] - a[1]));
  l.seqTotal = Object.values(l.seq).reduce((a, b) => a + b, 0);
  const s = Object.entries(l.seq).slice(0, 5).map(([k, v]) => `${k}:${v}`).join(" ");
  console.log(`${String(l.p50).padStart(6)} ms ${String(l.kb).padStart(6)} KB ${String(l.consultas).padStart(4)} cons ${String(l.bancoMs).padStart(6)} ms banco ${String(l.seqTotal).padStart(8)} lidas  ${l.status} ${l.rota}${l.loc ? " -> " + l.loc : ""}${l.repetidas.length ? "  [repete " + l.repetidas[0][1] + "x]" : ""}${s ? "  {" + s + "}" : ""}`);
}
planos(-1);
fs.writeFileSync(saida, JSON.stringify(res, null, 1));
