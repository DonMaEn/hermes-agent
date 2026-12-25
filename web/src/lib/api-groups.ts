/**
 * Typed WS-RPC client for hosted-room (groups.*) methods.
 *
 * The dashboard webapp talks to the gateway's groups surface over the same
 * WS endpoint the mobile app uses: /api/ws?token=*** envelope is
 * {id, method, params} out, {id, result} | {id, error} back (protocol v2,
 * see tui_gateway/methods_groups.py on the agent side).
 */
import { api } from "./api";

export interface GroupsRoom {
  room_id: string;
  name?: string;
  members?: Array<{ handle?: string; member_id?: string; profile?: string }>;
  [key: string]: unknown;
}

export interface GroupsListResult {
  rooms?: GroupsRoom[];
  [key: string]: unknown;
}

let rpcSeq = 0;

export function groupsWsUrl(): Promise<string> {
  return api.buildWsUrl("/api/ws");
}

export class GroupsRpcClient {
  private ws: WebSocket | null = null;
  private pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private openWaiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];

  async connect(url?: string): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    const target = url ?? (await groupsWsUrl());
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(target);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onmessage = (ev) => {
        let msg: { id?: string; result?: unknown; error?: unknown };
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error != null) {
            reject(new Error(groupsErrorMessage(msg.error)));
          } else {
            resolve(msg.result);
          }
        }
      };
      ws.onerror = () => {
        const err = new Error("groups WS error");
        for (const { reject } of this.openWaiters) reject(err);
        this.openWaiters = [];
        for (const { reject } of this.pending.values()) reject(err);
        this.pending.clear();
      };
      ws.onclose = () => {
        const err = new Error("groups WS closed");
        for (const { reject } of this.openWaiters) reject(err);
        this.openWaiters = [];
        for (const { reject } of this.pending.values()) reject(err);
        this.pending.clear();
        this.ws = null;
      };
      this.openWaiters.push({ resolve, reject });
    });
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("groups WS not connected"));
    }
    const id = `web-${++rpcSeq}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.ws?.close();
    this.ws = null;
  }
}

export function groupsErrorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    const detail = e.detail ?? e.message ?? e.code;
    if (detail != null) return String(detail);
  }
  return "groups RPC failed";
}

/** groups.stop — member_id narrows the stop to one member's tasks. */
export function groupsStop(
  client: GroupsRpcClient,
  roomId: string,
  memberId?: string,
): Promise<unknown> {
  const params: Record<string, unknown> = { room_id: roomId };
  if (memberId) params.member_id = memberId;
  return client.call("groups.stop", params);
}

/** groups.retry — re-queue failed work for the room (or one member). */
export function groupsRetry(
  client: GroupsRpcClient,
  roomId: string,
  memberId?: string,
): Promise<unknown> {
  const params: Record<string, unknown> = { room_id: roomId };
  if (memberId) params.member_id = memberId;
  return client.call("groups.retry", params);
}

export function groupsList(
  client: GroupsRpcClient,
  profile?: string,
  offset = 0,
): Promise<GroupsListResult> {
  const params: Record<string, unknown> = { offset };
  if (profile) params.profile = profile;
  return client.call("groups.list", params) as Promise<GroupsListResult>;
}

export interface MemberSessionResult { session_id: string }

export interface SessionEventFrame { type?: string; [key: string]: unknown }

export interface SessionEventsSinceResult {
  events: SessionEventFrame[];
  latest_seq: number;
  truncated: boolean;
  count: number;
  epoch: number;
}

/** groups.member_session — the member's canonical room session id, for trace reuse. */
export function memberSession(
  client: GroupsRpcClient,
  roomId: string,
  memberId: string,
): Promise<MemberSessionResult> {
  return client.call("groups.member_session", { room_id: roomId, member_id: memberId }) as
    Promise<MemberSessionResult>;
}

/** session.events.since — the 1:1 trace plumbing, reused per member for inspection. */
export function sessionEventsSince(
  client: GroupsRpcClient,
  sessionId: string,
  lastSeen: number,
): Promise<SessionEventsSinceResult> {
  return client.call("session.events.since", { session_id: sessionId, last_seen: lastSeen }) as
    Promise<SessionEventsSinceResult>;
}
