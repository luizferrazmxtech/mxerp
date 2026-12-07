import { repetirTarefa } from "@/app/acoes";
import Icone from "./Icone";

/** "Tentar de novo" de uma tarefa da VPS que terminou com erro. */
export default function BotaoRepetir({ id, volta }: { id: string; volta: string }) {
  return (
    <form action={repetirTarefa} className="mt-1">
      <input type="hidden" name="id" value={id} /><input type="hidden" name="volta" value={volta} />
      <button className="btn-sec !px-2 !py-1 text-[12px]"><Icone nome="atualizar" size={13} /> Tentar de novo</button>
    </form>
  );
}
