type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props) {
  return { title: (await params).locale === "zh" ? "可接受使用政策" : "Acceptable Use Policy" };
}

export default async function AcceptableUse({ params }: Props) {
  const zh = (await params).locale === "zh";
  return (
    <article className="container mx-auto max-w-3xl py-16 prose prose-gray dark:prose-invert">
      <h1>{zh ? "可接受使用政策" : "Acceptable Use Policy"}</h1>
      <p>{zh ? "本政策适用于所有 VideoAI 用户，包括使用赠送积分、模板、上传素材和重新生成的用户。仅可提交您有权使用的素材。" : "This policy applies to everyone using VideoAI, including free credits, uploads, templates and re-runs. Only use material you have permission to use."}</p>
      <h2>{zh ? "禁止的内容与行为" : "Prohibited content and conduct"}</h2>
      <p>{zh ? "不得上传、要求生成、生成或传播以下内容：" : "Do not upload, request, generate or distribute:"}</p>
      <ul>
        <li>{zh ? "色情、裸露、性暗示或其他不适宜工作场所观看的内容（NSFW）。" : "NSFW, nude, pornographic, sexually explicit or sexually suggestive material."}</li>
        <li>{zh ? "任何涉及未成年人的内容。" : "Any content involving minors."}</li>
        <li>{zh ? "深度伪造、换脸、篡改真人影像或冒充他人。" : "Deepfakes, face swaps, manipulated depictions of real people or impersonation."}</li>
        <li>{zh ? "极端暴力、血腥、恐怖主义、仇恨、骚扰、欺诈或其他有害及违法内容。" : "Extreme violence, gore, terrorism, hate, harassment, fraud or other harmful or illegal content."}</li>
        <li>{zh ? "侵犯隐私、肖像权或知识产权的内容。" : "Material that infringes privacy, likeness or intellectual property rights."}</li>
      </ul>
      <h2>{zh ? "审核与举报" : "Screening and reports"}</h2>
      <p>{zh ? "生成请求需通过安全审核。不得绕过审核。违规请求会被拦截，违规账户可能被停用。举报或申诉请提供任务编号，不要发送违规素材。" : "Generation requests must pass safety checks. Do not bypass them. Violations may result in blocked requests and account termination. For reports or appeals, include the task ID, not prohibited media."}</p>
      <a href="mailto:support@donney.pro">support@donney.pro</a>
    </article>
  );
}
