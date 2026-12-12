import crypto from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { WatchPartyMember, WatchPartyMessage, WatchPartyState } from '../src/shared/types.ts';
import { sanitizeText } from './lib/ssrf.ts';

interface InternalRoom {
  state: WatchPartyState;
  sockets: Map<string, WebSocket>;
  lastActivityAt: number;
}

const rooms = new Map<string, InternalRoom>();

function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return code;
}

function broadcast(room: InternalRoom, payload: Record<string, unknown>, excludeMemberId?: string): void {
  const msg = JSON.stringify(payload);
  for (const [memberId, ws] of room.sockets.entries()) {
    if (memberId === excludeMemberId) continue;
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

export function createWatchPartyRoom(mediaId: string, mediaTitle: string, hostName: string): { roomCode: string; hostId: string; state: WatchPartyState } {
  let code = generateRoomCode();
  while (rooms.has(code)) code = generateRoomCode();
  const hostId = `m_${crypto.randomBytes(6).toString('hex')}`;
  const state: WatchPartyState = {
    roomCode: code,
    mediaId: sanitizeText(mediaId, 160),
    mediaTitle: sanitizeText(mediaTitle, 160),
    hostId,
    isPlaying: false,
    currentTime: 0,
    playbackRate: 1,
    updatedAt: Date.now(),
    members: [],
    messages: [
      {
        id: `sys_${Date.now()}`,
        memberId: 'system',
        senderName: 'LUMINA Watch Party',
        text: `Sala criada por ${sanitizeText(hostName, 40)}. Cada participante reproduz sua própria fonte autorizada em sincronia.`,
        timestamp: new Date().toISOString(),
      },
    ],
  };

  rooms.set(code, {
    state,
    sockets: new Map(),
    lastActivityAt: Date.now(),
  });

  return { roomCode: code, hostId, state };
}

export function getWatchPartyRoom(roomCode: string): WatchPartyState | null {
  const room = rooms.get(roomCode.toUpperCase());
  return room ? room.state : null;
}

export function getActiveWatchRoomsCount(): number {
  return rooms.size;
}

export function attachWatchPartyWebSocket(server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = request.url || '';
    if (!url.startsWith('/ws/watch-party')) {
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  // Periodic cleanup of empty rooms older than 20 minutes
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - 20 * 60_000;
    for (const [code, room] of rooms.entries()) {
      if (room.sockets.size === 0 && room.lastActivityAt < cutoff) {
        rooms.delete(code);
      }
    }
  }, 60_000);
  cleanupTimer.unref();

  wss.on('connection', (ws, req) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const roomCode = (parsedUrl.searchParams.get('room') || '').toUpperCase();
    const memberName = sanitizeText(parsedUrl.searchParams.get('name') || 'Convidado', 40) || 'Convidado';
    const requestedMemberId = parsedUrl.searchParams.get('memberId');

    const room = rooms.get(roomCode);
    if (!room) {
      ws.send(JSON.stringify({ type: 'error', message: 'Sala Watch Party não encontrada ou encerrada.' }));
      ws.close();
      return;
    }

    const memberId = requestedMemberId && /^m_[a-f0-9]{12}$/.test(requestedMemberId)
      ? requestedMemberId
      : `m_${crypto.randomBytes(6).toString('hex')}`;

    const isHost = room.state.hostId === memberId || room.state.members.length === 0;
    if (isHost) room.state.hostId = memberId;

    const existingIdx = room.state.members.findIndex((m) => m.id === memberId);
    const memberObj: WatchPartyMember = {
      id: memberId,
      name: memberName,
      isHost: room.state.hostId === memberId,
      joinedAt: new Date().toISOString(),
    };
    if (existingIdx >= 0) room.state.members[existingIdx] = memberObj;
    else room.state.members.push(memberObj);

    room.sockets.set(memberId, ws);
    room.lastActivityAt = Date.now();

    // Initial full state sync
    ws.send(JSON.stringify({ type: 'init', memberId, state: room.state }));
    broadcast(room, { type: 'presence', members: room.state.members, hostId: room.state.hostId }, memberId);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          isPlaying?: boolean;
          currentTime?: number;
          playbackRate?: number;
          text?: string;
          reaction?: string;
          targetMemberId?: string;
        };
        room.lastActivityAt = Date.now();

        if (msg.type === 'sync') {
          if (room.state.hostId !== memberId) return;
          if (typeof msg.isPlaying === 'boolean') room.state.isPlaying = msg.isPlaying;
          if (typeof msg.currentTime === 'number' && Number.isFinite(msg.currentTime) && msg.currentTime >= 0) {
            room.state.currentTime = msg.currentTime;
          }
          if (typeof msg.playbackRate === 'number' && msg.playbackRate >= 0.5 && msg.playbackRate <= 2) {
            room.state.playbackRate = msg.playbackRate;
          }
          room.state.updatedAt = Date.now();
          broadcast(
            room,
            {
              type: 'sync',
              isPlaying: room.state.isPlaying,
              currentTime: room.state.currentTime,
              playbackRate: room.state.playbackRate,
              updatedAt: room.state.updatedAt,
            },
            memberId,
          );
        } else if (msg.type === 'chat') {
          const text = sanitizeText(msg.text || '', 300);
          const reaction = msg.reaction ? sanitizeText(msg.reaction, 8) : undefined;
          if (!text && !reaction) return;
          const chatItem: WatchPartyMessage = {
            id: `msg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            memberId,
            senderName: memberName,
            text,
            reaction,
            timestamp: new Date().toISOString(),
          };
          room.state.messages.push(chatItem);
          if (room.state.messages.length > 80) room.state.messages.shift();
          broadcast(room, { type: 'chat', message: chatItem });
        } else if (msg.type === 'transfer_host') {
          if (room.state.hostId !== memberId || !msg.targetMemberId) return;
          const target = room.state.members.find((m) => m.id === msg.targetMemberId);
          if (!target) return;
          room.state.hostId = target.id;
          room.state.members = room.state.members.map((m) => ({ ...m, isHost: m.id === target.id }));
          broadcast(room, { type: 'presence', members: room.state.members, hostId: room.state.hostId });
        } else if (msg.type === 'close_room') {
          if (room.state.hostId !== memberId) return;
          broadcast(room, { type: 'closed', message: 'O anfitrião encerrou esta sala.' });
          for (const sock of room.sockets.values()) sock.close();
          rooms.delete(roomCode);
        }
      } catch {
        // Ignore malformed packets
      }
    });

    ws.on('close', () => {
      room.sockets.delete(memberId);
      room.state.members = room.state.members.filter((m) => m.id !== memberId);
      if (room.state.hostId === memberId && room.state.members.length > 0) {
        room.state.hostId = room.state.members[0].id;
        room.state.members[0].isHost = true;
      }
      broadcast(room, { type: 'presence', members: room.state.members, hostId: room.state.hostId });
    });
  });
}
