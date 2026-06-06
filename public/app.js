const socket = io();

let eventChart;
let energyChart;
let dailyEnergyChart;

socket.on("mqtt_status", (data) => {
  updateMqttStatus(data.connected);
});

socket.on("dashboard_summary", (summary) => {
  renderDashboard(summary);
});

socket.on("fan_event", () => {
  loadSummary();
});

async function loadSummary() {
  const res = await fetch("/api/summary");
  const json = await res.json();

  if (json.success) {
    renderDashboard(json.data);
  }
}

function updateMqttStatus(connected) {
  const el = document.getElementById("mqttStatus");

  if (connected) {
    el.textContent = "MQTT Connected";
    el.className = "status-badge connected";
  } else {
    el.textContent = "MQTT Disconnected";
    el.className = "status-badge disconnected";
  }
}

function renderDashboard(data) {
  updateMqttStatus(data.mqttConnected);
  renderFanCards(data.fans, data.todayEnergy);
  renderEventChart(data.todayEvents);
  renderEnergyChart(data.todayEnergy);
  renderDailyEnergyChart(data.dailyEnergy);
  renderEventsTable(data.recentEvents);
}

function renderFanCards(fans, todayEnergy) {
  const container = document.getElementById("fanCards");
  container.innerHTML = "";

  fans.forEach((fan) => {
    const energy = todayEnergy.find((item) => item.id === fan.id) || {};
    const statusClass = fan.currentStatus === "ON" ? "fan-on" : "fan-off";

    const totalMinutes = Number(energy.totalSeconds || 0) / 60;
    const totalKwh = Number(energy.totalKwh || 0);
    const estimatedCost = Number(energy.estimatedCost || 0);

    const card = document.createElement("div");
    card.className = "card";

    card.innerHTML = `
      <h3>${fan.fanName}</h3>
      <div class="fan-status ${statusClass}">${fan.currentStatus}</div>
      <small>Power Rating: ${fan.ratedPowerWatts} W</small>
      <small>Today Running: ${totalMinutes.toFixed(1)} min</small>
      <small>Today Energy: ${totalKwh.toFixed(4)} kWh</small>
      <small>Estimated Cost: ₹${estimatedCost.toFixed(2)}</small>
      <small>Topic: ${fan.mqttTopic}</small>
    `;

    container.appendChild(card);
  });
}

function renderEventChart(rows) {
  const labels = rows.map((item) => item.fanName);
  const onData = rows.map((item) => Number(item.onCount || 0));
  const offData = rows.map((item) => Number(item.offCount || 0));

  const ctx = document.getElementById("eventChart");

  if (eventChart) {
    eventChart.destroy();
  }

  eventChart = new Chart(ctx, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: "ON Count",
          data: onData
        },
        {
          label: "OFF Count",
          data: offData
        }
      ]
    },
    options: {
      responsive: true,
      plugins: {
        legend: {
          labels: {
            color: "#e5e7eb"
          }
        }
      },
      scales: {
        x: {
          ticks: {
            color: "#e5e7eb"
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: "#e5e7eb",
            precision: 0
          }
        }
      }
    }
  });
}

function renderEnergyChart(rows) {
  const labels = rows.map((item) => item.fanName);
  const data = rows.map((item) => Number(item.totalKwh || 0));

  const ctx = document.getElementById("energyChart");

  if (energyChart) {
    energyChart.destroy();
  }

  energyChart = new Chart(ctx, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: "kWh Today",
          data
        }
      ]
    },
    options: {
      responsive: true,
      plugins: {
        legend: {
          labels: {
            color: "#e5e7eb"
          }
        }
      },
      scales: {
        x: {
          ticks: {
            color: "#e5e7eb"
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: "#e5e7eb"
          }
        }
      }
    }
  });
}

function renderDailyEnergyChart(rows) {
  const labels = rows.map((item) => item.usageDate);
  const data = rows.map((item) => Number(item.energyKwh || 0));

  const ctx = document.getElementById("dailyEnergyChart");

  if (dailyEnergyChart) {
    dailyEnergyChart.destroy();
  }

  dailyEnergyChart = new Chart(ctx, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Total kWh",
          data,
          tension: 0.35
        }
      ]
    },
    options: {
      responsive: true,
      plugins: {
        legend: {
          labels: {
            color: "#e5e7eb"
          }
        }
      },
      scales: {
        x: {
          ticks: {
            color: "#e5e7eb"
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: "#e5e7eb"
          }
        }
      }
    }
  });
}

function renderEventsTable(rows) {
  const tbody = document.getElementById("eventsTable");
  tbody.innerHTML = "";

  rows.forEach((row) => {
    const tr = document.createElement("tr");

    tr.innerHTML = `
      <td>${row.eventTime}</td>
      <td>${row.fanName}</td>
      <td>${row.eventType}</td>
      <td>${row.mqttTopic}</td>
      <td>${row.mqttPayload}</td>
    `;

    tbody.appendChild(tr);
  });
}

loadSummary();

