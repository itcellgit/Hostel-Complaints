-- CreateTable
CREATE TABLE "MonthlyReportDelivery" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonthlyReportDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyReportDelivery_month_userId_key" ON "MonthlyReportDelivery"("month", "userId");

-- AddForeignKey
ALTER TABLE "MonthlyReportDelivery" ADD CONSTRAINT "MonthlyReportDelivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
