# VideoAI：Creem 整改、上线与复审

本清单不是审核结果。[Creem 控制台首页](https://www.creem.io/dashboard/home) 的 `Action needed: Gen AI setup for donney` 通知于 2026 年 12 月 15 日收到，要求 **2026 年 12 月 21 日前回复**（页面未显示时区）；当时状态为 `Payouts disabled`，即暂停出款。该通知要求在同一条消息的 `Your reply` 里回复。未完成生产验证时，回复实际进度并申请延期，不要声明已完成；延期是否获批以 Creem 回复为准。

## 1. 上线前检查

- [ ] 店主或管理员打开控制台的 Gen AI 通知，观看短视频并确认接受要求。让该负责人亲自确认，不要代为声称已观看或接受。
- [ ] 记录店铺 ID（`sto_...`），确认可用 Moderation 与 Customer Credits。测试和正式环境的密钥、商品 ID、数据库、账户和回调地址必须分离。不要把密钥、客户信息或未打码的日志贴进复审材料。
- [ ] 逐一核对[商品 ID](./CREEM-PRODUCT-CHECKLIST.md)与 `src/config/pricing-user.ts`。在 Products → 对应商品 → Delivery → Add → New AI generation credits 设置**唯一一项**生成积分交付，不能只设 metadata 或普通积分。不要手填保留的 bucket 名；开启 AI 审核后自动进入 `generation`。

| 周期 | Basic / Starter | Pro / Standard | Ultimate / Pro Pack | Resets each period |
| --- | --- | --- | --- | --- |
| 月付 | $9.90 / 280 | $29.90 / 960 | $79.90 / 2850 | 开 |
| 年付 | $99 / 3360 | $299 / 11520 | $799 / 34200 | 开 |
| 一次性 | $14.90 / 280 | $39.90 / 960 | $99.90 / 2850 | 关 |

- [ ] 年付一次发全年积分；Standard 和 Pro Pack 仅限订阅用户。确认没有其他未披露的收费项目。核对订阅管理、有效客服邮箱、退费条款、隐私声明生效日期、品牌与模型提供方关系。确认首页、工具和示例素材已获授权，且无禁用内容。
- [ ] 用对应环境的密钥运行 `pnpm exec dotenv -e .env.local -- tsx scripts/creem-rollout-preflight.ts`。此命令只读核对启用的商品和 $1 验收商品；`401` 或 `403` 时停止，不输出密钥。沙盒未配置的商品会报告不可用。
- [ ] **业务决策**：原系统赠送 10 积分有效 30 天、一次购买有效 365 天。当前钱包初始赠送未设过期，Creem 一次性商品积分不自动过期，合并迁移也不会保留原包到期时间。必须先确认并同步公示新规则，或实现等效到期处理后再启用。未确认前不要上线或迁移。订阅重置要测试不会清空其他来源的余额。
- [ ] 对照 `.env.example` 配置 `NEXT_PUBLIC_BILLING_PROVIDER=creem`、`NEXT_PUBLIC_APP_URL`、`CREEM_API_KEY`、`CREEM_WEBHOOK_SECRET`、`CREEM_GENERATION_MODE`。开发和 Vercel Preview 使用 `test` 与测试密钥；Vercel Production 和其他生产运行时拒绝 `test`，Vercel Preview 拒绝 `live`。核实 `/api/auth/creem/webhook` 验签及生成回调；新模式不在 webhook 重复入账。**模式为空时新结账、门户和生成不可用**，不可直接部署。旧实例和旧支付入口不可与新系统同时发放积分。
- [ ] Preview 只给整改分支配置隔离数据库 `DATABASE_URL`、沙盒密钥和预览站自己的 `NEXT_PUBLIC_APP_URL`；不要沿用生产数据库或登录回调。在服务端变量 `CREEM_TEST_PRODUCT_IDS` 中填 JSON 对照，例如 `{"prod_<正式Starter ID>":"prod_<测试Starter ID>"}`。只映射已配置同价、同积分与审核规则的测试商品；未映射档位的沙盒结账会被拦截。不要把沙盒变量同时设置到 Production。
- [ ] 对接真实的素材审核服务。设置 `MEDIA_MODERATION_URL`（HTTPS）和 `MEDIA_MODERATION_TOKEN`（仅服务端）。应用 POST `{"media":["https://.../uploads/.../file.jpg"]}`，携带 `Authorization: Bearer <token>`。服务须检查每个文件的实际内容，包括图片、视频和音频；仅全部合格时返回 2xx 和 `{"decision":"allow"}`。超时、未配置、异常或非 allow 均阻止生成。未接入时不要开放依赖素材的入口。该接口是本站约定，不是 Creem 的提示词接口。

## 2. 数据迁移与异常对账

先在隔离测试库演练。正式变更须负责人批准，备份数据库，暂停注册赠送、购买、生成和管理员写入，等旧任务结算并核对切换期间的续费。先运行增量脚本 [creem-generation.sql](../scripts/creem-generation.sql)，核对表结构。不要对生产执行整库初始化或直接推送 schema。

```sql
SELECT p.user_id, sum(p.remaining_credits) FILTER (
  WHERE p.status = 'ACTIVE' AND (p.expired_at IS NULL OR p.expired_at > now())
) AS unexpired, sum(p.frozen_credits) AS frozen
FROM credit_packages p LEFT JOIN generation_wallets w ON w.user_id = p.user_id
WHERE w.user_id IS NULL GROUP BY p.user_id;
```

有冻结先结清。余额大于零的旧账户需逐个核对邮箱、远端账户、订单及未过期余额；不能覆盖有不明余额的远端钱包。以下为**测试环境写操作**，仅用隔离测试库，替换占位符后逐个执行：

```sh
pnpm exec dotenv -e .env.local -- tsx scripts/creem-reconcile.ts migrate USER_ID AMOUNT --confirm-test
```

核对转入前后差额、`migration:USER_ID` 和本地映射。原积分包只作历史凭据。已切换账户不能直接重启旧版或清除模式变量，否则可能重复消费。回滚时先停写，按两端流水逐户核算。生产必须使用隔离的生产环境变量并显式改为 `--confirm-live`。

```sql
SELECT c.video_uuid, c.state, c.debit_id, c.updated_at, v.status
FROM generation_charges c LEFT JOIN videos v ON v.uuid = c.video_uuid
WHERE c.state IN ('debit_pending','refund_pending','debited')
ORDER BY c.updated_at;
```

监控超时未完成的任务。`debited` 可能仍在生成，先核实供应商状态。`debit_pending` 可能未扣款，先按 `gen:VIDEO_UUID` 查 Creem 账本。仅当任务已失败、原扣款存在且未冲正时，确认积分金额后运行：

```sh
pnpm exec dotenv -e .env.local -- tsx scripts/creem-reconcile.ts refund VIDEO_UUID AMOUNT --confirm-test
```

这只冲正积分，不退还现金。未扣款、已冲正但本地写入失败或账目有争议时保留证据人工核对，不重扣、不补发。复核 `reversed` 和余额，全部一致后再开放入口。

## 3. 验收和提交

- [ ] 本地运行 `pnpm exec tsx --test scripts/creem-generation.test.ts`、`pnpm typecheck`、`pnpm build`。本地模拟不构成生产证据。
- [ ] 测试环境验证首购、续费、取消、一次购买、回调重放、账户绑定、返回后刷新、余额不足及并发生成。检查同一任务仅扣一次，失败按原交易退回。不要用真实客户或未经授权的付款做测试。
- [ ] 部署后逐一打开 `https://donney.pro` 下的 `/pricing`、`/terms`、`/privacy`、`/acceptable-use-policy`、`/refund-policy` 及对应 `/zh` 页面；无登录可读，生成器可见使用政策，客服可收信。
- [ ] 用已授权的正式测试账户验证文生视频、素材、模板、重试及赠送积分入口。保留脱敏的生产审核记录与时间、任务 ID、`moderation_id`、对应扣款和失败冲正记录。拒绝或超时不得调用生成供应商。不要上传违规素材测试。
- [ ] 在生产环境用已授权的真实付款购买积分，用到账积分完成一次生成，并核对审核 ID 和实际扣款。测试模式的订单不能代替这一步。
- [ ] 按通知逐条对照，全部完成后，在首页原通知的 `Your reply` 提交验收结果。这个通知不要求走通用的 `Request re-review` 入口。

英文模板（只保留已在正式环境验证的事实，替换方括号并逐项回复原通知）：

> Store: [sto_...] | Website: https://donney.pro | Service: VideoAI, an independent AI video generation service.
>
> [Requested change 1]: [what changed, live URL, and verification date].
> [Requested change 2]: [what changed and redacted evidence].
>
> We verified that generation requests require an allowed Creem moderation result before generation. Each generation debit is linked to its moderation ID. Failed tasks reverse the original debit. [Redacted production evidence and verification time, including uploaded-media checks.]
>
> Policies: https://donney.pro/acceptable-use-policy, https://donney.pro/terms, https://donney.pro/privacy, https://donney.pro/refund-policy. Pricing: https://donney.pro/pricing. Support: support@donney.pro. Please re-review the store.

参考：[生成式 AI 要求](https://docs.creem.io/merchant-of-record/account-reviews/gen-ai-requirements) · [技术接入](https://docs.creem.io/merchant-of-record/account-reviews/gen-ai-technical-integration-guide) · [品牌合规](https://docs.creem.io/merchant-of-record/account-reviews/ai-wrapper-compliance) · [复审指南](https://docs.creem.io/merchant-of-record/account-reviews/re-review-guide)。
