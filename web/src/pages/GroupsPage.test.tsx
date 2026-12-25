// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  GroupsRpcClient,
  groupsStop,
  groupsList,
} from "@/lib/api-groups";
import GroupsPage from "./GroupsPage";

vi.mock("@/lib/api", () => ({
  api: { buildWsUrl: async () => "ws://test/api/ws?token=***" },
}));

/** Minimal WebSocket double: records sends, lets tests drive open/message. */
class MockWebSocket {
  static OPEN = 1;
  static instances: MockWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(_url: string) {
    MockWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  message(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  MockWebSocket.instances = [];
  (globalThis as { WebSocket?: unknown }).WebSocket = MockWebSocket;
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("resolves RPC calls by id and rejects errors", async () => {
  const client = new GroupsRpcClient();
  const p = client.connect();
  await tick();
  MockWebSocket.instances[0].open();
  await p;
  const ws = MockWebSocket.instances[0];

  const call = client.call("groups.list", { offset: 0 });
  const req = JSON.parse(ws.sent[0]);
  expect(req.method).toBe("groups.list");
  ws.message({ id: req.id, result: { rooms: [] } });
  await expect(call).resolves.toEqual({ rooms: [] });

  const err = client.call("groups.stop", { room_id: "r1" });
  const req2 = JSON.parse(ws.sent[1]);
  ws.message({ id: req2.id, error: { code: 5116, detail: "room unknown" } });
  await expect(err).rejects.toThrow("room unknown");
});

it("groupsStop narrows to member_id only when given", async () => {
  const client = new GroupsRpcClient();
  const p = client.connect();
  await tick();
  MockWebSocket.instances[0].open();
  await p;
  const ws = MockWebSocket.instances[0];

  const c1 = groupsStop(client, "room-1", "coder");
  const c2 = groupsStop(client, "room-1");
  ws.message({ id: JSON.parse(ws.sent[0]).id, result: { cancelled: 1 } });
  ws.message({ id: JSON.parse(ws.sent[1]).id, result: { cancelled: 2 } });
  await Promise.all([c1, c2]);
  const a = JSON.parse(ws.sent[0]);
  const b = JSON.parse(ws.sent[1]);
  expect(a.params).toEqual({ room_id: "room-1", member_id: "coder" });
  expect(b.params).toEqual({ room_id: "room-1" });
  expect(groupsList.name).toBe("groupsList");
});

it("renders rooms and fires per-member stop", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root | undefined;
  act(() => {
    root = createRoot(container);
    root.render(<GroupsPage />);
  });
  await act(async () => {
    await tick();
  });
  const ws = MockWebSocket.instances[0];
  act(() => ws.open());
  await act(async () => {
    await tick();
  });
  const listReq = JSON.parse(ws.sent[0]);
  act(() =>
    ws.message({
      id: listReq.id,
      result: {
        rooms: [
          {
            room_id: "room-1",
            name: "Bot work group",
            members: [{ handle: "coder", member_id: "coder" }],
          },
        ],
      },
    }),
  );
  await act(async () => {
    await tick();
  });
  expect(container.textContent).toContain("Bot work group");

  const stopBtn = container.querySelectorAll("button")[0] as HTMLButtonElement;
  act(() => stopBtn.click());
  const stopReq = JSON.parse(ws.sent[1]);
  expect(stopReq.method).toBe("groups.stop");
  expect(stopReq.params).toEqual({ room_id: "room-1", member_id: "coder" });

  act(() => {
    root?.unmount();
    container.remove();
  });
});

it("inspect opens a per-member trace via member_session + session.events.since", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root | undefined;
  act(() => {
    root = createRoot(container);
    root.render(<GroupsPage />);
  });
  await act(async () => {
    await tick();
  });
  const ws = MockWebSocket.instances[0];
  act(() => ws.open());
  await act(async () => {
    await tick();
  });
  const listReq = JSON.parse(ws.sent[0]);
  act(() =>
    ws.message({
      id: listReq.id,
      result: {
        rooms: [
          {
            room_id: "room-1",
            name: "Bot work group",
            members: [{ handle: "coder", member_id: "coder" }],
          },
        ],
      },
    }),
  );
  await act(async () => {
    await tick();
  });

  const inspectBtn = container.querySelector('[data-testid="inspect-coder"]') as HTMLButtonElement;
  act(() => inspectBtn.click());
  await act(async () => {
    await tick();
  });
  const sessionReq = JSON.parse(ws.sent[1]);
  expect(sessionReq.method).toBe("groups.member_session");
  expect(sessionReq.params).toEqual({ room_id: "room-1", member_id: "coder" });
  act(() => ws.message({ id: sessionReq.id, result: { session_id: "sess-1" } }));
  await act(async () => {
    await tick();
  });

  const eventsReq = JSON.parse(ws.sent[2]);
  expect(eventsReq.method).toBe("session.events.since");
  expect(eventsReq.params).toEqual({ session_id: "sess-1", last_seen: 0 });
  act(() =>
    ws.message({
      id: eventsReq.id,
      result: {
        events: [{ type: "tool.started", name: "terminal" }],
        latest_seq: 7,
        truncated: false,
        count: 1,
        epoch: 1,
      },
    }),
  );
  await act(async () => {
    await tick();
  });
  expect(container.querySelector('[data-testid="member-trace"]')).toBeTruthy();
  expect(container.textContent).toContain("tool.started");

  act(() => {
    root?.unmount();
    container.remove();
  });
});