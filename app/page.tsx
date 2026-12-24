"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Genie web app: streaming chat + visible tool activity + live cart panel.
 * Tool calls are shown as friendly status steps ("Searching restaurants in
 * Delhi…", "Added to cart") — never raw function names or JSON — while still
 * making the agent's work visible, as the brief requires.
 * Talks to POST /api/chat (NDJSON event stream) and the cart endpoints.
 */

interface Step { icon: string; label: string; state: "running" | "done" | "error"; tool: string }
interface Msg { role: "user" | "assistant"; text: string; steps?: Step[] }
interface ChatOption {
  n: number; menu_item_id: string; name: string; restaurant_id: string;
  restaurant_name: string; city?: string; price: number; quantity: number;
}
interface CartItem {
  cart_item_id: number; id: string; name: string; quantity: number;
  line_total: number; price: number; veg_type: string; spice_level?: number;
}
interface Cart {
  restaurant: { name: string; city: string } | null;
  items: CartItem[];
  subtotal: number; tax: number; delivery_fee: number; total: number; item_count: number;
}
interface Order {
  order_id: number; status: string; status_step: number; total: number;
  eta_remaining_minutes: number; restaurant: { name: string };
}

const SUGGESTED = [
  "🌶️ Spicy veg South Indian in Bengaluru under 400, no peanuts",
  "🍗 Chicken biryani for two in Delhi",
  "🥗 Light jain lunch in Mumbai",
  "🍮 Dessert under 150 in Pune",
  "🧺 Show my cart",
  "🛵 Track my order",
];
const CITY_CHIPS = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ORDER_STEPS = ["Placed", "Confirmed", "Preparing", "On the way", "Delivered"];
const FREE_DELIVERY_AT = 499;

/** Friendly label for a tool call starting (args are only used for human context). */
function stepStart(name: string, args: Record<string, unknown>): { icon: string; label: string } {
  const city = typeof args.city === "string" && args.city ? ` in ${args.city}` : "";
  const query = typeof args.query === "string" && args.query ? ` for “${args.query}”` : "";
  switch (name) {
    case "search_restaurants": return { icon: "🔍", label: `Searching restaurants${city}${query}…` };
    case "get_menu": return { icon: "🍽️", label: "Checking the menu…" };
    case "add_to_cart": return { icon: "🛒", label: "Adding to your cart…" };
    case "view_cart": return { icon: "🧺", label: "Checking your cart…" };
    case "place_order": return { icon: "🧾", label: "Placing your order…" };
    case "track_order": return { icon: "🛵", label: "Tracking your order…" };
    default: return { icon: "✨", label: "Working on it…" };
  }
}

/** Friendly label for a finished tool call, derived from the server summary. */
function stepDone(name: string, ok: boolean, summary: string): { icon: string; label: string } {
  if (!ok) {
    if (/add not requested/i.test(summary)) return { icon: "⏸️", label: "Waiting for you to pick from the list" };
    if (/confirmation/i.test(summary)) return { icon: "⏸️", label: "Waiting for your confirmation before ordering" };
    return { icon: "⚠️", label: "That step hit a snag — trying another way" };
  }
  const num = (re: RegExp) => summary.match(re)?.[1];
  switch (name) {
    case "search_restaurants": {
      const n = num(/^(\d+) restaurants/);
      return n === "0"
        ? { icon: "🔍", label: "No exact match — widening the search" }
        : { icon: "✅", label: `Found ${n ?? "some"} restaurants` };
    }
    case "get_menu": return { icon: "✅", label: `Menu ready · ${num(/^(\d+) dishes/) ?? "—"} dishes` };
    case "add_to_cart": return { icon: "✅", label: `Added to cart · total ₹${num(/total Rs\.([\d.]+)/) ?? "—"}` };
    case "view_cart": return { icon: "✅", label: `Cart checked · ${num(/cart: (\d+)/) ?? "0"} item(s), ₹${num(/total Rs\.([\d.]+)/) ?? "0"}` };
    case "place_order": return { icon: "🎉", label: `Order placed · ₹${num(/total Rs\.([\d.]+)/) ?? "—"}, ETA ${num(/ETA (\d+)/) ?? "—"} min` };
    case "track_order": return { icon: "✅", label: `Order is ${num(/: ([a-z_]+),/)?.replaceAll("_", " ") ?? "on its way"}` };
    default: return { icon: "✅", label: "Done" };
  }
}

/** Collapse consecutive identical status steps ("Menu ready · 25 dishes"
 *  twice) into one — the agent may check several menus in a row. */
function dedupeSteps(steps: Step[]): Step[] {
  return steps.filter((s, i) => i === 0 || s.label !== steps[i - 1].label);
}

/** Minimal safe markdown: **bold** only, everything else is plain React text. */
function renderText(text: string) {
  return text.split("\n").map((line, li) => (
    <span key={li}>
      {line.split(/(\*\*[^*]+\*\*)/g).map((part, pi) =>
        part.startsWith("**") && part.endsWith("**")
          ? <strong key={pi}>{part.slice(2, -2)}</strong>
          : <span key={pi}>{part}</span>)}
      {li < text.split("\n").length - 1 && <br />}
    </span>
  ));
}

export default function Home() {
  const [token, setToken] = useState<string | null>(null);
  const [userName, setUserName] = useState("");
  const [email, setEmail] = useState("demo@twiggy.dev");
  const [password, setPassword] = useState("demo1234");
  const [loginError, setLoginError] = useState("");
  const [messages, setMessages] = useState<Msg[]>([
    { role: "assistant", text: "Hi, I'm Genie 🧞 Tell me a craving — dish, city (or 'near me'), budget, veg/non-veg — and I'll show a numbered list of matching dishes. Bolo '2 wala add kardo' to add one; I never add or order by myself." },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [lastOptions, setLastOptions] = useState<ChatOption[]>([]);
  const [order, setOrder] = useState<Order | null>(null);
  const [dbDown, setDbDown] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" }); }, [messages]);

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

  function logout() {
    setToken(null); setUserName(""); setCart(null); setOrder(null);
    localStorage.removeItem("twiggy_token");
    localStorage.removeItem("twiggy_name");
  }

  /** Cart mutations via the existing endpoints; each returns the fresh cart. */
  async function cartAction(fn: () => Promise<Response>) {
    if (!token || cartBusy) return;
    setCartBusy(true);
    try {
      const res = await fn();
      if (res.ok) setCart(await res.json());
      else await refreshCart(token);
    } catch { await refreshCart(token); }
    finally { setCartBusy(false); }
  }
  const auth = () => ({ authorization: `Bearer ${token}` });
  const removeItem = (item: CartItem) =>
    cartAction(() => fetch(`/cart/items/${item.cart_item_id}`, { method: "DELETE", headers: auth() }));
  const clearCart = () => cartAction(async () => {
    let last: Response | null = null;
    for (const item of cart?.items ?? []) {
      last = await fetch(`/cart/items/${item.cart_item_id}`, { method: "DELETE", headers: auth() });
    }
    return last ?? fetch("/cart", { headers: auth() });
  });
  const changeQty = (item: CartItem, delta: number) => cartAction(async () => {
    if (delta > 0) {
      return fetch("/cart/items", {
        method: "POST", headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({ menu_item_id: item.id, quantity: 1 }),
      });
    }
    // No decrement endpoint: remove the line, re-add one fewer (same restaurant).
    const del = await fetch(`/cart/items/${item.cart_item_id}`, { method: "DELETE", headers: auth() });
    if (!del.ok || item.quantity <= 1) return del;
    return fetch("/cart/items", {
      method: "POST", headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ menu_item_id: item.id, quantity: item.quantity - 1 }),
    });
  });

  function patchLast(fn: (m: Msg) => Msg) {
    setMessages((m) => { const copy = [...m]; copy[copy.length - 1] = fn(copy[copy.length - 1]); return copy; });
  }

  async function send(raw: string) {
    const message = (SUGGESTED.includes(raw) ? raw.replace(/^\S+\s+/, "") : raw).trim(); // strip prompt emoji
    if (!message || busy) return;
    if (!token) {
      setMessages((m) => [...m, { role: "user", text: message },
        { role: "assistant", text: "Log in first with a demo account so I know whose cart to fill." }]);
      return;
    }
    setBusy(true);
    setInput("");
    const history = messages.slice(-8).map(({ role, text }) => ({ role, text }));
    setMessages((m) => [...m, { role: "user", text: message }, { role: "assistant", text: "", steps: [] }]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ message, history, last_order_id: order?.order_id ?? null, last_options: lastOptions }),
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let gotText = false;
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
            gotText = true;
            patchLast((m) => ({ ...m, text: m.text + event.delta }));
          } else if (event.type === "tool_call") {
            const s = stepStart(event.name, event.args ?? {});
            patchLast((m) => ({ ...m, steps: [...(m.steps ?? []), { ...s, state: "running", tool: event.name }] }));
          } else if (event.type === "tool_result") {
            const s = stepDone(event.name, event.ok, event.summary ?? "");
            patchLast((m) => {
              const steps = [...(m.steps ?? [])];
              const i = steps.map((x) => x.tool).lastIndexOf(event.name);
              const doneStep: Step = { ...s, state: event.ok ? "done" : "error", tool: event.name };
              if (i >= 0 && steps[i].state === "running") steps[i] = doneStep; else steps.push(doneStep);
              return { ...m, steps };
            });
          } else if (event.type === "options") {
            setLastOptions(event.options ?? []);
          } else if (event.type === "order") {
            refreshOrder(token, event.order_id);
          } else if (event.type === "error") {
            gotText = true;
            patchLast((m) => ({ ...m, text: event.message }));
          }
        }
      }
      // Stream ended with steps but no reply (slow turn cut off): never
      // leave an empty bubble — say so and invite a retry.
      if (!gotText) {
        patchLast((m) => ({ ...m, text: m.text || "That took too long — please try again, jaise 'biryani in Delhi'." }));
      }
    } catch {
      patchLast((m) => ({ ...m, text: m.text || "Network hiccup — please try again." }));
    } finally {
      setBusy(false);
      refreshCart(token);
    }
  }

  // Starter suggestions only before the first user message; once Acha has
  // typed his own dish they just clutter the chat. When Genie asks for the
  // city (near-me), show city chips instead so answering is one tap.
  const started = messages.some((m) => m.role === "user");
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const awaitingCity = started && !busy &&
    !!lastAssistant?.text.includes("kis city/area me ho");
  const toFreeDelivery = cart ? Math.max(0, FREE_DELIVERY_AT - cart.subtotal) : FREE_DELIVERY_AT;

  return (
    <main className="shell">
      <header className="hero">
        <div className="hero-text">
          <h1>Twiggy <span>Genie</span> 🧞</h1>
          <p>Order food from any AI assistant, over MCP. Tell Genie a craving — it shows a numbered list, you pick by number (2 wala add kardo), and it orders only after you confirm.</p>
          <div className="hero-chips">
            <span>🍴 120 restaurants</span><span>🍛 3,000 dishes</span><span>🏙️ 6 cities</span><span>🔌 MCP-ready</span>
          </div>
        </div>
        {userName && (
          <div className="hero-user">
            <span className="badge">👋 {userName}</span>
            <button className="ghost" onClick={logout}>Log out</button>
          </div>
        )}
      </header>

      <section className="how" aria-label="How Twiggy Genie works">
        <div><strong>1 · Craving bolo</strong><span>Dish + city, ya “near me” — Genie numbered list dikhayega, khud kuch add nahi karega.</span></div>
        <div><strong>2 · Number pick karo</strong><span>“2 wala add kardo” — cart panel me quantity, remove aur clear-all controls hain.</span></div>
        <div><strong>3 · Confirm, phir track</strong><span>Order sirf tumhare confirm par; status placed → delivered live tracker me.</span></div>
        <div><strong>🔌 MCP endpoint</strong><span><code>POST /mcp</code> — same tools, kisi bhi AI assistant se (README me setup).</span></div>
      </section>

      {dbDown && (
        <div className="card warn">
          <strong>Database not configured yet.</strong>
          <p className="muted">Set <code>DATABASE_URL</code> (Neon Postgres) and run <code>npm run seed</code> — see README. The UI still renders; ordering needs the DB.</p>
        </div>
      )}

      <div className="grid">
        <section className="card chat-card">
          <div className="card-head">
            <h2>🧞 Genie chat</h2>
            <span className="live-dot" aria-label="live" />
          </div>
          <div className="chatlog" ref={logRef} aria-live="polite">
            {messages.map((m, i) => (
              <div key={i} className={`turn ${m.role}`}>
                {m.steps && m.steps.length > 0 && (
                  <ul className="steps-list" aria-label="What Genie is doing">
                    {(() => { const steps = dedupeSteps(m.steps); return (steps.length > 7
                      ? [...steps.slice(0, 3),
                         { icon: "…", label: `${steps.length - 6} more steps`, state: "done" as const, tool: "more" },
                         ...steps.slice(-3)]
                      : steps); })().map((s, j) => (
                      <li key={j} className={`step ${s.state}`}>
                        <span className="step-icon">{s.state === "running" ? <span className="spinner" /> : s.icon}</span>
                        <span>{s.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {(m.text || (busy && i === messages.length - 1)) && (
                  <div className={`msg ${m.role}`}>
                    {m.text ? renderText(m.text) : <span className="typing"><i /><i /><i /></span>}
                  </div>
                )}
              </div>
            ))}
          </div>
          {!started && (
            <div className="prompts">
              {SUGGESTED.map((s) => (
                <button key={s} onClick={() => send(s)} disabled={busy}>{s}</button>
              ))}
            </div>
          )}
          {awaitingCity && (
            <div className="prompts" aria-label="Pick your city">
              {CITY_CHIPS.map((c) => (
                <button key={c} onClick={() => send(c)} disabled={busy}>📍 {c}</button>
              ))}
            </div>
          )}
          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)}
              placeholder="Craving? e.g. teekha shakahari khana, 400 ke andar…" aria-label="Message Genie" />
            <button type="submit" disabled={busy || !input.trim()} aria-label="Send">
              {busy ? "…" : "Send ➤"}
            </button>
          </form>
        </section>

        <aside className="side">
          {!token ? (
            <section className="card">
              <h2>🔐 Demo login</h2>
              <form className="login" onSubmit={login}>
                <input value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" />
                <button className="primary" type="submit">Log in &amp; start ordering</button>
                {loginError && <p className="error">{loginError}</p>}
                <div className="demo-switch" aria-label="Seeded demo accounts">
                  <button type="button" className={email === "demo@twiggy.dev" ? "on" : ""}
                    onClick={() => { setEmail("demo@twiggy.dev"); setPassword("demo1234"); }}>
                    demo@twiggy.dev · veg, Bengaluru
                  </button>
                  <button type="button" className={email === "priya@twiggy.dev" ? "on" : ""}
                    onClick={() => { setEmail("priya@twiggy.dev"); setPassword("priya1234"); }}>
                    priya@twiggy.dev · non-veg, Delhi
                  </button>
                </div>
                <p className="muted">Seeded accounts: demo@twiggy.dev / demo1234 and priya@twiggy.dev / priya1234. The same token works for the API and MCP server.</p>
              </form>
            </section>
          ) : (
            <section className="card cart-card">
              <div className="card-head">
                <h2>🧺 Your cart{cart?.restaurant ? <span className="cart-rest"> · {cart.restaurant.name}</span> : ""}</h2>
                {cart && cart.item_count > 0 && (
                  <button className="ghost danger" onClick={clearCart} disabled={cartBusy || busy}>Clear all</button>
                )}
              </div>
              {!cart || cart.item_count === 0 ? (
                <div className="empty-cart">
                  <div className="empty-emoji">🍽️</div>
                  <p><strong>Your cart is empty</strong></p>
                  <p className="muted">Ask Genie for something tasty — dish + city bolo, list se number pick karo.</p>
                </div>
              ) : (
                <>
                  {cart.items.map((i) => (
                    <div className="cartline" key={i.cart_item_id}>
                      <span className={`veg-dot ${i.veg_type}`} title={i.veg_type} />
                      <div className="cartline-main">
                        <span className="cartline-name">{i.name}</span>
                        <span className="muted">₹{i.price} each</span>
                      </div>
                      <div className="qty">
                        <button onClick={() => changeQty(i, -1)} disabled={cartBusy || busy} aria-label={`Remove one ${i.name}`}>−</button>
                        <span>{i.quantity}</span>
                        <button onClick={() => changeQty(i, 1)} disabled={cartBusy || busy} aria-label={`Add one ${i.name}`}>+</button>
                      </div>
                      <span className="cartline-total">₹{i.line_total}</span>
                      <button className="remove" onClick={() => removeItem(i)} disabled={cartBusy || busy}
                        aria-label={`Remove ${i.name} from cart`} title="Remove">×</button>
                    </div>
                  ))}
                  <div className="free-del">
                    {toFreeDelivery > 0
                      ? <>Add <strong>₹{toFreeDelivery.toFixed(0)}</strong> more for free delivery 🚚</>
                      : <>🎉 You unlocked <strong>free delivery</strong></>}
                    <div className="free-bar"><span style={{ width: `${Math.min(100, (cart.subtotal / FREE_DELIVERY_AT) * 100)}%` }} /></div>
                  </div>
                  <div className="totals">
                    <div className="row"><span>Subtotal</span><span>₹{cart.subtotal}</span></div>
                    <div className="row"><span>GST (5%)</span><span>₹{cart.tax}</span></div>
                    <div className="row"><span>Delivery</span><span>{cart.delivery_fee === 0 ? "Free 🎉" : `₹${cart.delivery_fee}`}</span></div>
                    <div className="row grand"><span>Total</span><span>₹{cart.total}</span></div>
                  </div>
                  <button className="primary big" onClick={() => send("confirm")} disabled={busy || cartBusy}>
                    ✅ Confirm &amp; place order · ₹{cart.total}
                  </button>
                  <p className="muted center">Genie never orders without your confirmation.</p>
                </>
              )}
            </section>
          )}

          {order && (
            <section className="card order-card">
              <h2>🛵 Order #{order.order_id} · {order.restaurant.name}</h2>
              <div className="tracker">
                {ORDER_STEPS.map((label, idx) => (
                  <div key={label} className={`track ${idx + 1 <= order.status_step ? "on" : ""}`}>
                    <span className="track-dot">{idx + 1 <= order.status_step ? "✓" : idx + 1}</span>
                    <span className="track-label">{label}</span>
                  </div>
                ))}
              </div>
              <p className="order-meta">
                <strong>{order.status.replaceAll("_", " ")}</strong>
                {order.status !== "delivered" && <> · ETA ~{order.eta_remaining_minutes} min</>}
                {" "}· ₹{order.total}
              </p>
            </section>
          )}
        </aside>
      </div>

      <footer>
        Commerce API: <code>GET /restaurants</code> · <code>GET /restaurants/:id/menu</code> ·{" "}
        <code>POST /cart/items</code> · <code>GET /cart</code> · <code>DELETE /cart/items/:id</code> ·{" "}
        <code>POST /orders</code> · <code>GET /orders/:id</code> — MCP: <code>POST /mcp</code> (bearer auth).{" "}
        <a href="https://github.com/Adityagithubhack/twiggy-genie#readme">README</a> ·{" "}
        <a href="https://github.com/Adityagithubhack/twiggy-genie/blob/main/ARCHITECTURE.md">ARCHITECTURE</a>{" "}
        — MCP setup for Claude/ChatGPT/Cursor is in the README.
      </footer>
    </main>
  );
}
