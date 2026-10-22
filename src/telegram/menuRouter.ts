import type { Bot, Context } from "grammy";
import type { CommandService } from "./commandService.js";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import type { DiagnosticCommands } from "./diagnosticCommands.js";
import type { ShareCommand } from "./shareCommand.js";
import type { HotReloadService } from "../application/hotReload.js";
import type { AgentSettings } from "./agentSettings.js";
import type { GeneralChatService } from "../application/generalChat.js";
import { AgentSettingsRouter } from "./agentSettingsRouter.js";
import { replyOptions, type UiCard } from "./ui.js";
import {
  confirmationMenu,
  daemonMenu,
  diagnosticsMenu,
  exportMenu,
  mainMenu,
  projectsMenu,
  sessionMenu,
} from "./menuCards.js";
import { generalReplyKeyboard, topicReplyKeyboard } from "./replyKeyboards.js";
import { MenuActions } from "./menuActions.js";
import { ConversationInputRegistry, MenuInput, menuThreadId, type InputAction } from "./menuInput.js";
export interface MenuServices {
  commands: CommandService;
  lifecycle: LifecycleCommands;
  diagnostics: DiagnosticCommands;
  share: ShareCommand;
  hotReload: HotReloadService;
  agentSettings: AgentSettings;
  general: GeneralChatService;
}

export class MenuRouter {
  private readonly actions: MenuActions;
   private readonly input: MenuInput;
  readonly inputs: ConversationInputRegistry;
 
  constructor(private readonly services: MenuServices, inputs = new ConversationInputRegistry()) {
    this.inputs = inputs;
     this.actions = new MenuActions(services);
    this.input = new MenuInput(services, this.actions, inputs);
   }

  register(bot: Bot): void {
    new AgentSettingsRouter(this.services.agentSettings).register(bot);
    bot.command("menu", (context) => this.openMenu(context));
    bot.callbackQuery("menu:main", (context) => this.render(context, mainMenu()));
    bot.callbackQuery("menu:projects", (context) => this.render(context, projectsMenu()));
    bot.callbackQuery("menu:session", (context) => this.render(context, sessionMenu()));
    bot.callbackQuery("menu:diagnostics", (context) => this.render(context, diagnosticsMenu()));
    bot.callbackQuery("menu:daemon", (context) => this.render(context, daemonMenu()));
    bot.callbackQuery("menu:export", (context) => this.render(context, exportMenu()));
    bot.callbackQuery(/^menu:confirm:(.+)$/, (context) =>
      this.render(context, confirmationMenu(context.match[1]!, menuThreadId(context))));
    bot.callbackQuery(/^menu:input:(create|open|clone)$/, (context) =>
      this.input.request(context, context.match[1] as InputAction));
    bot.callbackQuery(/^menu:do:(.+)$/, (context) =>
      this.actions.execute(context, context.match[1]!));
    bot.on("message:text", (context, next) => this.input.consume(context, next));
  }

   private async render(context: Context, item: UiCard): Promise<void> {
    this.inputs.cancel(context);
     try { await context.answerCallbackQuery(); } catch { /* ignore */ }
     await context.editMessageText(item.text, replyOptions(item)).catch((error: unknown) => {
       if (!(error instanceof Error) || !error.message.includes("message is not modified")) throw error;
     });
   }
 
  private async openMenu(context: Context): Promise<void> {
    this.inputs.cancel(context);
    const keyboard = menuThreadId(context) ? topicReplyKeyboard() : generalReplyKeyboard();
    await context.reply("Клавиатура управления включена.", { reply_markup: keyboard });
    const item = mainMenu();
    await context.reply(item.text, replyOptions(item));
  }
}
