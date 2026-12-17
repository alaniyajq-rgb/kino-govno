// PIN на весь сайт. Задаётся в Vercel: Settings → Environment Variables → SITE_PIN.
// Если переменной нет, сайт открыт без PIN.
// Клиент присылает PIN в заголовке x-pin. После 10 неверных попыток с одного адреса — пауза на час.
import { kv } from "./store.js";

const PIN = String(process.env.SITE_PIN || "").trim();
const MAX_FAILS = 10;

export async function checkPin(req, res) {
  if (!PIN) return true;
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "?";
  const failKey = `pinfail:${ip}`;
  const fails = Number(await kv.get(failKey)) || 0;
  if (fails >= MAX_FAILS) {
    res.status(429).json({ error: "Слишком много неверных попыток. Попробуйте через час", pin: true });
    return false;
  }
  const given = String(req.headers["x-pin"] || "").trim();
  if (given === PIN) return true;
  if (given) {
    await kv.incr(failKey);
    await kv.expire(failKey, 3600);
  }
  res.status(401).json({ error: given ? "Неверный PIN" : "Введите PIN", pin: true });
  return false;
}
