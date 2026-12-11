// Unit tests for startConversation reusing an existing conversation between
// the same two collectors. The Supabase client is a recording fake: nothing
// here reaches a database.
import { describe, expect, it } from "vitest";
import { createSupabaseUserRepository } from "@workspace/pin-repository";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type Call = { table: string; ops: [string, ...unknown[]][] };

/** A chainable stand-in for the PostgREST builder that replays queued results in call order. */
function fakeClient(results: Result[]) {
  const calls: Call[] = [];
  const next = () => results.shift() ?? { data: null, error: null };
  const client = {
    from(table: string) {
      const call: Call = { table, ops: [] };
      calls.push(call);
      const builder: Record<string, unknown> = {};
      for (const op of ["select", "insert", "eq", "in", "or", "order", "limit", "single", "maybeSingle"]) {
        builder[op] = (...args: unknown[]) => {
          call.ops.push([op, ...args]);
          return builder;
        };
      }
      builder.then = (resolve: (r: Result) => void) => resolve(next());
      return builder;
    },
    rpc(fn: string, args: unknown) {
      calls.push({ table: `rpc:${fn}`, ops: [["rpc", args]] });
      return Promise.resolve(next());
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { repo: createSupabaseUserRepository(client as any), calls };
}

const ME = "00000000-0000-4000-8000-0000000000a1";
const THEM = "00000000-0000-4000-8000-0000000000b2";
const CONV = "00000000-0000-4000-8000-00000000c001";
const NEW_CONV = "00000000-0000-4000-8000-00000000c002";
const POST = "00000000-0000-4000-8000-00000000d001";
const PIN_UUID = "00000000-0000-4000-8000-00000000e001";

const convRow = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  participant_a_id: THEM,
  participant_b_id: ME,
  context_post_id: null,
  context_pin_id: null,
  created_at: "2026-12-01T10:00:00Z",
  ...extra,
});
const msgRow = (conversationId: string, body: string) => ({
  id: "m1", conversation_id: conversationId, sender_id: ME, body, message_type: "text",
  pin_ids: [], for_trade_pin_ids: [], photo_urls: [], created_at: "2026-12-11T10:00:00Z",
});
const ok = (data: unknown): Result => ({ data, error: null });

describe("startConversation", () => {
  it("looks up the latest conversation in either participant order", async () => {
    const { repo, calls } = fakeClient([
      ok([convRow(CONV)]), ok(false), ok(msgRow(CONV, "Hi")), ok(convRow(CONV)), ok(null),
    ]);
    await repo.startConversation(ME, { recipientId: THEM, openingMessage: "Hi" });
    expect(calls[0].table).toBe("conversations");
    expect(calls[0].ops).toContainEqual([
      "or",
      `and(participant_a_id.eq.${ME},participant_b_id.eq.${THEM}),and(participant_a_id.eq.${THEM},participant_b_id.eq.${ME})`,
    ]);
    expect(calls[0].ops).toContainEqual(["order", "last_message_at", { ascending: false, nullsFirst: false }]);
    expect(calls[0].ops).toContainEqual(["limit", 1]);
  });

  it("reuses an existing conversation: sends the opening message there and inserts no conversation", async () => {
    const { repo, calls } = fakeClient([
      ok([convRow(CONV)]), ok(false), ok(msgRow(CONV, "Hi again")), ok(convRow(CONV)), ok(null),
    ]);
    const conv = await repo.startConversation(ME, { recipientId: THEM, openingMessage: "Hi again" });
    expect(conv.id).toBe(CONV);
    expect(calls[1]).toEqual({ table: "rpc:conversation_has_block", ops: [["rpc", { p_conversation_id: CONV }]] });
    expect(calls.some(c => c.table === "conversations" && c.ops.some(o => o[0] === "insert"))).toBe(false);
    const send = calls.find(c => c.table === "conversation_messages")!;
    expect(send.ops[0]).toEqual(["insert", expect.objectContaining({
      conversation_id: CONV, sender_id: ME, body: "Hi again", message_type: "text",
    })]);
  });

  it("puts the context label before the message when the thread started about something else", async () => {
    const { repo, calls } = fakeClient([
      ok({ id: PIN_UUID }), ok([convRow(CONV, { context_post_id: POST })]), ok(false),
      ok(msgRow(CONV, "")), ok(convRow(CONV)), ok(null),
    ]);
    await repo.startConversation(ME, {
      recipientId: THEM, contextPinId: "PHUK-00000001", openingMessage: "Still got it?", contextLabel: "Re: Stitch Aloha",
    });
    const send = calls.find(c => c.table === "conversation_messages")!;
    expect(send.ops[0][1]).toMatchObject({ body: "Re: Stitch Aloha\nStill got it?" });
    // The thread's own context is not overwritten.
    expect(calls.some(c => c.table === "conversations" && c.ops.some(o => o[0] === "update" || o[0] === "insert"))).toBe(false);
  });

  it("leaves the message as typed when the context is the same as the thread's", async () => {
    const { repo, calls } = fakeClient([
      ok([convRow(CONV, { context_post_id: POST })]), ok(false), ok(msgRow(CONV, "")), ok(convRow(CONV)), ok(null),
    ]);
    await repo.startConversation(ME, {
      recipientId: THEM, contextPostId: POST, openingMessage: "About your post", contextLabel: 'Re: "Trading day"',
    });
    const send = calls.find(c => c.table === "conversation_messages")!;
    expect(send.ops[0][1]).toMatchObject({ body: "About your post" });
  });

  it("creates a new conversation when there is none", async () => {
    const { repo, calls } = fakeClient([
      ok([]), ok({ id: NEW_CONV }), ok(msgRow(NEW_CONV, "Hello")), ok(convRow(NEW_CONV)), ok(null),
    ]);
    const conv = await repo.startConversation(ME, { recipientId: THEM, openingMessage: "Hello", contextLabel: "Re: X" });
    expect(conv.id).toBe(NEW_CONV);
    expect(calls[1].table).toBe("conversations");
    expect(calls[1].ops[0]).toEqual(["insert", {
      participant_a_id: ME, participant_b_id: THEM, context_post_id: null, context_pin_id: null,
    }]);
    const send = calls.find(c => c.table === "conversation_messages")!;
    expect(send.ops[0][1]).toMatchObject({ conversation_id: NEW_CONV, body: "Hello" });
  });

  it("does not reuse a conversation with a block between the two (the insert is then left to RLS)", async () => {
    const { repo, calls } = fakeClient([
      ok([convRow(CONV)]), ok(true), { data: null, error: { code: "42501", message: "row-level security" } },
    ]);
    await expect(repo.startConversation(ME, { recipientId: THEM, openingMessage: "Hi" })).rejects.toThrow("row-level security");
    expect(calls[2].ops[0][0]).toBe("insert");
    expect(calls.some(c => c.table === "conversation_messages")).toBe(false);
  });

  it("does not reuse a conversation when the block check errors (fails closed)", async () => {
    const { repo, calls } = fakeClient([
      ok([convRow(CONV)]), { data: null, error: { message: "timeout" } },
      ok({ id: NEW_CONV }), ok(msgRow(NEW_CONV, "Hi")), ok(convRow(NEW_CONV)), ok(null),
    ]);
    const conv = await repo.startConversation(ME, { recipientId: THEM, openingMessage: "Hi" });
    expect(conv.id).toBe(NEW_CONV);
    expect(calls[2].ops[0][0]).toBe("insert");
    expect(calls.some(c => c.table === "conversation_messages" && c.ops.some(o => (o[1] as { conversation_id?: string })?.conversation_id === CONV))).toBe(false);
  });

  it("does not reuse a conversation when the block check returns no answer", async () => {
    const { repo, calls } = fakeClient([
      ok([convRow(CONV)]), ok(null),
      ok({ id: NEW_CONV }), ok(msgRow(NEW_CONV, "Hi")), ok(convRow(NEW_CONV)), ok(null),
    ]);
    await repo.startConversation(ME, { recipientId: THEM, openingMessage: "Hi" });
    expect(calls[2].ops[0][0]).toBe("insert");
  });

  it("falls back to a new conversation when the lookup fails", async () => {
    const { repo, calls } = fakeClient([
      { data: null, error: { message: "timeout" } }, ok({ id: NEW_CONV }), ok(msgRow(NEW_CONV, "Hi")), ok(convRow(NEW_CONV)), ok(null),
    ]);
    const conv = await repo.startConversation(ME, { recipientId: THEM, openingMessage: "Hi" });
    expect(conv.id).toBe(NEW_CONV);
    expect(calls[1].ops[0][0]).toBe("insert");
  });

  it("skips the lookup for an id that is not a UUID", async () => {
    const { repo, calls } = fakeClient([ok({ id: NEW_CONV }), ok(msgRow(NEW_CONV, "Hi")), ok(convRow(NEW_CONV)), ok(null)]);
    await repo.startConversation(ME, { recipientId: "x),or(id.not.is.null", openingMessage: "Hi" });
    expect(calls[0].ops[0][0]).toBe("insert");
  });
});
