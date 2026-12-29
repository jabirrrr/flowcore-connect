const express = require('express');
const axios = require('axios');
const cron = require('node-cron');
const Joi = require('joi');
const Database = require('better-sqlite3');

const db = new Database(process.env.DB_FILE || 'parcels.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS couriers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT
  );
  CREATE TABLE IF NOT EXISTS zones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    fee REAL NOT NULL
  );
  CREATE TABLE IF NOT EXISTS parcels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    recipient TEXT NOT NULL,
    address TEXT NOT NULL,
    weight REAL NOT NULL,
    lat REAL,
    lon REAL,
    courier_id INTEGER REFERENCES couriers (id),
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'on_the_way', 'delivered')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

const app = express();
app.use(express.json());

const parcelSchema = Joi.object({
  recipient: Joi.string().required(),
  address: Joi.string().min(5).required(),
  weight: Joi.number().positive().max(30).required(),
  courier_id: Joi.number().integer(),
});

// free geocoding, max 1 request per second!
async function findCoordinates(address) {
  const { data } = await axios.get('https://nominatim.openstreetmap.org/search', {
    params: { q: address, format: 'json', limit: 1 },
  });
  return data.length ? { lat: Number(data[0].lat), lon: Number(data[0].lon) } : null;
}

const tellTheTeam = (text) => axios.post(process.env.CHAT_WEBHOOK_URL, { text }).catch(() => {});

app.get('/status', (req, res) => res.json({ ok: true, uptime: process.uptime() }));

// simple lists for the dropdowns in the app
['couriers', 'zones'].forEach((table) => {
  app.get(`/${table}`, (req, res) => {
    res.json(db.prepare(`SELECT * FROM ${table} ORDER BY name`).all());
  });
});

app.post('/couriers', (req, res) => {
  if (!req.body.name) return res.status(400).json({ message: 'Name is missing' });
  const result = db
    .prepare('INSERT INTO couriers (name, phone) VALUES (?, ?)')
    .run(req.body.name, req.body.phone || null);
  res.status(201).json({ id: result.lastInsertRowid });
});

const router = express.Router();

router
  .route('/')
  .get((req, res) => {
    const { status, courier } = req.query;
    let sql = 'SELECT * FROM parcels WHERE 1=1';
    const args = [];
    if (status) {
      sql += ' AND status = ?';
      args.push(status);
    }
    if (courier) {
      sql += ' AND courier_id = ?';
      args.push(Number(courier));
    }
    res.json({ parcels: db.prepare(sql).all(...args) });
  })
  .post(async (req, res) => {
    const { error, value } = parcelSchema.validate(req.body);
    if (error) return res.status(400).json({ message: error.details[0].message });
    try {
      const spot = await findCoordinates(value.address);
      if (!spot) return res.status(422).json({ message: 'We could not find this address' });
      const code = 'P' + Date.now().toString(36).toUpperCase();
      db.prepare(
        'INSERT INTO parcels (code, recipient, address, weight, lat, lon, courier_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(code, value.recipient, value.address, value.weight, spot.lat, spot.lon, value.courier_id || null);
      res.status(201).json({ code, lat: spot.lat, lon: spot.lon });
    } catch (e) {
      console.log(e.message);
      res.status(502).json({ message: 'Address search is not available' });
    }
  });

router
  .route('/:code')
  .get((req, res) => {
    const parcel = db.prepare('SELECT * FROM parcels WHERE code = ?').get(req.params.code);
    if (!parcel) return res.status(404).json({ message: 'Parcel not found' });
    const courier = db.prepare('SELECT name, phone FROM couriers WHERE id = ?').get(parcel.courier_id);
    res.json({ code: parcel.code, status: parcel.status, courier });
  })
  .delete((req, res) => {
    db.prepare("DELETE FROM parcels WHERE code = ? AND status = 'waiting'").run(req.params.code);
    res.sendStatus(204);
  });

router.post('/:code/delivered', async (req, res) => {
  const info = db.prepare("UPDATE parcels SET status = 'delivered' WHERE code = ?").run(req.params.code);
  if (info.changes === 0) return res.status(404).json({ message: 'Parcel not found' });
  await tellTheTeam(`Parcel ${req.params.code} was delivered`);
  res.json({ success: true });
});

app.use('/parcels', router);

// every morning at 7: warn about rain
cron.schedule('0 7 * * *', async () => {
  const { data } = await axios.get(
    'https://api.open-meteo.com/v1/forecast?latitude=52.1&longitude=5.1&daily=precipitation_sum',
  );
  if (data.daily.precipitation_sum[0] > 5) tellTheTeam('Lots of rain today, take the covered bikes');
});

function reportForgottenParcels() {
  const { n } = db
    .prepare(
      "SELECT COUNT(*) AS n FROM parcels WHERE status = 'waiting' AND created_at < datetime('now', '-2 days')",
    )
    .get();
  if (n > 0) tellTheTeam(`${n} parcels are waiting for more than two days`);
}
cron.schedule('30 17 * * 1-5', reportForgottenParcels);

if (require.main === module) {
  app.listen(process.env.PORT || 8080, () => console.log('up'));
}

module.exports = app;
