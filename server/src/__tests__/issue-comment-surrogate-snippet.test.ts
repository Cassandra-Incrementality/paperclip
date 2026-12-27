import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  activityLog,
  companies,
  companyMemberships,
  createDb,
  issueComments,
  issues,
} from "@paperclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { errorHandler } from "../middleware/index.js";
import { issueRoutes } from "../routes/issues.js";
import { logActivity, logActivityAfterCommit } from "../services/activity-log.js";
import type { StorageService } from "../storage/types.js";

// PPC-9676 / PPC-8814: POST /issues/:id/comments 500'd whenever a comment body's
// first 120 UTF-16 code units split the mandated pointing-hand emoji (U+1F449)
// in the "Needs you" line. truncateTextSnippet() backs off one code unit
// instead of splitting the pair — see packages/shared/src/text-snippet.ts.

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe.sequential : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping embedded Postgres surrogate-snippet tests on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

function bodyWithTlDrLength(n: number) {
  return `**TL;DR:** ${"x".repeat(n)}\n**\u{1F449} Needs you:** Nothing`;
}

describeEmbeddedPostgres("comment bodySnippet surrogate-pair safety", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-comment-surrogate-snippet-");
    db = createDb(tempDb.connectionString);
    await db.execute(sql.raw("CREATE EXTENSION IF NOT EXISTS pg_trgm"));
  }, 20_000);

  afterEach(async () => {
    await db.delete(activityLog);
    await db.delete(issueComments);
    await db.delete(issues);
    await db.delete(companyMemberships);
    await db.delete(companies);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function seedIssue() {
    const companyId = randomUUID();
    const issueId = randomUUID();
    await db.insert(companies).values({
      id: companyId,
      name: "Surrogate Snippet Co",
      issuePrefix: `S${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false,
    });
    await db.insert(issues).values({
      id: issueId,
      companyId,
      identifier: `SUR-${randomUUID().slice(0, 8)}`,
      title: "Surrogate snippet scratch issue",
      status: "todo",
      priority: "medium",
    });
    await db.insert(companyMemberships).values({
      companyId,
      principalType: "user",
      principalId: "board-user-1",
      status: "active",
      membershipRole: "owner",
      updatedAt: new Date(),
    });
    return { companyId, issueId };
  }

  function createApp(companyId: string) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).actor = {
        type: "board",
        userId: "board-user-1",
        companyIds: [companyId],
        memberships: [{ companyId, membershipRole: "owner", status: "active" }],
        source: "cloud_tenant",
        isInstanceAdmin: false,
      };
      next();
    });
    const storage: StorageService = {
      provider: "local_disk",
      putFile: vi.fn(async () => {
        throw new Error("Unexpected storage.putFile call");
      }),
      getObject: vi.fn(async () => {
        throw new Error("Unexpected storage.getObject call");
      }),
      headObject: vi.fn(async () => ({ exists: false })),
      deleteObject: vi.fn(async () => undefined),
    };
    app.use("/api", issueRoutes(db, storage));
    app.use(errorHandler);
    return app;
  }

  async function postCommentAndGetActivity(issueId: string, companyId: string, body: string) {
    const response = await request(createApp(companyId))
      .post(`/api/issues/${issueId}/comments`)
      .send({ body });

    const comments = await db
      .select()
      .from(issueComments)
      .where(eq(issueComments.issueId, issueId));

    const activity = await db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, issueId), eq(activityLog.action, "issue.comment_added")));

    return { response, comments, activity };
  }

  it("positive control: n=105 (pointing-hand emoji straddles code unit 120) now returns 201 with one comment and one activity_log row", async () => {
    const { companyId, issueId } = await seedIssue();
    const body = bodyWithTlDrLength(105);

    const { response, comments, activity } = await postCommentAndGetActivity(issueId, companyId, body);

    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(comments).toHaveLength(1);
    expect(activity).toHaveLength(1);
    // truncateTextSnippet backs off by one code unit rather than splitting the pair.
    expect((activity[0]!.details as { bodySnippet?: string }).bodySnippet).toHaveLength(119);
  });

  it("negative control: n=104 and n=106 (already-passing lengths) still return 201 with an unchanged 120-code-unit snippet", async () => {
    const { companyId: companyId104, issueId: issueId104 } = await seedIssue();
    const { companyId: companyId106, issueId: issueId106 } = await seedIssue();

    const result104 = await postCommentAndGetActivity(issueId104, companyId104, bodyWithTlDrLength(104));
    expect(result104.response.status, JSON.stringify(result104.response.body)).toBe(201);
    expect(result104.comments).toHaveLength(1);
    expect(result104.activity).toHaveLength(1);
    expect((result104.activity[0]!.details as { bodySnippet?: string }).bodySnippet).toHaveLength(120);

    const result106 = await postCommentAndGetActivity(issueId106, companyId106, bodyWithTlDrLength(106));
    expect(result106.response.status, JSON.stringify(result106.response.body)).toBe(201);
    expect(result106.comments).toHaveLength(1);
    expect(result106.activity).toHaveLength(1);
    expect((result106.activity[0]!.details as { bodySnippet?: string }).bodySnippet).toHaveLength(120);
  });

  it("Fix 2: a failing activity-log write must not surface as an error once the primary write already committed", async () => {
    const { companyId, issueId } = await seedIssue();
    const input = {
      companyId,
      actorType: "agent" as const,
      actorId: "test-agent",
      action: "issue.comment_added",
      entityType: "issue",
      entityId: issueId,
      // Non-existent agentId violates activity_log's FK to agents(id) — a stand-in
      // for any logActivity failure that happens after its caller's own write committed.
      agentId: randomUUID(),
      details: { bodySnippet: "irrelevant" },
    };

    // Red without the fix: the raw call still throws.
    await expect(logActivity(db, input)).rejects.toThrow();

    // Green with the fix: the wrapper swallows it and the request-level caller can proceed.
    await expect(logActivityAfterCommit(db, input)).resolves.toBeNull();

    const activity = await db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.entityId, issueId), eq(activityLog.action, "issue.comment_added")));
    expect(activity).toHaveLength(0);
  });
});
