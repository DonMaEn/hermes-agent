/**
 * GroupsPage — hosted bot groups: room list, per-member and group-wide
 * commands (stop / retry). Phase 2 of the group rework; the wire contract
 * lives in lib/api-groups.ts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  GroupsRpcClient,
  groupsList,
  groupsRetry,
  groupsStop,
  memberSession,
  sessionEventsSince,
  type GroupsRoom,
  type SessionEventFrame,
} from "@/lib/api-groups";

type Status =
  | { kind: "connecting" }
  | { kind: "ready" }
  | { kind: "error"; message: string };

interface Inspect {
  roomId: string;
  memberId: string;
  label: string;
  sessionId: string;
  lastSeen: number;
  frames: SessionEventFrame[];
  error: string | null;
}

export default function GroupsPage() {
  const clientRef = useRef<GroupsRpcClient | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "connecting" });
  const [rooms, setRooms] = useState<GroupsRoom[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [inspect, setInspect] = useState<Inspect | null>(null);
  const lastSeenRef = useRef(0);
  const inspectSessionId = inspect?.sessionId;

  const openInspect = async (roomId: string, memberId: string, label: string) => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const res = await memberSession(client, roomId, memberId);
      lastSeenRef.current = 0;
      setInspect({
        roomId, memberId, label, sessionId: res.session_id, lastSeen: 0, frames: [], error: null,
      });
    } catch (err) {
      setFeedback(`inspect ${label}: ${String(err)}`);
    }
  };

  useEffect(() => {
    if (!inspectSessionId) return;
    const client = clientRef.current;
    if (!client) return;
    let stopped = false;
    const poll = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await sessionEventsSince(client, inspectSessionId, lastSeenRef.current);
        if (stopped) return;
        lastSeenRef.current = res.latest_seq;
        setInspect((cur) => cur && cur.sessionId === inspectSessionId ? {
          ...cur,
          frames: [...cur.frames, ...res.events],
          lastSeen: res.latest_seq,
          error: null,
        } : cur);
      } catch (err) {
        if (!stopped) setInspect((cur) => cur ? { ...cur, error: String(err) } : cur);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1500);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [inspectSessionId]);

  const refresh = useCallback(async () => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const res = await groupsList(client);
      setRooms(res?.rooms ?? []);
    } catch (err) {
      setStatus({ kind: "error", message: String(err) });
    }
  }, []);

  useEffect(() => {
    const client = new GroupsRpcClient();
    clientRef.current = client;
    client
      .connect()
      .then(() => {
        setStatus({ kind: "ready" });
        return refresh();
      })
      .catch((err) => setStatus({ kind: "error", message: String(err) }));
    return () => client.close();
  }, [refresh]);

  const runCommand = async (
    key: string,
    fn: (client: GroupsRpcClient) => Promise<unknown>,
    label: string,
  ) => {
    const client = clientRef.current;
    if (!client) return;
    setBusy(key);
    setFeedback(null);
    try {
      await fn(client);
      setFeedback(`${label}: ok`);
      await refresh();
    } catch (err) {
      setFeedback(`${label}: ${String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="p-4 space-y-4" data-testid="groups-page">
      <h1 className="text-xl font-semibold">Groups</h1>
      {status.kind === "connecting" && <p>Connecting…</p>}
      {status.kind === "error" && (
        <p className="text-red-400" role="alert">
          {status.message}
        </p>
      )}
      {feedback && <p data-testid="groups-feedback">{feedback}</p>}
      <ul className="space-y-3">
        {rooms.map((room) => {
          const rid = String(room.room_id ?? "");
          return (
            <li
              key={rid}
              className="border rounded p-3"
              data-testid={`group-room-${rid}`}
            >
              <div className="font-medium">{room.name ?? rid}</div>
              <ul className="mt-2 space-y-1">
                {(room.members ?? []).map((m) => {
                  const mid = String(m.member_id ?? m.handle ?? "");
                  return (
                    <li key={mid} className="flex items-center gap-2">
                      <span>{m.handle ?? mid}</span>
                      <button
                        className="px-2 py-0.5 border rounded text-sm"
                        disabled={busy !== null}
                        onClick={() =>
                          runCommand(
                            `${rid}:${mid}`,
                            (c) => groupsStop(c, rid, mid),
                            `stop ${m.handle ?? mid}`,
                          )
                        }
                      >
                        Stop
                      </button>
                      <button
                        className="px-2 py-0.5 border rounded text-sm"
                        data-testid={`inspect-${mid}`}
                        onClick={() => void openInspect(rid, mid, String(m.handle ?? mid))}
                      >
                        Inspect
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-2 flex gap-2">
                <button
                  className="px-2 py-0.5 border rounded text-sm"
                  disabled={busy !== null}
                  onClick={() =>
                    runCommand(rid, (c) => groupsStop(c, rid), "group stop")
                  }
                >
                  Stop all
                </button>
                <button
                  className="px-2 py-0.5 border rounded text-sm"
                  disabled={busy !== null}
                  onClick={() =>
                    runCommand(rid, (c) => groupsRetry(c, rid), "group retry")
                  }
                >
                  Retry
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {status.kind === "ready" && rooms.length === 0 && (
        <p className="text-gray-400">No hosted rooms.</p>
      )}
      {inspect && (
        <div
          className="border rounded p-3"
          data-testid="member-trace"
        >
          <div className="flex items-center gap-2">
            <span className="font-medium">Trace: {inspect.label}</span>
            <button
              className="px-2 py-0.5 border rounded text-sm"
              onClick={() => setInspect(null)}
            >
              Close
            </button>
          </div>
          {inspect.error && (
            <p className="text-red-400" role="alert">{inspect.error}</p>
          )}
          <ul className="mt-2 space-y-1 text-sm" data-testid="member-trace-frames">
            {inspect.frames.map((frame, i) => (
              <li key={i}>
                <span className="font-mono">{String(frame.type ?? "event")}</span>{" "}
                <span className="text-gray-400">
                  {JSON.stringify(frame).slice(0, 160)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}