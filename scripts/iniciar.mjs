#!/usr/bin/env node
// Sobe o sistema (next start). É o que a imagem Docker roda depois das migrações.
//
//   PROCESSOS=1 (padrão)  um processo só, na porta PORT (3000): igual a "next start".
//   PROCESSOS=2 ou mais   um processo por porta (3000, 3001, ...). O Node atende um pedido por vez em cada
//                         processo: com dois, uma tela pesada de uma pessoa não segura a fila de todo mundo.
//                         Quem divide os pedidos entre as portas é o Caddy (./vps/mxerp.sh gera a configuração).
//
// Este processo fica só de vigia: religa o que cair, repassa os avisos entre eles (src/lib/processos/irmaos.ts:
// "esqueça a sessão guardada", "some os números do medidor") e desliga todos juntos.
import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

/** Repasse das mensagens entre os processos. Separado (e exportado) para ser testado sem subir nada. */
export function criarRele({ limitePadraoMs = 1500 } = {}) {
  const filhos = new Map(); // índice → { send }
  const pendentes = new Map(); // id → { de, idOriginal, faltam, dados, relogio }
  let seq = 0;
  const enviar = (f, m) => { try { f?.send(m); } catch { /* o processo acabou de sair */ } };
  const fechar = (id) => {
    const p = pendentes.get(id);
    if (!p) return;
    pendentes.delete(id);
    clearTimeout(p.relogio);
    enviar(filhos.get(p.de), { mx: "irmaos", tipo: "respostas", id: p.idOriginal, dados: p.dados });
  };
  return {
    entrar(i, filho) { filhos.set(i, filho); },
    sair(i) { filhos.delete(i); },
    receber(i, m) {
      if (!m || m.mx !== "irmaos") return;
      if (m.tipo === "avisar") {
        for (const [j, f] of filhos) if (j !== i) enviar(f, { mx: "irmaos", tipo: "aviso", nome: m.nome, dados: m.dados });
      } else if (m.tipo === "perguntar") {
        const outros = [...filhos].filter(([j]) => j !== i);
        if (!outros.length) { enviar(filhos.get(i), { mx: "irmaos", tipo: "respostas", id: m.id, dados: [] }); return; }
        const id = `r${++seq}`;
        const limite = Number(m.limiteMs) > 0 ? Number(m.limiteMs) : limitePadraoMs;
        pendentes.set(id, { de: i, idOriginal: m.id, faltam: outros.length, dados: [], relogio: setTimeout(() => fechar(id), limite) });
        for (const [, f] of outros) enviar(f, { mx: "irmaos", tipo: "pergunta", id, nome: m.nome, dados: m.dados });
      } else if (m.tipo === "resposta") {
        const p = pendentes.get(m.id);
        if (!p) return;
        p.dados.push(m.dados);
        if (--p.faltam <= 0) fechar(m.id);
      }
    },
  };
}

/** Quantos processos sobem: PROCESSOS, entre 1 e 8. Qualquer outra coisa vira 1. */
export function quantosProcessos(valor) {
  const n = Math.floor(Number(valor));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 8) : 1;
}

function principal() {
  const require = createRequire(import.meta.url);
  const next = require.resolve("next/dist/bin/next");
  const porta = Number(process.env.PORT) || 3000;
  const n = quantosProcessos(process.env.PROCESSOS);

  if (n === 1) {
    // um processo só: o próprio Next, neste processo, como sempre foi
    process.argv = [process.argv[0], next, "start", "-p", String(porta)];
    require(next);
    return;
  }

  const rele = criarRele();
  const filhos = new Map();
  let saindo = false;
  const log = (...a) => console.log("[processos]", ...a);

  const subir = (i, espera = 1000) => {
    const desde = Date.now();
    const f = fork(next, ["start", "-p", String(porta + i)], {
      env: { ...process.env, PORT: String(porta + i), MXERP_PROCESSOS: String(n), MXERP_PROCESSO: String(i) },
      stdio: "inherit",
    });
    filhos.set(i, f);
    rele.entrar(i, f);
    f.on("message", (m) => rele.receber(i, m));
    f.on("exit", (codigo, sinal) => {
      if (filhos.get(i) === f) { filhos.delete(i); rele.sair(i); }
      if (saindo) { if (!filhos.size) process.exit(0); return; }
      // ficou de pé mais de um minuto: foi uma queda isolada, religa logo. Caindo em seguida, espera cada vez mais.
      const proxima = Date.now() - desde > 60_000 ? 1000 : Math.min(espera * 2, 30_000);
      log(`o processo ${i + 1} (porta ${porta + i}) saiu (${sinal ?? codigo}); religando em ${Math.round(proxima / 1000)} s`);
      setTimeout(() => { if (!saindo) subir(i, proxima); }, proxima).unref();
    });
  };

  const desligar = (sinal) => {
    if (saindo) return;
    saindo = true;
    for (const f of filhos.values()) f.kill(sinal);
    // quem não sair sozinho em 10 s é derrubado, para o contêiner não ficar preso ao reiniciar
    setTimeout(() => { for (const f of filhos.values()) f.kill("SIGKILL"); process.exit(0); }, 10_000).unref();
    if (!filhos.size) process.exit(0);
  };
  process.on("SIGTERM", () => desligar("SIGTERM"));
  process.on("SIGINT", () => desligar("SIGINT"));

  log(`subindo ${n} processos nas portas ${porta} a ${porta + n - 1}`);
  for (let i = 0; i < n; i++) subir(i);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) principal();
