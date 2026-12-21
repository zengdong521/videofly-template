"use client";

import { useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Billing, Spinner } from "@/components/ui/icons";
import { CREEM_VERIFICATION_PACK } from "@/config/pricing-user";
import { creem } from "@/lib/auth/client";

export function CreemVerificationCheckout() {
  const [pending, startTransition] = useTransition();

  function checkout() {
    startTransition(async () => {
      try {
        const { data, error } = await creem.createCheckout({
          productId: CREEM_VERIFICATION_PACK.id,
        });
        if (error || !data || !("url" in data) || !data.url) {
          toast.error("Creem checkout could not be opened.");
          return;
        }
        window.location.assign(data.url);
      } catch {
        toast.error("Creem checkout could not be opened.");
      }
    });
  }

  return (
    <Button onClick={checkout} disabled={pending} aria-busy={pending}>
      {pending ? <Spinner className="animate-spin" /> : <Billing />}
      Test checkout (${CREEM_VERIFICATION_PACK.priceUsd.toFixed(2)})
    </Button>
  );
}
