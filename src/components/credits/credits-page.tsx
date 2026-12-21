"use client";

// ============================================
// Credits Page
// ============================================

import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCreditsStore } from "@/stores/credits-store";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCreditBalance, useCreditHistory } from "@/hooks/use-credits";
import { BalanceCard, CreditHistory } from "@/components/credits";

interface CreditsPageProps {
  locale: string;
}

export function CreditsPage({ locale }: CreditsPageProps) {
  const t = useTranslations("dashboard.credits");
  const router = useRouter();
  const queryClient = useQueryClient();

  const { balance, error: balanceError } = useCreditBalance();
  const {
    transactions,
    hasMore,
    fetchNextPage,
    isLoading: historyLoading,
    error: historyError,
    isFetchingNextPage,
  } = useCreditHistory();

  // Infinite scroll observer
  const observerTarget = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !historyLoading && !isFetchingNextPage && !historyError) {
          fetchNextPage();
        }
      },
      { threshold: 1.0 }
    );

    const current = observerTarget.current;
    if (current) {
      observer.observe(current);
    }

    return () => {
      if (current) {
        observer.unobserve(current);
      }
    };
  }, [hasMore, historyLoading, fetchNextPage, isFetchingNextPage, historyError]);

  const handleBuyCredits = () => {
    router.push(`/${locale}/pricing`);
  };

  // 处理支付成功回调
  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const paymentStatus = searchParams.get("payment");
    const returnTo = searchParams.get("returnTo");

    if (paymentStatus !== "success") return;
    // The redirect is only a refresh hint. Never grant credits from URL parameters.
    const timer = window.setTimeout(() => {
      const store = useCreditsStore.getState();
      store.invalidate();
      void store.fetchBalance();
      void queryClient.invalidateQueries({ queryKey: ["credit-balance"] });
      void queryClient.invalidateQueries({ queryKey: ["credit-history"] });
      if (returnTo && /^\/[\w/-]+$/.test(returnTo) && !returnTo.startsWith("//")) {
        router.replace(returnTo);
      } else {
        window.history.replaceState(window.history.state, "", window.location.pathname);
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [router, queryClient]);

  const error = balanceError ?? historyError;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error.message.includes("needs migration") ? t("migrationRequired") : t("unavailable")} {" "}
          <a className="underline" href="mailto:support@donney.pro">support@donney.pro</a>
        </p>
      )}
      {!balanceError && <BalanceCard balance={balance ?? null} onBuyCredits={handleBuyCredits} />}

      {/* Credit History */}
      {!historyLoading && !historyError && <CreditHistory
        transactions={transactions}
        hasMore={hasMore}
        onLoadMore={() => fetchNextPage()}
      />}

      {/* Infinite scroll sentinel */}
      {hasMore && <div ref={observerTarget} className="py-4" />}
    </div>
  );
}
