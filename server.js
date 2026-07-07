const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  maxHttpBufferSize: 2e6
});

// ========== DATA ==========
const rooms = {};
const waitingNearby = [];

// ========== HELPERS ==========
const INDONESIA_BBOX = {
  latMin: -11.0,
  latMax: 6.0,
  lngMin: 95.0,
  lngMax: 141.0
};

function isInIndonesia(lat, lng) {
  return lat >= INDONESIA_BBOX.latMin && lat <= INDONESIA_BBOX.latMax &&
         lng >= INDONESIA_BBOX.lngMin && lng <= INDONESIA_BBOX.lngMax;
}

function getDistance(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1 * Math.PI/180) * Math.cos(lat2 * Math.PI/180) * Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function findMatchForUser(user, nearbyList, radiusMode) {
  for (let other of nearbyList) {
    if (other.id === user.id) continue;
    let match = false;
    if (radiusMode === 'indonesia') {
      if (isInIndonesia(user.lat, user.lng) && isInIndonesia(other.lat, other.lng)) match = true;
    } else if (radiusMode === 'world') {
      match = true;
    } else {
      const dist = getDistance(user.lat, user.lng, other.lat, other.lng);
      if (dist <= 500) match = true;
    }
    if (match) return other;
  }
  return null;
}

// ========== SOCKET ==========
io.on("connection", (socket) => {
  let currentRoom = null;
  let myNick = null;
  let myLat = null;
  let myLng = null;

  const adjectives = ["Cahaya", "Malam", "Senja", "Bayu", "Langit", "Gelombang", "Angin", "Bulan", "Bintang", "Remang"];
  const nouns = ["Singa", "Elang", "Harimau", "Merak", "Kuda", "Naga", "Phoenix", "Badak", "Kancil", "Gajah"];
  const randomNick = () => {
    const adj = adjectives[Math.floor(Math.random() * adjectives.length)];
    const noun = nouns[Math.floor(Math.random() * nouns.length)];
    return `${adj}${noun}${Math.floor(Math.random() * 100)}`;
  };

  socket.on("join_room", (roomCode) => {
    if (currentRoom) {
      leaveRoom();
    }
    currentRoom = roomCode;
    if (!rooms[roomCode]) rooms[roomCode] = { users: [], messages: [], ownerId: null };
    const room = rooms[roomCode];
    myNick = randomNick();
    socket.join(roomCode);
    room.users.push({ id: socket.id, nick: myNick, lat: myLat, lng: myLng });
    if (!room.ownerId) room.ownerId = socket.id;
    socket.emit("your_nick", myNick);
    socket.emit("you_are_owner", room.ownerId === socket.id);
    io.to(roomCode).emit("user_list", { users: room.users.map(u => ({ id: u.id, nick: u.nick })), ownerId: room.ownerId });
    socket.emit("room_history", room.messages.slice(-50));
    socket.emit("system_message", `${myNick} masuk room`);
  });

  socket.on("find_nearby", ({ lat, lng, radiusMode }) => {
    myLat = lat;
    myLng = lng;
    waitingNearby.push({ id: socket.id, nick: myNick || randomNick(), lat, lng });
    const match = findMatchForUser({ id: socket.id, lat, lng }, waitingNearby, radiusMode);
    if (match) {
      const idx1 = waitingNearby.findIndex(u => u.id === socket.id);
      if (idx1 > -1) waitingNearby.splice(idx1, 1);
      const idx2 = waitingNearby.findIndex(u => u.id === match.id);
      if (idx2 > -1) waitingNearby.splice(idx2, 1);
      const roomCode = generateRoomCode();
      rooms[roomCode] = { users: [], messages: [], ownerId: null };
      rooms[roomCode].users.push({ id: socket.id, nick: myNick || randomNick(), lat, lng });
      rooms[roomCode].users.push({ id: match.id, nick: match.nick, lat: match.lat, lng: match.lng });
      rooms[roomCode].ownerId = socket.id;
      socket.join(roomCode);
      io.sockets.sockets.get(match.id)?.join(roomCode);
      io.to(roomCode).emit("matched", { roomCode, distance: 0 });
      io.to(roomCode).emit("system_message", `Kamu dan ${match.nick} cocok!`);
      io.to(roomCode).emit("user_list", { users: rooms[roomCode].users.map(u => ({ id: u.id, nick: u.nick })), ownerId: rooms[roomCode].ownerId });
    } else {
      socket.emit("waiting_for_match");
    }
  });

  socket.on("cancel_find_nearby", () => {
    const idx = waitingNearby.findIndex(u => u.id === socket.id);
    if (idx > -1) waitingNearby.splice(idx, 1);
  });

  function generateRoomCode() {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let code = letters[Math.floor(Math.random() * 26)];
    if (Math.random() > 0.5) code += letters[Math.floor(Math.random() * 26)];
    code += (Math.floor(Math.random() * 99) + 1);
    return code;
  }

  socket.on("send_message", (payload) => {
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    const user = room.users.find(u => u.id === socket.id);
    if (!user) return;
    let text, location;
    if (typeof payload === 'string') {
      text = payload;
    } else {
      text = payload.text;
      location = payload.location;
    }
    const msg = { nick: user.nick, text, type: "text", timestamp: Date.now() };
    if (location) msg.location = location;
    room.messages.push(msg);
    if (room.messages.length > 50) room.messages.shift();
    io.to(currentRoom).emit("new_message", msg);
  });

  socket.on("send_photo", (dataUrl) => {
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    const user = room.users.find(u => u.id === socket.id);
    if (!user) return;
    const msg = { nick: user.nick, content: dataUrl, type: "image", timestamp: Date.now() };
    room.messages.push(msg);
    if (room.messages.length > 50) room.messages.shift();
    io.to(currentRoom).emit("new_message", msg);
  });

  socket.on("send_voice", (dataUrl) => {
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    const user = room.users.find(u => u.id === socket.id);
    if (!user) return;
    const msg = { nick: user.nick, content: dataUrl, type: "voice", timestamp: Date.now() };
    room.messages.push(msg);
    if (room.messages.length > 50) room.messages.shift();
    io.to(currentRoom).emit("new_message", msg);
  });

  socket.on("kick_user", (targetId) => {
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    if (room.ownerId !== socket.id) return;
    const target = room.users.find(u => u.id === targetId);
    if (!target) return;
    io.to(targetId).emit("you_were_kicked");
    io.to(currentRoom).emit("system_message", `${target.nick} dikeluarkan dari room.`);
    room.users = room.users.filter(u => u.id !== targetId);
    io.to(currentRoom).emit("user_list", { users: room.users.map(u => ({ id: u.id, nick: u.nick })), ownerId: room.ownerId });
    io.sockets.sockets.get(targetId)?.leave(currentRoom);
  });

  function leaveRoom() {
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    const user = room.users.find(u => u.id === socket.id);
    if (user) {
      io.to(currentRoom).emit("system_message", `${user.nick} meninggalkan room.`);
      room.users = room.users.filter(u => u.id !== socket.id);
      io.to(currentRoom).emit("user_list", { users: room.users.map(u => ({ id: u.id, nick: u.nick })), ownerId: room.ownerId });
      socket.leave(currentRoom);
    }
    if (room.users.length === 0) delete rooms[currentRoom];
    currentRoom = null;
    myNick = null;
  }

  socket.on("disconnect", () => {
    const idx = waitingNearby.findIndex(u => u.id === socket.id);
    if (idx > -1) waitingNearby.splice(idx, 1);
    leaveRoom();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
