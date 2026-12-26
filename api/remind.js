// Daily "time to punch in" reminder (web push). A Vercel cron calls GET /api/remind once a day.
// The push keys are made once and kept in the shared store, so nothing has to be typed into Vercel.
import crypto from 'node:crypto';
import * as webpush from 'web-push';
import { store, P } from './sync.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');

async function vapid() {
  const [raw] = await store([['GET', `${P}vapid`]]);
  if (raw) return JSON.parse(raw);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  const prv = privateKey.export({ format: 'jwk' });
  const keys = {
    publicKey: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')])),
    privateKey: prv.d
  };
  const [won] = await store([['SETNX', `${P}vapid`, JSON.stringify(keys)]]);
  if (Number(won) === 1) return keys;
  const [again] = await store([['GET', `${P}vapid`]]);
  return JSON.parse(again);
}

// Today's date in India.
const istDate = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'POST') {
      const { subscription, employeeId } = req.body || {};
      if (!subscription || typeof subscription.endpoint !== 'string' || !subscription.endpoint.startsWith('https://') || !subscription.keys) {
        return res.status(400).json({ error: 'Bad subscription' });
      }
      const id = crypto.createHash('sha256').update(subscription.endpoint).digest('hex').slice(0, 32);
      await store([['HSET', `${P}push`, id, JSON.stringify({ subscription, employeeId: Number(employeeId) || 0, at: new Date().toISOString() })]]);
      return res.status(200).json({ ok: true });
    }
    const keys = await vapid();
    if (req.query && req.query.key) return res.status(200).json({ publicKey: keys.publicKey });

    // Only the daily cron (or the owner's CRON_SECRET) sends, and never more than once a day.
    const ua = String(req.headers['user-agent'] || '');
    const secret = process.env.CRON_SECRET;
    const allowed = secret ? req.headers.authorization === `Bearer ${secret}` : ua.startsWith('vercel-cron');
    if (!allowed) return res.status(403).json({ error: 'Not allowed' });
    const [first] = await store([['SETNX', `${P}remind:${istDate()}`, '1']]);
    if (Number(first) !== 1) return res.status(200).json({ sent: 0, skipped: 'already sent today' });

    webpush.setVapidDetails('mailto:noreply@meatsandplants.invalid', keys.publicKey, keys.privateKey);
    const [rows] = await store([['HGETALL', `${P}push`]]);
    let sent = 0;
    for (let i = 0; i < (rows || []).length; i += 2) {
      let item;
      try { item = JSON.parse(rows[i + 1]); } catch { continue; }
      try {
        await webpush.sendNotification(item.subscription, JSON.stringify({ title: 'Meats & Plants', body: 'Good day! Time to punch in when you reach the café.' }), { TTL: 3600 });
        sent++;
      } catch (e) {
        if (e && (e.statusCode === 404 || e.statusCode === 410)) await store([['HDEL', `${P}push`, rows[i]]]);
      }
    }
    return res.status(200).json({ sent });
  } catch (e) {
    return res.status(500).json({ error: String(e && e.message || e) });
  }
}
