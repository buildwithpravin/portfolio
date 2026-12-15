// PURE FINNHUB API PORTFOLIO TERMINAL
// Uses Finnhub /api/v1/quote as the primary live price source, with localStorage for your API key and holdings

const FINNHUB_KEY_STORAGE = "finnhub_api_key";
const PORTFOLIO_STORAGE_KEY = "finnhub_portfolio_holdings_v1";
const FINNHUB_BASE_URL = "https://finnhub.io/api/v1";
const REFRESH_INTERVAL_MS = 120000; // 2 minutes

// Default starter holdings (used if no holdings are saved yet in localStorage)
const DEFAULT_HOLDINGS = [
  {
    id: "def-aapl",
    Symbol: "AAPL",
    FinnhubSymbol: "AAPL",
    Name: "Apple Inc.",
    Exchange: "US",
    Sector: "Tech",
    Qty: 10,
    AvgCost: 195.00,
    Price: 0,
    ChangePct: 0
  },
  {
    id: "def-msft",
    Symbol: "MSFT",
    FinnhubSymbol: "MSFT",
    Name: "Microsoft Corp.",
    Exchange: "US",
    Sector: "Tech",
    Qty: 8,
    AvgCost: 415.00,
    Price: 0,
    ChangePct: 0
  },
  {
    id: "def-nvda",
    Symbol: "NVDA",
    FinnhubSymbol: "NVDA",
    Name: "NVIDIA Corp.",
    Exchange: "US",
    Sector: "Tech",
    Qty: 12,
    AvgCost: 118.00,
    Price: 0,
    ChangePct: 0
  }
];

let holdings = [];
let sortField = "MarketValue";
let sortAsc = false;
let barChartInstance = null;
let sectorChartInstance = null;

function getApiKey() {
  return (localStorage.getItem(FINNHUB_KEY_STORAGE) || "").trim();
}

function setApiKey(key) {
  const cleaned = (key || "").trim();
  if (cleaned) {
    localStorage.setItem(FINNHUB_KEY_STORAGE, cleaned);
  } else {
    localStorage.removeItem(FINNHUB_KEY_STORAGE);
  }
}

function cleanNumber(val) {
  if (val === undefined || val === null || val === "") return 0;
  return parseFloat(String(val).replace(/,/g, "").replace(/%/g, "")) || 0;
}

function computeRowMetrics(raw) {
  const qty = cleanNumber(raw.Qty);
  const avgCost = cleanNumber(raw.AvgCost);
  const price = cleanNumber(raw.Price);
  const changePct = cleanNumber(raw.ChangePct);

  const invested = qty * avgCost;
  const marketValue = qty * price;
  const totalReturn = marketValue - invested;
  const totalReturnPct = invested > 0 ? (totalReturn / invested) * 100 : 0;
  const prevClose = price > 0 && changePct !== -100 ? price / (1 + changePct / 100) : price;
  const dayGain = (price - prevClose) * qty;

  return {
    id: raw.id || `fh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    Symbol: (raw.Symbol || raw.FinnhubSymbol || "").trim().toUpperCase(),
    FinnhubSymbol: (raw.FinnhubSymbol || raw.Symbol || "").trim().toUpperCase(),
    Name: (raw.Name || raw.Symbol || raw.FinnhubSymbol || "").trim(),
    Exchange: (raw.Exchange || "US").trim().toUpperCase(),
    Sector: (raw.Sector || "Other").trim() || "Other",
    Qty: qty,
    AvgCost: avgCost,
    Price: price,
    ChangePct: changePct,
    Invested: invested,
    MarketValue: marketValue,
    TotalReturn: totalReturn,
    TotalReturnPct: totalReturnPct,
    DayGain: dayGain
  };
}

function loadSavedHoldings() {
  try {
    const raw = localStorage.getItem(PORTFOLIO_STORAGE_KEY);
    if (!raw) return DEFAULT_HOLDINGS.map(computeRowMetrics);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_HOLDINGS.map(computeRowMetrics);
    return parsed.map(computeRowMetrics);
  } catch (e) {
    console.warn("Could not read saved holdings:", e);
    return DEFAULT_HOLDINGS.map(computeRowMetrics);
  }
}

function saveHoldings(list) {
  localStorage.setItem(PORTFOLIO_STORAGE_KEY, JSON.stringify(list));
}

// Fetch live quote from Finnhub /api/v1/quote?symbol=...&token=...
async function fetchFinnhubQuote(symbol, apiKey) {
  const url = `${FINNHUB_BASE_URL}/quote?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, { cache: "no-store" });
  if (res.status === 429) {
    throw new Error("Finnhub rate limit (429) reached.");
  }
  const data = await res.json();
  if (!data || typeof data.c !== "number" || data.c === 0) {
    return null;
  }
  const price = data.c;
  const changePct = typeof data.dp === "number"
    ? data.dp
    : (data.pc ? ((price - data.pc) / data.pc) * 100 : 0);

  return { price, changePct };
}

async function fetchQuotesForHoldings(rows) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return { rows, updatedCount: 0, noKey: true };
  }

  let updatedCount = 0;
  const nextRows = [];

  for (const row of rows) {
    const querySymbol = (row.FinnhubSymbol || row.Symbol || "").trim();
    if (!querySymbol) {
      nextRows.push(row);
      continue;
    }
    try {
      const quote = await fetchFinnhubQuote(querySymbol, apiKey);
      if (quote) {
        updatedCount += 1;
        nextRows.push(computeRowMetrics({
          ...row,
          Price: quote.price,
          ChangePct: quote.changePct
        }));
      } else {
        nextRows.push(row);
      }
    } catch (err) {
      console.warn(`Quote fetch failed for ${querySymbol}:`, err);
      nextRows.push(row);
    }
  }

  return { rows: nextRows, updatedCount, noKey: false };
}

function formatNum(num) {
  return num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function updateKPIs(data) {
  const totalValue = data.reduce((acc, s) => acc + s.MarketValue, 0);
  const totalInvested = data.reduce((acc, s) => acc + s.Invested, 0);
  const totalDayGain = data.reduce((acc, s) => acc + s.DayGain, 0);
  const totalReturn = totalValue - totalInvested;

  const dayBase = totalValue - totalDayGain;
  const dayPct = dayBase > 0 ? (totalDayGain / dayBase) * 100 : 0;
  const totalPct = totalInvested > 0 ? (totalReturn / totalInvested) * 100 : 0;

  document.getElementById("kpi-value").textContent = formatNum(totalValue);
  document.getElementById("kpi-invested").textContent = `Invested: ${formatNum(totalInvested)}`;

  const dayEl = document.getElementById("kpi-day");
  const dayBadge = document.getElementById("kpi-day-pct");
  dayEl.textContent = `${totalDayGain >= 0 ? "+" : ""}${formatNum(totalDayGain)}`;
  dayBadge.textContent = `${dayPct >= 0 ? "+" : ""}${dayPct.toFixed(2)}%`;
  dayBadge.className = `badge ${totalDayGain >= 0 ? "pos" : "neg"}`;

  const totEl = document.getElementById("kpi-total");
  const totBadge = document.getElementById("kpi-total-pct");
  totEl.textContent = `${totalReturn >= 0 ? "+" : ""}${formatNum(totalReturn)}`;
  totBadge.textContent = `${totalPct >= 0 ? "+" : ""}${totalPct.toFixed(2)}%`;
  totBadge.className = `badge ${totalReturn >= 0 ? "pos" : "neg"}`;

  if (data.length > 0) {
    const top = [...data].sort((a, b) => b.ChangePct - a.ChangePct)[0];
    document.getElementById("kpi-top-ticker").textContent = top.Symbol;
    const topBadge = document.getElementById("kpi-top-pct");
    topBadge.textContent = `${top.ChangePct >= 0 ? "+" : ""}${top.ChangePct.toFixed(2)}%`;
    topBadge.className = `badge ${top.ChangePct >= 0 ? "pos" : "neg"}`;
  } else {
    document.getElementById("kpi-top-ticker").textContent = "—";
    document.getElementById("kpi-top-pct").textContent = "0.00%";
  }
}

function renderTable(data) {
  const tbody = document.getElementById("holdings-body");
  tbody.innerHTML = "";

  const sorted = [...data].sort((a, b) => {
    const valA = a[sortField];
    const valB = b[sortField];
    if (typeof valA === "string") {
      return sortAsc ? valA.localeCompare(valB) : valB.localeCompare(valA);
    }
    return sortAsc ? valA - valB : valB - valA;
  });

  if (sorted.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; color:var(--muted); padding:1.5rem;">No holdings yet. Add a symbol above to track live Finnhub quotes.</td></tr>`;
    return;
  }

  sorted.forEach(item => {
    const tr = document.createElement("tr");
    const dayClass = item.ChangePct >= 0 ? "pos" : "neg";
    const retClass = item.TotalReturn >= 0 ? "pos" : "neg";

    tr.innerHTML = `
      <td>
        <span class="sym-title">${item.Symbol}</span>
        <span class="sym-sub">${item.Name} (${item.FinnhubSymbol})</span>
      </td>
      <td>${item.Sector}</td>
      <td class="num sensitive">${item.Qty}</td>
      <td class="num">${formatNum(item.AvgCost)}</td>
      <td class="num"><strong>${formatNum(item.Price)}</strong></td>
      <td class="num"><span class="badge ${dayClass}">${item.ChangePct >= 0 ? "+" : ""}${item.ChangePct.toFixed(2)}%</span></td>
      <td class="num sensitive"><strong>${formatNum(item.MarketValue)}</strong></td>
      <td class="num ${retClass}">
        <span class="sensitive">${item.TotalReturn >= 0 ? "+" : ""}${formatNum(item.TotalReturn)}</span>
        <small>(${item.TotalReturnPct >= 0 ? "+" : ""}${item.TotalReturnPct.toFixed(2)}%)</small>
      </td>
      <td class="action-cell">
        <button type="button" class="btn-danger-sm remove-btn" data-id="${item.id}" title="Remove holding">Remove</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll(".remove-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      holdings = holdings.filter(h => h.id !== btn.dataset.id);
      saveHoldings(holdings);
      syncDashboardView();
    });
  });
}

function renderCharts(data) {
  const isDark = document.body.classList.contains("dark");
  const textColor = isDark ? "#9ca3af" : "#64748b";

  const barCtx = document.getElementById("barChart").getContext("2d");
  if (barChartInstance) barChartInstance.destroy();
  barChartInstance = new Chart(barCtx, {
    type: "bar",
    data: {
      labels: data.map(d => d.Symbol),
      datasets: [
        {
          label: "Invested",
          data: data.map(d => d.Invested),
          backgroundColor: "#94a3b8",
          borderRadius: 4
        },
        {
          label: "Current Value",
          data: data.map(d => d.MarketValue),
          backgroundColor: "#1d4ed8",
          borderRadius: 4
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: textColor } } },
      scales: {
        x: { ticks: { color: textColor }, grid: { display: false } },
        y: { ticks: { color: textColor } }
      }
    }
  });

  const sectorTotals = {};
  data.forEach(d => {
    sectorTotals[d.Sector] = (sectorTotals[d.Sector] || 0) + d.MarketValue;
  });

  const sectorCtx = document.getElementById("sectorChart").getContext("2d");
  if (sectorChartInstance) sectorChartInstance.destroy();
  sectorChartInstance = new Chart(sectorCtx, {
    type: "doughnut",
    data: {
      labels: Object.keys(sectorTotals),
      datasets: [{
        data: Object.values(sectorTotals),
        backgroundColor: ["#1d4ed8", "#0f766e", "#d97706", "#7c3aed", "#be123c", "#475569"],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: "bottom", labels: { color: textColor, boxWidth: 12 } }
      }
    }
  });
}

function syncDashboardView() {
  updateKPIs(holdings);
  const q = (document.getElementById("search-input").value || "").toLowerCase();
  const filtered = q
    ? holdings.filter(h =>
        h.Symbol.toLowerCase().includes(q) ||
        h.Name.toLowerCase().includes(q) ||
        h.Sector.toLowerCase().includes(q) ||
        h.FinnhubSymbol.toLowerCase().includes(q)
      )
    : holdings;
  renderTable(filtered);
  renderCharts(holdings);
}

async function refreshQuotes() {
  const statusEl = document.getElementById("last-updated");
  statusEl.textContent = "Fetching Finnhub quotes...";
  try {
    const { rows, updatedCount, noKey } = await fetchQuotesForHoldings(holdings);
    holdings = rows;
    saveHoldings(holdings);
    syncDashboardView();

    const timeStr = new Date().toLocaleTimeString();
    if (noKey) {
      statusEl.textContent = `Set Finnhub Key to fetch live prices • ${timeStr}`;
    } else {
      statusEl.textContent = `Finnhub Live (${updatedCount}/${holdings.length} updated) • ${timeStr}`;
    }
  } catch (err) {
    statusEl.textContent = err.message || "Failed to fetch Finnhub quotes";
    console.error(err);
  }
}

async function addNewHolding(input) {
  const row = computeRowMetrics({
    id: `fh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    Symbol: input.Symbol,
    FinnhubSymbol: input.FinnhubSymbol || input.Symbol,
    Name: input.Name || input.Symbol,
    Exchange: input.Exchange || "US",
    Sector: input.Sector || "Other",
    Qty: input.Qty,
    AvgCost: input.AvgCost,
    Price: input.Price || 0,
    ChangePct: input.ChangePct || 0
  });

  if (!row.FinnhubSymbol || row.Qty <= 0) return;

  const apiKey = getApiKey();
  if (apiKey) {
    try {
      const quote = await fetchFinnhubQuote(row.FinnhubSymbol, apiKey);
      if (quote) {
        row.Price = quote.price;
        row.ChangePct = quote.changePct;
        Object.assign(row, computeRowMetrics(row));
      }
    } catch (e) {
      console.warn("Immediate quote fetch on add failed:", e);
    }
  }

  holdings.push(row);
  saveHoldings(holdings);
  syncDashboardView();
}

function mountToolbarButtons() {
  const controls = document.querySelector(".controls");
  if (!controls) return;

  if (!document.getElementById("refresh-btn")) {
    const refreshBtn = document.createElement("button");
    refreshBtn.id = "refresh-btn";
    refreshBtn.title = "Refresh live quotes from Finnhub";
    refreshBtn.textContent = "Refresh";
    refreshBtn.addEventListener("click", refreshQuotes);
    controls.insertBefore(refreshBtn, controls.firstChild);
  }

  if (!document.getElementById("finnhub-key-btn")) {
    const keyBtn = document.createElement("button");
    keyBtn.id = "finnhub-key-btn";
    keyBtn.title = "Save or update Finnhub API key in browser storage";
    keyBtn.textContent = getApiKey() ? "Finnhub Key ✓" : "Set Finnhub Key";
    keyBtn.addEventListener("click", () => {
      const current = getApiKey();
      const entered = prompt(
        "Enter your Finnhub API key (saved locally in this browser's localStorage, leave blank to clear):",
        current
      );
      if (entered !== null) {
        setApiKey(entered);
        keyBtn.textContent = getApiKey() ? "Finnhub Key ✓" : "Set Finnhub Key";
        refreshQuotes();
      }
    });
    controls.insertBefore(keyBtn, controls.firstChild);
  }
}

document.getElementById("add-holding-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const rawSym = document.getElementById("inp-symbol").value.trim().toUpperCase();
  const name = document.getElementById("inp-name").value.trim();
  const exchange = document.getElementById("inp-exchange").value.trim().toUpperCase();
  const sector = document.getElementById("inp-sector").value.trim();
  const qty = document.getElementById("inp-qty").value;
  const avgCost = document.getElementById("inp-avg").value;
  const price = document.getElementById("inp-price").value;
  const changePct = document.getElementById("inp-chg").value;

  await addNewHolding({
    Symbol: rawSym,
    FinnhubSymbol: rawSym,
    Name: name,
    Exchange: exchange,
    Sector: sector,
    Qty: qty,
    AvgCost: avgCost,
    Price: price,
    ChangePct: changePct
  });

  e.target.reset();
  document.getElementById("inp-exchange").value = "US";
  document.getElementById("inp-sector").value = "Other";
  document.getElementById("inp-chg").value = "0";
});

const resetBtn = document.getElementById("reset-local-btn");
if (resetBtn) {
  resetBtn.textContent = "Reset Default Holdings";
  resetBtn.title = "Restore default sample holdings in localStorage";
  resetBtn.addEventListener("click", () => {
    holdings = DEFAULT_HOLDINGS.map(computeRowMetrics);
    saveHoldings(holdings);
    refreshQuotes();
  });
}

document.getElementById("search-input").addEventListener("input", (e) => {
  const q = e.target.value.toLowerCase();
  const filtered = holdings.filter(h =>
    h.Symbol.toLowerCase().includes(q) ||
    h.Name.toLowerCase().includes(q) ||
    h.Sector.toLowerCase().includes(q) ||
    h.FinnhubSymbol.toLowerCase().includes(q)
  );
  renderTable(filtered);
});

document.querySelectorAll("th[data-sort]").forEach(th => {
  th.addEventListener("click", () => {
    const field = th.dataset.sort;
    if (sortField === field) {
      sortAsc = !sortAsc;
    } else {
      sortField = field;
      sortAsc = false;
    }
    renderTable(holdings);
  });
});

document.getElementById("privacy-toggle").addEventListener("click", (e) => {
  document.body.classList.toggle("privacy-mode");
  e.target.textContent = document.body.classList.contains("privacy-mode")
    ? "Show ₹/$ Values"
    : "Hide ₹/$ Values";
});

document.getElementById("theme-toggle").addEventListener("click", (e) => {
  document.body.classList.toggle("dark");
  e.target.textContent = document.body.classList.contains("dark") ? "Light Mode" : "Dark Mode";
  renderCharts(holdings);
});

holdings = loadSavedHoldings();
syncDashboardView();
mountToolbarButtons();
refreshQuotes();
setInterval(refreshQuotes, REFRESH_INTERVAL_MS);
