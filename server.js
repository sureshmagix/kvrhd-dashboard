require("dotenv").config();

const express = require("express");
const http = require("http");
const mqtt = require("mqtt");
const mongoose = require("mongoose");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const ELECTRICITY_RATE_PER_KWH = Number(process.env.ELECTRICITY_RATE_PER_KWH || 8);

app.use(express.json());
app.use(express.static("public"));

let mqttConnected = false;

// ==========================
// MongoDB Connection
// ==========================
// Build/validate MongoDB connection
const rawMongoUri = process.env.MONGODB_URI || "";
if (!rawMongoUri) {
  console.error(
    "[MongoDB] MONGODB_URI not set. Please set MONGODB_URI in .env"
  );
  process.exit(1);
}

if (rawMongoUri.includes("<") || rawMongoUri.includes(">") || /<YOUR_/i.test(rawMongoUri)) {
  console.error(
    "[MongoDB] MONGODB_URI contains placeholder values. Replace <YOUR_REAL_MONGODB_PASSWORD> with the real password in .env"
  );
  process.exit(1);
}

const mongooseOptions = {};

// If MONGODB_DB is provided, prefer it as the dbName option (overrides URI path)
if (process.env.MONGODB_DB) {
  mongooseOptions.dbName = process.env.MONGODB_DB;
}

mongoose
  .connect(rawMongoUri, mongooseOptions)
  .then(() => {
    console.log("[MongoDB] Connected successfully");
  })
  .catch((error) => {
    console.error("[MongoDB] Connection failed:", error.message);
    process.exit(1);
  });

// ==========================
// MongoDB Schemas
// ==========================
const fanSchema = new mongoose.Schema(
  {
    fanCode: {
      type: String,
      required: true,
      unique: true
    },
    fanName: {
      type: String,
      required: true
    },
    mqttTopic: {
      type: String,
      required: true,
      unique: true
    },
    ratedPowerWatts: {
      type: Number,
      default: 75
    },
    currentStatus: {
      type: String,
      enum: ["ON", "OFF"],
      default: "OFF"
    },
    lastEventAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

const fanEventSchema = new mongoose.Schema(
  {
    fanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Fan",
      required: true
    },
    fanCode: String,
    fanName: String,
    eventType: {
      type: String,
      enum: ["ON", "OFF"],
      required: true
    },
    mqttTopic: String,
    mqttPayload: String,
    eventTime: {
      type: Date,
      default: Date.now
    }
  },
  {
    timestamps: true
  }
);

const fanSessionSchema = new mongoose.Schema(
  {
    fanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Fan",
      required: true
    },
    fanCode: String,
    fanName: String,
    startedAt: {
      type: Date,
      required: true
    },
    endedAt: {
      type: Date,
      default: null
    },
    durationSeconds: {
      type: Number,
      default: null
    },
    ratedPowerWatts: {
      type: Number,
      required: true
    },
    energyKwh: {
      type: Number,
      default: null
    }
  },
  {
    timestamps: true
  }
);

// Useful indexes for reports
fanEventSchema.index({ fanId: 1, eventTime: -1 });
fanEventSchema.index({ eventType: 1, eventTime: -1 });
fanSessionSchema.index({ fanId: 1, startedAt: -1 });
fanSessionSchema.index({ startedAt: -1, endedAt: -1 });

const Fan = mongoose.model("Fan", fanSchema);
const FanEvent = mongoose.model("FanEvent", fanEventSchema);
const FanSession = mongoose.model("FanSession", fanSessionSchema);

// ==========================
// Seed Default Fan Records
// ==========================
async function seedFans() {
  const defaultFans = [
    {
      fanCode: "fan_1",
      fanName: "Fan 1",
      mqttTopic: "home/device/fan/1",
      ratedPowerWatts: 75
    },
    {
      fanCode: "fan_2",
      fanName: "Fan 2",
      mqttTopic: "home/device/fan/2",
      ratedPowerWatts: 75
    },
    {
      fanCode: "fan_3",
      fanName: "Fan 3",
      mqttTopic: "home/device/fan/3",
      ratedPowerWatts: 75
    },
    {
      fanCode: "fan_4",
      fanName: "Fan 4",
      mqttTopic: "home/device/fan/4",
      ratedPowerWatts: 75
    }
  ];

  for (const fan of defaultFans) {
    await Fan.updateOne(
      { fanCode: fan.fanCode },
      { $setOnInsert: fan },
      { upsert: true }
    );
  }

  console.log("[MongoDB] Default fans checked/created");
}

// ==========================
// Helper Functions
// ==========================
function normalizeFanEvent(payload) {
  const text = String(payload).trim().toUpperCase();

  if (text === "FAN ON" || text === "ON" || text.includes("FAN ON")) {
    return "ON";
  }

  if (text === "FAN OFF" || text === "OFF" || text.includes("FAN OFF")) {
    return "OFF";
  }

  return null;
}

function getStartOfToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function getStartOfTomorrow() {
  const today = getStartOfToday();
  return new Date(today.getTime() + 24 * 60 * 60 * 1000);
}

function secondsBetween(start, end) {
  return Math.max(0, Math.floor((end.getTime() - start.getTime()) / 1000));
}

function calculateEnergyKwh(powerWatts, durationSeconds) {
  const runningHours = durationSeconds / 3600;
  return (powerWatts * runningHours) / 1000;
}

// ==========================
// Main MQTT Fan Event Handler
// ==========================
async function handleFanEvent(topic, payload) {
  const eventType = normalizeFanEvent(payload);

  if (!eventType) {
    console.log("[MQTT] Ignored unknown payload:", topic, payload);
    return;
  }

  const fan = await Fan.findOne({ mqttTopic: topic });

  if (!fan) {
    console.log("[MQTT] No fan mapped for topic:", topic);
    return;
  }

  // Avoid duplicate ON/ON or OFF/OFF entries
  if (fan.currentStatus === eventType) {
    console.log(`[DUPLICATE] ${fan.fanName} already ${eventType}. Ignored.`);
    return;
  }

  const now = new Date();

  await FanEvent.create({
    fanId: fan._id,
    fanCode: fan.fanCode,
    fanName: fan.fanName,
    eventType,
    mqttTopic: topic,
    mqttPayload: String(payload),
    eventTime: now
  });

  if (eventType === "ON") {
    await FanSession.create({
      fanId: fan._id,
      fanCode: fan.fanCode,
      fanName: fan.fanName,
      startedAt: now,
      ratedPowerWatts: fan.ratedPowerWatts
    });

    fan.currentStatus = "ON";
    fan.lastEventAt = now;
    await fan.save();
  }

  if (eventType === "OFF") {
    const activeSession = await FanSession.findOne({
      fanId: fan._id,
      endedAt: null
    }).sort({ startedAt: -1 });

    if (activeSession) {
      const durationSeconds = secondsBetween(activeSession.startedAt, now);
      const energyKwh = calculateEnergyKwh(
        activeSession.ratedPowerWatts,
        durationSeconds
      );

      activeSession.endedAt = now;
      activeSession.durationSeconds = durationSeconds;
      activeSession.energyKwh = energyKwh;

      await activeSession.save();
    }

    fan.currentStatus = "OFF";
    fan.lastEventAt = now;
    await fan.save();
  }

  console.log(`[SAVED] ${fan.fanName} ${eventType}`);

  const summary = await getDashboardSummary();

  io.emit("fan_event", {
    fanId: String(fan._id),
    fanName: fan.fanName,
    topic,
    eventType,
    payload: String(payload),
    time: now
  });

  io.emit("dashboard_summary", summary);
}

// ==========================
// Dashboard Summary
// ==========================
async function getDashboardSummary() {
  const todayStart = getStartOfToday();
  const tomorrowStart = getStartOfTomorrow();

  const fans = await Fan.find().sort({ fanCode: 1 }).lean();

  const todayEventsAgg = await FanEvent.aggregate([
    {
      $match: {
        eventTime: {
          $gte: todayStart,
          $lt: tomorrowStart
        }
      }
    },
    {
      $group: {
        _id: {
          fanId: "$fanId",
          eventType: "$eventType"
        },
        count: { $sum: 1 }
      }
    }
  ]);

  const todayEnergyAgg = await FanSession.aggregate([
    {
      $match: {
        startedAt: {
          $gte: todayStart,
          $lt: tomorrowStart
        },
        endedAt: { $ne: null }
      }
    },
    {
      $group: {
        _id: "$fanId",
        totalSeconds: { $sum: "$durationSeconds" },
        totalKwh: { $sum: "$energyKwh" }
      }
    }
  ]);

  const sevenDaysAgo = new Date(todayStart.getTime() - 6 * 24 * 60 * 60 * 1000);

  const dailyEnergy = await FanSession.aggregate([
    {
      $match: {
        startedAt: { $gte: sevenDaysAgo },
        endedAt: { $ne: null }
      }
    },
    {
      $group: {
        _id: {
          year: { $year: "$startedAt" },
          month: { $month: "$startedAt" },
          day: { $dayOfMonth: "$startedAt" }
        },
        energyKwh: { $sum: "$energyKwh" }
      }
    },
    {
      $sort: {
        "_id.year": 1,
        "_id.month": 1,
        "_id.day": 1
      }
    }
  ]);

  const recentEvents = await FanEvent.find()
    .sort({ eventTime: -1 })
    .limit(20)
    .lean();

  const todayEvents = fans.map((fan) => {
    const onItem = todayEventsAgg.find(
      (item) =>
        String(item._id.fanId) === String(fan._id) &&
        item._id.eventType === "ON"
    );

    const offItem = todayEventsAgg.find(
      (item) =>
        String(item._id.fanId) === String(fan._id) &&
        item._id.eventType === "OFF"
    );

    return {
      id: String(fan._id),
      fanName: fan.fanName,
      onCount: onItem ? onItem.count : 0,
      offCount: offItem ? offItem.count : 0
    };
  });

  const todayEnergy = fans.map((fan) => {
    const energyItem = todayEnergyAgg.find(
      (item) => String(item._id) === String(fan._id)
    );

    const totalSeconds = energyItem ? energyItem.totalSeconds || 0 : 0;
    const totalKwh = energyItem ? energyItem.totalKwh || 0 : 0;

    return {
      id: String(fan._id),
      fanName: fan.fanName,
      totalSeconds,
      totalKwh,
      estimatedCost: totalKwh * ELECTRICITY_RATE_PER_KWH
    };
  });

  const dailyEnergyFormatted = dailyEnergy.map((item) => {
    const labelDate = new Date(
      item._id.year,
      item._id.month - 1,
      item._id.day
    );

    return {
      usageDate: labelDate.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short"
      }),
      energyKwh: item.energyKwh || 0
    };
  });

  return {
    mqttConnected,
    electricityRatePerKwh: ELECTRICITY_RATE_PER_KWH,
    fans: fans.map((fan) => ({
      id: String(fan._id),
      fanCode: fan.fanCode,
      fanName: fan.fanName,
      mqttTopic: fan.mqttTopic,
      ratedPowerWatts: fan.ratedPowerWatts,
      currentStatus: fan.currentStatus,
      lastEventAt: fan.lastEventAt
    })),
    todayEvents,
    todayEnergy,
    dailyEnergy: dailyEnergyFormatted,
    recentEvents: recentEvents.map((event) => ({
      id: String(event._id),
      fanName: event.fanName,
      eventType: event.eventType,
      mqttTopic: event.mqttTopic,
      mqttPayload: event.mqttPayload,
      eventTime: new Date(event.eventTime).toLocaleString("en-IN")
    }))
  };
}

// ==========================
// API Routes
// ==========================
app.get("/api/summary", async (req, res) => {
  try {
    const data = await getDashboardSummary();

    res.json({
      success: true,
      data
    });
  } catch (error) {
    console.error("[API ERROR]", error);
    res.status(500).json({
      success: false,
      message: "Failed to load dashboard summary"
    });
  }
});

app.get("/health", (req, res) => {
  res.json({
    success: true,
    service: "kvrhd-dashboard",
    database:
      mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    mqttConnected
  });
});

// ==========================
// MQTT Connection
// ==========================
const mqttClient = mqtt.connect(process.env.MQTT_URL, {
  username: process.env.MQTT_USERNAME,
  password: process.env.MQTT_PASSWORD,
  reconnectPeriod: 5000,
  connectTimeout: 30000,
  clean: true
});

mqttClient.on("connect", () => {
  mqttConnected = true;
  console.log("[MQTT] Connected");

  mqttClient.subscribe(process.env.MQTT_TOPIC, { qos: 1 }, (err) => {
    if (err) {
      console.error("[MQTT] Subscribe error:", err.message);
    } else {
      console.log("[MQTT] Subscribed to:", process.env.MQTT_TOPIC);
    }
  });

  io.emit("mqtt_status", { connected: true });
});

mqttClient.on("reconnect", () => {
  console.log("[MQTT] Reconnecting...");
});

mqttClient.on("close", () => {
  mqttConnected = false;
  console.log("[MQTT] Connection closed");
  io.emit("mqtt_status", { connected: false });
});

mqttClient.on("error", (err) => {
  mqttConnected = false;
  console.error("[MQTT] Error:", err.message);
  io.emit("mqtt_status", { connected: false });
});

mqttClient.on("message", async (topic, message) => {
  const payload = message.toString();

  console.log("[MQTT MESSAGE]", topic, payload);

  try {
    await handleFanEvent(topic, payload);
  } catch (error) {
    console.error("[HANDLE EVENT ERROR]", error);
  }
});

// ==========================
// Socket.IO
// ==========================
io.on("connection", async (socket) => {
  console.log("[SOCKET] Browser connected");

  try {
    const summary = await getDashboardSummary();
    socket.emit("dashboard_summary", summary);
  } catch (error) {
    console.error("[SOCKET ERROR]", error.message);
  }
});

// ==========================
// Start Server
// ==========================
async function startServer() {
  await seedFans();

  server.listen(PORT, () => {
    console.log(`KVRHD dashboard running on port ${PORT}`);
  });
}

startServer();
