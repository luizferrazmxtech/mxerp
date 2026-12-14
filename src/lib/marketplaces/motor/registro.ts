import type { AdaptadorMarketplace } from "./adaptador";
import type { CanalMotor } from "./canais";
import { adaptadorTikTok } from "../tiktok/tiktok";

/** Adaptador de cada canal do motor. Um marketplace novo entra aqui e em canais.ts. */
const ADAPTADORES: Record<CanalMotor, AdaptadorMarketplace> = {
  TIKTOK: adaptadorTikTok,
};

export const adaptador = (canal: CanalMotor) => ADAPTADORES[canal];
