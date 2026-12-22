"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Genie web app: streaming chat + visible tool-call activity + live cart panel.
 * Talks to POST /api/chat (NDJSON event stream) and GET /cart for the panel.
 * Login uses the seeded demo accounts (see README); the bearer token is kept
 * in memory + localStorage for the demo.
 */

interface Msg { role: "user" | "assistant"; text: string }
interface ToolLine { name: string; detail: string; ok?: boolean }
interface Cart {
  restaurant: { name: string; city: string } | null;
  items: { cart_item_id: number; name: string; quantity: number; line_total: number; veg_type: string }[];
  subtotal: number; tax: number; delivery_fee: number; total: number; item_count: number;
}
interface Order {
  order_id: number; status: string; status_step: number; total: number;
  eta_remaining_minutes: number; restaurant: { name: string };
}

const SUGGESTED = [
  "Spicy veg South Indian in Bengaluru under 400, no peanuts",
  "Chicken biryani for two in Delhi",
  "Light jain lunch in Mumbai",
  "Dessert under 150 in Pune",
  "Show my cart",
  "Track my order",
];

export default function Home() {
  const [token, setToken] = useState<string | null>(null);
  const [userName, setUserName] = useState("");
  const [email, setEmail] = useState("demo@twiggy.dev");
  const [password, setPassword] = useState("demo1234");
  const [loginError, setLoginError] = useState("");
  const [messages, setMessages] = useState<Msg[]>([
    { role: "assistant", text: "Hi, I'm Genie 🧞 Tell me a craving — cuisine, city, budget, veg/non-veg — and I'll find a dish, fill your cart, and (only after you confirm) place the order." },
  ]);
  const [toolLines, setToolLines] = useState<ToolLine[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [dbDown, setDbDown] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [messages, toolLines]);


  const refreshCart = useCallback(async (tok: string) => {
    const res = await fetch("/cart", { headers: { authorization: `Bearer ${tok}` } });
    if (res.ok) { setCart(await res.json()); setDbDown(false); }
    else if (res.status === 503) setDbDown(true);
  }, []);

// Restore a previous demo login so a refresh keeps the cart panel.
  useEffect(() => {
    const saved = localStorage.getItem("twiggy_token");
    const savedName = localStorage.getItem("twiggy_name");
    // One-time hydration from localStorage (unavailable during SSR).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved) { setToken(saved); setUserName(savedName ?? ""); refreshCart(saved); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshOrder = useCallback(async (tok: string, id: number) => {
    const res = await fetch(`/orders/${id}`, { headers: { authorization: `Bearer ${tok}` } });
    if (res.ok) setOrder(await res.json());
  }, []);

  // Poll order status so the simulator progress is visible live.
  useEffect(() => {
    if (!token || !order || order.status === "delivered") return;
    const t = setInterval(() => refreshOrder(token, order.order_id), 5000);
    return () => clearInterval(t);
  }, [token, order, refreshOrder]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setLoginError("");
    const res = await fetch("/auth/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setLoginError(data?.error?.message ?? "Login failed.");
      if (res.status === 503) setDbDown(true);
      return;
    }
    setToken(data.token);
    setUserName(data.user.name);
    localStorage.setItem("twiggy_token", data.token);
    localStorage.setItem("twiggy_name", data.user.name);
    refreshCart(data.token);
  }

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    if (!token) {
      setMessages((m) => [...m, { role: "user", text: message },
        { role: "assistant", text: "Log in first with a demo account (right panel) so I know whose cart to fill." }]);
      return;
    }
    setBusy(true);
    setInput("");
    setToolLines([]);
    const history = messages.slice(-8);
    setMessages((m) => [...m, { role: "user", text: message }, { role: "assistant", text: "" }]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ message, history, last_order_id: order?.order_id ?? null }),
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line);
          if (event.type === "text") {
            setMessages((m) => {
              const copy = [...m];
              copy[copy.length - 1] = { role: "assistant", text: copy[copy.length - 1].text + event.delta };
              return copy;
            });
          } else if (event.type === "tool_call") {
            setToolLines((t) => [...t, { name: event.name, detail: JSON.stringify(event.args) }]);
          } else if (event.type === "tool_result") {
            setToolLines((t) => [...t, { name: `↳ ${event.name}`, detail: event.summary, ok: event.ok }]);
          } else if (event.type === "order") {
            refreshOrder(token, event.order_id);
          } else if (event.type === "error") {
            setMessages((m) => {
              const copy = [...m];
              copy[copy.length - 1] = { role: "assistant", text: event.message };
              return copy;
            });
          }
        }
      }
    } catch {
      setMessages((m) => {
        const copy = [...m];
        copy[copy.length - 1] = { role: "assistant", text: "Network hiccup — please try again." };
        return copy;
      });
    } finally {
      setBusy(false);
      refreshCart(token);
    }
  }

  return (
    <main className="shell">
      <header className="top">
        <h1>Twiggy <span>Genie</span> 🧞</h1>
        <p>Order food from any AI assistant, over MCP.</p>
        {userName && <span className="badge">Signed in as {userName}</span>}
      </header>

      {dbDown && (
        <div className="card" style={{ marginTop: 16 }}>
          <strong>Database not configured yet.</strong>
          <p className="muted">Set <code>DATABASE_URL</code> (Neon Postgres) and run <code>npm run seed</code> — see README. The UI still renders; ordering needs the DB.</p>
        </div>
      )}

      <div className="grid">
        <section className="card">
          <h2>Genie chat</h2>
          <div className="chatlog" ref={logRef}>
            {messages.map((m, i) => (
              <div key={i} className={`msg ${m.role}`}>{m.text || (busy ? "…" : "")}</div>
            ))}
            {toolLines.length > 0 && (
              <div className="tools" aria-label="Tool call activity">
                {toolLines.map((t, i) => (
                  <div key={i} className={t.ok ? "ok" : ""}>⚙ {t.name} {t.detail}</div>
                ))}
              </div>
            )}
          </div>
          <div className="prompts">
            {SUGGESTED.map((s) => (
              <button key={s} onClick={() => send(s)} disabled={busy}>{s}</button>
            ))}
          </div>
          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)}
              placeholder="e.g. spicy veg biryani in Bengaluru under 400" aria-label="Message Genie" />
            <button type="submit" disabled={busy}>{busy ? "Working…" : "Send"}</button>
          </form>
        </section>

        <aside style={{ display: "grid", gap: 16, alignContent: "start" }}>
          {!token ? (
            <section className="card">
              <h2>Demo login</h2>
              <form className="login" onSubmit={login}>
                <input value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" />
                <button className="primary" type="submit">Log in</button>
                {loginError && <p className="error">{loginError}</p>}
                <p className="muted">Seeded accounts: demo@twiggy.dev / demo1234 and priya@twiggy.dev / priya1234. The same login token works for the API and MCP server.</p>
              </form>
            </section>
          ) : (
            <section className="card">
              <h2>Your cart {cart?.restaurant ? `· ${cart.restaurant.name}` : ""}</h2>
              {!cart || cart.item_count === 0 ? (
                <p className="muted">Empty. Ask Genie for something tasty.</p>
              ) : (
                <>
                  {cart.items.map((i) => (
                    <div className="cartline" key={i.cart_item_id}>
                      <span>{i.quantity} × {i.name} <span className="muted">({i.veg_type})</span></span>
                      <span>Rs.{i.line_total}</span>
                    </div>
                  ))}
                  <div className="totals">
                    <div className="row"><span>Subtotal</span><span>Rs.{cart.subtotal}</span></div>
                    <div className="row"><span>GST (5%)</span><span>Rs.{cart.tax}</span></div>
                    <div className="row"><span>Delivery</span><span>{cart.delivery_fee === 0 ? "Free" : `Rs.${cart.delivery_fee}`}</span></div>
                    <div className="row grand"><span>Total</span><span>Rs.{cart.total}</span></div>
                  </div>
                  <button className="primary" style={{ marginTop: 12, width: "100%" }}
                    onClick={() => send("confirm")} disabled={busy}>
                    Confirm &amp; place order
                  </button>
                </>
              )}
            </section>
          )}

          {order && (
            <section className="card">
              <h2>Order #{order.order_id} · {order.restaurant.name}</h2>
              <div className="steps">
                {[1, 2, 3, 4, 5].map((s) => <span key={s} className={s <= order.status_step ? "on" : ""} />)}
              </div>
              <p style={{ margin: 0 }}>
                <strong>{order.status.replaceAll("_", " ")}</strong>
                {order.status !== "delivered" && <> · ETA ~{order.eta_remaining_minutes} min</>}
                {" "}· Rs.{order.total}
              </p>
            </section>
          )}
        </aside>
      </div>

      <footer>
        Commerce API: <code>GET /restaurants</code> · <code>GET /restaurants/:id/menu</code> ·{" "}
        <code>POST /cart/items</code> · <code>GET /cart</code> · <code>POST /orders</code> ·{" "}
        <code>GET /orders/:id</code> — MCP endpoint: <code>POST /mcp</code> (bearer auth). See README to connect Claude/ChatGPT.
      </footer>
    </main>
  );
}
