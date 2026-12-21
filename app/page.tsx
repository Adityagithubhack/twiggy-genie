/**
 * Day 1 landing page. The Genie chat UI lands on Day 2 (see BUILD_PLAN.md);
 * today the Commerce API + auth + seeded dataset are the working slice.
 */
export default function Home() {
  return (
    <main className="shell">
      <header className="top">
        <h1>Twiggy <span>Genie</span> 🧞</h1>
        <p>Order food from any AI assistant, over MCP — India AI Open Round 2.</p>
      </header>
      <section className="card" style={{ marginTop: 16 }}>
        <h2>Day 1: Commerce API is live</h2>
        <p className="muted">
          Seeded from the provided dataset: 120 restaurants, 3,000 dishes in Postgres.
          Genie chat + MCP server arrive next (see BUILD_PLAN.md).
        </p>
        <ul>
          <li><code>GET /restaurants?city=Bengaluru&amp;cuisine=South Indian</code></li>
          <li><code>GET /restaurants/R001/menu?veg=true</code></li>
          <li><code>POST /auth/login</code> — demo@twiggy.dev / demo1234</li>
          <li><code>POST /cart/items</code> · <code>GET /cart</code> · <code>POST /orders</code> · <code>GET /orders/:id</code> (bearer auth)</li>
        </ul>
      </section>
    </main>
  );
}
