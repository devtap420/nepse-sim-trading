/* NEPSE Sim — terminal frontend */

const POLL_MS = 3000;

let stocks = [];
let selectedSymbol = null;
let lastPrices = {};
let chart = null;
let seenNewsKeys = new Set();

const fmt = (n) =>
  Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sign = (n) => (n >= 0 ? "+" : "");
const cls = (n) => (n >= 0 ? "up" : "down");

/* ── clock ─────────────────────────────────────────────────────── */
setInterval(() => {
  document.getElementById("clock").textContent = new Date().toLocaleTimeString("en-GB");
}, 1000);

/* ── toasts ────────────────────────────────────────────────────── */
const TOAST_MS = 3500;
const MAX_TOASTS = 5;

function toast(msg, isError = false) {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast${isError ? " error" : ""}`;
  el.textContent = msg;
  container.appendChild(el);

  while (container.children.length > MAX_TOASTS) container.firstChild.remove();

  setTimeout(() => {
    el.classList.add("leaving");
    el.addEventListener("transitionend", () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 500); // fallback if transitionend never fires
  }, TOAST_MS);
}

/* ── watchlist ─────────────────────────────────────────────────── */
function buildRow(s) {
  const tr = document.createElement("tr");
  tr.dataset.symbol = s.symbol;
  tr.innerHTML = `
    <td class="cell-sym"><span class="sym">${s.symbol}</span><span class="co">${s.name}</span></td>
    <td class="cell-price"></td>
    <td class="cell-chg"></td>
    <td class="cell-trade">
      <input class="qty-input" type="number" min="1" value="10" aria-label="Quantity for ${s.symbol}">
      <button class="btn-buy">B</button>
      <button class="btn-sell">S</button>
    </td>`;
  tr.addEventListener("click", () => selectStock(s.symbol));
  const qty = () => parseInt(tr.querySelector(".qty-input").value, 10) || 0;
  tr.querySelector(".qty-input").addEventListener("click", (e) => e.stopPropagation());
  tr.querySelector(".btn-buy").addEventListener("click", (e) => {
    e.stopPropagation();
    trade("buy", s.symbol, qty());
  });
  tr.querySelector(".btn-sell").addEventListener("click", (e) => {
    e.stopPropagation();
    trade("sell", s.symbol, qty());
  });
  return tr;
}

function renderStocks() {
  const tbody = document.getElementById("stock-tbody");
  for (const s of stocks) {
    let tr = tbody.querySelector(`tr[data-symbol="${s.symbol}"]`);
    if (!tr) {
      tr = buildRow(s);
      tbody.appendChild(tr);
    }
    tr.querySelector(".cell-price").textContent = fmt(s.price);
    const chg = tr.querySelector(".cell-chg");
    chg.textContent = `${sign(s.change_pct)}${s.change_pct.toFixed(2)}%`;
    chg.className = `cell-chg ${cls(s.change_pct)}`;
    tr.classList.toggle("selected", s.symbol === selectedSymbol);

    const prev = lastPrices[s.symbol];
    if (prev !== undefined && prev !== s.price) {
      tr.classList.remove("flash-up", "flash-down");
      void tr.offsetWidth; // restart animation
      tr.classList.add(s.price > prev ? "flash-up" : "flash-down");
    }
    lastPrices[s.symbol] = s.price;
  }
}

/* ── ticker tape ───────────────────────────────────────────────── */
function renderTape() {
  const track = document.getElementById("ticker-track");
  track.innerHTML = stocks
    .map(
      (s) =>
        `<span class="tick-item"><span class="sym">${s.symbol}</span>` +
        `<span class="${cls(s.change_pct)}">${fmt(s.price)} ${s.change_pct >= 0 ? "▲" : "▼"}${Math.abs(s.change_pct).toFixed(2)}%</span></span>`
    )
    .join("");
}

/* ── indicators ────────────────────────────────────────────────── */
function smaSeries(prices, n) {
  return prices.map((_, i) => {
    if (i < n - 1) return null;
    let sum = 0;
    for (let j = i - n + 1; j <= i; j++) sum += prices[j];
    return sum / n;
  });
}

function rsi(prices, n = 14) {
  if (prices.length < n + 1) return null;
  let gains = 0, losses = 0;
  for (let i = prices.length - n; i < prices.length; i++) {
    const d = prices[i] - prices[i - 1];
    if (d > 0) gains += d;
    else losses -= d;
  }
  if (losses === 0) return 100;
  const rs = gains / n / (losses / n);
  return 100 - 100 / (1 + rs);
}

function volatility(prices, n = 20) {
  const changes = [];
  for (let i = Math.max(1, prices.length - n); i < prices.length; i++) {
    changes.push(((prices[i] - prices[i - 1]) / prices[i - 1]) * 100);
  }
  if (changes.length < 2) return null;
  const mean = changes.reduce((a, b) => a + b, 0) / changes.length;
  const variance = changes.reduce((a, b) => a + (b - mean) ** 2, 0) / changes.length;
  return Math.sqrt(variance);
}

/* ── chart ─────────────────────────────────────────────────────── */
const GAIN = "#16c784";
const LOSS = "#f6465d";
const SMA_COLOR = "#58a6ff";

function initChart() {
  const ctx = document.getElementById("price-chart").getContext("2d");
  chart = new Chart(ctx, {
    type: "line",
    data: { labels: [], datasets: [
      {
        label: "PRICE",
        data: [],
        borderColor: GAIN,
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHoverBackgroundColor: GAIN,
        tension: 0.25,
        fill: true,
      },
      {
        label: "SMA 10",
        data: [],
        borderColor: SMA_COLOR,
        borderWidth: 1.5,
        borderDash: [5, 4],
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHoverBackgroundColor: SMA_COLOR,
        tension: 0.25,
        fill: false,
        spanGaps: false,
      },
    ] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "top",
          align: "end",
          labels: {
            color: "#9aa7b4",
            boxWidth: 16,
            boxHeight: 2,
            padding: 14,
            font: { family: "'IBM Plex Mono', monospace", size: 10 },
          },
        },
        tooltip: {
          backgroundColor: "#131a23",
          borderColor: "rgba(255,255,255,0.12)",
          borderWidth: 1,
          titleColor: "#9aa7b4",
          bodyColor: "#e6edf3",
          titleFont: { family: "'IBM Plex Mono', monospace", size: 11 },
          bodyFont: { family: "'IBM Plex Mono', monospace", size: 13 },
          displayColors: false,
          callbacks: {
            title: (items) => `tick ${items[0].label}`,
            label: (item) =>
              item.parsed.y == null ? undefined : `${item.dataset.label}  NPR ${fmt(item.parsed.y)}`,
          },
        },
      },
      scales: {
        x: { display: false },
        y: {
          position: "right",
          grid: { color: "#1c2430", drawTicks: false },
          border: { display: false },
          ticks: {
            color: "#8b949e",
            font: { family: "'IBM Plex Mono', monospace", size: 11 },
            padding: 8,
            maxTicksLimit: 6,
            callback: (v) => fmt(v),
          },
        },
      },
    },
  });
}

function updateChart() {
  const s = stocks.find((x) => x.symbol === selectedSymbol);
  if (!s || !chart) return;

  document.getElementById("chart-symbol").textContent = s.symbol;
  document.getElementById("chart-name").textContent = `${s.name} · ${s.sector}`;
  document.getElementById("chart-price").textContent = `NPR ${fmt(s.price)}`;
  const chgEl = document.getElementById("chart-change");
  chgEl.textContent = `${sign(s.change)}${fmt(s.change)} (${sign(s.change_pct)}${s.change_pct.toFixed(2)}%)`;
  chgEl.className = `chart-change mono ${cls(s.change_pct)}`;

  const up = s.change >= 0;
  const color = up ? GAIN : LOSS;
  const ds = chart.data.datasets[0];
  ds.borderColor = color;
  ds.pointHoverBackgroundColor = color;
  ds.backgroundColor = (ctx) => {
    const g = ctx.chart.ctx.createLinearGradient(0, 0, 0, ctx.chart.height || 300);
    g.addColorStop(0, up ? "rgba(22,199,132,0.18)" : "rgba(246,70,93,0.18)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    return g;
  };
  chart.data.labels = s.history.map((_, i) => i + 1);
  ds.data = s.history;
  chart.data.datasets[1].data = smaSeries(s.history, 10);
  chart.update("none");

  updateTA(s);
}

/* ── technical analysis panel ──────────────────────────────────── */
function updateTA(s) {
  document.getElementById("ta-symbol").textContent = `${s.symbol} · ${s.history.length} TICKS`;

  // SMA 10
  const smaEl = document.getElementById("ta-sma");
  const diffEl = document.getElementById("ta-sma-diff");
  const smaVals = smaSeries(s.history, 10);
  const sma = smaVals[smaVals.length - 1];
  if (sma == null) {
    smaEl.textContent = "—";
    diffEl.textContent = "warming up…";
    diffEl.className = "ta-sub mono";
  } else {
    smaEl.textContent = fmt(sma);
    const diff = ((s.price - sma) / sma) * 100;
    diffEl.textContent = `price ${sign(diff)}${diff.toFixed(2)}% vs SMA`;
    diffEl.className = `ta-sub mono ${cls(diff)}`;
  }

  // RSI 14
  const rsiVal = rsi(s.history, 14);
  const rsiEl = document.getElementById("ta-rsi");
  const stateEl = document.getElementById("ta-rsi-state");
  const marker = document.getElementById("ta-rsi-marker");
  if (rsiVal == null) {
    rsiEl.textContent = "—";
    stateEl.textContent = "";
    stateEl.className = "rsi-state mono";
    marker.style.left = "50%";
  } else {
    rsiEl.textContent = rsiVal.toFixed(1);
    marker.style.left = `${rsiVal}%`;
    if (rsiVal > 70) {
      rsiEl.className = "ta-value mono down";
      stateEl.textContent = "OVERBOUGHT";
      stateEl.className = "rsi-state mono hot";
    } else if (rsiVal < 30) {
      rsiEl.className = "ta-value mono up";
      stateEl.textContent = "OVERSOLD";
      stateEl.className = "rsi-state mono cold";
    } else {
      rsiEl.className = "ta-value mono";
      stateEl.textContent = "NEUTRAL";
      stateEl.className = "rsi-state mono flat";
    }
  }

  // Volatility (σ of last 20 tick-to-tick % changes)
  const vol = volatility(s.history, 20);
  document.getElementById("ta-vol").textContent = vol == null ? "—" : `${vol.toFixed(2)}%`;
}

function selectStock(symbol) {
  selectedSymbol = symbol;
  renderStocks();
  updateChart();
}

/* ── portfolio ─────────────────────────────────────────────────── */
function renderPortfolio(p) {
  document.getElementById("pf-total").textContent = fmt(p.total_value);
  document.getElementById("pf-cash").textContent = fmt(p.cash);
  document.getElementById("pf-invested").textContent = fmt(p.holdings_value);

  const pnlEl = document.getElementById("pf-pnl");
  pnlEl.textContent = `${sign(p.total_pnl)}${fmt(p.total_pnl)} (${sign(p.total_pnl_pct)}${p.total_pnl_pct.toFixed(2)}%)`;
  pnlEl.className = `stat-delta mono ${cls(p.total_pnl)}`;

  const tbody = document.getElementById("holdings-tbody");
  if (!p.holdings.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="4">No positions open</td></tr>`;
    return;
  }
  tbody.innerHTML = p.holdings
    .map(
      (h) => `<tr>
        <td>${h.symbol}</td>
        <td class="num">${h.qty}</td>
        <td class="num">${fmt(h.avg_cost)}</td>
        <td class="num ${cls(h.pnl)}">${sign(h.pnl)}${fmt(h.pnl)}<span class="pnl-sub">${sign(h.pnl_pct)}${h.pnl_pct.toFixed(2)}%</span></td>
      </tr>`
    )
    .join("");
}

/* ── trading ───────────────────────────────────────────────────── */
async function trade(side, symbol, quantity) {
  if (quantity <= 0) return toast("Enter a valid quantity", true);
  try {
    const res = await fetch(`/api/${side}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stock: symbol, quantity }),
    });
    const data = await res.json();
    if (!res.ok) return toast(data.error || "Trade failed", true);
    toast(data.message);
    await refresh();
  } catch {
    toast("Network error — is the server running?", true);
  }
}

/* ── reset ─────────────────────────────────────────────────────── */
document.getElementById("btn-reset").addEventListener("click", async () => {
  const ok = confirm(
    "Reset portfolio?\n\nCash returns to NPR 100,000, all holdings are cleared, and stock prices reset to their opening values."
  );
  if (!ok) return;
  try {
    const res = await fetch("/api/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reset_prices: true }),
    });
    const data = await res.json();
    if (!res.ok) return toast(data.error || "Reset failed", true);
    lastPrices = {}; // avoid spurious flash animations on the fresh prices
    toast(data.message);
    await refresh();
  } catch {
    toast("Network error", true);
  }
});

/* ── news ──────────────────────────────────────────────────────── */
function newsKey(n) {
  return `${n.time}|${n.symbol}|${n.headline}`;
}

function renderNews(items) {
  const feed = document.getElementById("news-feed");
  const fresh = items.filter((n) => !seenNewsKeys.has(newsKey(n)));
  if (!fresh.length) return;
  feed.querySelector(".news-empty")?.remove();
  for (const n of fresh.reverse()) {
    seenNewsKeys.add(newsKey(n));
    const div = document.createElement("div");
    div.className = "news-item";
    const dir = n.sentiment === "positive" ? "up" : "down";
    const arrow = n.sentiment === "positive" ? "▲" : "▼";
    div.innerHTML = `
      <span class="news-time">${n.time}</span>
      <div class="news-body">
        <div class="news-headline">${n.headline}</div>
        <div class="news-meta">
          <span class="news-tag ${dir}">${n.symbol} ${arrow} ${Math.abs(n.shock_pct).toFixed(1)}%</span>
          <span class="${dir}">${fmt(n.old_price)} → ${fmt(n.new_price)}</span>
        </div>
      </div>`;
    feed.prepend(div);
  }
  while (feed.children.length > 20) feed.lastChild.remove();
}

document.getElementById("btn-news").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "⏳ Wiring the newsroom…";
  try {
    const res = await fetch("/api/generate-news", { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      toast(data.error || "News generation failed", true);
    } else {
      renderNews([data]);
      await refresh();
    }
  } catch {
    toast("Network error", true);
  } finally {
    btn.disabled = false;
    btn.textContent = "⚡ Generate News";
  }
});

/* ── polling ───────────────────────────────────────────────────── */
async function refresh() {
  try {
    const [stocksRes, pfRes, newsRes] = await Promise.all([
      fetch("/api/stocks"),
      fetch("/api/portfolio"),
      fetch("/api/news"),
    ]);
    stocks = await stocksRes.json();
    renderStocks();
    renderTape();
    updateChart();
    renderPortfolio(await pfRes.json());
    renderNews(await newsRes.json());
  } catch {
    /* server unreachable — keep last state, retry next poll */
  }
}

initChart();
refresh().then(() => {
  if (stocks.length && !selectedSymbol) selectStock(stocks[0].symbol);
});
setInterval(refresh, POLL_MS);
