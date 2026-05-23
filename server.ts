import express from 'express';
import path from 'path';
import fs from 'fs';
import { createServer as createViteServer } from 'vite';
import { loadDB, saveDB } from './server/db';
import { startBotPolling, dispatchOrderNotification } from './server/bot';
import { User, Order, CustomButton } from './src/types';

const app = express();
const PORT = 3000;

app.use(express.json());

// Serve static uploaded assets
const UPLOADS_PATH = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_PATH)) {
  fs.mkdirSync(UPLOADS_PATH, { recursive: true });
}
app.use('/uploads', express.static(UPLOADS_PATH));

// ================= API ENDPOINTS =================

// fetch store state
app.get('/api/store', (req, res) => {
  try {
    const db = loadDB();
    res.json({
      banner: db.banner,
      buttons: db.buttons,
      totalUsersCount: db.users.length
    });
  } catch (error) {
    res.status(500).json({ error: "Failed to load store data" });
  }
});

// register a user
app.post('/api/register', (req, res) => {
  try {
    const { username, phone, whatsappImo, password } = req.body;
    if (!username || !phone || !password) {
      res.status(400).json({ error: "ALL_FIELDS_REQUIRED" });
      return;
    }

    const db = loadDB();
    const existing = db.users.find(u => u.phone === phone);
    if (existing) {
      res.status(400).json({ error: "PHONE_ALREADY_EXISTS" });
      return;
    }

    const newUser: User = {
      id: `usr-${Date.now()}`,
      username,
      phone,
      whatsappImo: whatsappImo || phone,
      password,
      ordersCount: 0
    };

    db.users.push(newUser);
    saveDB(db);

    // Filter out password when responding
    const { password: _, ...safeUser } = newUser;
    res.json({ success: true, user: safeUser });
  } catch (error) {
    console.error("Register error:", error);
    res.status(500).json({ error: "INTERNAL_SERVER_ERROR" });
  }
});

// login a user
app.post('/api/login', (req, res) => {
  try {
    const { phone, password } = req.body;
    if (!phone || !password) {
      res.status(400).json({ error: "PHONE_AND_PASSWORD_REQUIRED" });
      return;
    }

    const db = loadDB();
    const user = db.users.find(u => u.phone === phone && u.password === password);
    if (!user) {
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }

    const { password: _, ...safeUser } = user;
    res.json({ success: true, user: safeUser });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "INTERNAL_SERVER_ERROR" });
  }
});

// place an order
app.post('/api/orders', async (req, res) => {
  try {
    const { userId, category, packageName, price, customerName, customerPhone, whatsappImo } = req.body;
    if (!userId || !category || !packageName || !price || !customerName || !customerPhone) {
      res.status(400).json({ error: "MISSING_ORDER_DETAILS" });
      return;
    }

    const db = loadDB();

    // Check if user account is valid, update stats if matching
    const userIndex = db.users.findIndex(u => u.id === userId);
    if (userIndex !== -1) {
      db.users[userIndex].ordersCount += 1;
    }

    // Determine if this user ordered before
    const hasOrderedBefore = db.orders.some(o => o.userId === userId);

    // Format current localized time in BDT (Bangladesh Time is UTC+6)
    // We can fetch from standard Date or localized format
    const now = new Date();
    // Offset standard hour for BDT
    const bdtTimeStr = now.toLocaleTimeString('en-US', { hour12: true, timeZone: 'Asia/Dhaka' });
    const bdtDateStr = now.toLocaleDateString('en-US', { timeZone: 'Asia/Dhaka' });

    const newOrder: Order = {
      id: `ord-${Date.now()}`,
      userId,
      customerName,
      customerPhone,
      whatsappImo: whatsappImo || customerPhone,
      category,
      packageName,
      price: Number(price),
      time: bdtTimeStr,
      date: bdtDateStr,
      status: 'Pending'
    };

    db.orders.push(newOrder);
    saveDB(db);

    // Push bot warning message
    await dispatchOrderNotification(newOrder, db.users.length, hasOrderedBefore);

    res.json({ success: true, order: newOrder });
  } catch (error) {
    console.error("Order error:", error);
    res.status(500).json({ error: "INTERNAL_SERVER_ERROR" });
  }
});

// fetch order history
app.get('/api/orders', (req, res) => {
  try {
    const { userId } = req.query;
    if (!userId) {
      res.status(400).json({ error: "USER_ID_REQUIRED" });
      return;
    }

    const db = loadDB();
    const userOrders = db.orders.filter(o => o.userId === userId);
    res.json(userOrders);
  } catch (error) {
    console.error("Error fetching orders:", error);
    res.status(500).json({ error: "INTERNAL_SERVER_ERROR" });
  }
});

// Mount Vite middleware for dev mode and static files in production
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    // SPA routing fallback
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Express server fully listening on http://localhost:${PORT}`);
    // Start bot background listening daemon
    startBotPolling();
  });
}

startServer();
