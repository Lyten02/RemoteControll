import type { ScheduleSpec } from "../persistence/scheduledTasks.js";
import type { ScheduledTaskDetails, ScheduledTaskInput } from "../application/scheduledTaskService.js";

export type DraftStep = "name" | "schedule" | "timezone" | "commonPrompt" | "separatePrompt" | "title";
export interface ScheduledTaskDraft {
  id?: string; step: DraftStep; name?: string; selected: Set<string>; schedule?: ScheduleSpec; timezone?: string;
  catchUp?: boolean; promptMode?: "common" | "separate"; prompts: Map<string, string>;
  promptProjectIds: string[]; titleTemplate?: string;
}
export function newDraft(details?: ScheduledTaskDetails): ScheduledTaskDraft {
  return { ...(details ? { id: details.task.id, name: details.task.name, schedule: details.task.schedule,
    timezone: details.task.timezone, catchUp: details.task.catchUp, titleTemplate: details.task.titleTemplate } : {}), step: "name",
    selected: new Set(details?.targets.map((target) => target.projectId) ?? []),
    prompts: new Map(details?.targets.map((target) => [target.projectId, target.prompt]) ?? []), promptProjectIds: [] };
}
export function duplicateDraft(details: ScheduledTaskDetails): ScheduledTaskDraft {
  const draft = newDraft(details); delete draft.id;
  draft.name = `${details.task.name.slice(0, 90)} — копия`; return draft;
}
export function parseSchedule(kind: ScheduleSpec["kind"], value: string): ScheduleSpec {
  if (kind === "once") {
    const match = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})$/.exec(value);
    if (!match) throw new Error("Введите дату и время: ГГГГ-ММ-ДД ЧЧ:ММ");
    return { kind, date: match[1]!, localTime: match[2]! };
  }
  if (kind === "daily") {
    if (!/^\d{2}:\d{2}$/.test(value)) throw new Error("Введите время: ЧЧ:ММ"); return { kind, localTime: value };
  }
  if (kind === "weekly") {
    const match = /^([1-7](?:,[1-7])*)\s+(\d{2}:\d{2})$/.exec(value);
    if (!match) throw new Error("Введите дни и время, например: 1,3,5 09:00");
    return { kind, weekdays: [...new Set(match[1]!.split(",").map((day) => Number(day) % 7))], localTime: match[2]! };
  }
  const match = /^(\d{1,2})\s+(\d{2}:\d{2})$/.exec(value); const day = Number(match?.[1]);
  if (!match || day < 1 || day > 31) throw new Error("Введите день месяца и время, например: 15 09:00");
  return { kind, day, localTime: match[2]! };
}
export function completeDraft(draft: ScheduledTaskDraft): ScheduledTaskInput {
  if (!draft.name || !draft.schedule || !draft.timezone || !draft.titleTemplate || !draft.selected.size ||
      draft.catchUp === undefined) throw new Error("Черновик задачи заполнен не полностью");
  return { name: draft.name, schedule: draft.schedule, timezone: draft.timezone,
    titleTemplate: draft.titleTemplate, catchUp: draft.catchUp,
    targets: [...draft.selected].map((projectId) => ({ projectId, prompt: draft.prompts.get(projectId) ?? "" })) };
}
export function schedulePrompt(kind: ScheduleSpec["kind"]): string {
  if (kind === "once") return "Введите дату и время: ГГГГ-ММ-ДД ЧЧ:ММ";
  if (kind === "daily") return "Введите время ежедневного запуска: ЧЧ:ММ";
  if (kind === "weekly") return "Введите дни недели (1=пн, 7=вс) и время. Например: 1,3,5 09:00";
  return "Введите день месяца и время. Например: 15 09:00";
}
