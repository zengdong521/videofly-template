import { useLocale, useTranslations } from "next-intl";
import { LocaleLink } from "@/i18n/navigation";

export function SafetyNotice() {
  const zh = useLocale() === "zh";
  const t = useTranslations("Footer");
  return (
    <p className="mt-2 text-center text-xs leading-5 text-muted-foreground">
      {zh ? "请求需通过审核。禁止色情、换脸和有害内容。生成即同意" : "Requests are screened. No sexual content, face swaps or harmful material. By generating you agree to our "}
      <LocaleLink className="underline" href="/acceptable-use-policy" target="_blank" rel="noopener noreferrer">
        {t("acceptableUse")}
      </LocaleLink>
    </p>
  );
}
