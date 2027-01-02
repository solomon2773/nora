// @ts-nocheck
/**
 * __tests__/workspaceInvitationAccept.test.ts — accepting an invitation never
 * changes the role of someone who is already a member.
 *
 * The fake database keeps one membership row and applies the statement's own
 * ON CONFLICT clause to it, so the test follows what the SQL says to do.
 */
const mockDb = { query: jest.fn() };
jest.mock("../db", () => mockDb);

process.env.NORA_WORKSPACE_INVITE_SECRET = "test-only-invite-secret-0123456789abcdef";
const { acceptInvitation } = require("../workspaceMembers.ts");

let memberRole;
let invitationStatus;

function setUp({ currentRole = null, inviteRole }) {
  memberRole = currentRole;
  invitationStatus = "pending";
  mockDb.query.mockReset().mockImplementation(async (sql, params) => {
    if (sql.includes("SELECT email FROM users")) return { rows: [{ email: "b@example.com" }] };
    if (sql.includes("WHERE token_hash = $1")) {
      return {
        rows: [
          {
            id: "invite-1",
            workspace_id: "ws-1",
            email: "b@example.com",
            role: inviteRole,
            status: invitationStatus,
            expires_at: new Date(Date.now() + 60000),
          },
        ],
      };
    }
    if (sql.includes("INSERT INTO workspace_members")) {
      if (memberRole && /DO NOTHING/.test(sql)) return { rows: [] };
      memberRole = params[2];
      return { rows: [{ role: memberRole }] };
    }
    if (sql.includes("SELECT role FROM workspace_members")) {
      return { rows: memberRole ? [{ role: memberRole }] : [] };
    }
    if (sql.includes("UPDATE workspace_invitations")) {
      invitationStatus = "accepted";
      return { rows: [] };
    }
    throw new Error(`unhandled query: ${sql}`);
  });
}

describe("acceptInvitation", () => {
  it("adds a new member with the invited role", async () => {
    setUp({ inviteRole: "editor" });
    await expect(acceptInvitation("token", "user-b")).resolves.toEqual({
      workspaceId: "ws-1",
      role: "editor",
    });
    expect(memberRole).toBe("editor");
    expect(invitationStatus).toBe("accepted");
  });

  it.each([
    ["owner", "viewer"], // would leave the workspace without an owner
    ["viewer", "admin"], // would undo a deliberate demotion
  ])("keeps an existing %s's role when they accept a %s invitation", async (current, invited) => {
    setUp({ currentRole: current, inviteRole: invited });
    await expect(acceptInvitation("token", "user-b")).resolves.toEqual({
      workspaceId: "ws-1",
      role: current,
    });
    expect(memberRole).toBe(current);
    expect(invitationStatus).toBe("accepted");
  });
});
