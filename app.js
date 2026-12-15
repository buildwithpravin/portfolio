// REPLACE THIS WITH YOUR PUBLISHED GOOGLE SHEET CSV URL
const SHEET_CSV_URL = "";

// Fallback sample data used if SHEET_CSV_URL is empty
const SAMPLE_CSV = `Symbol,Name,Exchange,Qty,AvgCost,Price,ChangePct,Sector
RELIANCE,Reliance Industries,NSE,15,1280.00,1345.50,1.15,Energy
ICICIGI,ICICI Lombard General Insurance,NSE,20,1850.00,1980.00,0.85,Financials
TCS,Tata Consultancy Services,NSE,10,3820.00,4110.25,-0.42,IT
INFY,Infosys Ltd,NSE,25,1620.00,1890.00,1.40,IT
GOLDBEES,Nippon India ETF Gold BeES,NSE,150,58.50,64.20,0.62,Commodities`;

let holdings = [];
let sortField = "MarketValue";
let sortAsc = false;
let barChartInstance = null;
let sectorChartInstance = null;

// Parse CSV text cleanly
function parseCSV(csvText) {
  const lines = csvText.trim().split(/\r?\n/);
  const headers = lines[0].split(",").map(h => h.trim());
  return lines.slice(1).map(line => {
    const values = line.split(",").map(v => v.trim());
    const obj = {};
    headers.forEach((h, i) => obj[h] = values[i]);

    const qty = parseFloat(obj.Qty) || 0;
    const avgCost = parseFloat(obj.AvgCost) || 0;
    const price = parseFloat(obj.Price) || 0;
    const changePct = parseFloat(obj.ChangePct) || 0;

    const invested = qty * avgCost;
    const marketValue = qty * price;
    const totalReturn = marketValue - invested;
    const totalReturnPct = invested > 0 ? (totalReturn / invested) * 100 : 0;
    const prevClose = price / (1 + changePct / 100);
    const dayGain = (price - prevClose) * qty;

    return {
      Symbol: obj.Symbol,
      Name: obj.Name || obj.Symbol,
      Exchange: obj.Exchange || "NSE",
      Sector: obj.Sector || "Other",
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
  });
}

function formatNum(num) {
  return num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function updateKPIs(data) {
  const totalValue = data.reduce((acc, s) => acc + s.MarketValue, 0);
  const totalInvested = data.reduce((acc, s) => acc + s.Invested, 0);
  const totalDayGain = data.reduce((acc, s) => acc + s.DayGain, 0);
  const totalReturn = totalValue - totalInvested;

  const dayPct = totalValue > 0 ? (totalDayGain / (totalValue - totalDayGain)) * 100 : 0;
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

  // 1. Bar Chart: Market Value vs Invested by Stock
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

  // 2. Doughnut Chart: Sector Allocation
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

async function init() {
  try {
    let csvData = SAMPLE_CSV;
    if (SHEET_CSV_URL) {
      const res = await fetch(SHEET_CSV_URL);
      csvData = await res.text();
      document.getElementById("last-updated").textContent = `Live Sheet • ${new Date().toLocaleTimeString()}`;
    } else {
      document.getElementById("last-updated").textContent = "Demo Mode (Add CSV URL in app.js)";
    }
    holdings = parseCSV(csvData);
    updateKPIs(holdings);
    renderTable(holdings);
    renderCharts(holdings);
  } catch (err) {
    document.getElementById("last-updated").textContent = "Failed to load sheet data";
    console.error(err);
  }
}

// Event Listeners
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

init();
