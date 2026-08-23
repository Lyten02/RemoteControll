import type { ScheduleSpec } from "../persistence/scheduledTasks.js";

interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; weekday: number }
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function formatter(timezone: string): Intl.DateTimeFormat {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }); }
  catch { throw new Error(`Неизвестный часовой пояс: ${timezone}`); }
}
function localParts(epoch: number, timezone: string): LocalParts {
  const values = Object.fromEntries(formatter(timezone).formatToParts(epoch).map((part) => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day), hour: Number(values.hour),
    minute: Number(values.minute), weekday: weekdays.indexOf(values.weekday ?? "") };
}
function localEpoch(parts: Omit<LocalParts, "weekday">, timezone: string): number {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute); let guess = target;
  for (let count = 0; count < 4; count += 1) {
    const actual = localParts(guess, timezone);
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    const corrected = guess + target - represented;
    if (corrected === guess) break; guess = corrected;
  }
  const actual = localParts(guess, timezone);
  if (actual.year !== parts.year || actual.month !== parts.month || actual.day !== parts.day ||
      actual.hour !== parts.hour || actual.minute !== parts.minute)
    throw new Error("Выбранное локальное время не существует из-за перевода часов");
  return guess;
}
function addDays(parts: Pick<LocalParts, "year" | "month" | "day">, days: number) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), weekday: date.getUTCDay() };
}
function parseTime(value: string): { hour: number; minute: number } {
  const match = /^(\d{2}):(\d{2})$/.exec(value); const hour = Number(match?.[1]); const minute = Number(match?.[2]);
  if (!match || hour > 23 || minute > 59) throw new Error("Время должно быть в формате ЧЧ:ММ");
  return { hour, minute };
}
export function validateTimezone(timezone: string): void { formatter(timezone).format(0); }
export function isSameLocalDate(left: number, right: number, timezone: string): boolean {
  const a = localParts(left, timezone); const b = localParts(right, timezone);
  return a.year === b.year && a.month === b.month && a.day === b.day;
}
export function nextScheduledAt(schedule: ScheduleSpec, timezone: string, after: number): number | null {
  validateTimezone(timezone); const time = parseTime(schedule.localTime);
  if (schedule.kind === "once") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(schedule.date ?? "");
    if (!match) throw new Error("Дата должна быть в формате ГГГГ-ММ-ДД");
    const value = localEpoch({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), ...time }, timezone);
    return value > after ? value : null;
  }
  const current = localParts(after, timezone);
  for (let offset = 0; offset <= 400; offset += 1) {
    const date = addDays(current, offset);
    if (schedule.kind === "weekly" && !schedule.weekdays?.includes(date.weekday)) continue;
    if (schedule.kind === "monthly" && date.day !== schedule.day) continue;
    let value: number;
    try { value = localEpoch({ year: date.year, month: date.month, day: date.day, ...time }, timezone); }
    catch { continue; }
    if (value > after) return value;
  }
  throw new Error("Не удалось рассчитать следующий запуск");
}
export function latestScheduledAt(schedule: ScheduleSpec, timezone: string, at: number): number | null {
  validateTimezone(timezone); const time = parseTime(schedule.localTime);
  if (schedule.kind === "once") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(schedule.date ?? "");
    if (!match) throw new Error("Дата должна быть в формате ГГГГ-ММ-ДД");
    const value = localEpoch({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), ...time }, timezone);
    return value <= at ? value : null;
  }
  const current = localParts(at, timezone);
  for (let offset = 0; offset <= 400; offset += 1) {
    const date = addDays(current, -offset);
    if (schedule.kind === "weekly" && !schedule.weekdays?.includes(date.weekday)) continue;
    if (schedule.kind === "monthly" && date.day !== schedule.day) continue;
    let value: number;
    try { value = localEpoch({ year: date.year, month: date.month, day: date.day, ...time }, timezone); }
    catch { continue; }
    if (value <= at) return value;
  }
  throw new Error("Не удалось рассчитать последний запуск");
}
export function describeSchedule(schedule: ScheduleSpec): string {
  if (schedule.kind === "once") return `однократно ${schedule.date} ${schedule.localTime}`;
  if (schedule.kind === "daily") return `ежедневно ${schedule.localTime}`;
  if (schedule.kind === "weekly") return `еженедельно ${schedule.weekdays?.join(",")} · ${schedule.localTime}`;
  return `ежемесячно ${schedule.day}-го · ${schedule.localTime}`;
}
