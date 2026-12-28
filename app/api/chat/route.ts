import { getAuthUser } from "@/lib/auth";
import { runAgent, sanitizeMemory, type AgentEvent, type ChatOption } from "@/lib/agent";
import { errorBody, unauthorized } from "@/lib/errors";

export const runtime = "nodejs";
// Chat may run several LLM/tool steps; give it the full minute so the
// stream is not cut mid-turn (the agent bounds each LLM call itself).
export const maxDuration = 60;

/**
 * POST /api/chat { message, history?, last_order_id? } (bearer auth)
 * Streams newline-delimited JSON events:
 *   {type:"tool_call",name,args} {type:"tool_result",name,ok,summary}
 *   {type:"text",delta} {type:"options",options} {type:"order",order_id} {type:"done"}
 * so the UI can show visible tool-call activity next to the streaming reply.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const message = String(body.message ?? "").trim().slice(0, 2000);
  // Sanitize client-supplied history: only role/text strings, capped sizes.
  const history = (Array.isArray(body.history) ? body.history : [])
    .filter((h: unknown) => h && typeof h === "object")
    .map((h: { role?: unknown; text?: unknown }) => ({
      role: h.role === "assistant" ? "assistant" : "user",
      text: String(h.text ?? "").slice(0, 2000),
    }))
    .filter((h: { text: string }) => h.text)
    .slice(-20);
  // Last numbered list the client was shown, echoed back so "add number 2"
  // works across serverless instances. Only ids/numbers are trusted;
  // add_to_cart re-validates the dish and price from the DB.
  const lastOptions: ChatOption[] = (Array.isArray(body.last_options) ? body.last_options : [])
    .filter((o: unknown) => o && typeof o === "object")
    .map((o: Record<string, unknown>) => ({
      n: Number(o.n),
      menu_item_id: String(o.menu_item_id ?? ""),
      name: String(o.name ?? "").slice(0, 120),
      restaurant_id: String(o.restaurant_id ?? ""),
      restaurant_name: String(o.restaurant_name ?? "").slice(0, 120),
      city: typeof o.city === "string" ? o.city.slice(0, 60) : undefined,
      price: Number(o.price) || 0,
      quantity: Math.min(50, Math.max(1, Number(o.quantity) || 1)),
    }))
    .filter((o: ChatOption) => Number.isInteger(o.n) && o.n >= 1 && o.n <= 9 &&
      /^D\d{4}$/.test(o.menu_item_id))
    .slice(0, 5);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: AgentEvent | { type: "error"; message: string }) =>
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      try {
        const user = await getAuthUser(req);
        if (!user) throw unauthorized();
        if (!message) throw new Error("message is required");
        await runAgent(
          user, message, history,
          typeof body.last_order_id === "number" ? body.last_order_id : null,
          emit,
          lastOptions,
          sanitizeMemory(body.conversation_memory),
        );
      } catch (err) {
        const { body: errBody } = errorBody(err) as { body: { error: { message: string; hint?: string } } };
        emit({ type: "error", message: `${errBody.error.message}${errBody.error.hint ? ` ${errBody.error.hint}` : ""}` });
        emit({ type: "done" });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}
