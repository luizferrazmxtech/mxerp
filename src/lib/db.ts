import { Prisma, PrismaClient } from "@prisma/client";
import { extensaoAuditoria } from "@/lib/auditoria/registro";
import { extensaoLoja } from "@/lib/empresa/loja";
import { avisarIrmaos } from "@/lib/processos/irmaos";

const GRAVACOES = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany"]);
// login (sessão) e a licença guardada continuam gravando no modo só leitura
const LIVRES_SO_LEITURA = new Set(["Sessao", "SessaoCliente", "Configuracao"]);

/** Mensalidade da revenda muito atrasada (licença "só leitura" vinda da Central): nada grava. */
const extensaoLicenca = Prisma.defineExtension({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (process.env.LICENCA_TOKEN && GRAVACOES.has(operation) && !LIVRES_SO_LEITURA.has(model)) {
          const { licencaAtual } = await import("@/lib/licenca/licenca");
          const l = await licencaAtual();
          if (l?.situacao === "SO_LEITURA" || l?.situacao === "BLOQUEADO") throw new Error(`Sistema em modo só consulta: ${l.mensagem ?? "mensalidade em atraso"}. Fale com a MXTECH.`);
        }
        return query(args);
      },
    },
  },
});

/** Gravou em Usuario ou Sessao (permissão, preferências, desativar, sair): a sessão guardada na memória é esquecida. */
const extensaoSessoes = Prisma.defineExtension({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const r = await query(args);
        if ((model === "Usuario" || model === "Sessao") && GRAVACOES.has(operation)) {
          // mesma memória de src/lib/auth/sessao.ts (pelo globalThis, para não importar um do outro)
          const m = (globalThis as unknown as { __mxSessoes?: { mapa: Map<string, unknown>; pausaAte: number } }).__mxSessoes;
          if (m) { m.mapa.clear(); m.pausaAte = Date.now() + 6_000; }
          avisarIrmaos("sessoes"); // os outros processos do cliente esquecem também
        }
        return r;
      },
    },
  },
});

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function criar() {
  const base = new PrismaClient();
  // auditoria automática de cadastros e documentos (src/lib/auditoria/registro.ts); o tipo continua o do PrismaClient
  // e a separação por loja/CNPJ (src/lib/empresa/loja.ts): grava a loja nos registros novos e filtra as listagens
  // Ordem: a loja vem ANTES da auditoria. Ao contrário, a auditoria recebia o marcador LOJA_ATUAL sem trocar pela
  // empresa, a leitura do "antes" dava erro no banco e todo upsert virava "Cadastrou…": abrir o Financeiro gravava
  // 8 registros falsos de auditoria e fazia 8 consultas com erro, toda vez.
  return base.$extends(extensaoSessoes).$extends(extensaoLoja(base)).$extends(extensaoAuditoria(base)).$extends(extensaoLicenca) as unknown as PrismaClient;
}

export const prisma = globalForPrisma.prisma ?? criar();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

export type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
