import json
import random
import threading
import time
from pathlib import Path

import requests
from flask import Flask, jsonify, request, send_from_directory

app = Flask(__name__, static_folder="static", static_url_path="")

API_KEY_PATH = Path(__file__).parent / "config" / "api_key.txt"
OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
NEWS_MODEL = "google/gemini-2.5-flash"

HISTORY_LEN = 100  # ticks of price history kept per stock

STOCKS = {
    "NABIL": {"name": "Nabil Bank Limited", "sector": "Banking", "price": 540.0},
    "NTC": {"name": "Nepal Telecom", "sector": "Telecom", "price": 890.0},
    "NHPC": {"name": "National Hydro Power", "sector": "Hydropower", "price": 245.0},
    "UPPER": {"name": "Upper Tamakoshi Hydropower", "sector": "Hydropower", "price": 410.0},
    "NLIC": {"name": "Nepal Life Insurance", "sector": "Insurance", "price": 1120.0},
    "HIMSTAR": {"name": "Himalayan Star Cement", "sector": "Manufacturing", "price": 675.0},
    "EVEREST": {"name": "Everest Airlines", "sector": "Aviation", "price": 1480.0},
    "GORKHA": {"name": "Gorkha Brewery", "sector": "Consumer", "price": 1950.0},
    "SAGAR": {"name": "Sagarmatha Digital Bank", "sector": "Banking", "price": 320.0},
    "MACHA": {"name": "Machhapuchhre Foods", "sector": "Consumer", "price": 210.0},
}

state_lock = threading.Lock()

portfolio = {"cash": 100000.0, "holdings": {}}  # holdings: symbol -> {qty, avg_cost}

news_feed = []  # newest first, capped

for sym, s in STOCKS.items():
    s["open"] = s["price"]
    s["history"] = [s["price"]]


def tick_prices():
    while True:
        time.sleep(3)
        with state_lock:
            for s in STOCKS.values():
                if random.random() < 0.08:
                    pct = random.uniform(-0.025, 0.025)  # occasional bigger jump
                else:
                    pct = random.gauss(0, 0.004)
                s["price"] = round(max(1.0, s["price"] * (1 + pct)), 2)
                s["history"].append(s["price"])
                if len(s["history"]) > HISTORY_LEN:
                    s["history"].pop(0)


def stock_payload():
    out = []
    for sym, s in STOCKS.items():
        out.append({
            "symbol": sym,
            "name": s["name"],
            "sector": s["sector"],
            "price": s["price"],
            "open": s["open"],
            "change": round(s["price"] - s["open"], 2),
            "change_pct": round((s["price"] - s["open"]) / s["open"] * 100, 2),
            "history": s["history"],
        })
    return out


@app.route("/")
def index():
    return send_from_directory("static", "index.html")


@app.route("/api/stocks")
def get_stocks():
    with state_lock:
        return jsonify(stock_payload())


@app.route("/api/portfolio")
def get_portfolio():
    with state_lock:
        holdings = []
        holdings_value = 0.0
        total_cost = 0.0
        for sym, h in portfolio["holdings"].items():
            price = STOCKS[sym]["price"]
            value = price * h["qty"]
            cost = h["avg_cost"] * h["qty"]
            holdings_value += value
            total_cost += cost
            holdings.append({
                "symbol": sym,
                "qty": h["qty"],
                "avg_cost": round(h["avg_cost"], 2),
                "price": price,
                "value": round(value, 2),
                "pnl": round(value - cost, 2),
                "pnl_pct": round((value - cost) / cost * 100, 2) if cost else 0,
            })
        total_value = portfolio["cash"] + holdings_value
        return jsonify({
            "cash": round(portfolio["cash"], 2),
            "holdings": holdings,
            "holdings_value": round(holdings_value, 2),
            "total_value": round(total_value, 2),
            "total_pnl": round(total_value - 100000.0, 2),
            "total_pnl_pct": round((total_value - 100000.0) / 100000.0 * 100, 2),
        })


def parse_order(data):
    symbol = str(data.get("stock", "")).upper()
    if symbol not in STOCKS:
        return None, None, "Unknown stock symbol"
    try:
        qty = int(data.get("quantity", 0))
    except (TypeError, ValueError):
        return None, None, "Quantity must be an integer"
    if qty <= 0:
        return None, None, "Quantity must be positive"
    return symbol, qty, None


@app.route("/api/buy", methods=["POST"])
def buy():
    symbol, qty, err = parse_order(request.get_json(silent=True) or {})
    if err:
        return jsonify({"error": err}), 400
    with state_lock:
        price = STOCKS[symbol]["price"]
        cost = price * qty
        if cost > portfolio["cash"]:
            return jsonify({"error": f"Insufficient cash: need NPR {cost:,.2f}, have NPR {portfolio['cash']:,.2f}"}), 400
        portfolio["cash"] -= cost
        h = portfolio["holdings"].get(symbol)
        if h:
            total_cost = h["avg_cost"] * h["qty"] + cost
            h["qty"] += qty
            h["avg_cost"] = total_cost / h["qty"]
        else:
            portfolio["holdings"][symbol] = {"qty": qty, "avg_cost": price}
        return jsonify({"ok": True, "message": f"Bought {qty} {symbol} @ NPR {price:,.2f}", "cash": round(portfolio["cash"], 2)})


@app.route("/api/sell", methods=["POST"])
def sell():
    symbol, qty, err = parse_order(request.get_json(silent=True) or {})
    if err:
        return jsonify({"error": err}), 400
    with state_lock:
        h = portfolio["holdings"].get(symbol)
        if not h or h["qty"] < qty:
            held = h["qty"] if h else 0
            return jsonify({"error": f"Not enough shares: have {held} {symbol}"}), 400
        price = STOCKS[symbol]["price"]
        portfolio["cash"] += price * qty
        h["qty"] -= qty
        if h["qty"] == 0:
            del portfolio["holdings"][symbol]
        return jsonify({"ok": True, "message": f"Sold {qty} {symbol} @ NPR {price:,.2f}", "cash": round(portfolio["cash"], 2)})


@app.route("/api/reset", methods=["POST"])
def reset():
    data = request.get_json(silent=True) or {}
    reset_prices = bool(data.get("reset_prices", True))
    with state_lock:
        portfolio["cash"] = 100000.0
        portfolio["holdings"].clear()
        if reset_prices:
            for s in STOCKS.values():
                s["price"] = s["open"]
                s["history"] = [s["open"]]
        msg = "Portfolio reset to NPR 100,000" + (" · prices back to open" if reset_prices else "")
        return jsonify({"ok": True, "message": msg})


def load_api_key():
    try:
        return API_KEY_PATH.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return None


@app.route("/api/news")
def get_news():
    with state_lock:
        return jsonify(news_feed)


@app.route("/api/generate-news", methods=["POST"])
def generate_news():
    api_key = load_api_key()
    if not api_key:
        return jsonify({"error": "Missing config/api_key.txt (OpenRouter API key)"}), 500

    with state_lock:
        symbol = random.choice(list(STOCKS.keys()))
        company = STOCKS[symbol]["name"]
        sector = STOCKS[symbol]["sector"]

    prompt = (
        f"Write ONE short fake breaking-news headline (max 15 words) about {company} "
        f"({symbol}), a Nepali {sector.lower()} company on the NEPSE stock exchange. "
        "Make it either clearly positive or clearly negative for the stock price. "
        'Respond with ONLY JSON: {"headline": "...", "sentiment": "positive" or "negative"}'
    )

    try:
        resp = requests.post(
            OPENROUTER_URL,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={
                "model": NEWS_MODEL,
                "messages": [{"role": "user", "content": prompt}],
                "max_tokens": 100,
                "temperature": 1.0,
            },
            timeout=20,
        )
        resp.raise_for_status()
        content = resp.json()["choices"][0]["message"]["content"].strip()
        if content.startswith("```"):
            content = content.strip("`").removeprefix("json").strip()
        parsed = json.loads(content)
        headline = str(parsed["headline"])
        sentiment = "positive" if str(parsed.get("sentiment", "")).lower() == "positive" else "negative"
    except (requests.RequestException, KeyError, ValueError, json.JSONDecodeError) as e:
        return jsonify({"error": f"News generation failed: {e}"}), 502

    shock = random.uniform(0.05, 0.15)
    if sentiment == "negative":
        shock = -shock

    with state_lock:
        s = STOCKS[symbol]
        old_price = s["price"]
        s["price"] = round(max(1.0, s["price"] * (1 + shock)), 2)
        s["history"].append(s["price"])
        if len(s["history"]) > HISTORY_LEN:
            s["history"].pop(0)
        item = {
            "headline": headline,
            "symbol": symbol,
            "sentiment": sentiment,
            "shock_pct": round(shock * 100, 2),
            "old_price": old_price,
            "new_price": s["price"],
            "time": time.strftime("%H:%M:%S"),
        }
        news_feed.insert(0, item)
        del news_feed[20:]
        return jsonify(item)


if __name__ == "__main__":
    threading.Thread(target=tick_prices, daemon=True).start()
    app.run(host="127.0.0.1", port=5000, debug=False)
