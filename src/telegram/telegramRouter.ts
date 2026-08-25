import type { Bot } from "grammy";
import type { SessionController } from "../application/sessionController.js";
import type { CommandService } from "./commandService.js";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import type { DiagnosticCommands } from "./diagnosticCommands.js";
import type { ShareCommand } from "./shareCommand.js";
import type { HotReloadService } from "../application/hotReload.js";
import type { ScheduledTaskService } from "../application/scheduledTaskService.js";
import type { AgentSettings } from "./agentSettings.js";
import { ScheduledTaskRouter } from "./scheduledTaskRouter.js";
import { registerCommands } from "./commandRouter.js";
import { queuedMessageKey, registerCallbacks, type ProcessingIndicatorRegistry,
  type QueuedMessageRegistry } from "./callbackRouter.js";
import { MenuRouter } from "./menuRouter.js";

export { queuedMessageKey, type ProcessingIndicatorRegistry, type QueuedMessageRegistry };
export interface TelegramRouterServices {
  commands: CommandService; lifecycle: LifecycleCommands; diagnostics: DiagnosticCommands;
  share: ShareCommand; hotReload: HotReloadService; scheduledTasks: ScheduledTaskService;
  agentSettings: AgentSettings;
}
export interface TelegramUiRegistries {
  queuedMessages: QueuedMessageRegistry;
  indicators: ProcessingIndicatorRegistry;
}

export function registerTelegramUi(bot: Bot, sessions: SessionController,
  services: TelegramRouterServices): TelegramUiRegistries {
  registerCommands(bot, services.commands, services.lifecycle, services.diagnostics, services.share, services.hotReload);
  new MenuRouter(services).register(bot);
  new ScheduledTaskRouter(services.scheduledTasks).register(bot);
  const queuedMessages: QueuedMessageRegistry = new Map();
  const indicators: ProcessingIndicatorRegistry = new Map();
  registerCallbacks(bot, services.commands, sessions, queuedMessages, indicators, services.lifecycle);
  return { queuedMessages, indicators };
}
