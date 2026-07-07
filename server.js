const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }, // ganti ke domain lu pas production
});

const MAX_LINES = 50;
const MATCH_RADIUS_METERS = 500;
const ADJ = ["Diam", "Bisik", "Kabut", "Senja", "Lorong", "Bayang", "Sunyi", "Gelap"];

// --- ROOM CHAT (in-memory, ephemeral) ---
// rooms.get(code) => { messages: [...], users: Set<socketId> }
const rooms = new Map();

// --- PROXIMITY MATCHING ---
// waitingPool.get(socketId) => { lat, lng, nick, joinedAt }
const waitingPool = new Map();

function randomNick() {
  const a = ADJ[Math.floor(Math.random() * ADJ.length)];
  const n = Math.floor(Math.random() * 900) + 100;
  return `${a}#${n}`;
}

function randomRoomCode(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function getRoom(code) {
  if (!rooms.has(code)) {
    rooms.set(code, { messages: [], users: new Set() });
  }
  return rooms.get(code);
}

// jarak antar 2 koordinat GPS dalam meter (rumus Haversine)
function distanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function findNearbyMatch(socketId, lat, lng) {
  for (const [otherId, data] of waitingPool.entries()) {
    if (otherId === socketId) continue;
    const dist = distanceMeters(lat, lng, data.lat, data.lng);
    if (dist <= MATCH_RADIUS_METERS) {
      return { otherId, dist };
    }
  }
  return null;
}

app.use(express.static("public"));
app.get("/health", (_req, res) =>
  res.json({ ok: true, rooms: rooms.size, waiting: waitingPool.size })
);

io.on("connection", (socket) => {
  let currentRoom = null;
  let nick = randomNick();
  socket.emit("your_nick", nick);

  // ---------- Room by code (manual) ----------
  socket.on("join_room", (code) => {
    const roomCode = String(code || "").toUpperCase().slice(0, 6);
    if (!roomCode) return;
    joinRoomInternal(roomCode);
  });

  function joinRoomInternal(roomCode) {
    if (currentRoom) {
      socket.leave(currentRoom);
      getRoom(currentRoom).users.delete(socket.id);
    }
    currentRoom = roomCode;
    socket.join(roomCode);
    const room = getRoom(roomCode);
    room.users.add(socket.id);

    socket.emit("room_history", room.messages);
    socket.to(roomCode).emit("system_message", `${nick} bergabung.`);
    io.to(roomCode).emit("presence_count", room.users.size);
  }

  // ---------- Cari orang terdekat (proximity match) ----------
  socket.on("find_nearby", ({ lat, lng }) => {
    if (typeof lat !== "number" || typeof lng !== "number") return;

    const match = findNearbyMatch(socket.id, lat, lng);

    if (match) {
      const { otherId, dist } = match;
      const otherSocket = io.sockets.sockets.get(otherId);
      const otherData = waitingPool.get(otherId);
      waitingPool.delete(otherId);
      waitingPool.delete(socket.id);

      const roomCode = randomRoomCode();

      // join dua-duanya ke room yang sama
      joinRoomInternal(roomCode);
      if (otherSocket) {
        // trik: panggil fungsi yg sama di scope socket lain gak bisa langsung,
        // jadi kita replikasi manual di sini
        otherSocket.join(roomCode);
        getRoom(roomCode).users.add(otherId);
        otherSocket.emit("matched", { roomCode, distance: Math.round(dist) });
        otherSocket.emit("room_history", getRoom(roomCode).messages);
      }

      socket.emit("matched", { roomCode, distance: Math.round(dist) });
    } else {
      // masuk waiting pool, nunggu ada yg deket
      waitingPool.set(socket.id, { lat, lng, nick, joinedAt: Date.now() });
      socket.emit("waiting_for_match");
    }
  });

  socket.on("cancel_find_nearby", () => {
    waitingPool.delete(socket.id);
  });

  // ---------- Chat ----------
  socket.on("send_message", (text) => {
    if (!currentRoom) return;
    const clean = String(text || "").trim().slice(0, 500);
    if (!clean) return;

    const room = getRoom(currentRoom);
    const message = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      nick,
      text: clean,
      ts: Date.now(),
    };
    room.messages.push(message);
    if (room.messages.length > MAX_LINES) {
      room.messages = room.messages.slice(-MAX_LINES);
    }
    io.to(currentRoom).emit("new_message", message);
  });

  socket.on("disconnect", () => {
    waitingPool.delete(socket.id);
    if (currentRoom) {
      const room = getRoom(currentRoom);
      room.users.delete(socket.id);
      socket.to(currentRoom).emit("system_message", `${nick} keluar.`);
      io.to(currentRoom).emit("presence_count", room.users.size);
      if (room.users.size === 0) {
        rooms.delete(currentRoom);
      }
    }
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`whisper-server jalan di http://localhost:${PORT}`);
});
