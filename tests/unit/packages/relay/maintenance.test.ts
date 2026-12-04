import { expect, test } from "bun:test";

import { createSqlDriver, initSchema } from "../../../../packages/relay/src/db";
import { runMaintenance } from "../../../../packages/relay/src/maintenance";
import { AccountStore } from "../../../../packages/relay/src/stores/accounts";
import { InstanceStore } from "../../../../packages/relay/src/stores/instances";

test("maintenance prunes expired sessions, pairing tokens and invite codes", async () => {
  const db = await createSqlDriver(":memory:");
  initSchema(db);
  const accounts = new AccountStore(db);
  const instances = new InstanceStore(db);
  const account = accounts.createAccount("admin");
  const login = accounts.createLoginToken(account.id, "test");
  accounts.createWebSession(account.id, login.loginTokenId, 1);
  accounts.issueInviteCode("expired", 1);
  instances.issuePairingToken(account.id, "expired", 1);

  await Bun.sleep(5);
  const summary = runMaintenance({ accounts, instances });

  expect(summary.sessionsDeleted).toBeGreaterThanOrEqual(1);
  expect(summary.inviteCodesDeleted).toBeGreaterThanOrEqual(1);
  expect(summary.pairingTokensDeleted).toBeGreaterThanOrEqual(1);
  db.close();
});
