// FINNHUB LIVE QUOTE INTEGRATION FOR PORTFOLIO TERMINAL
// Stores your Finnhub API key locally in the browser (never hardcoded into public GitHub files)
const FINNHUB_KEY_STORAGE = "finnhub_api_key";
const FINNHUB_BASE_URL = "https://finnhub.io/api/v1";

// Optional: Keep your published Google Sheet CSV URL for quantities, cost basis & fallback prices
const SHEET_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQyIrrZYOhk-JbYMa6eitihAuAqVkajeGNPiMXTOdRDfJCxM6JZg5FdgaA9CB3KHCO3Vsc7tlZofeZh/pub?output=csv";
const REFRESH_INTERVAL_MS = 120000; // 2 minutes

// Fallback sample holdings if SHEET_CSV_URL is not used
const SAMPLE_CSV = `Symbol,Name,Exchange,Qty,AvgCost,Price,ChangePct,Sector,FinnhubSymbol
AAPL,Apple Inc.,US,10,195.00,0,0,Tech,AAPL
MSFT,Microsoft Corp.,US,8,415.00,0,0,Tech,MSFT
RELIANCE,Reliance Industries,NSE,15,1280.00,1345.50,1.15,Energy,
ICICIGI,ICICI Lombard,NSE,20,1850.00,1980.00,0.85,Financials,`;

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

function splitCSVLine(line) {
  const result = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function cleanNumber(val) {
  if (!val) return 0;
  return parseFloat(String(val).replace(/,/g, "").replace(/%/g, "")) || 0;
}

function computeRowMetrics(row) {
  const qty = cleanNumber(row.Qty);
  const avgCost = cleanNumber(row.AvgCost);
  const price = cleanNumber(row.Price);
  const changePct = cleanNumber(row.ChangePct);

  const invested = qty * avgCost;
  const marketValue = qty * price;
  const totalReturn = marketValue - invested;
  const totalReturnPct = invested > 0 ? (totalReturn / invested) * 100 : 0;
  const prevClose = price > 0 && changePct !== -100 ? price / (1 + changePct / 100) : price;
  const dayGain = (price - prevClose) * qty;

  return {
    ...row,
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

function parseCSV(csvText) {
  const lines = csvText.trim().split(/\r?\n/).filter(l => l.trim().length > 0);
  const headers = splitCSVLine(lines[0]);
  return lines.slice(1).map(line => {
    const values = splitCSVLine(line);
    const obj = {};
    headers.forEach((h, i) => obj[h] = values[i]);

    // Map FinnhubSymbol if provided; for US rows without FinnhubSymbol, fall back to Symbol
    const explicitFH = (obj.FinnhubSymbol || "").trim();
    const exchange = (obj.Exchange || "NSE").trim();
    const fhSymbol = explicitFH || (exchange.toUpperCase() === "US" ? (obj.Symbol || "").trim() : "");

    return computeRowMetrics({
      Symbol: obj.Symbol || "",
      Name: obj.Name || obj.Symbol || "",
      Exchange: exchange,
      Sector: obj.Sector || "Other",
      Qty: obj.Qty,
      AvgCost: obj.AvgCost,
      Price: obj.Price,
      ChangePct: obj.ChangePct,
      FinnhubSymbol: fhSymbol
    });
  }).filter(item => item.Symbol);
}

// Fetch live quote from Finnhub /api/v1/quote?symbol=...&token=...
async function fetchFinnhubQuote(symbol, apiKey) {
  const url = `${FINNHUB_BASE_URL}/quote?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, { cache: "no-store" });
  if (res.status === 429) {
    throw new Error("Finnhub rate limit (429) reached. Wait a moment and try again.");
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

async function enrichWithFinnhub(rows) {
  const apiKey = getApiKey();
  if (!apiKey) return { rows, updatedCount: 0, skippedNoKey: true };

  let updatedCount = 0;
  const updatedRows = [];

  for (const row of rows) {
    if (!row.FinnhubSymbol) {
      updatedRows.push(row);
      continue;
    }
    try {
      const quote = await fetchFinnhubQuote(row.FinnhubSymbol, apiKey);
      if (quote) {
        updatedCount += 1;
        updatedRows.push(computeRowMetrics({
          ...row,
          Price: quote.price,
          ChangePct: quote.changePct
        }));
      } else {
        updatedRows.push(row);
      }
    } catch (err) {
      console.warn(`Finnhub quote failed for ${row.FinnhubSymbol}:`, err);
      updatedRows.push(row);
    }
  }

  return { rows: updatedRows, updatedCount, skippedNoKey: false };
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

  sorted.forEach(item => {
    const tr = document.createElement("tr");
    const dayClass = item.ChangePct >= 0 ? "pos" : "neg";
    const retClass = item.TotalReturn >= 0 ? "pos" : "neg";

    tr.innerHTML = `
      <td>
        <span class="sym-title">${item.Symbol}</span>
        <span class="sym-sub">${item.Name} (${item.Exchange})</span>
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
    `;
    tbody.appendChild(tr);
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

function appendCacheBuster(url) {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}_t=${Date.now()}`;
}

async function refreshAll() {
  const statusEl = document.getElementById("last-updated");
  statusEl.textContent = "Syncing Finnhub & sheet...";
  try {
    let csvData = SAMPLE_CSV;
    if (SHEET_CSV_URL) {
      const res = await fetch(appendCacheBuster(SHEET_CSV_URL), { cache: "no-store" });
      csvData = await res.text();
    }
    const baseRows = parseCSV(csvData);
    const { rows, updatedCount, skippedNoKey } = await enrichWithFinnhub(baseRows);
    holdings = rows;

    updateKPIs(holdings);
    const q = document.getElementById("search-input").value.toLowerCase();
    const filtered = q
      ? holdings.filter(h =>
          h.Symbol.toLowerCase().includes(q) ||
          h.Name.toLowerCase().includes(q) ||
          h.Sector.toLowerCase().includes(q)
        )
      : holdings;
    renderTable(filtered);
    renderCharts(holdings);

    const timeStr = new Date().toLocaleTimeString();
    if (skippedNoKey) {
      statusEl.textContent = `Sheet / Fallback • Set Finnhub Key • ${timeStr}`;
    } else {
      statusEl.textContent = `Finnhub (${updatedCount} live) • ${timeStr}`;
    }
  } catch (err) {
    statusEl.textContent = "Failed to refresh quotes";
    console.error(err);
  }
}

function mountToolbarButtons() {
  const controls = document.querySelector(".controls");
  if (!controls) return;

  if (!document.getElementById("refresh-btn")) {
    const refreshBtn = document.createElement("button");
    refreshBtn.id = "refresh-btn";
    refreshBtn.title = "Refresh live quotes";
    refreshBtn.textContent = "Refresh";
    refreshBtn.addEventListener("click", refreshAll);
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
        "Enter your Finnhub API key (stored only in this browser's localStorage, leave blank to clear):",
        current
      );
      if (entered !== null) {
        setApiKey(entered);
        keyBtn.textContent = getApiKey() ? "Finnhub Key ✓" : "Set Finnhub Key";
        refreshAll();
      }
    });
    controls.insertBefore(keyBtn, controls.firstChild);
  }
}

document.getElementById("search-input").addEventListener("input", (e) => {
  const q = e.target.value.toLowerCase();
  const filtered = holdings.filter(h =>
    h.Symbol.toLowerCase().includes(q) ||
    h.Name.toLowerCase().includes(q) ||
    h.Sector.toLowerCase().includes(q)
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

mountToolbarButtons();
refreshAll();
setInterval(refreshAll, REFRESH_INTERVAL_MS);
