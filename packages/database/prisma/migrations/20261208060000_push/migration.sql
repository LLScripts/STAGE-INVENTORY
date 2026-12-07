-- CreateTable
CREATE TABLE "push_tokens" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "push_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "push_deliveries" (
    "notificationId" UUID NOT NULL,
    "tokenId" UUID NOT NULL,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "push_deliveries_pkey" PRIMARY KEY ("notificationId","tokenId")
);

-- CreateIndex
CREATE UNIQUE INDEX "push_tokens_tokenHash_key" ON "push_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "push_tokens_userId_revokedAt_idx" ON "push_tokens"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "push_deliveries_sentAt_nextAttemptAt_idx" ON "push_deliveries"("sentAt", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "push_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

