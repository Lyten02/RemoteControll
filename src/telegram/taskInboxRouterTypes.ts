import type { GeneralChatService } from "../application/generalChat.js";
import type { TaskExecutionCoordinator } from "../application/taskExecutionCoordinator.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { InboxTaskRecord, TaskInboxRepository } from "../persistence/taskInbox.js";
import type { SessionController } from "../application/sessionController.js";
import type { CommandService } from "./commandService.js";

export interface TaskInboxRouterServices {
  tasks: TaskInboxRepository; projects: ProjectRepository; sessionRows: SessionRepository;
  sessions: SessionController; commands: CommandService; general: GeneralChatService;
  executor: TaskExecutionCoordinator;
  forkTask(task: InboxTaskRecord, source: TopicSessionRecord,
    onPrepared: (row: TopicSessionRecord) => Promise<void>): Promise<TopicSessionRecord>;
}
