import type { Messages } from "../../types";
import { common, hints, shortcut, permission, router, render } from "./common";
import { session, nativeSession, recovery } from "./session";
import { workspace, agent, config } from "./workspace";
import { orchestration, coordinatorPrompt, workerPrompt, later, scheduledRender } from "./orchestration";
import { cli, cliUpdate, channelCli, pluginCli, migrate, misc } from "./cli";
import { help } from "./help";
import { team } from "./team";

export const zh = {
  common,
  hints,
  shortcut,
  permission,
  router,
  render,
  session,
  nativeSession,
  recovery,
  workspace,
  agent,
  config,
  orchestration,
  coordinatorPrompt,
  workerPrompt,
  later,
  scheduledRender,
  cli,
  cliUpdate,
  channelCli,
  pluginCli,
  migrate,
  misc,
  help,
  team,
} satisfies Messages;
