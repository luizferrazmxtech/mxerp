// Processo de apoio do teste tests/processos.test.ts: um "irmão" com uma memória que os outros mandam esquecer.
import { aoAvisoDosIrmaos, avisarIrmaos, perguntarAosIrmaos, temIrmaos } from "@/lib/processos/irmaos";

let memoria = `dado do processo ${process.env.MXERP_PROCESSO}`;
aoAvisoDosIrmaos("esquecer", (d) => { memoria = `esquecido a pedido (${JSON.stringify(d)})`; });
aoAvisoDosIrmaos("o-que-tem", () => memoria);
aoAvisoDosIrmaos("demora", () => new Promise((r) => setTimeout(() => r("atrasado"), 3000)));

// comandos do teste (fora do protocolo dos irmãos)
process.on("message", async (m) => {
  const c = m as { teste?: string; id?: number; limiteMs?: number } | null;
  if (!c?.teste) return;
  if (c.teste === "tem") process.send!({ resposta: c.id, valor: temIrmaos() });
  if (c.teste === "memoria") process.send!({ resposta: c.id, valor: memoria });
  if (c.teste === "avisar") { avisarIrmaos("esquecer", { quem: process.env.MXERP_PROCESSO }); process.send!({ resposta: c.id, valor: "ok" }); }
  if (c.teste === "perguntar") process.send!({ resposta: c.id, valor: await perguntarAosIrmaos<string>("o-que-tem") });
  if (c.teste === "perguntar-demora") process.send!({ resposta: c.id, valor: await perguntarAosIrmaos<string>("demora", undefined, c.limiteMs) });
});
process.send!({ pronto: true });
