type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props) {
  return { title: (await params).locale === "zh" ? "退款政策" : "Refund Policy" };
}

export default async function RefundPolicy({ params }: Props) {
  const zh = (await params).locale === "zh";
  return (
    <article className="container mx-auto max-w-3xl py-16 prose prose-gray dark:prose-invert">
      <h1>{zh ? "退款政策" : "Refund Policy"}</h1>
      <h2>{zh ? "生成失败" : "Failed generations"}</h2>
      <p>{zh ? "审核未通过不扣积分。任务确认失败后，已扣积分将退回原账户，无需重新购买。积分退回不是现金退款。若未到账，请提供任务编号。" : "Blocked prompts cost no credits. When a generation is confirmed failed, the credits are returned to your account, not refunded as cash. Contact us with the task ID if the credit adjustment is missing."}</p>
      <h2>{zh ? "订阅与一次性购买" : "Subscriptions and one-time packs"}</h2>
      <p>{zh ? "订阅按月或按年自动续费，可通过付款收据中的客户门户取消后续续费。一次性积分包不会续费。取消订阅不会自动退还已支付的费用，已使用积分不能兑换现金。" : "Subscriptions renew monthly or annually. Cancel future renewals in the customer portal linked from your receipt. One-time packs do not renew. Cancellation does not automatically refund past payments. Used credits have no cash redemption value."}</p>
      <h2>{zh ? "申请账单核查" : "Billing review"}</h2>
      <p>{zh ? "除适用法律另有规定外，已支付费用一般不予退款。如有重复扣款、积分未到账或订阅争议，请尽量在 7 天内发送订单号和问题描述。此建议不限制您的法定权利。请勿提供银行卡信息。" : "Payments are generally non-refundable except where required by law. For duplicate charges, missing credits or subscription disputes, email your order ID and a brief description, preferably within 7 days. This does not limit your statutory rights. Do not send card details."}</p>
      <a href="mailto:support@donney.pro">support@donney.pro</a>
    </article>
  );
}
