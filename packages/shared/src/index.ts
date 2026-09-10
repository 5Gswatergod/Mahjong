export type Suit = "characters" | "dots" | "bamboo";
export type Wind = "east" | "south" | "west" | "north";
export type Dragon = "red" | "green" | "white";
export type GameMode = "taiwan" | "riichi";
export type BotDifficulty = "novice" | "beginner" | "dreamer" | "expert";
export type Flower =
  | "spring"
  | "summer"
  | "autumn"
  | "winter"
  | "plum"
  | "orchid"
  | "chrysanthemum"
  | "bamboo";

export type TileKind = "suited" | "honor" | "flower";

export interface Tile {
  id: string;
  kind: TileKind;
  suit?: Suit;
  rank?: number;
  wind?: Wind;
  dragon?: Dragon;
  flower?: Flower;
  red?: boolean;
  copy: number;
  label: string;
  sortKey: number;
}

export type MeldType =
  | "chow"
  | "pong"
  | "exposedKong"
  | "concealedKong"
  | "addedKong";

export interface Meld {
  id: string;
  type: MeldType;
  tiles: Tile[];
  claimedTileId?: string;
  fromSeat?: number;
  concealed: boolean;
}

export interface PlayerSeat {
  seatIndex: number;
  wind: Wind;
  playerId?: string;
  name?: string;
  isBot?: boolean;
  coins: number;
  ready: boolean;
  connected: boolean;
}

export interface SeatDrawCard {
  drawIndex: number;
  playerId: string;
  name: string;
  isBot?: true;
  wind: Wind;
  assignedSeatIndex: number;
  revealedAt: number;
}

export interface SeatDrawResult {
  id: string;
  startedAt: number;
  completeAt: number;
  cards: SeatDrawCard[];
}

export interface GameConfig {
  basePoints: number;
  pointPerTai: number;
  initialCoins: number;
  aiDifficulty: BotDifficulty;
  disconnectGraceMs: number;
  claimWindowMs: number;
  autoDiscardMs: number;
  latencyGraceMs: number;
}

export const DEFAULT_GAME_CONFIG: GameConfig = {
  basePoints: 100,
  pointPerTai: 20,
  initialCoins: 10000,
  aiDifficulty: "beginner",
  disconnectGraceMs: 90_000,
  claimWindowMs: 8_000,
  autoDiscardMs: 12_000,
  latencyGraceMs: 800
};

export type GamePhase = "waiting" | "playing" | "claiming" | "settled" | "draw";
export type WinMode = "selfDraw" | "discard" | "robKong" | "sevenFlowersRob" | "eightFlowers";
export type SettlementMode = WinMode | "draw";

export interface RiichiRoundState {
  roundIndex: number;
  honba: number;
  riichiSticks: number;
  doraIndicators: Tile[];
  uraDoraIndicators?: Tile[];
}

export interface PatternScore {
  id: string;
  name: string;
  tai: number;
}

export interface LedgerEntry {
  id: string;
  handId: string;
  fromSeat: number;
  toSeat: number;
  amount: number;
  tai: number;
  reason: string;
  createdAt: number;
}

export interface PaymentResult {
  fromSeat: number;
  toSeat: number;
  amount: number;
  tai: number;
  reason: string;
  taiAdjustments?: PaymentTaiAdjustment[];
}

export interface PaymentTaiAdjustment {
  label: string;
  tai: number;
}

export interface ScoringResult {
  handId: string;
  winnerSeat?: number;
  winMode: SettlementMode;
  winningTile?: Tile;
  fromSeat?: number;
  responsibilitySeat?: number;
  drawReason?: string;
  tenpaiSeats?: number[];
  notenSeats?: number[];
  winnerHand?: Tile[];
  winnerMelds?: Meld[];
  baseTai: number;
  patterns: PatternScore[];
  payments: PaymentResult[];
  totalGain: number;
}

export interface WinContext {
  winnerSeat: number;
  winMode: WinMode;
  winningTile?: Tile;
  fromSeat?: number;
  responsibilitySeat?: number;
  isAfterKong?: boolean;
  isLastTile?: boolean;
  isInitialWin?: boolean;
  isFirstRoundWin?: boolean;
  isFirstDrawWin?: boolean;
}

export type LegalActionType =
  | "discard"
  | "chow"
  | "pong"
  | "kong"
  | "win"
  | "pass"
  | "declareTing"
  | "declareRiichi";

export interface LegalAction {
  type: LegalActionType;
  tileId?: string;
  tileIds?: string[];
  meldId?: string;
  fromSeat?: number;
  description?: string;
}

export interface ClaimOption {
  seatIndex: number;
  actions: LegalAction[];
}

export interface ClaimWindow {
  id: string;
  discard: Tile;
  fromSeat: number;
  deadlineAt: number;
  options: ClaimOption[];
  passedSeatIndices: number[];
}

export interface PublicClaimWindow {
  id: string;
  discard: Tile;
  fromSeat: number;
  deadlineAt: number;
  passedSeatIndices: number[];
}

export interface PublicPlayerState extends PlayerSeat {
  handCount: number;
  revealedHand?: Tile[];
  flowerTiles: Tile[];
  melds: Meld[];
  discards: Tile[];
  declaredTing: boolean;
  declaredRiichi?: boolean;
}

export interface PrivatePlayerState {
  seatIndex: number;
  hand: Tile[];
  privateMelds: Meld[];
  legalActions: LegalAction[];
  winningTiles: Tile[];
  drawnTileId?: string;
  tingDiscardIds: string[];
  tingHints: TingHint[];
}

export interface TingHint {
  discardTile: Tile;
  winningTiles: Tile[];
}

export interface GameState {
  id: string;
  handId: string;
  mode: GameMode;
  phase: GamePhase;
  serverTime: number;
  config: GameConfig;
  dealerSeat: number;
  currentSeat: number;
  turnDeadlineAt?: number;
  roundWind: Wind;
  dealerStreak: number;
  wallCount: number;
  deadWallCount: number;
  lastDiscard?: {
    seatIndex: number;
    tile: Tile;
  };
  claimWindow?: PublicClaimWindow;
  players: PublicPlayerState[];
  riichi?: RiichiRoundState;
  settlement?: ScoringResult;
  startedAt?: number;
  updatedAt: number;
}

export interface RoomSnapshot {
  code: string;
  mode: GameMode;
  config: GameConfig;
  serverTime: number;
  hostPlayerId: string;
  seats: PlayerSeat[];
  seatDraw?: SeatDrawResult;
  game?: GameState;
  createdAt: number;
  updatedAt: number;
}

export type RoomEntryRole = "player" | "spectator";

export interface RoomEntryResponse {
  role: RoomEntryRole;
  room: RoomSnapshot;
}

export interface GuestAuthResponse {
  playerId: string;
  name: string;
  token: string;
}

export interface AdminSessionResponse {
  configured: boolean;
  authenticated: boolean;
  expiresAt?: number;
  csrfToken?: string;
}

export type AdminRoomPhase = GamePhase | "seatDraw";

export interface AdminRoomSeat {
  seatIndex: number;
  wind: Wind;
  name?: string;
  isBot: boolean;
  isHost: boolean;
  connected: boolean;
  ready: boolean;
  coins: number;
}

export interface AdminRoomSummary {
  code: string;
  mode: GameMode;
  phase: AdminRoomPhase;
  seats: AdminRoomSeat[];
  humanPlayers: number;
  bots: number;
  connectedPlayers: number;
  spectators: number;
  handId?: string;
  wallCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface AdminAuditEntry {
  id: string;
  action: "room.closed";
  roomCode: string;
  reason?: string;
  createdAt: number;
}

export interface AdminDashboardResponse {
  generatedAt: number;
  runtime?: { sessions: number; connections: number; rateLimitKeys: number; rejectedRequests: number; queuedEvents: number; lostEvents: number; writeFailures: number; degraded: boolean; queuedRooms?: number; eventLoopP95Ms?: number; rssBytes?: number; heapUsedBytes?: number };
  server: {
    startedAt: number;
    uptimeSeconds: number;
    persistence: "memory" | "postgres";
  };
  totals: {
    rooms: number;
    activeGames: number;
    humanPlayers: number;
    bots: number;
    connectedPlayers: number;
    spectators: number;
    taiwanRooms: number;
    riichiRooms: number;
  };
  rooms: AdminRoomSummary[];
  recentActions: AdminAuditEntry[];
}

export interface AdminCloseRoomResponse {
  ok: true;
  roomCode: string;
}

export interface SocketData { playerId: string; roomCode: string; role: SocketRole; seatIndex?: number; }

export type SocketRole = "player" | "spectator";

export type ConnectionRecoveredPayload =
  | { role: "player"; roomCode: string; seatIndex: number }
  | { role: "spectator"; roomCode: string };

export interface ActionError { code: string; message: string; }
export type ActionResult = { ok: true } | { ok: false; error: ActionError };
export type ActionAck = (result: ActionResult) => void;

export type ClientToServerEvents = {
  "room.ready": (payload: { ready: boolean }, ack?: ActionAck) => void;
  "room.addBot": (payload: { seatIndex: number }, ack?: ActionAck) => void;
  "room.clearSeat": (payload: { seatIndex: number }, ack?: ActionAck) => void;
  "room.leave": (ack?: ActionAck) => void;
  "game.discard": (payload: { tileId: string }, ack?: ActionAck) => void;
  "game.claim": (payload: { type: "chow" | "pong" | "kong" | "win" | "pass"; tileIds?: string[] }, ack?: ActionAck) => void;
  "game.kong": (payload: { tileIds: string[]; meldId?: string }, ack?: ActionAck) => void;
  "game.declareTing": (ack?: ActionAck) => void;
  "game.declareRiichi": (ack?: ActionAck) => void;
  "game.resync": (ack?: ActionAck) => void;
};

export type ServerToClientEvents = {
  "server.maintenance": (payload: { message: string }) => void;
  "connection.replaced": (payload: { message: string }) => void;
  "room.snapshot": (snapshot: RoomSnapshot) => void;
  "room.closed": (payload: { message: string }) => void;
  "game.publicState": (state: GameState) => void;
  "game.privateState": (state: PrivatePlayerState) => void;
  "game.actionRequired": (actions: LegalAction[]) => void;
  "game.settlement": (result: ScoringResult) => void;
  "game.error": (error: { code?: string; message: string }) => void;
  "connection.recovered": (payload: ConnectionRecoveredPayload) => void;
};

export const winds: Wind[] = ["east", "south", "west", "north"];

export const gameModeLabels: Record<GameMode, string> = {
  taiwan: "台灣麻將",
  riichi: "日式麻將"
};

export const windLabels: Record<Wind, string> = {
  east: "東",
  south: "南",
  west: "西",
  north: "北"
};

export const suitLabels: Record<Suit, string> = {
  characters: "萬",
  dots: "筒",
  bamboo: "條"
};

export const dragonLabels: Record<Dragon, string> = {
  red: "中",
  green: "發",
  white: "白"
};

export const flowerLabels: Record<Flower, string> = {
  spring: "春",
  summer: "夏",
  autumn: "秋",
  winter: "冬",
  plum: "梅",
  orchid: "蘭",
  chrysanthemum: "菊",
  bamboo: "竹"
};
