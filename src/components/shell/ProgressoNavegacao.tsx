"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BarraCarregando, FaixaTopo, type Etapa } from "@/components/ui/BarraCarregando";
import { navegando, type TipoEspera } from "@/lib/ui/navegando";
import { nomeDoArquivo } from "@/lib/ui/nomeDoArquivo";

/** Espera mais curta que isto não chega a mostrar a faixa (não pisca a cada clique). */
const ESPERA_MS = 120;
/** Passou disto, a faixa fina não basta: aparece a barra de progresso com texto, para a tela não parecer travada. */
const DEMORA_MS = 700;
/** Entre o fim de uma espera e o começo da seguinte (gravou, agora atualiza a tela) a barra não some e volta. */
const FOLGA_MS = 150;
/** Uma ação só conta se veio logo depois de um clique, tecla ou envio: consulta automática (Pix do PDV) não acende nada. */
const GESTO_MS = 2000;

const TEXTOS: Record<TipoEspera, { titulo: string; etapas: Etapa[] }> = {
  tela: { titulo: "Carregando dados…", etapas: [{ ate: 40, texto: "Buscando os dados…" }, { ate: 80, texto: "Montando a tela…" }, { ate: 101, texto: "Quase pronto…" }] },
  acao: { titulo: "Processando…", etapas: [{ ate: 40, texto: "Enviando o pedido…" }, { ate: 80, texto: "O servidor está trabalhando…" }, { ate: 101, texto: "Quase pronto…" }] },
};

type Baixando = { rotulo: string; nome: string; bytes: number; erro?: string } | null;
const tamanho = (b: number) => (b >= 1048576 ? `${(b / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB` : `${Math.round(b / 1024).toLocaleString("pt-BR")} KB`);

/**
 * Progresso à vista em toda espera pelo servidor, para a tela nunca parecer travada: primeiro a faixa fina no topo;
 * se demorar, a barra de progresso com o tempo passando. Fica na raiz do sistema e cobre, sem que cada tela precise
 * fazer nada:
 *   - links (components/Link avisa pelo roteador);
 *   - ações (gravar, importar, emitir, conciliar) e trocas de tela feitas pelo programa (router.push/refresh):
 *     são os pedidos que o próprio Next faz ao servidor, vistos aqui pelo fetch;
 *   - buscas e filtros (formulários que recarregam a página);
 *   - arquivos gerados na hora (planilhas e exportações): link com `data-baixar="a planilha"` (o texto entra em
 *     "Gerando a planilha…").
 * Tela que já mostra o próprio progresso pede silêncio com `navegando.calar()`.
 */
export default function ProgressoNavegacao() {
  const pendente = useSyncExternalStore(navegando.assinar, navegando.agora, () => "" as const);
  const ativo = pendente !== "";
  const [fase, setFase] = useState<0 | 1 | 2>(0);
  const [tipo, setTipo] = useState<TipoEspera>("tela");
  const [baixando, setBaixando] = useState<Baixando>(null);
  useEffect(() => { if (pendente) setTipo(pendente); }, [pendente]);
  useEffect(() => {
    if (!ativo) { const fim = setTimeout(() => setFase(0), FOLGA_MS); return () => clearTimeout(fim); }
    const a = setTimeout(() => setFase((f) => (f < 1 ? 1 : f)), ESPERA_MS);
    const b = setTimeout(() => setFase(2), DEMORA_MS);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [ativo]);

  // Ações e trocas de tela pelo programa: os pedidos do Next ao servidor passam pelo fetch do navegador.
  useEffect(() => {
    const original = window.fetch;
    let gesto = 0;
    const marcar = () => { gesto = performance.now(); };
    const eventos = ["pointerdown", "keydown", "submit", "change"] as const;
    for (const ev of eventos) document.addEventListener(ev, marcar, true);
    const vigiado: typeof window.fetch = function (this: unknown, input, init) {
      let espera: TipoEspera | null = null;
      try {
        const h = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (h.has("next-action")) espera = performance.now() - gesto < GESTO_MS ? "acao" : null;
        else if (h.has("rsc") && !h.has("next-router-prefetch") && !h.has("next-router-segment-prefetch")) espera = "tela";
      } catch { /* cabeçalho que não deu para ler: o pedido segue sem aviso */ }
      const resposta = original.call(window, input, init);
      if (!espera) return resposta;
      const sair = navegando.entrar(espera);
      // só termina quando a resposta chega inteira (a tela nova vem aos poucos); a cópia é lida à parte, sem
      // mexer na resposta que o Next vai usar
      resposta.then(async (r) => {
        try {
          const leitor = r.clone().body?.getReader();
          while (leitor && !(await leitor.read()).done) { /* só espera o fim */ }
        } catch { /* cortou no meio: acabou do mesmo jeito */ } finally { sair(); }
      }, sair);
      return resposta;
    };
    window.fetch = vigiado;
    return () => {
      for (const ev of eventos) document.removeEventListener(ev, marcar, true);
      if (window.fetch === vigiado) window.fetch = original;
    };
  }, []);

  // Buscas e filtros: formulário comum (GET) recarrega a página inteira, e até a página nova chegar nada mudava na tela.
  useEffect(() => {
    let sair: (() => void) | null = null;
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const soltar = () => { clearTimeout(relogio); sair?.(); sair = null; };
    const aoEnviar = (e: SubmitEvent) => {
      const f = e.target;
      if (!(f instanceof HTMLFormElement)) return;
      // depois dos tratadores do React: formulário de ação (enviado por eles) chega aqui já cancelado
      setTimeout(() => {
        if (e.defaultPrevented || f.method.toLowerCase() !== "get" || (f.target && f.target !== "_self") || f.getAttribute("action")?.startsWith("javascript:")) return;
        soltar();
        sair = navegando.entrar("tela");
        relogio = setTimeout(soltar, 30000); // a página não trocou (o servidor devolveu um arquivo, por exemplo)
      }, 0);
    };
    document.addEventListener("submit", aoEnviar);
    window.addEventListener("pageshow", soltar); // voltou pelo botão do navegador com a página guardada
    return () => { document.removeEventListener("submit", aoEnviar); window.removeEventListener("pageshow", soltar); soltar(); };
  }, []);

  // Arquivos gerados na hora (planilhas, exportações): o clique num link com data-baixar busca o arquivo aqui, com
  // barra, em vez de o navegador ficar parado até o servidor terminar de gerar.
  const baixandoAgora = useRef(false);
  useEffect(() => {
    const aoClicar = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[data-baixar]") : null;
      if (!a || !a.href || (a.target && a.target !== "_self") || baixandoAgora.current) return;
      e.preventDefault();
      const url = a.href;
      const nativo = () => { window.location.href = url; }; // do jeito do navegador, sem barra
      baixandoAgora.current = true;
      const rotulo = a.dataset.baixar || "o arquivo"; // "a planilha", "o arquivo do contador"
      setBaixando({ rotulo, nome: "", bytes: 0 });
      (async () => {
        try {
          const r = await window.fetch(url, { credentials: "same-origin" });
          const tipoConteudo = r.headers.get("content-type") ?? "";
          // sessão vencida (foi parar no login) ou erro: deixa o navegador abrir, para a pessoa ver o que houve
          if (!r.ok || r.redirected || tipoConteudo.startsWith("text/html") || !r.body) { setBaixando(null); nativo(); return; }
          const nome = nomeDoArquivo(r.headers.get("content-disposition"), url);
          const partes: BlobPart[] = [];
          let bytes = 0, mostrado = 0;
          const leitor = r.body.getReader();
          for (;;) {
            const { done, value } = await leitor.read();
            if (done) break;
            partes.push(value);
            bytes += value.byteLength;
            if (bytes - mostrado > 65536) { mostrado = bytes; setBaixando({ rotulo, nome, bytes }); }
          }
          const endereco = URL.createObjectURL(new Blob(partes, { type: tipoConteudo || "application/octet-stream" }));
          const link = document.createElement("a");
          link.href = endereco; link.download = nome;
          document.body.appendChild(link); link.click(); link.remove();
          setTimeout(() => URL.revokeObjectURL(endereco), 60000);
          setBaixando(null);
        } catch {
          setBaixando({ rotulo, nome: "", bytes: 0, erro: `Não consegui gerar ${rotulo}. Confira a internet e tente de novo.` });
        } finally {
          baixandoAgora.current = false;
        }
      })();
    };
    document.addEventListener("click", aoClicar);
    return () => document.removeEventListener("click", aoClicar);
  }, []);

  if (!fase && !baixando) return null;
  const textos = TEXTOS[tipo];
  return (
    <>
      {(fase > 0 || (baixando && !baixando.erro)) && <FaixaTopo />}
      {(fase === 2 || baixando) && (
        <div className="fixed inset-x-0 top-3 z-[60] flex justify-center px-3 no-print" aria-live="polite">
          <div className={`w-full max-w-md shadow-lg ${baixando?.erro ? "" : "pointer-events-none"}`}>
            {baixando?.erro ? (
              <div className="cartao flex items-start justify-between gap-3 border-red-300 p-4 text-[13px] text-red-800">
                <span>{baixando.erro}</span>
                <button type="button" className="btn-sec !py-1" onClick={() => setBaixando(null)}>Fechar</button>
              </div>
            ) : baixando ? (
              <BarraCarregando
                key="baixar"
                titulo={baixando.bytes ? `Baixando ${baixando.nome}… ${tamanho(baixando.bytes)}` : `Gerando ${baixando.rotulo}…`}
                segundos={8}
                etapas={[{ ate: 50, texto: "Buscando os dados…" }, { ate: 85, texto: "Montando o arquivo…" }, { ate: 101, texto: "Quase pronto…" }]}
              />
            ) : (
              <BarraCarregando key="espera" titulo={textos.titulo} segundos={6} etapas={textos.etapas} />
            )}
          </div>
        </div>
      )}
    </>
  );
}
