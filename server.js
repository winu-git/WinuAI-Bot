import express from "express";
import dotenv from "dotenv";
import path from "path";
import fetch from "node-fetch";
import bcrypt from "bcrypt";
import session from "express-session";
import { pool } from "./db.js";
import { OpenAI } from "openai";

dotenv.config();

const app = express();
const PORT = 3000;
const __dirname = path.resolve();

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// 🧠 Session setup
app.use(
  session({
    secret: process.env.SESSION_SECRET || "supersecretkey",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      maxAge: 1000 * 60 * 60, // 1 hour
    },
  })
);

// 🔑 User signup
app.post("/signup", async (req, res) => {
  const { username, password } = req.body;
  try {
    const [existing] = await pool.query("SELECT * FROM users WHERE username=?", [username]);
    if (existing.length) return res.json({ success: false, message: "Username already exists." });

    const hashed = await bcrypt.hash(password, 10);
    const [result] = await pool.query("INSERT INTO users (username, password) VALUES (?, ?)", [username, hashed]);

    req.session.user = { id: result.insertId, username };
    res.json({ success: true });
  } catch (e) {
    console.error(e);
    res.json({ success: false });
  }
});

// 🔐 User login
app.post("/login", async (req, res) => {
  const { username, password } = req.body;
  try {
    const [rows] = await pool.query("SELECT * FROM users WHERE username=?", [username]);
    if (!rows.length) return res.json({ success: false, message: "User not found." });

    const match = await bcrypt.compare(password, rows[0].password);
    if (match) {
      req.session.user = { id: rows[0].id, username };
      res.json({ success: true });
    } else {
      res.json({ success: false, message: "Incorrect password." });
    }
  } catch (e) {
    console.error(e);
    res.json({ success: false });
  }
});

// 🚪 Logout
app.post("/logout", (req, res) => {
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

// 🧭 Auth middleware
function isAuthenticated(req, res, next) {
  if (req.session.user) return next();
  return res.redirect("/");
}

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// 🪐 --- Chat System Routes --- //

// Get chat history
app.get("/api/chats", async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: "Not logged in" });
  try {
    const [rows] = await pool.query(
      "SELECT * FROM chats WHERE user_id = ? ORDER BY updated_at DESC",
      [req.session.user.id]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to fetch chats" });
  }
});

// Create new chat
app.post("/api/new-chat", async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: "Not logged in" });
  try {
    const [result] = await pool.query("INSERT INTO chats (user_id, title) VALUES (?, ?)", [
      req.session.user.id,
      "New Chat",
    ]);
    res.json({ chatId: result.insertId });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to create chat" });
  }
});

// Fetch messages for a chat
app.get("/api/messages/:chatId", async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: "Not logged in" });
  const { chatId } = req.params;
  try {
    const [rows] = await pool.query(
      "SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC",
      [chatId]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to load messages" });
  }
});

// Send a message + AI response
app.post("/api/message", async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: "Not logged in" });
  const { chatId, message } = req.body;
  try {
    await pool.query("INSERT INTO messages (chat_id, sender, content) VALUES (?, 'user', ?)", [
      chatId,
      message,
    ]);

    // NASA or AI logic
    let reply = "";
    if (message.toLowerCase().includes("asteroid")) {
      const nasaUrl = `https://api.nasa.gov/neo/rest/v1/feed/today?detailed=false&api_key=${process.env.NASA_API_KEY}`;
      const response = await fetch(nasaUrl);
      const data = await response.json();

      if (data && data.near_earth_objects) {
        const nearEarthObjects = Object.values(data.near_earth_objects)[0];
        reply = `🪐 There are ${nearEarthObjects.length} near-Earth asteroids detected today.`;
      } else reply = "⚠️ Could not fetch asteroid data right now.";
    } else if (message.toLowerCase().includes("picture") || message.toLowerCase().includes("photo")) {
      const apodUrl = `https://api.nasa.gov/planetary/apod?api_key=${process.env.NASA_API_KEY}`;
      const response = await fetch(apodUrl);
      const data = await response.json();
      reply = `🪐 NASA's Picture of the Day:\n${data.title}\n${data.explanation}\n${data.url}`;
    } else {
      const completion = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: "You are SpaceBot, a friendly assistant who answers questions about astronomy and space.",
          },
          { role: "user", content: message },
        ],
      });
      reply = completion.choices[0].message.content;
    }

    await pool.query("INSERT INTO messages (chat_id, sender, content) VALUES (?, 'bot', ?)", [chatId, reply]);
    await pool.query("UPDATE chats SET updated_at = NOW() WHERE id = ?", [chatId]);

    res.json({ reply });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Message send failed" });
  }
});

// Serve pages
app.get("/", (req, res) => {
  if (req.session.user) return res.redirect("/chat.html");
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/signup", (req, res) => {
  if (req.session.user) return res.redirect("/chat.html");
  res.sendFile(path.join(__dirname, "public", "signup.html"));
});

app.get("/chat.html", isAuthenticated, (req, res) => {
  res.sendFile(path.join(__dirname, "public", "chat.html"));
});

app.listen(PORT, () => console.log(`🚀 SpaceBot running on http://localhost:${PORT}`));