import { kv, parse } from "./store.js";

// Сайт работает с одной комнатой и двумя людьми.
// ID — те, под которыми в базе уже записаны их фильмы и оценки.
export const ROOM = "J7RHV5";
export const PEOPLE = [
  { id: "tf9cl3smonxtmvibzuqx", name: "Гурам", color: "#5b8def" },
  { id: "m6vyuwg7d6pumviis2qx", name: "Аннет", color: "#d9677f" },
];
export const isPerson = (id) => PEOPLE.some((p) => p.id === id);

export const cleanItemKey = (k) => (/^(movie|tv)-\d{1,9}$/.test(String(k || "")) ? String(k) : null);

export const roomKey = (part) => `room:${ROOM}${part ? ":" + part : ""}`;

const obj = (h) => (h && typeof h === "object" ? h : {});

export async function loadRoom() {
  const [items, ratings] = await Promise.all([
    kv.hgetall(roomKey("items")),
    kv.hgetall(roomKey("ratings")),
  ]);
  return {
    members: PEOPLE,
    items: Object.values(obj(items)).map(parse).filter(Boolean),
    ratings: Object.entries(obj(ratings)).map(([k, v]) => {
      const [item, member] = k.split("|");
      return { item, member, score: Number(v) };
    }).filter((r) => isPerson(r.member) && r.score >= 1 && r.score <= 10),
  };
}
