// Shared payload contracts for the frontend modules. Kept as JSDoc-friendly
// ambient declarations so projects can enable `// @ts-check` incrementally.
export interface SpawnEvent {
  id: number;
  key: string;
  sequence?: number;
  messageId?: string;
  channelId?: string;
  type?: "spawn" | "death";
  dead?: boolean;
  mob: string;
  mobName?: string;
  known?: boolean;
  rarity?: number;
  rarityName?: string;
  variant?: string;
  variantName?: string;
  name?: string;
  killedBy?: string | null;
  killedAt?: string | null;
  damagePct?: number | null;
  createdAt: string;
  source?: string;
  sourceUrl?: string;
  historical?: boolean;
}

export interface RestartEvent {
  id?: number;
  key: string;
  sequence?: number;
  type: "restart";
  createdAt: string;
  servers: Record<string, string[]>;
  count?: number;
  historical?: boolean;
}

export interface NotificationRule {
  id: string;
  kind: "petal" | "mob" | "any";
  targets: string[];
  variants: string[];
  mobMin: number;
  dropMin: number;
  enabled: boolean;
}

export interface BotStatus {
  connected: boolean;
  demo: boolean;
  startedAt: string;
  lastMessageAt: string | null;
  lastSpawnAt: string | null;
  lastDeathAt: string | null;
  lastRestartAt: string | null;
  backfillComplete: boolean;
  cursor: number;
  totalSpawns: number;
  totalDeaths: number;
  alive: number;
  unknownMobs: number;
  deadLetters: number;
  channels: Array<{ id: string; name?: string; backfill: Record<string, unknown> }>;
}
