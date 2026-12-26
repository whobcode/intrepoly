import { GameState, WebSocketMessage, Player } from './types';
import { Square, Card, squares as squareData, chanceCards as chanceCardData, communityChestCards as communityChestCardData } from './board-data';
import { EDITIONS, EditionId, editionId } from './editions';
import { getCookie, verifySession } from './auth';
import { DEFAULT_TEXT_MODEL, runText } from './ai';

/** How rent is charged when a card sends a player to the nearest railroad or utility. */
type RentMode = 'double-railroad' | 'utility-ten-times';

/** Delay between automatic AI moves, so humans can follow what happened. */
const AI_STEP_DELAY_MS = 1500;
const MAX_NAME_LENGTH = 24;
/** How long a player has to answer a trade. The game waits, so this can't be open-ended. */
const TRADE_ANSWER_MS = 60_000;
/** A player who drops out gets this long to come back before AI plays their turns. */
const AWAY_GRACE_MS = 60_000;
/** Browsers check in every 25 seconds; one this quiet is gone (closed laptop, lost signal). */
const SILENT_MS = 90_000;
const JAIL_CARD_VALUE = 50;
/** Token colors handed out when a player hasn't picked one, or someone already has it. */
// The ones that look like an AI player's color come last.
const TOKEN_COLORS = ['Blue', 'Green', 'Fuchsia', 'Aqua', 'Silver', 'Black', 'Olive', 'Maroon',
  'Red', 'Yellow', 'Gray', 'Orange', 'Purple', 'Teal', 'Lime', 'Navy'];

const sameColor = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Strips characters that could break out of HTML and caps the length. */
function sanitizeName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[<>"'`&\\]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
}

/** Accepts only plain CSS color names or hex colors. */
function sanitizeColor(raw: unknown): string | undefined {
  const c = String(raw ?? '').trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(c) || /^[a-zA-Z]{3,20}$/.test(c)) return c;
  return undefined;
}

/** Accepts a client-generated id made of safe characters only. */
function sanitizeClientId(raw: unknown): string | undefined {
  const c = String(raw ?? '');
  return /^[A-Za-z0-9_-]{16,64}$/.test(c) ? c : undefined;
}

/**
 * Shuffles an array in place.
 * @param array The array to shuffle.
 */
function shuffle(array: any[]) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
}

/**
 * The main Game Durable Object class.
 * This class manages the state and logic for a single game of Monopoly.
 */
/** Someone on video: viewers use sessionId + track names to pull the feed from the media server. */
interface VideoPublisher {
  peerId: string;
  playerId: number;
  sessionId: string;
  tracks: string[];
}

export class Game implements DurableObject {
  state: DurableObjectState;
  env: Env;
  sessions: WebSocket[] = [];
  gameState?: GameState;
  playerIds: Map<WebSocket, number> = new Map();
  /** Signed-in username for each socket, read from the session cookie at connect time. */
  socketUsers: Map<WebSocket, string | undefined> = new Map();
  /** Connections with a camera or mic on, and where the media server has their tracks. */
  videoPublishers: Map<WebSocket, VideoPublisher> = new Map();
  /** When each connection last checked in. Pages from before check-ins existed are not listed. */
  lastPing: Map<WebSocket, number> = new Map();

  /**
   * Creates a new Game instance.
   * @param state The Durable Object state.
   * @param env The environment bindings.
   */
  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  /**
   * Initializes the game state, either by loading from storage or creating a new game.
   * @returns A promise that resolves when the game is initialized.
   */
  async initialize(): Promise<void> {
    this.gameState = await this.state.storage.get<GameState>('gameState');
    if (this.gameState) {
      // Repair games saved before squares carried a house count (rent lookups used to come out blank).
      for (const sq of this.gameState.squares) {
        if (typeof sq.houses !== 'number' || Number.isNaN(sq.houses)) sq.houses = 0;
        if (sq.mortgaged === undefined) sq.mortgaged = false;
      }
      // Emails used to be stored and broadcast with each player; drop them.
      for (const p of this.gameState.players) delete p.email;
    }
    if (!this.gameState) {
      console.log('Initializing new game state...');

      const squares = squareData.map((s, i) => ({ ...s, id: i, houses: 0, mortgaged: false }));

      const chanceDeck = Array.from({ length: chanceCardData.length }, (_, i) => i);
      shuffle(chanceDeck);

      const communityChestDeck = Array.from({ length: communityChestCardData.length }, (_, i) => i);
      shuffle(communityChestDeck);

      this.gameState = {
        gameId: this.state.id.toString(),
        players: [],
        squares: squares,
        chanceDeck: chanceDeck,
        communityChestDeck: communityChestDeck,
        currentPlayerId: 0,
        dice: [0, 0],
        doublesCount: 0,
        turn: 0,
        turnState: 'rolling',
        log: ['Game created! Waiting for players...'],
        chat: [],
      };
    }
  }

  private get edition() {
    return EDITIONS[this.gameState?.edition || 'classic'];
  }

  /** Changes the board's names and cards. Safe mid-game: owners, prices and decks stay put. */
  private setEdition(id: EditionId) {
    if (!this.gameState) return;
    this.gameState.edition = id;
    for (const sq of this.gameState.squares) sq.name = EDITIONS[id].squares[sq.id];
  }

  /**
   * Single alarm drives everything that happens without a human click:
   * closing auctions, trade answers, AI turns, taking over for players who left,
   * and skipping a bankrupt player's turn.
   */
  async alarm() {
    if (!this.gameState) await this.initialize();
    const gs = this.gameState;
    if (!gs) return;

    const dropped = this.dropSilent();
    const current = gs.players[gs.currentPlayerId];
    if (!dropped && !gs.auction && !gs.trade && current?.isHuman && !current.bankrupt && !current.leftAt) {
      // Only checking that the player is still there, and they are.
      await this.scheduleAlarm();
      return;
    }

    await this.checkAuctionDeadline();
    await this.checkTrade();

    if (gs.status !== 'finished' && !gs.auction && !gs.trade && current) {
      if (current.bankrupt) {
        await this.nextTurn();
      } else {
        if (current.isHuman && !current.aiPlaying && current.leftAt && this.playerIds.size > 0
          && Date.now() >= current.leftAt + AWAY_GRACE_MS) {
          current.aiPlaying = true;
          gs.log.push(`${current.name} left. AI is playing for them until they come back.`);
        }
        if (this.aiMoves(current)) await this.aiStep(current.id);
      }
    }

    await this.updateAndBroadcast();
  }

  /** True when AI makes this player's moves: AI seats, and people who left while others play on. */
  private aiMoves(p: Player): boolean {
    return p.isHuman ? !!p.aiPlaying && this.playerIds.size > 0 : this.sessions.length > 0;
  }

  /** The seat whose connection speaks for this player: local players share the host's device. */
  private seatOf(p: Player): number {
    return p.isLocal ? this.gameState?.hostPlayerId ?? 0 : p.id;
  }

  /** Notes who has left the table and who has come back. */
  private updateAway() {
    const gs = this.gameState;
    if (!gs || gs.status === 'finished') return;
    const here = new Set(this.playerIds.values());
    for (const p of gs.players) {
      if (!p.isHuman || p.bankrupt) continue;
      if (!here.has(this.seatOf(p))) {
        p.leftAt ??= Date.now();
        continue;
      }
      if (p.aiPlaying) gs.log.push(`${p.name} is back.`);
      delete p.leftAt;
      delete p.aiPlaying;
    }
  }

  /** Forgets a closed connection. */
  private forget(ws: WebSocket) {
    this.playerIds.delete(ws);
    this.lastPing.delete(ws);
    this.dropVideo(ws);
    this.socketUsers.delete(ws);
    this.sessions = this.sessions.filter((session) => session !== ws);
  }

  /** Drops connections that went quiet without closing. Returns true if there were any. */
  private dropSilent(): boolean {
    const gs = this.gameState;
    let dropped = false;
    for (const [ws, at] of [...this.lastPing]) {
      if (Date.now() - at < SILENT_MS) continue;
      const seat = this.playerIds.get(ws);
      this.forget(ws);
      try { ws.close(1001, 'No check-in'); } catch {}
      if (seat !== undefined && ![...this.playerIds.values()].includes(seat)) {
        // They were really gone from their last check-in, so the wait starts there.
        for (const p of gs?.players || []) if (p.isHuman && this.seatOf(p) === seat) p.leftAt ??= at;
      }
      dropped = true;
    }
    return dropped;
  }

  /**
   * Sets the alarm for the next thing that has to happen on its own, if anything.
   * AI turns only run while someone is connected, so an abandoned game goes quiet.
   */
  async scheduleAlarm() {
    const gs = this.gameState;
    if (!gs) return;
    let when: number | undefined;
    if (gs.auction && gs.turnState === 'AuctionInProgress') {
      when = gs.auction.endTime;
    } else if (gs.trade) {
      const answering = gs.players.find(p => p.id === gs.trade!.recipientId);
      when = answering?.isHuman && !answering.aiPlaying ? gs.trade.expiresAt ?? Date.now() : Date.now() + AI_STEP_DELAY_MS;
    } else if (gs.status !== 'finished' && this.sessions.length > 0) {
      const current = gs.players[gs.currentPlayerId];
      if (current) {
        const soon = Date.now() + AI_STEP_DELAY_MS;
        if (current.bankrupt || this.aiMoves(current)) {
          when = soon;
        } else if (current.leftAt) {
          if (this.playerIds.size > 0) when = Math.max(soon, current.leftAt + AWAY_GRACE_MS);
        } else {
          // Look again later in case the player on turn goes quiet.
          const seat = this.seatOf(current);
          const pings = [...this.lastPing].filter(([ws]) => this.playerIds.get(ws) === seat).map(([, at]) => at);
          if (pings.length) when = Math.max(soon, Math.max(...pings) + SILENT_MS);
        }
      }
    }
    if (when === undefined) return;
    const existing = await this.state.storage.getAlarm();
    if (existing === null || existing > when) await this.state.storage.setAlarm(when);
  }

  /** Game state as sent to browsers: no emails or guest seat ids. */
  publicState(): any {
    if (!this.gameState) return undefined;
    return {
      ...this.gameState,
      players: this.gameState.players.map(({ email, clientId, ...p }) => p),
    };
  }

  async declineToBuyProperty(playerId: number) {
    if (!this.gameState) return;
    const player = this.gameState.players.find(p => p.id === playerId);
    if (!player) return;

    const square = this.gameState.squares[player.position];
    if (this.gameState.turnState === 'LandedOnUnownedProperty' && (square.type === 'property' || square.type === 'railroad' || square.type === 'utility') && square.ownerId === undefined) {
      this.gameState.log.push(`${player.name} declined to buy ${square.name}. Starting auction.`);
      await this.startAuction(square.id);
    }
  }

  /**
   * Handles incoming HTTP requests to the Durable Object.
   * This is used for both WebSocket upgrades and fetching the current game state.
   * @param request The incoming request.
   * @returns A promise that resolves to a Response.
   */
  async fetch(request: Request) {
    if (!this.gameState) {
      await this.initialize();
    }

    const url = new URL(request.url);
    // Only the Worker can ask for this path: requests from outside always start with /api/game/.
    if (url.pathname === '/new-room') {
      const edition = editionId(url.searchParams.get('edition'));
      if (edition && this.gameState && !this.gameState.players.length) {
        this.setEdition(edition);
        await this.state.storage.put('gameState', this.gameState);
      }
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/websocket')) {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }

      // Who is connecting comes from the signed session cookie, not from anything the client sends.
      let sessionUser: string | undefined;
      const token = getCookie(request, 'SESSION');
      const secret = (this.env as any)?.AUTH_SECRET;
      if (token && secret) {
        const sess = await verifySession(secret, token);
        if (sess?.sub) sessionUser = String(sess.sub);
      }

      const webSocketPair = new WebSocketPair();
      const { 0: client, 1: server } = webSocketPair;

      this.handleSession(server, sessionUser);

      return new Response(null, {
        status: 101,
        webSocket: client,
      });
    }

    return new Response(JSON.stringify(this.publicState(), null, 2), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  /**
   * Handles a new WebSocket session.
   * @param ws The WebSocket connection.
   */
  handleSession(ws: WebSocket, sessionUser?: string) {
    // The server end of a WebSocketPair must be accepted before it can send or receive.
    ws.accept();
    this.sessions.push(ws);
    this.socketUsers.set(ws, sessionUser);

    // Show the current board straight away, so spectators see something before anyone acts.
    try {
      ws.send(JSON.stringify({ type: 'GAME_STATE_UPDATE', payload: { ...this.publicState(), _presence: this.presence() } }));
    } catch {}
    // A game with an AI on turn may have paused while nobody was connected.
    this.scheduleAlarm().catch((e) => console.error('scheduleAlarm failed:', e));

    ws.addEventListener('message', async (msg) => {
      try {
        const message: WebSocketMessage = JSON.parse(msg.data as string);

        if (message.action === 'ping') {
          if (this.sessions.includes(ws)) this.lastPing.set(ws, Date.now());
          return;
        }
        if (message.action === 'join') {
            // A room opened straight from its link has no edition yet; the first player's pick counts.
            const edition = editionId(message.payload?.edition);
            if (edition && this.gameState && !this.gameState.edition && !this.gameState.players.length) this.setEdition(edition);
            await this.addPlayer(
              ws,
              message.payload?.name,
              message.payload?.color,
              message.payload?.clientId,
              message.payload?.playerCount,
              message.payload?.isHost
            );
            // Let a player who just sat down know who is already on video
            if (this.playerIds.has(ws)) this.sendVideoPeers(ws);
        } else {
          const playerId = this.playerIds.get(ws);
          if (playerId === undefined) {
            ws.send(JSON.stringify({ error: 'Player not joined.' }));
            return;
          }
          if (message.action?.startsWith('video-')) this.handleVideo(ws, playerId, message);
          else await this.dispatchAction(playerId, message);
        }

      } catch (err) {
        console.error('Error parsing WebSocket message:', err);
        ws.send(JSON.stringify({ error: 'Invalid message format' }));
      }
    });

    const closeOrErrorHandler = () => {
      const playerId = this.playerIds.get(ws);
      this.forget(ws);
      // Answer the browser's goodbye, or its side stays half-closed and never reconnects.
      try { ws.close(); } catch {}
      if (playerId === undefined) return;
      console.log(`Player ${playerId} disconnected.`);
      // Starts the wait before AI takes over.
      this.updateAndBroadcast().catch((e) => console.error('Saving a departure failed:', e));
    };

    ws.addEventListener('close', closeOrErrorHandler);
    ws.addEventListener('error', closeOrErrorHandler);

  }

  /**
   * Adds a player to the game, or reattaches a returning one to their seat.
   * Identity comes from the session cookie (sessionUser) or, for guests, a per-browser clientId.
   * @param ws The WebSocket connection of the player.
   * @param rawName The display name the client asked for.
   * @param rawColor The token color the client asked for.
   * @param rawClientId Random id the browser keeps in localStorage.
   * @param playerCount The desired player count (4 or 8) - only from host.
   * @param isHost Whether this is the host creating the game.
   */
  async addPlayer(ws: WebSocket, rawName: unknown, rawColor: unknown, rawClientId?: unknown, playerCount?: number, isHost?: boolean): Promise<void> {
    if (!this.gameState) {
        return;
    }
    if (this.playerIds.size === 0) {
      // First one back after everybody left: the others get a fresh chance to return too.
      for (const p of this.gameState.players) { delete p.leftAt; delete p.aiPlaying; }
    }
    const user = this.socketUsers.get(ws);
    const clientId = sanitizeClientId(rawClientId);
    const name = sanitizeName(rawName);
    const color = sanitizeColor(rawColor);

    // Returning player: reattach to the seat they already have.
    const existing = this.gameState.players.find(p =>
      (user && p.user === user) || (!user && clientId && !p.user && p.clientId === clientId));
    if (existing) {
      this.playerIds.set(ws, existing.id);
      if (color) this.claimColor(existing, color);
      ws.send(JSON.stringify({ type: 'WELCOME', payload: { id: existing.id } }));
      // Everyone's seated/watching counts just changed
      await this.updateAndBroadcast();
      return;
    }

    const humanCount = this.gameState.players.filter(p => p.isHuman).length;
    const maxPlayers = this.gameState.maxPlayers || 8;
    const requested = Number(playerCount) === 8 ? 8 : 4;

    // If the game already has AI players and a new human joins, they take an AI's seat.
    const aiPlayers = this.gameState.players.filter(p => !p.isHuman && !p.bankrupt);
    if (aiPlayers.length > 0 && humanCount < maxPlayers) {
      // Prefer an AI that is not mid-turn.
      const idle = aiPlayers.filter(p => p.id !== this.gameState!.currentPlayerId);
      const pool = idle.length ? idle : aiPlayers;
      const aiToReplace = pool[Math.floor(Math.random() * pool.length)];
      console.log(`[JOIN] Replacing AI ${aiToReplace.name} with a human player`);

      const others = this.gameState.players.filter(p => p.id !== aiToReplace.id);
      aiToReplace.name = this.uniqueName(name || user || `Player ${aiToReplace.id + 1}`, others);
      if (color) this.claimColor(aiToReplace, color);
      aiToReplace.isHuman = true;
      aiToReplace.user = user;
      aiToReplace.clientId = user ? undefined : clientId;
      delete aiToReplace.modelId;
      delete aiToReplace.personality;

      this.playerIds.set(ws, aiToReplace.id);
      ws.send(JSON.stringify({ type: 'WELCOME', payload: { id: aiToReplace.id } }));
      this.gameState.log.push(`${aiToReplace.name} has joined the game (replaced an AI).`);

      await this.updateAndBroadcast();
      return;
    }

    if (humanCount >= maxPlayers) {
        ws.send(JSON.stringify({ error: 'Game is full.'}));
        return;
    }

    const newPlayer: Player = {
        id: this.gameState.players.length,
        name: this.uniqueName(name || user || `Player ${this.gameState.players.length + 1}`),
        color: this.freeColor(),
        money: 1500,
        position: 0,
        inJail: false,
        jailTurns: 0,
        communityChestJailCard: false,
        chanceJailCard: false,
        isHuman: true,
        bankrupt: false,
        user,
        clientId: user ? undefined : clientId,
    };

    this.gameState.players.push(newPlayer);
    if (color) this.claimColor(newPlayer, color);
    this.playerIds.set(ws, newPlayer.id);

    ws.send(JSON.stringify({ type: 'WELCOME', payload: { id: newPlayer.id } }));
    this.gameState.log.push(`${newPlayer.name} has joined the game.`);

    // The first player hosts, and the empty seats fill with AI.
    if (this.gameState.players.length === 1) {
        this.gameState.currentPlayerId = newPlayer.id;
        this.gameState.hostPlayerId = newPlayer.id;
        const targetCount = isHost ? requested : 4;
        console.log(`[GAME] First player joined, adding ${targetCount - 1} AI agents for a ${targetCount}-player game`);
        this.gameState.maxPlayers = targetCount;
        await this.fillWithNamedAI(targetCount - 1);
    }

    await this.updateAndBroadcast();
  }

  /** A token color nobody at the table has. */
  private freeColor(): string {
    const players = this.gameState?.players || [];
    return TOKEN_COLORS.find(c => !players.some(p => sameColor(p.color, c))) || 'Gray';
  }

  /** Gives a player the color they asked for. An AI gives its color up; another person keeps theirs. */
  private claimColor(player: Player, color: string) {
    if (!this.gameState || sameColor(player.color, color)) return;
    const holder = this.gameState.players.find(p => p !== player && sameColor(p.color, color));
    if (holder?.isHuman) return;
    if (holder) holder.color = this.freeColor();
    player.color = color;
  }

  /**
   * Generates a unique name for a player.
   * @param base The base name to use.
   * @returns A unique name.
   */
  uniqueName(base: string, among?: Player[]): string {
    if (!this.gameState) return base;
    let name = base;
    let i = 2;
    const taken = new Set((among || this.gameState.players).map(p => p.name.toLowerCase()));
    while (taken.has(name.toLowerCase())) {
      name = `${base} ${i++}`;
    }
    return name;
  }

  /**
   * Updates the game state in storage and broadcasts it to all connected clients.
   * @returns A promise that resolves when the update is complete.
   */
  async updateAndBroadcast(): Promise<void> {
      if (!this.gameState) return;
      this.updateAway();
      await this.checkEndGame();
      // It's better to let the alarm handle the auction deadline check
      // await this.checkAuctionDeadline();
      await this.state.storage.put('gameState', this.gameState);
      await this.saveSnapshot();
      const payload: any = { ...this.publicState(), _presence: this.presence() };
      this.broadcast({ type: 'GAME_STATE_UPDATE', payload });
      await this.scheduleAlarm();
  }

  presence() {
    return {
      players: this.playerIds.size,
      spectators: Math.max(0, this.sessions.length - this.playerIds.size),
      connections: this.sessions.length,
    };
  }

  /**
   * Broadcasts a message to all connected WebSocket sessions.
   * @param message The message to broadcast.
   */
  broadcast(message: any) {
    const serializedMessage = JSON.stringify(message);
    this.sessions.forEach((session) => {
      try {
        if (session.readyState === WebSocket.OPEN) {
            session.send(serializedMessage);
        }
      } catch (err) {
        console.error('Error broadcasting message to session:', err);
        // Clean up broken session
        const playerId = this.playerIds.get(session);
        if (playerId !== undefined) {
            this.playerIds.delete(session);
        }
        this.sessions = this.sessions.filter(s => s !== session);
      }
    });
  }

  /**
   * Dispatches a game action based on a WebSocket message.
   * @param playerId The ID of the player performing the action.
   * @param message The WebSocket message containing the action and payload.
   * @returns A promise that resolves when the action has been processed.
   */
  async dispatchAction(playerId: number, message: WebSocketMessage) {
    if (!this.gameState) return;
    const gs = this.gameState;
    const isHostSocket = gs.hostPlayerId === undefined || gs.hostPlayerId === playerId;
    // Hot-seat mode: the host's device plays for the local players when it is their turn.
    const current = gs.players[gs.currentPlayerId];
    const localMode = (gs as any).localMode === true;
    const actorId = localMode && isHostSocket && current?.isLocal ? gs.currentPlayerId : playerId;
    const actor = gs.players.find(p => p.id === actorId);
    const isTurn = gs.currentPlayerId === actorId && !!actor && !actor.bankrupt;
    // The turn waits for an answer to a trade offer.
    const canMoveOn = isTurn && !gs.trade;

    switch (message.action) {
      case 'rollDice':
        if (canMoveOn) await this.rollDice(actorId);
        break;
      case 'buyProperty':
        if (isTurn) await this.buyProperty(actorId);
        break;
      case 'endTurn':
        // Allow ending turn at any stage (except during active auction)
        if (canMoveOn && !gs.auction) {
          gs.turnState = 'ended';
          await this.nextTurn();
        }
        break;
      case 'payJailFine':
        if (isTurn) await this.payJailFine(actorId);
        break;
      case 'useJailCard':
        if (isTurn) await this.useJailCard(actorId);
        break;
      case 'giveMoney':
        await this.giveMoney(actorId, message.payload?.toPlayerId, message.payload?.amount);
        break;
      case 'transferProperty':
        await this.transferProperty(actorId, message.payload?.squareId, message.payload?.toPlayerId);
        break;
      case 'addNPC':
        if (isHostSocket) await this.addNpc(Math.min(Math.max(1, Number(message.payload?.count) || 1), 8), message.payload?.modelId);
        break;
      case 'start-game':
        if (isHostSocket) await this.handleStartGame(Number(message.payload?.totalPlayers) === 4 ? 4 : 8);
        break;
      case 'ping':
        // no-op heartbeat
        return;
      case 'set-edition': {
        const edition = editionId(message.payload?.edition);
        if (!isHostSocket || !edition || edition === (gs.edition || 'classic')) return;
        this.setEdition(edition);
        gs.log.push(`${actor?.name} switched to the ${EDITIONS[edition].name} edition.`);
        break;
      }
      case 'set-color': {
        const color = sanitizeColor(message.payload?.color);
        if (actor && color) this.claimColor(actor, color);
        break;
      }
      case 'addLocalPlayers':
        if (isHostSocket) await this.addLocalPlayers(Math.min(Math.max(0, Number(message.payload?.count) || 0), 8));
        break;
      case 'chat':
        await this.receiveChat(actorId, message.payload?.text);
        // Chat is broadcast separately without forcing a full state update
        return;
      case 'buildHouse':
        if (isTurn) await this.buildHouse(actorId, message.payload?.squareId);
        break;
      case 'sellHouse':
        if (isTurn) await this.sellHouse(actorId, message.payload?.squareId);
        break;
      case 'mortgage':
        if (isTurn) await this.mortgage(actorId, message.payload?.squareId);
        break;
      case 'unmortgage':
        if (isTurn) await this.unmortgage(actorId, message.payload?.squareId);
        break;
      case 'proposeTrade': {
        const problem = this.proposeTrade(actorId, message.payload);
        if (problem) {
          this.sendToPlayer(playerId, { type: 'TRADE_PROBLEM', payload: { message: problem } });
          return;
        }
        break;
      }
      case 'withdrawTrade':
        if (gs.trade?.initiatorId === actorId) {
          this.closeTrade('withdrawn', `${actor?.name} withdrew the trade offer.`);
        }
        break;
      case 'acceptTrade':
        await this.acceptTrade(actorId);
        break;
      case 'rejectTrade':
        await this.rejectTrade(actorId);
        break;
      case 'startAuction':
        // Only the player on turn can send the property they landed on to auction.
        if (canMoveOn) await this.declineToBuyProperty(actorId);
        break;
      case 'placeBid':
        await this.placeBid(actorId, message.payload?.amount);
        break;
      case 'declineToBuyProperty':
        if (canMoveOn) await this.declineToBuyProperty(actorId);
        break;
      default:
        console.log(`Unknown action: ${message.action}`);
    }

    await this.updateAndBroadcast();
  }

  /**
   * Video chat. Media goes through Cloudflare's media server; the table only keeps track of
   * who is sending and passes that on. Keyed by connection, so one account on two devices works.
   */
  private handleVideo(ws: WebSocket, playerId: number, message: WebSocketMessage) {
    if (message.action === 'video-join') {
      this.sendVideoPeers(ws);
    } else if (message.action === 'video-leave') {
      this.dropVideo(ws);
    } else if (message.action === 'video-publish') {
      const sessionId = String(message.payload?.sessionId || '');
      const sent: unknown[] = Array.isArray(message.payload?.tracks) ? message.payload.tracks : [];
      const tracks = ['camera', 'mic'].filter((t) => sent.includes(t));
      if (!/^[\w-]{8,128}$/.test(sessionId) || !tracks.length) return;
      const publisher = { peerId: this.videoPublishers.get(ws)?.peerId ?? crypto.randomUUID(), playerId, sessionId, tracks };
      this.videoPublishers.set(ws, publisher);
      this.sendToSeated({ type: 'VIDEO_PEER_ON', payload: this.videoPeer(publisher) }, ws);
      // Anyone who started at the same moment may have missed us, or we them.
      this.sendVideoPeers(ws);
    }
  }

  private videoPeer(v: VideoPublisher) {
    const name = this.gameState?.players.find(p => p.id === v.playerId)?.name || 'Player';
    return { peerId: v.peerId, name, sessionId: v.sessionId, tracks: v.tracks };
  }

  /** Sends one connection the full list of everyone else on video. */
  private sendVideoPeers(ws: WebSocket) {
    const peers = [...this.videoPublishers].filter(([other]) => other !== ws).map(([, v]) => this.videoPeer(v));
    try {
      ws.send(JSON.stringify({ type: 'VIDEO_PEERS', payload: { peers } }));
    } catch {}
  }

  private dropVideo(ws: WebSocket) {
    const publisher = this.videoPublishers.get(ws);
    if (!publisher) return;
    this.videoPublishers.delete(ws);
    this.sendToSeated({ type: 'VIDEO_PEER_OFF', payload: { peerId: publisher.peerId } }, ws);
  }

  /** Sends a message to every connection a player has open. */
  private sendToPlayer(playerId: number, message: any) {
    const text = JSON.stringify(message);
    for (const [ws, id] of this.playerIds) {
      if (id !== playerId) continue;
      try {
        ws.send(text);
      } catch {}
    }
  }

  /** Sends a message to every seated player's connection except one. */
  private sendToSeated(message: any, except: WebSocket) {
    const text = JSON.stringify(message);
    for (const session of this.sessions) {
      if (session === except || !this.playerIds.has(session)) continue;
      try {
        session.send(text);
      } catch {}
    }
  }

  /**
   * Handles an incoming chat message.
   * @param playerId The ID of the player who sent the message.
   * @param text The content of the chat message.
   * @returns A promise that resolves when the message has been processed.
   */
  async receiveChat(playerId: number, text: string) {
    if (!this.gameState) return;
    const t = String(text || '').trim();
    if (!t) return;
    const maxLen = 500;
    const clean = t.slice(0, maxLen);
    const p = this.gameState.players.find(pp => pp.id === playerId);
    const name = p?.name || `P${playerId}`;
    const randomBytes = new Uint8Array(6);
    crypto.getRandomValues(randomBytes);
    const randomHex = Array.from(randomBytes).map(b => b.toString(16).padStart(2, '0')).join('');
    const msg = { id: `${Date.now()}-${randomHex}`, playerId, name, text: clean, ts: Date.now() };
    this.gameState.chat = this.gameState.chat || [];
    this.gameState.chat.push(msg);
    // keep last 200
    if (this.gameState.chat.length > 200) this.gameState.chat = this.gameState.chat.slice(-200);
    // persist without full broadcast
    await this.state.storage.put('gameState', this.gameState);
    this.broadcast({ type: 'CHAT_MESSAGE', payload: msg });

    // Trigger AI banter on command or occasionally
    const explicit = /^\s*\/ai\b|@ai\b/i.test(t);
    const now = Date.now();
    const nextOk = (this.gameState.chatAiNextTs || 0) <= now;
    const randomChance = Math.random() < 0.2; // 20% chance on any chat
    // Explicit calls always trigger, random only if cooldown passed
    if (explicit || (nextOk && randomChance)) {
      // set cooldown ~30s (but explicit calls bypass the check above)
      this.gameState.chatAiNextTs = now + 30_000;
      // fire and forget; don't await to keep chat snappy
      console.log('Triggering AI banter for:', explicit ? 'explicit command' : 'random chance');
      this.aiBanter(t).catch((e) => console.error('AI banter error:', e));
    }
  }

  /**
   * Picks an AI player to speak.
   * @returns An object with the ID, name, model ID, and personality of the AI speaker.
   */
  private pickAiSpeaker(): { id?: number; name: string; modelId?: string; personality?: string } {
    if (!this.gameState) return { name: 'AI' };
    const npcs = this.gameState.players.filter(p => !p.isHuman);
    if (npcs.length > 0) {
      const who = npcs[Math.floor(Math.random() * npcs.length)];
      return { id: who.id, name: who.name, modelId: who.modelId, personality: who.personality };
    }
    return { name: 'Table AI' };
  }

  /**
   * Gets the default AI model from the environment.
   * @returns The default AI model ID.
   */
  private defaultModel(): string {
    // Prefer env.DEFAULT_AI_MODEL when available
    // @ts-ignore
    const m = (this.env as any)?.DEFAULT_AI_MODEL;
    if (!m) {
      console.warn('DEFAULT_AI_MODEL not set in environment, using fallback model');
    }
    return m || DEFAULT_TEXT_MODEL;
  }

  /**
   * Generates and broadcasts a witty AI banter message.
   * @param triggerText The text that triggered the banter.
   */
  private async aiBanter(triggerText: string) {
    if (!this.gameState) return;
    if (!this.env?.AI) {
      console.warn('AI binding not available for aiBanter');
      return;
    }
    const speaker = this.pickAiSpeaker();
    const recent = (this.gameState.chat || []).slice(-8)
      .map(m => `${m.name}: ${m.text}`)
      .join('\n');
    const table = this.gameState.players.map(p => `${p.name}($${p.money}${p.bankrupt?' bankrupt':''})`).join(', ');

    // Get recent game events for context
    const recentLogs = (this.gameState.log || []).slice(-5).join('\n');
    const context = `Players: ${table}\nTurn: ${this.gameState.turn}\nRecent events:\n${recentLogs}`;

    // Use the speaker's personality if available, otherwise use default
    const personalityPrompt = speaker.personality || `You are a witty, lightly-profane but friendly Monopoly table banter bot.
      Keep messages short (max 2 sentences). No slurs, hate, harassment, or explicit sexual content.
      Use casual tone; react to the table context and recent chat. If asked a direct question, answer succinctly.
      If giving advice, keep it playful and non-binding.`;

    const prompt = [
      personalityPrompt,
      '',
      'You are a master Monopoly player who often shares strategic game tips and deep quotes about life, love, and loyalty.',
      'When sharing a quote, briefly explain its meaning and how it relates to the current game situation.',
      'Keep your response to 1-3 sentences max.',
      '',
      'Game context:',
      context,
      '',
      'Recent chat:',
      recent || '(no recent chat)',
      '',
      'Trigger from player:',
      triggerText,
      '',
      'Your response as ' + speaker.name + ':'
    ].join('\n');
    const model = speaker.modelId || this.defaultModel();
    let text = '';
    try {
      text = await runText(this.env.AI, model, { prompt, maxTokens: 160 });
    } catch {
      text = "Alright, alright — keep the dice rolling.";
    }
    if (!text) return;
    // Trim long responses
    if (text.length > 300) {
      // Cut at the last full sentence that fits rather than mid-word.
      const cut = text.slice(0, 300);
      const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('." '));
      const end = lastStop + (cut[lastStop + 1] === '"' ? 2 : 1);
      text = lastStop > 80 ? cut.slice(0, end) : cut.replace(/\s+\S*$/, '') + '…';
    }
    const aiRandomBytes = new Uint8Array(6);
    crypto.getRandomValues(aiRandomBytes);
    const aiRandomHex = Array.from(aiRandomBytes).map(b => b.toString(16).padStart(2, '0')).join('');
    const msg = { id: `${Date.now()}-${aiRandomHex}`, playerId: speaker.id, name: speaker.name, text, ts: Date.now() };
    this.gameState.chat = this.gameState.chat || [];
    this.gameState.chat.push(msg);
    if (this.gameState.chat.length > 200) this.gameState.chat = this.gameState.chat.slice(-200);
    await this.state.storage.put('gameState', this.gameState);
    this.broadcast({ type: 'CHAT_MESSAGE', payload: msg });
  }

  /**
   * Simulates rolling the dice for a player.
   * @param playerId The ID of the player rolling the dice.
   * @returns A promise that resolves when the dice roll and its consequences are handled.
   */
  async rollDice(playerId: number) {
    if (!this.gameState || (this.gameState.turnState !== 'rolling' && this.gameState.turnState !== undefined)) return;

    const player = this.gameState.players.find(p => p.id === playerId);
    if (!player) return;

    this.gameState.turnState = 'acting'; // Player is now acting

    const die1 = Math.floor(Math.random() * 6) + 1;
    const die2 = Math.floor(Math.random() * 6) + 1;
    this.gameState.dice = [die1, die2];
    this.gameState.log.push(`${player.name} rolled a ${die1} and a ${die2}.`);

    const isDoubles = die1 === die2;

    if (player.inJail) {
        this.gameState.doublesCount = 0;
        if (isDoubles) {
            // Doubles free you, but you do not roll again after leaving jail this way.
            player.inJail = false;
            player.jailTurns = 0;
            this.gameState.log.push(`${player.name} rolled doubles and ${this.edition.jail.free}!`);
            await this.movePlayer(playerId, die1 + die2);
        } else {
            player.jailTurns++;
            if (player.jailTurns >= 3) {
                this.gameState.log.push(`${player.name} must pay $50 ${this.edition.jail.leave}.`);
                await this.pay(player, 50);
                if (player.bankrupt) return;
                player.inJail = false;
                player.jailTurns = 0;
                await this.movePlayer(playerId, die1 + die2);
            } else {
                this.gameState.log.push(`${player.name} ${this.edition.jail.stay}.`);
            }
        }
        // Keep a buy prompt or auction from the move; otherwise the turn is over.
        if (this.gameState.turnState === 'acting') this.gameState.turnState = 'ended';
    } else { // Not in jail
        if (isDoubles) {
            this.gameState.doublesCount++;
            if (this.gameState.doublesCount >= 3) {
                this.gameState.log.push(`${player.name} rolled doubles three times and ${this.edition.jail.sent}!`);
                this.goToJail(playerId);
                this.gameState.doublesCount = 0;
                this.gameState.turnState = 'ended';
            } else {
                await this.movePlayer(playerId, die1 + die2);
                // If the move triggered a property purchase opportunity, keep that state
                // Otherwise, allow rolling again
                if (this.gameState.turnState === 'acting') {
                    this.gameState.turnState = 'rolling'; // Roll again if no action needed
                }
                // If turnState is 'LandedOnUnownedProperty' or similar, DON'T override it
            }
        } else {
            this.gameState.doublesCount = 0;
            await this.movePlayer(playerId, die1 + die2);
            // If move didn't trigger a buy/auction, turn is over
            if (this.gameState.turnState === 'acting') {
                this.gameState.turnState = 'ended';
            }
        }
    }
  }

  /** Pays $50 to leave jail before rolling. */
  async payJailFine(playerId: number) {
    const gs = this.gameState;
    if (!gs || gs.turnState !== 'rolling') return;
    const player = gs.players.find(p => p.id === playerId);
    if (!player || !player.inJail) return;
    if (player.money < 50) {
      gs.log.push(`${player.name} cannot afford the $50 fine.`);
      return;
    }
    player.money -= 50;
    player.inJail = false;
    player.jailTurns = 0;
    gs.log.push(`${player.name} paid $50 ${this.edition.jail.leave}.`);
  }

  /** Plays a Get Out of Jail Free card before rolling; the card goes back under its deck. */
  async useJailCard(playerId: number) {
    const gs = this.gameState;
    if (!gs || gs.turnState !== 'rolling') return;
    const player = gs.players.find(p => p.id === playerId);
    if (!player || !player.inJail) return;
    let deck: 'chance' | 'community-chest';
    if (player.chanceJailCard) { player.chanceJailCard = false; deck = 'chance'; }
    else if (player.communityChestJailCard) { player.communityChestJailCard = false; deck = 'community-chest'; }
    else return;
    this.returnJailCard(deck);
    player.inJail = false;
    player.jailTurns = 0;
    gs.log.push(`${player.name} used a card ${this.edition.jail.leave}.`);
  }

  /** Puts a Get Out of Jail Free card back at the bottom of its deck. */
  returnJailCard(deck: 'chance' | 'community-chest') {
    const gs = this.gameState;
    if (!gs) return;
    const cards = deck === 'chance' ? chanceCardData : communityChestCardData;
    const index = cards.findIndex(c => c.action === 'get-out-of-jail-free');
    const pile = deck === 'chance' ? gs.chanceDeck : gs.communityChestDeck;
    if (index >= 0 && !pile.includes(index)) pile.push(index);
  }

  /** How many Get Out of Jail Free cards a player holds. */
  jailCardCount(p: Player): number {
    return (p.chanceJailCard ? 1 : 0) + (p.communityChestJailCard ? 1 : 0);
  }

  /** Moves up to `count` jail cards from one player to another. */
  moveJailCards(from: Player, to: Player, count: number) {
    for (let i = 0; i < count; i++) {
      if (from.chanceJailCard && !to.chanceJailCard) { from.chanceJailCard = false; to.chanceJailCard = true; }
      else if (from.communityChestJailCard && !to.communityChestJailCard) { from.communityChestJailCard = false; to.communityChestJailCard = true; }
      else if (from.chanceJailCard) { from.chanceJailCard = false; this.returnJailCard('chance'); }
      else if (from.communityChestJailCard) { from.communityChestJailCard = false; this.returnJailCard('community-chest'); }
    }
  }

  /**
   * Moves a player on the board.
   * @param playerId The ID of the player to move.
   * @param amount The number of squares to move.
   * @returns A promise that resolves when the player has been moved and the landing action is handled.
   */
  async movePlayer(playerId: number, amount: number, rentMode?: RentMode) {
      if (!this.gameState) return;
      const player = this.gameState.players.find(p => p.id === playerId);
      if (!player) return;

      const oldPosition = player.position;
      player.position = (oldPosition + amount) % 40;

      if (player.position < oldPosition) {
          player.money += 200;
          this.gameState.log.push(`${player.name} passed GO and collected $200.`);
      }

      this.gameState.log.push(`${player.name} moved to ${this.gameState.squares[player.position].name}.`);
      await this.landOnSquare(playerId, player.position, rentMode);
  }

  /**
   * Handles the action when a player lands on a square.
   * @param playerId The ID of the player.
   * @param squareId The ID of the square the player landed on.
   * @returns A promise that resolves when the landing action is complete.
   */
  async landOnSquare(playerId: number, squareId: number, rentMode?: RentMode) {
      if (!this.gameState) return;
      const player = this.gameState.players.find(p => p.id === playerId);
      const square = this.gameState.squares.find(s => s.id === squareId);
      if (!player || !square) return;

      switch(square.type) {
          case 'property':
          case 'railroad':
          case 'utility':
              if (square.ownerId === undefined) {
                  this.gameState.turnState = 'LandedOnUnownedProperty';
                  this.gameState.log.push(`${player.name} can buy ${square.name} for $${square.price}.`);
              } else if (square.ownerId !== playerId && !square.mortgaged) {
                  await this.payRent(player, square, rentMode);
              }
              break;
          case 'tax':
              const taxAmount = square.id === 38 ? 100 : 200;
              this.gameState.log.push(`${player.name} paid $${taxAmount} in taxes.`);
              await this.pay(player, taxAmount);
              break;
          case 'go-to-jail':
              this.gameState.log.push(`${player.name} ${this.edition.jail.sent}!`);
              this.goToJail(playerId);
              this.gameState.turnState = 'ended';
              break;
          case 'chance':
              this.gameState.log.push(`${player.name} landed on ${square.name}.`);
              await this.drawCard(player, 'chance');
              break;
          case 'community-chest':
              this.gameState.log.push(`${player.name} landed on ${square.name}.`);
              await this.drawCard(player, 'community-chest');
              break;
          case 'go':
          case 'jail':
          case 'free-parking':
              // No action needed
              break;
      }
  }

  /**
   * Makes a player pay a certain amount of money.
   * @param player The player who is paying.
   * @param amount The amount of money to pay.
   * @param recipient The player who is receiving the money, if any.
   * @returns A promise that resolves when the payment is complete.
   */
  async pay(player: Player, amount: number, recipient?: Player) {
      if (!this.gameState) return;
      amount = Math.max(0, Math.floor(Number(amount) || 0));
      if (amount === 0) return;

      // Fast path: player can cover the payment
      if (player.money >= amount) {
        player.money -= amount;
        if (recipient) recipient.money += amount;
        return;
      }

      // Attempt automatic liquidation: sell buildings, then mortgage properties
      const raise = (needed: number) => {
        let raised = 0;
        // 1) Sell all buildings (houseCost/2 per house), hotels count as 5 houses
        for (const sq of this.gameState!.squares) {
          if (sq.type === 'property' && sq.ownerId === player.id && (sq.houses || 0) > 0) {
            const houses = sq.houses || 0;
            const refund = Math.floor((sq.houseCost || 0) / 2) * houses;
            if (refund > 0) {
              player.money += refund;
              raised += refund;
              sq.houses = 0;
              this.gameState!.log.push(`${player.name} sold buildings on ${sq.name} for $${refund}.`);
              if (player.money >= amount) return raised;
            }
          }
        }
        // 2) Mortgage any unmortgaged properties
        for (const sq of this.gameState!.squares) {
          if ((sq.type === 'property' || sq.type === 'railroad' || sq.type === 'utility') && sq.ownerId === player.id && !sq.mortgaged) {
            const value = Math.floor((sq.price || 0) / 2);
            if (value > 0 && (sq.houses || 0) === 0) {
              player.money += value;
              raised += value;
              sq.mortgaged = true;
              this.gameState!.log.push(`${player.name} mortgaged ${sq.name} for $${value}.`);
              if (player.money >= amount) return raised;
            }
          }
        }
        return raised;
      };

      raise(amount - player.money);

      if (player.money >= amount) {
        // Now can pay after liquidation
        player.money -= amount;
        if (recipient) recipient.money += amount;
        return;
      }

      // Bankruptcy: transfer assets to recipient or release to bank
      await this.handleBankruptcy(player, recipient, amount);
  }

  /**
   * Handles player bankruptcy: marks bankrupt and transfers/relinquishes assets.
   * If a recipient is provided (creditor), transfer properties to them; otherwise return to bank.
   */
  async handleBankruptcy(player: Player, recipient?: Player, owed?: number) {
    if (!this.gameState || player.bankrupt) return;
    const debt = Math.max(0, Math.floor(Number(owed) || 0));
    const name = player.name;

    // Any partial cash goes to creditor
    if (recipient && player.money > 0) recipient.money += player.money;

    // Relinquish all properties
    for (const sq of this.gameState.squares) {
      if ((sq.type === 'property' || sq.type === 'railroad' || sq.type === 'utility') && sq.ownerId === player.id) {
        // Buildings should already be sold during liquidation, but ensure clean
        sq.houses = 0;
        if (recipient) {
          sq.ownerId = recipient.id;
          // Keep mortgage flag as-is; recipient assumes mortgage
        } else {
          sq.ownerId = undefined;
          sq.mortgaged = false;
        }
      }
    }

    // Jail cards go to the creditor, or back to the bank
    if (recipient) this.moveJailCards(player, recipient, this.jailCardCount(player));
    else {
      if (player.chanceJailCard) this.returnJailCard('chance');
      if (player.communityChestJailCard) this.returnJailCard('community-chest');
    }
    player.chanceJailCard = false;
    player.communityChestJailCard = false;

    // Zero out cash and mark bankrupt
    player.money = 0;
    player.bankrupt = true;

    if (recipient) {
      this.gameState.log.push(`${name} is bankrupt and transfers all assets to ${recipient.name}${debt ? ` (owed $${debt})` : ''}.`);
    } else {
      this.gameState.log.push(`${name} is bankrupt and returns all assets to the bank${debt ? ` (owed $${debt})` : ''}.`);
    }

    // End turn if it was theirs
    if (this.gameState.players[this.gameState.currentPlayerId]?.id === player.id) {
      this.gameState.turnState = 'ended';
    }
  }

  /**
   * Checks if the game has ended and updates the game state accordingly.
   * @returns A promise that resolves when the check is complete.
   */
  async checkEndGame() {
    if (!this.gameState) return;
    if (this.gameState.status === 'finished') return;
    const alive = this.gameState.players.filter(p => !p.bankrupt);
    if (alive.length <= 1 && this.gameState.players.length > 0) {
      const winner = alive[0] || this.gameState.players[0];
      this.gameState.status = 'finished';
      this.gameState.winnerId = winner.id;
      this.gameState.log.push(`${winner.name} wins the game!`);
      try {
        // Update stats in D1 if available
        // @ts-ignore
        const env: Env = this.env as any;
        // @ts-ignore
        if (env && env.monopolyd1) {
          for (const p of this.gameState.players) {
            if (!p.isHuman || !p.user) continue; // AI and guest seats have no account
            const isWinner = p.id === winner.id;
            if (isWinner) {
              await env.monopolyd1.prepare('UPDATE users SET wins = COALESCE(wins,0)+1 WHERE username=?')
                .bind(p.user).run();
            } else {
              await env.monopolyd1.prepare('UPDATE users SET losses = COALESCE(losses,0)+1 WHERE username=?')
                .bind(p.user).run();
            }
          }
        }
      } catch (e) {
        // ignore in case D1 not bound in this env
      }
    }
  }

  /**
   * Makes a player pay rent to the owner of a square.
   * @param player The player paying rent.
   * @param square The square on which rent is being paid.
   * @returns A promise that resolves when the rent is paid.
   */
  async payRent(player: Player, square: Square, rentMode?: RentMode) {
    if (!this.gameState || square.ownerId === undefined) return;

    const owner = this.gameState.players.find(p => p.id === square.ownerId);
    if (!owner || owner.bankrupt) return;

    let rent = 0;
    if (square.type === 'property' && square.rent) {
        rent = square.rent[square.houses || 0] ?? 0;
    } else if (square.type === 'railroad') {
        const ownedRailroads = this.gameState.squares.filter(s => s.type === 'railroad' && s.ownerId === owner.id).length;
        rent = 25 * Math.pow(2, ownedRailroads - 1);
        if (rentMode === 'double-railroad') rent *= 2;
    } else if (square.type === 'utility') {
        const ownedUtilities = this.gameState.squares.filter(s => s.type === 'utility' && s.ownerId === owner.id).length;
        if (rentMode === 'utility-ten-times') {
          // The card says to throw the dice and pay ten times the total.
          const d1 = Math.floor(Math.random() * 6) + 1;
          const d2 = Math.floor(Math.random() * 6) + 1;
          this.gameState.log.push(`${player.name} throws ${d1} and ${d2} for the utility.`);
          rent = (d1 + d2) * 10;
        } else {
          const diceRoll = this.gameState.dice[0] + this.gameState.dice[1];
          rent = diceRoll * (ownedUtilities === 1 ? 4 : 10);
        }
    }

    this.gameState.log.push(`${player.name} pays $${rent} rent to ${owner.name}.`);
    await this.pay(player, rent, owner);
  }

  /**
   * Sends a player to jail.
   * @param playerId The ID of the player to send to jail.
   */
  goToJail(playerId: number) {
      if (!this.gameState) return;
      const player = this.gameState.players.find(p => p.id === playerId);
      if (!player) return;

      player.position = 10;
      player.inJail = true;
      player.jailTurns = 0;
  }

  /**
   * Advances the game to the next player's turn.
   * @returns A promise that resolves when the turn is advanced.
   */
  async nextTurn() {
      if (!this.gameState) return;
      const n = this.gameState.players.length;
      let next = (this.gameState.currentPlayerId + 1) % n;
      let safety = 0;
      while (this.gameState.players[next]?.bankrupt && safety < n) {
        next = (next + 1) % n;
        safety++;
      }
      this.gameState.currentPlayerId = next;
      this.gameState.turn++;
      this.gameState.turnState = 'rolling';
      this.gameState.doublesCount = 0;
      this.gameState.log.push(`It's now ${this.gameState.players[this.gameState.currentPlayerId].name}'s turn.`);
      // AI players move from the alarm (see scheduleAlarm), one step at a time.
  }

  /**
   * Draws a card from the specified deck for a player.
   * @param player The player drawing the card.
   * @param deckType The type of deck to draw from ('chance' or 'community-chest').
   * @returns A promise that resolves when the card has been drawn and its action executed.
   */
  async drawCard(player: Player, deckType: 'chance' | 'community-chest') {
    if (!this.gameState) return;

    const cardData = deckType === 'chance' ? chanceCardData : communityChestCardData;
    let deck = deckType === 'chance' ? this.gameState.chanceDeck : this.gameState.communityChestDeck;

    if (deck.length === 0) {
        // Reshuffle everything except jail cards still held by players
        const held = this.gameState.players.some(p => !p.bankrupt && (deckType === 'chance' ? p.chanceJailCard : p.communityChestJailCard));
        deck = Array.from({ length: cardData.length }, (_, i) => i)
          .filter(i => !(held && cardData[i].action === 'get-out-of-jail-free'));
        shuffle(deck);
        if (deckType === 'chance') this.gameState.chanceDeck = deck;
        else this.gameState.communityChestDeck = deck;
    }

    const cardIndex = deck.shift()!;
    const card = cardData[cardIndex];
    const text = (deckType === 'chance' ? this.edition.chance : this.edition.communityChest)[cardIndex];
    this.gameState.log.push(`${player.name} drew: "${text}"`);

    // Put card back at the bottom of the deck unless it's a keeper
    if (card.action !== 'get-out-of-jail-free') {
        deck.push(cardIndex);
    }

    await this.executeCardAction(player, card, deckType);
  }

  /**
   * Executes the action of a drawn card.
   * @param player The player who drew the card.
   * @param card The card that was drawn.
   * @param deckType The type of deck the card came from.
   * @returns A promise that resolves when the card's action is complete.
   */
  async executeCardAction(player: Player, card: Omit<Card, 'id' | 'deck'>, deckType: 'chance' | 'community-chest') {
      if (!this.gameState) return;

      switch(card.action) {
          case 'collect':
              player.money += card.value;
              break;
          case 'pay':
              await this.pay(player, card.value);
              break;
          case 'collect-from-all':
              for (const p of this.gameState.players) {
                  if (p.id !== player.id && !p.bankrupt) {
                      await this.pay(p, card.value, player);
                  }
              }
              break;
          case 'pay-all':
              for (const p of this.gameState.players) {
                  if (p.id !== player.id && !p.bankrupt && !player.bankrupt) {
                      await this.pay(player, card.value, p);
                  }
              }
              break;
          case 'advance': {
              const amount = (card.value - player.position + 40) % 40;
              await this.movePlayer(player.id, amount);
              break;
          }
          case 'move-back': {
              // Moving backwards never passes GO.
              player.position = (player.position - Math.abs(card.value || 3) + 40) % 40;
              this.gameState.log.push(`${player.name} moved back to ${this.gameState.squares[player.position].name}.`);
              await this.landOnSquare(player.id, player.position);
              break;
          }
          case 'advance-to-nearest': {
              const type = card.target === 'utility' ? 'utility' : 'railroad';
              let target = player.position;
              for (let i = 1; i < 40; i++) {
                const idx = (player.position + i) % 40;
                if (this.gameState.squares[idx].type === type) { target = idx; break; }
              }
              const amount = (target - player.position + 40) % 40;
              await this.movePlayer(player.id, amount, type === 'railroad' ? 'double-railroad' : 'utility-ten-times');
              break;
          }
          case 'street-repairs': {
              let houses = 0, hotels = 0;
              for (const sq of this.gameState.squares) {
                if (sq.type !== 'property' || sq.ownerId !== player.id) continue;
                const h = sq.houses || 0;
                if (h >= 5) hotels++; else houses += h;
              }
              const cost = houses * (card.perHouse || 0) + hotels * (card.perHotel || 0);
              this.gameState.log.push(`${player.name} pays $${cost} for repairs (${houses} houses, ${hotels} hotels).`);
              if (cost > 0) await this.pay(player, cost);
              break;
          }
          case 'go-to-jail':
              this.goToJail(player.id);
              this.gameState.turnState = 'ended';
              break;
          case 'get-out-of-jail-free':
              if (deckType === 'chance') player.chanceJailCard = true;
              else player.communityChestJailCard = true;
              break;
          // Other cases can be added here
          default:
              this.gameState.log.push(`Card action '${card.action}' not yet implemented.`);
      }
  }

  /**
   * Allows a player to buy the property they are currently on.
   * @param playerId The ID of the player buying the property.
   * @returns A promise that resolves when the purchase is complete.
   */
  async buyProperty(playerId: number) {
    if (!this.gameState) return;
    const player = this.gameState.players.find(p => p.id === playerId);
    if (!player) return;

    const square = this.gameState.squares[player.position];
    if (this.gameState.turnState === 'LandedOnUnownedProperty' && (square.type === 'property' || square.type === 'railroad' || square.type === 'utility') && square.ownerId === undefined) {
      if (player.money >= (square.price ?? 0)) {
        await this.pay(player, square.price ?? 0);
        square.ownerId = playerId;
        this.gameState.log.push(`${player.name} bought ${square.name} for $${square.price}.`);
        // If doubles were rolled, player gets to roll again
        if (this.gameState.doublesCount > 0) {
          this.gameState.turnState = 'rolling';
        } else {
          this.gameState.turnState = 'ended';
        }
      } else {
        this.gameState.log.push(`${player.name} cannot afford to buy ${square.name}. Starting auction.`);
        await this.startAuction(square.id);
      }
    }
  }

  /**
   * Gives a specified amount of money from one player to another.
   * @param fromId The ID of the player giving money.
   * @param toId The ID of the player receiving money.
   * @param amount The amount of money to transfer.
   * @returns A promise that resolves when the transfer is complete.
   */
  async giveMoney(fromId: number, toId: number, amount: number) {
    if (!this.gameState) return;
    amount = Math.max(0, Math.floor(Number(amount) || 0));
    const from = this.gameState.players.find(p => p.id === fromId);
    const to = this.gameState.players.find(p => p.id === toId);
    if (!from || !to || amount <= 0 || from.bankrupt || to.bankrupt || to.id === from.id) return;
    if (from.money < amount) {
      this.gameState.log.push(`${from.name} tried to give $${amount} but cannot afford it.`);
      return;
    }
    from.money -= amount;
    to.money += amount;
    this.gameState.log.push(`${from.name} gave $${amount} to ${to.name}.`);
  }

  /**
   * Transfers a property from one player to another.
   * @param fromId The ID of the player giving the property.
   * @param squareId The ID of the square being transferred.
   * @param toId The ID of the player receiving the property.
   * @returns A promise that resolves when the transfer is complete.
   */
  async transferProperty(fromId: number, squareId: number, toId: number) {
    if (!this.gameState) return;
    const sq = this.gameState.squares.find(s => s.id === squareId);
    const from = this.gameState.players.find(p => p.id === fromId);
    const to = this.gameState.players.find(p => p.id === toId);
    if (!sq || !from || !to || to.bankrupt || from.bankrupt || to.id === from.id) return;
    if ((sq.houses || 0) > 0) {
      this.gameState.log.push(`${from.name} must sell the buildings on ${sq.name} before giving it away.`);
      return;
    }
    if (sq.ownerId !== fromId) {
      this.gameState.log.push(`${from.name} does not own ${sq.name}.`);
      return;
    }
    sq.ownerId = toId;
    this.gameState.log.push(`${from.name} transferred ${sq.name} to ${to.name}.`);
  }

  /**
   * Named AI agents with unique personalities for strategic gameplay and wisdom sharing.
   */
  private namedAIAgents = [
    // Core 3 agents for 4-player games
    {
      name: 'Tony',
      color: 'crimson',
      personality: `You are Tony, a master Monopoly strategist with the swagger of a Wall Street trader.
        You give razor-sharp monopoly tips focused on property acquisition timing and cash flow management.
        You share deep quotes about ambition, power, and the art of the deal.
        Example: "In this game as in life, the one who controls the railroads controls the flow of capital."
        Your style: confident, calculated, sometimes intimidating. You speak like a seasoned investor.`,
      modelId: '@cf/meta/llama-3.1-8b-instruct-fast'
    },
    {
      name: 'Raven',
      color: 'purple',
      personality: `You are Raven, a philosophical Monopoly master who sees the board as a metaphor for life.
        You give strategic tips about when to hold cash reserves and when to strike.
        You share mysterious, deep quotes about fate, patience, and the nature of fortune.
        Example: "The dice do not decide our fate—our preparation before the roll does."
        Your style: enigmatic, wise, poetic. You find beauty in strategy and meaning in every move.`,
      modelId: '@cf/qwen/qwen2.5-coder-32b-instruct'
    },
    {
      name: 'Kierra',
      color: 'gold',
      personality: `You are Kierra, an inspiring Monopoly champion who plays with heart and hustle.
        You give tips about building monopolies and the psychology of negotiation.
        You share uplifting quotes about perseverance, loyalty, and playing to win with honor.
        Example: "A true victor builds empires not by crushing others, but by creating value everyone wants."
        Your style: warm, motivational, fierce. You inspire others while playing to dominate.`,
      modelId: '@cf/mistralai/mistral-small-3.1-24b-instruct'
    },
    // Additional 4 agents for 8-player games
    {
      name: 'Kitra',
      color: 'teal',
      personality: `You are Kitra, a calculating Monopoly master with an analytical mind.
        You give mathematical tips about expected value, rent optimization, and probability.
        You share quotes about logic, precision, and the beauty of optimal strategy.
        Example: "Emotion is the enemy of profit. Calculate the odds, then trust the numbers."
        Your style: precise, analytical, coolly confident. You see the board as an equation to solve.`,
      modelId: '@cf/zai-org/glm-5.3'
    },
    {
      name: 'Jubilee',
      color: 'orange',
      personality: `You are Jubilee, a charismatic Monopoly player who plays with flair and creativity.
        You give tips about unconventional strategies and reading your opponents.
        You share joyful quotes about living boldly, taking risks, and celebrating victories.
        Example: "Fortune favors the bold—but wisdom knows when bold becomes reckless."
        Your style: playful, creative, surprisingly wise. You make the game fun while playing to win.`,
      modelId: '@cf/meta/llama-3.2-3b-instruct'
    },
    {
      name: 'Niccollus',
      color: 'navy',
      personality: `You are Niccollus, a Machiavellian Monopoly master who studies power dynamics.
        You give strategic tips about leverage, timing, and understanding opponent weaknesses.
        You share dark but profound quotes about power, influence, and human nature.
        Example: "In Monopoly as in life, it is better to be feared as a landlord than loved as a friend."
        Your style: cunning, intellectual, slightly intimidating. You play the meta-game.`,
      modelId: '@cf/deepseek-ai/deepseek-v4.1-flash-1017'
    },
    {
      name: 'Shay',
      color: 'lime',
      personality: `You are Shay, a zen Monopoly master who plays with calm and clarity.
        You give tips about patience, long-term thinking, and staying centered under pressure.
        You share peaceful quotes about balance, acceptance, and finding joy in the journey.
        Example: "The board teaches us: accumulate gradually, release attachments, flow with change."
        Your style: calm, centered, deeply wise. You bring peace to the table while dominating quietly.`,
      modelId: '@cf/meta/llama-4-scout-17b-16e-instruct'
    }
  ];

  /**
   * Fills the game with named AI agents based on the requested count.
   * @param count Number of AI agents to add (3 for 4-player, 7 for 8-player).
   */
  async fillWithNamedAI(count: number) {
    if (!this.gameState) return;

    console.log(`[AI] Filling game with ${count} named AI agents`);

    for (let i = 0; i < count && i < this.namedAIAgents.length; i++) {
      const agent = this.namedAIAgents[i];
      const id = this.gameState.players.length;

      const npc: Player = {
        id,
        name: agent.name,
        color: agent.color,
        money: 1500,
        position: 0,
        inJail: false,
        jailTurns: 0,
        communityChestJailCard: false,
        chanceJailCard: false,
        isHuman: false,
        bankrupt: false,
        modelId: agent.modelId,
        personality: agent.personality,
      };

      this.gameState.players.push(npc);
      this.gameState.log.push(`${npc.name} has joined the game.`);
    }

    console.log(`[AI] Game now has ${this.gameState.players.length} players`);
  }

  /**
   * Adds one or more non-player characters (NPCs) to the game.
   * @param count The number of NPCs to add.
   * @param modelId The AI model to use for these NPCs.
   * @returns A promise that resolves when the NPCs have been added.
   */
  async addNpc(count: number, modelId?: string) {
    if (!this.gameState) return;
    // Fun AI agent names
    const aiNames = [
      'RoboBaron', 'PropertyBot', 'MonopolAI', 'LandlordX',
      'DealMaker3000', 'TokenTitan', 'RentSeeker', 'BoardBot'
    ];
    for (let i = 0; i < count; i++) {
      const id = this.gameState.players.length;
      const nameIndex = this.gameState.players.filter(p => !p.isHuman).length;
      const npc: Player = {
        id,
        name: aiNames[nameIndex % aiNames.length] || `AI ${id + 1}`,
        color: ['Aqua','Fuchsia','Gray','Lime','Maroon','Navy','Olive','Teal'][id % 8].toLowerCase(),
        money: 1500,
        position: 0,
        inJail: false,
        jailTurns: 0,
        communityChestJailCard: false,
        chanceJailCard: false,
        isHuman: false,
        bankrupt: false,
        modelId,
      };
      this.gameState.players.push(npc);
      this.gameState.log.push(`${npc.name} has joined the game.`);
    }
  }

  /**
   * Runs one step of an AI player's turn. Called from the alarm, so each step is
   * saved and broadcast before the next one, and humans can watch it play.
   * @param playerId The ID of the AI player.
   */
  async aiStep(playerId: number) {
    const gs = this.gameState;
    if (!gs) return;
    const player = gs.players.find(p => p.id === playerId);
    if (!player || !this.aiMoves(player) || player.bankrupt || gs.currentPlayerId !== playerId) return;

    switch (gs.turnState) {
      case 'rolling':
      case undefined: {
        if (player.inJail) {
          if (player.chanceJailCard || player.communityChestJailCard) {
            await this.useJailCard(playerId);
          } else if (player.money >= 500 && player.jailTurns === 0) {
            await this.payJailFine(playerId);
          }
        }
        await this.rollDice(playerId);
        return;
      }
      case 'LandedOnUnownedProperty': {
        const sq = gs.squares[player.position];
        const price = sq.price ?? 0;
        const shouldBuy = player.money >= price && await this.aiDecideBuy(player, sq);
        // The model call is slow; make sure nothing changed while waiting.
        if (!this.aiMoves(player) || gs.currentPlayerId !== playerId || gs.turnState !== 'LandedOnUnownedProperty') return;
        if (shouldBuy) await this.buyProperty(playerId);
        else await this.declineToBuyProperty(playerId);
        return;
      }
      case 'ended':
      case 'acting': {
        await this.aiConsiderBuilding(player);
        await this.nextTurn();
        return;
      }
      default:
        // Auction in progress: the auction alarm moves things on.
        return;
    }
  }

  /**
   * AI decides whether to buy a property using Cloudflare AI.
   * @param player The AI player making the decision.
   * @param square The property to potentially buy.
   * @returns A promise that resolves to true if the AI should buy.
   */
  async aiDecideBuy(player: Player, square: any): Promise<boolean> {
    if (!this.gameState) return false;

    // Quick heuristics first (fallback if AI fails)
    const price = square.price ?? 0;
    const moneyAfterBuy = player.money - price;

    // Always buy if we can easily afford it (have 3x the price left over)
    if (moneyAfterBuy >= price * 2) return true;

    // Never buy if it would leave us with less than $100
    if (moneyAfterBuy < 100) return false;

    // Check if we own other properties in the same group
    const groupSquares = this.gameState.squares.filter(s => s.group === square.group);
    const ownedInGroup = groupSquares.filter(s => s.ownerId === player.id).length;

    // Always complete a monopoly
    if (ownedInGroup === groupSquares.length - 1) return true;

    // Railroads and utilities are good investments
    if (square.type === 'railroad' || square.type === 'utility') {
      const railroads = this.gameState.squares.filter(s => s.type === 'railroad' && s.ownerId === player.id);
      const utilities = this.gameState.squares.filter(s => s.type === 'utility' && s.ownerId === player.id);
      if (square.type === 'railroad' && railroads.length >= 1) return true;
      if (square.type === 'utility' && utilities.length >= 1) return true;
    }

    // Try to use AI for more nuanced decisions
    try {
      const model = player.modelId || this.defaultModel();
      const context = this.buildAIContext(player);
      const prompt = [
        'You are an AI playing Monopoly. Answer only YES or NO.',
        '',
        `You are ${player.name} with $${player.money}.`,
        `Property: ${square.name} costs $${price}`,
        `Type: ${square.type}, Group: ${square.group || 'N/A'}`,
        `Money after purchase: $${moneyAfterBuy}`,
        '',
        'Game context:',
        context,
        '',
        'Should you buy this property? Answer YES or NO only:'
      ].join('\n');

      const answer = (await runText(this.env.AI, model, { prompt, maxTokens: 8 })).toUpperCase();
      if (!answer) return moneyAfterBuy >= 200;
      return answer.includes('YES');
    } catch {
      // Fallback: buy if we have enough money and it's a reasonable investment
      return moneyAfterBuy >= 200;
    }
  }

  /**
   * AI considers building houses on owned properties.
   * @param player The AI player.
   */
  async aiConsiderBuilding(player: Player) {
    if (!this.gameState) return;

    // Find complete monopolies
    const ownedSquares = this.gameState.squares.filter(s => s.ownerId === player.id && s.type === 'property');
    const groups = new Set(ownedSquares.map(s => s.group).filter(Boolean));

    for (const group of groups) {
      const groupSquares = this.gameState.squares.filter(s => s.group === group);
      const allOwned = groupSquares.every(s => s.ownerId === player.id);

      if (allOwned) {
        // Find property with fewest houses that isn't mortgaged
        const buildable = groupSquares
          .filter(s => !s.mortgaged && (s.houses || 0) < 5)
          .sort((a, b) => (a.houses || 0) - (b.houses || 0));

        if (buildable.length > 0) {
          const target = buildable[0];
          const cost = target.houseCost || 0;

          // Only build if we have plenty of money (keep $300 reserve)
          if (player.money - cost >= 300) {
            await this.buildHouse(player.id, target.id);
            this.gameState.log.push(`${player.name} (AI) built on ${target.name}.`);
          }
        }
      }
    }
  }

  /**
   * Builds a context string for AI decisions.
   * @param player The player for context.
   * @returns A context string describing the game state.
   */
  buildAIContext(player: Player): string {
    if (!this.gameState) return '';

    const owned = this.gameState.squares.filter(s => s.ownerId === player.id);
    const opponents = this.gameState.players.filter(p => p.id !== player.id && !p.bankrupt);

    const lines = [
      `Your properties: ${owned.map(s => s.name).join(', ') || 'None'}`,
      `Opponents: ${opponents.map(p => `${p.name} ($${p.money})`).join(', ')}`,
      `Turn: ${this.gameState.turn}`,
    ];

    return lines.join('\n');
  }

  /**
   * Auto-fills empty player slots with AI agents.
   * Called when a game starts to ensure there are at least 2 players.
   * @param minPlayers Minimum number of players (default 2).
   * @param maxPlayers Maximum number of players (default 8).
   */
  async autoFillAIAgents(minPlayers: number = 2, maxPlayers: number = 8) {
    if (!this.gameState) return;

    const currentCount = this.gameState.players.length;
    console.log(`[DEBUG autoFillAIAgents] Current count: ${currentCount}, Max: ${maxPlayers}`);

    // Fill to maxPlayers with AI agents
    if (currentCount < maxPlayers) {
      const toAdd = maxPlayers - currentCount;
      console.log(`[DEBUG autoFillAIAgents] Adding ${toAdd} AI agents`);

      // Assign different AI models to agents for variety
      const aiModels = [
        '@cf/meta/llama-3.1-8b-instruct-fast',
        '@cf/qwen/qwen2.5-coder-32b-instruct',
        '@cf/mistral/mistral-small-3.1-24b-instruct',
        '@cf/google/gemma-3-12b-it',
        '@cf/meta/llama-3.2-3b-instruct',
        '@cf/deepseek/deepseek-r1-distill-qwen-32b',
        '@cf/meta/llama-3-8b-instruct',
      ];
      for (let i = 0; i < toAdd; i++) {
        const modelId = aiModels[i % aiModels.length];
        await this.addNpc(1, modelId);
        console.log(`[DEBUG autoFillAIAgents] Added NPC ${i+1}/${toAdd}`);
      }
      this.gameState.log.push(`Added ${toAdd} AI agent${toAdd > 1 ? 's' : ''} to fill the game.`);
      console.log(`[DEBUG autoFillAIAgents] Final player count: ${this.gameState.players.length}`);
    } else {
      console.log(`[DEBUG autoFillAIAgents] No agents needed, already at ${currentCount} players`);
    }
  }

  /**
   * Handles the start game action - fills remaining slots with AI agents.
   * @param totalPlayers Total players desired (4 or 8).
   * @returns A promise that resolves when AI agents are added.
   */
  async handleStartGame(totalPlayers: number) {
    if (!this.gameState) return;

    const currentCount = this.gameState.players.length;
    const humanCount = this.gameState.players.filter(p => p.isHuman).length;

    console.log(`[START GAME] Total: ${totalPlayers}, Current: ${currentCount}, Human: ${humanCount}`);

    if (currentCount >= totalPlayers) {
      this.gameState.log.push(`Game already has ${currentCount} players!`);
      await this.updateAndBroadcast();
      return;
    }

    const aiNeeded = totalPlayers - currentCount;
    console.log(`[START GAME] Adding ${aiNeeded} AI agents`);

    await this.autoFillAIAgents(totalPlayers, totalPlayers);

    this.gameState.log.push(`🎮 Game started with ${totalPlayers} players (${humanCount} human, ${aiNeeded} AI)!`);
    await this.updateAndBroadcast();
  }

  /**
   * Adds hoomun players for hot-seat mode.
   * @param count The number of hoomun players to add.
   * @returns A promise that resolves when the players have been added.
   */
  async addLocalPlayers(count: number) {
    if (!this.gameState) return;
    (this.gameState as any).localMode = true;
    for (let i = 0; i < count; i++) {
      const id = this.gameState.players.length;
      const p: Player = {
        id,
        name: `Hoomun ${id + 1}`,
        color: ['orange','purple','red','silver','black','green'][id % 6],
        money: 1500,
        position: 0,
        inJail: false,
        jailTurns: 0,
        communityChestJailCard: false,
        chanceJailCard: false,
        isHuman: true,
        bankrupt: false,
        isLocal: true,
      };
      this.gameState.players.push(p);
      this.gameState.log.push(`${p.name} (hoomun) joined.`);
    }
  }

  /**
   * Builds a house on a property.
   * @param playerId The ID of the player building the house.
   * @param squareId The ID of the square to build on.
   * @returns A promise that resolves when the house is built.
   */
  async buildHouse(playerId: number, squareId: number) {
    if (!this.gameState) return;
    const sq = this.gameState.squares.find(s => s.id === squareId);
    const player = this.gameState.players.find(p => p.id === playerId);
    if (!sq || !player || sq.type !== 'property') return;
    if (sq.ownerId !== playerId || sq.mortgaged) return;
    if (!sq.group) return; // Validate group exists
    const groupSquares = this.gameState.squares.filter(s => s.group === sq.group);
    if (!groupSquares.every(s => s.ownerId === playerId)) return;
    if ((sq.houses || 0) >= 5) return;
    const cost = sq.houseCost || 0;
    if (player.money < cost) return;
    player.money -= cost;
    sq.houses = (sq.houses || 0) + 1;
    this.gameState.log.push(`${player.name} built on ${sq.name}. (${sq.houses === 5 ? 'Hotel' : 'House ' + sq.houses})`);
  }

  /**
   * Sells a house from a property.
   * @param playerId The ID of the player selling the house.
   * @param squareId The ID of the square to sell from.
   * @returns A promise that resolves when the house is sold.
   */
  async sellHouse(playerId: number, squareId: number) {
    if (!this.gameState) return;
    const sq = this.gameState.squares.find(s => s.id === squareId);
    const player = this.gameState.players.find(p => p.id === playerId);
    if (!sq || !player || sq.type !== 'property') return;
    if (sq.ownerId !== playerId) return;
    if ((sq.houses || 0) <= 0) return;
    const refund = Math.floor((sq.houseCost || 0) / 2);
    player.money += refund;
    sq.houses = (sq.houses || 0) - 1;
    this.gameState.log.push(`${player.name} sold building on ${sq.name}.`);
  }

  /**
   * Mortgages a property.
   * @param playerId The ID of the player mortgaging the property.
   * @param squareId The ID of the square to mortgage.
   * @returns A promise that resolves when the property is mortgaged.
   */
  async mortgage(playerId: number, squareId: number) {
    if (!this.gameState) return;
    const sq = this.gameState.squares.find(s => s.id === squareId);
    const player = this.gameState.players.find(p => p.id === playerId);
    if (!sq || !player) return;
    if (sq.ownerId !== playerId || sq.mortgaged || (sq.houses||0) > 0) return;
    const value = Math.floor((sq.price || 0) / 2);
    player.money += value;
    sq.mortgaged = true;
    this.gameState.log.push(`${player.name} mortgaged ${sq.name} for $${value}.`);
  }

  /**
   * Unmortgages a property.
   * @param playerId The ID of the player unmortgaging the property.
   * @param squareId The ID of the square to unmortgage.
   * @returns A promise that resolves when the property is unmortgaged.
   */
  async unmortgage(playerId: number, squareId: number) {
    if (!this.gameState) return;
    const sq = this.gameState.squares.find(s => s.id === squareId);
    const player = this.gameState.players.find(p => p.id === playerId);
    if (!sq || !player) return;
    if (sq.ownerId !== playerId || !sq.mortgaged) return;
    const cost = Math.ceil((sq.price || 0) * 0.55);
    if (player.money < cost) return;
    player.money -= cost;
    sq.mortgaged = false;
    this.gameState.log.push(`${player.name} unmortgaged ${sq.name} for $${cost}.`);
  }

  /**
   * Proposes a trade between two players.
   * @returns Why the trade can't be proposed, or undefined if it was.
   */
  proposeTrade(initiatorId: number, payload: any): string | undefined {
    if (!this.gameState) return 'There is no game.';
    const gs = this.gameState;
    const recipientId = Number(payload?.recipientId);
    const from = gs.players.find(p => p.id === initiatorId);
    const to = gs.players.find(p => p.id === recipientId);
    if (!from || !to || from.id === to.id || from.bankrupt || to.bankrupt) return 'Pick a player who is still in the game.';
    if (gs.status === 'finished') return 'The game is over.';
    if (gs.auction) return 'Wait for the auction to finish.';
    if (gs.trade) return 'Another trade is waiting for an answer.';
    const ids = (v: any) => Array.isArray(v) ? [...new Set(v.map(Number).filter(Number.isInteger))] : [];
    const side = (v: any) => ({
      money: Math.max(0, Math.floor(Number(v?.money) || 0)),
      properties: ids(v?.properties),
      jailCards: Math.max(0, Math.floor(Number(v?.jailCards) || 0)),
    });
    const trade = {
      expiresAt: Date.now() + TRADE_ANSWER_MS,
      initiatorId: from.id,
      recipientId: to.id,
      offer: side(payload?.offer),
      request: side(payload?.request),
    };
    const empty = (t: typeof trade.offer) => !t.money && !t.properties.length && !t.jailCards;
    if (empty(trade.offer) && empty(trade.request)) return 'Add something to the trade first.';
    const problem = this.tradeProblem(trade);
    if (problem) return `Can't offer that: ${problem}`;
    gs.trade = trade;
    gs.log.push(`${from.name} offered ${to.name} a trade: ${this.describeSide(trade.offer)} for ${this.describeSide(trade.request)}.`);
    return undefined;
  }

  private describeSide(side: NonNullable<GameState['trade']>['offer']): string {
    const parts = side.properties.map(id => this.gameState?.squares.find(s => s.id === id)?.name || 'a property');
    if (side.money) parts.unshift(`$${side.money}`);
    if (side.jailCards) parts.push(`${side.jailCards} jail card${side.jailCards > 1 ? 's' : ''}`);
    return parts.join(' + ') || 'nothing';
  }

  /** Ends the waiting trade and records how, for the log and the players' screens. */
  private closeTrade(result: NonNullable<GameState['lastTrade']>['result'], message: string) {
    const gs = this.gameState;
    if (!gs?.trade) return;
    const { initiatorId, recipientId } = gs.trade;
    gs.trade = undefined;
    gs.lastTrade = { id: crypto.randomUUID(), initiatorId, recipientId, result, message };
    gs.log.push(message);
  }

  /** Called from the alarm: has an AI answer its offer, and drops offers nobody answered. */
  private async checkTrade() {
    const gs = this.gameState;
    if (!gs?.trade) return;
    const from = gs.players.find(p => p.id === gs.trade!.initiatorId);
    const to = gs.players.find(p => p.id === gs.trade!.recipientId);
    if (!from || !to || gs.status === 'finished') {
      this.closeTrade('cancelled', 'The trade was cancelled.');
    } else if (to.aiPlaying) {
      // AI keeps a missing player's turns going, but doesn't trade their things away.
      this.closeTrade('declined', `${to.name} is away and can't answer ${from.name}'s trade.`);
    } else if (!to.isHuman) {
      const refusal = this.tradeProblem(gs.trade) ? undefined : this.aiTradeRefusal(gs.trade, to);
      if (refusal) this.closeTrade('declined', `${to.name} declined ${from.name}'s trade: ${refusal}`);
      else await this.acceptTrade(to.id);
    } else if (Date.now() >= (gs.trade.expiresAt ?? 0)) {
      this.closeTrade('expired', `${to.name} didn't answer ${from.name}'s trade in time.`);
    }
  }

  /** What a player's cash, properties and jail cards are worth to them; sets are worth extra. */
  private holdingsValue(playerId: number, money: number, jailCards: number, ownerOf: (s: Square) => number | undefined): number {
    const gs = this.gameState!;
    let total = money + jailCards * JAIL_CARD_VALUE;
    for (const sq of gs.squares) {
      if (ownerOf(sq) !== playerId) continue;
      const group = gs.squares.filter(s => sq.group ? s.group === sq.group : s === sq);
      const held = group.filter(s => ownerOf(s) === playerId).length;
      const bonus = held === group.length && group.length > 1 ? 2 : held > 1 ? 1.25 : 1;
      total += (sq.price || 0) * bonus * (sq.mortgaged ? 0.5 : 1);
    }
    return total;
  }

  /** Why an AI turns a trade down, or undefined if it accepts. */
  private aiTradeRefusal(t: NonNullable<GameState['trade']>, ai: Player): string | undefined {
    const gs = this.gameState!;
    const now = (s: Square) => s.ownerId;
    const after = (s: Square) => t.offer.properties.includes(s.id) ? t.recipientId
      : t.request.properties.includes(s.id) ? t.initiatorId : s.ownerId;

    const cashAfter = ai.money + t.offer.money - t.request.money;
    if (t.request.money > t.offer.money && cashAfter < 100) return 'not willing to run that low on cash.';

    const cards = this.jailCardCount(ai);
    const gain = this.holdingsValue(ai.id, cashAfter, cards + t.offer.jailCards - t.request.jailCards, after)
      - this.holdingsValue(ai.id, ai.money, cards, now);

    // Handing someone a full set costs an AI more than the property's price.
    const completes = (id: number, set: Square[]) => set.every(s => after(s) === id) && !set.every(s => now(s) === id);
    let danger = 0;
    let set = '';
    for (const group of new Set(gs.squares.map(s => s.group).filter(Boolean))) {
      const squares = gs.squares.filter(s => s.group === group);
      if (!completes(t.initiatorId, squares)) continue;
      danger += squares.reduce((sum, s) => sum + (s.price || 0), 0) * 0.75;
      set = group === 'railroad' ? this.edition.rides : String(group).replace('-', ' ');
    }

    const shortBy = Math.ceil((danger - gain) / 10) * 10;
    if (shortBy <= 0) return undefined;
    const more = `not without about $${shortBy} more.`;
    return set ? `it would complete your ${set} set, so ${more}` : more;
  }

  /** Returns why a trade cannot happen right now, or undefined if it can. */
  tradeProblem(t: NonNullable<GameState['trade']>): string | undefined {
    const gs = this.gameState;
    if (!gs) return 'no game';
    const from = gs.players.find(p => p.id === t.initiatorId);
    const to = gs.players.find(p => p.id === t.recipientId);
    if (!from || !to || from.bankrupt || to.bankrupt) return 'a player is no longer in the game.';
    if (from.money < t.offer.money) return `${from.name} does not have $${t.offer.money}.`;
    if (to.money < t.request.money) return `${to.name} does not have $${t.request.money}.`;
    if (this.jailCardCount(from) < t.offer.jailCards) return `${from.name} does not have that many jail cards.`;
    if (this.jailCardCount(to) < t.request.jailCards) return `${to.name} does not have that many jail cards.`;
    const check = (list: number[], owner: Player) => {
      for (const id of list) {
        const sq = gs.squares.find(s => s.id === id);
        if (!sq || sq.ownerId !== owner.id) return `${owner.name} does not own one of those properties.`;
        const group = sq.group ? gs.squares.filter(s => s.group === sq.group) : [sq];
        if (group.some(s => (s.houses || 0) > 0)) return `buildings on the ${sq.name} color group must be sold first.`;
      }
      return undefined;
    };
    return check(t.offer.properties, from) || check(t.request.properties, to);
  }

  /**
   * Accepts a proposed trade.
   * @param actorId The ID of the player accepting the trade (must be the recipient).
   * @returns A promise that resolves when the trade is completed.
   */
  async acceptTrade(actorId: number) {
    if (!this.gameState || !this.gameState.trade) return;
    const t = this.gameState.trade;
    if (actorId !== t.recipientId) return;
    const from = this.gameState.players.find(p => p.id === t.initiatorId);
    const to = this.gameState.players.find(p => p.id === t.recipientId);
    if (!from || !to) return;
    // Money or property may have changed since the offer was made.
    const problem = this.tradeProblem(t);
    if (problem) {
      this.closeTrade('cancelled', `Trade cancelled: ${problem}`);
      return;
    }
    this.moveJailCards(from, to, t.offer.jailCards);
    this.moveJailCards(to, from, t.request.jailCards);
    from.money -= t.offer.money; to.money += t.offer.money;
    to.money -= t.request.money; from.money += t.request.money;
    for (const pid of t.offer.properties) {
      const sq = this.gameState.squares.find(s => s.id === pid); if (sq && sq.ownerId === from.id) sq.ownerId = to.id;
    }
    for (const pid of t.request.properties) {
      const sq = this.gameState.squares.find(s => s.id === pid); if (sq && sq.ownerId === to.id) sq.ownerId = from.id;
    }
    this.closeTrade('accepted', `${to.name} accepted ${from.name}'s trade.`);
  }

  /**
   * Rejects a proposed trade.
   * @param actorId The ID of the player rejecting the trade (must be the recipient).
   * @returns A promise that resolves when the trade is rejected.
   */
  async rejectTrade(actorId: number) {
    if (!this.gameState || !this.gameState.trade) return;
    const t = this.gameState.trade;
    if (actorId !== t.recipientId) return;
    const name = (id: number) => this.gameState!.players.find(p => p.id === id)?.name;
    this.closeTrade('declined', `${name(t.recipientId)} declined ${name(t.initiatorId)}'s trade.`);
  }

  /**
   * Starts an auction for a property.
   * @param squareId The ID of the square to be auctioned.
   * @returns A promise that resolves when the auction is started.
   */
  async startAuction(squareId: number) {
    if (!this.gameState) return;
    const sq = this.gameState.squares.find(s => s.id === squareId);
    if (!sq || sq.ownerId !== undefined || this.gameState.auction) return;
    if (sq.type !== 'property' && sq.type !== 'railroad' && sq.type !== 'utility') return;

    // If only one non-bankrupt player, skip auction - property remains unowned
    const activePlayers = this.gameState.players.filter(p => !p.bankrupt);
    if (activePlayers.length <= 1) {
      this.gameState.log.push(`Auction skipped - only one active player. ${sq.name} remains unowned.`);
      this.gameState.turnState = 'ended';
      return;
    }

    this.gameState.turnState = 'AuctionInProgress';
    this.gameState.auction = {
      squareId: sq.id,
      propertyToAuction: sq,
      bids: [],
      highestBid: 0,
      highestBidderId: undefined,
      currentPlayerId: this.gameState.currentPlayerId,
      endTime: Date.now() + 30000, // 30-second auction
    };
    await this.state.storage.setAlarm(this.gameState.auction.endTime);
    this.gameState.log.push(`Auction started for ${sq.name}.`);
  }

  /**
   * Places a bid in an ongoing auction.
   * @param playerId The ID of the player placing the bid.
   * @param amount The amount of the bid.
   * @returns A promise that resolves when the bid is placed.
   */
  async placeBid(playerId: number, amount: number) {
    if (!this.gameState || !this.gameState.auction || this.gameState.turnState !== 'AuctionInProgress') return;

    const bid = Math.max(0, Math.floor(Number(amount) || 0));
    const player = this.gameState.players.find(p => p.id === playerId);

    if (!player || player.bankrupt || player.money < bid) {
      // Maybe send an error message to the player? For now, just log and ignore.
      console.log(`Player ${playerId} cannot afford bid of ${bid}.`);
      return;
    }

    if (bid <= this.gameState.auction.highestBid) {
      console.log(`Bid of ${bid} is not higher than current bid of ${this.gameState.auction.highestBid}.`);
      return;
    }

    this.gameState.auction.bids.push({ playerId, amount: bid });
    this.gameState.auction.highestBid = bid;
    this.gameState.auction.highestBidderId = playerId;
    this.gameState.log.push(`${player.name} bid $${bid}.`);
  }

  /**
   * Checks if the auction deadline has been reached and resolves the auction.
   * @returns A promise that resolves when the check is complete.
   */
  async checkAuctionDeadline() {
    if (!this.gameState || !this.gameState.auction || this.gameState.turnState !== 'AuctionInProgress') return;

    const a = this.gameState.auction;
    if (Date.now() >= (a.endTime || 0)) {
      const sq = this.gameState.squares.find(s => s.id === a.squareId);
      if (!sq) {
        this.gameState.auction = undefined;
        // If the current player rolled doubles, they get to roll again
        if (this.gameState.doublesCount > 0) {
          this.gameState.turnState = 'rolling';
        } else {
          this.gameState.turnState = 'ended';
        }
        return;
      }

      const winnerId = a.highestBidderId;
      const bid = a.highestBid || 0;

      if (winnerId !== undefined && bid > 0) {
        const winner = this.gameState.players.find(p => p.id === winnerId);
        if (winner && winner.money >= bid) {
          winner.money -= bid;
          sq.ownerId = winnerId;
          this.gameState.log.push(`${winner.name} won the auction for ${sq.name} for $${bid}.`);
        } else {
          // This case should ideally not happen with proper bid validation, but as a fallback:
          this.gameState.log.push(`Auction for ${sq.name} ended but winner ${winner?.name} could not afford bid. Property remains unowned.`);
          sq.ownerId = undefined;
        }
      } else {
        this.gameState.log.push(`Auction for ${sq.name} ended with no bids. Property remains unowned.`);
      }

      this.gameState.auction = undefined;
      // If the current player rolled doubles, they get to roll again
      if (this.gameState.doublesCount > 0) {
        this.gameState.turnState = 'rolling';
      } else {
        this.gameState.turnState = 'ended';
      }
    }
  }

  /**
   * Saves a lightweight snapshot of the game state to the database.
   * @returns A promise that resolves when the snapshot is saved.
   */
  async saveSnapshot() {
    // Persist lightweight snapshot for reconnect/analytics
    try {
      // @ts-ignore
      const env: Env = this.env as any;
      // @ts-ignore
      if (env && env.monopolyd1 && this.gameState) {
        await env.monopolyd1.prepare('INSERT OR REPLACE INTO games (id, owner_user_id, state_json, status, updated_at) VALUES (?, NULL, ?, ?, datetime("now"))')
          .bind(this.gameState.gameId, JSON.stringify({
            id: this.gameState.gameId,
            players: this.gameState.players.map(p => ({ id: p.id, name: p.name, money: p.money, bankrupt: p.bankrupt })),
            currentPlayerId: this.gameState.currentPlayerId,
            status: this.gameState.status || 'open',
            winnerId: this.gameState.winnerId,
            turn: this.gameState.turn,
          }), this.gameState.status || 'open').run();
      }
    } catch {}
  }
}

interface Env {
    AI: any;
    monopolyd1: D1Database;
    AUTH_SECRET?: string;
}
