-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('pending', 'running', 'completed', 'failed', 'skipped');

-- CreateEnum
CREATE TYPE "ReviewOutcome" AS ENUM ('approve', 'comment', 'request_changes');

-- CreateEnum
CREATE TYPE "FindingSeverity" AS ENUM ('blocker', 'concern', 'nit');

-- CreateEnum
CREATE TYPE "FindingCategory" AS ENUM ('bug', 'security', 'perf', 'maintainability', 'tests', 'docs');

-- CreateEnum
CREATE TYPE "PersonaId" AS ENUM ('generalist', 'security', 'performance', 'maintainability');

-- CreateEnum
CREATE TYPE "FeedbackReaction" AS ENUM ('addressed', 'acknowledged', 'dismissed', 'disputed');

-- CreateTable
CREATE TABLE "installations" (
    "id" BIGINT NOT NULL,
    "account" TEXT NOT NULL,
    "plan" TEXT NOT NULL DEFAULT 'free',
    "dailyReviewCap" INTEGER NOT NULL DEFAULT 200,
    "dailyUsdCap" DECIMAL(10,4) NOT NULL DEFAULT 20.0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "installations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" TEXT NOT NULL,
    "installationId" BIGINT NOT NULL,
    "owner" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "headSha" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'pending',
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DECIMAL(10,6) NOT NULL DEFAULT 0,
    "outcome" "ReviewOutcome",
    "skipReason" TEXT,
    "failureReason" TEXT,
    "personas" JSONB NOT NULL DEFAULT '[]',
    "githubReviewId" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "findings" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "severity" "FindingSeverity" NOT NULL,
    "category" "FindingCategory" NOT NULL,
    "persona" "PersonaId",
    "message" TEXT NOT NULL,
    "suggestion" TEXT,
    "githubCommentId" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finding_feedback" (
    "findingId" TEXT NOT NULL,
    "reaction" "FeedbackReaction" NOT NULL,
    "dismissedBy" TEXT,
    "dismissedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finding_feedback_pkey" PRIMARY KEY ("findingId")
);

-- CreateIndex
CREATE INDEX "reviews_installationId_createdAt_idx" ON "reviews"("installationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_installationId_owner_repo_prNumber_headSha_key" ON "reviews"("installationId", "owner", "repo", "prNumber", "headSha");

-- CreateIndex
CREATE INDEX "findings_reviewId_idx" ON "findings"("reviewId");

-- CreateIndex
CREATE INDEX "findings_githubCommentId_idx" ON "findings"("githubCommentId");

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "installations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finding_feedback" ADD CONSTRAINT "finding_feedback_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "findings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
