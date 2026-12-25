-- AlterTable
ALTER TABLE "Donation"
ADD COLUMN "photoPublicId" TEXT,
ADD COLUMN "aiSuggestedTitle" TEXT,
ADD COLUMN "aiSuggestedCategory" TEXT,
ADD COLUMN "aiMatchStatus" TEXT NOT NULL DEFAULT 'NOT_CHECKED',
ADD COLUMN "aiMismatchFlagged" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "aiCheckedAt" TIMESTAMP(3);
