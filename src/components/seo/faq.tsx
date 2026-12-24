import type { FaqItem } from "@/lib/seo/site";

const TONES = {
  light: {
    title: "text-[#1d1d1f]",
    item: "border-black/[0.08]",
    question: "text-[#1d1d1f]",
    answer: "text-[#6e6e73]",
    mark: "text-[#6e6e73]",
  },
  dark: {
    title: "text-white",
    item: "border-zinc-800",
    question: "text-zinc-100",
    answer: "text-zinc-400",
    mark: "text-zinc-500",
  },
} as const;

/** Частые вопросы. `<details>` работает без JS, и текст ответа есть в HTML для поисковиков. */
export function Faq({ items, tone = "light" }: { items: readonly FaqItem[]; tone?: keyof typeof TONES }) {
  const cls = TONES[tone];
  return (
    <section aria-labelledby="faq-heading" className="px-6 py-20">
      <div className="mx-auto max-w-[900px]">
        <h2
          id="faq-heading"
          className={`font-[family-name:var(--font-manrope)] font-[600] ${cls.title}`}
          style={{ fontSize: "clamp(26px, 3.2vw, 36px)", letterSpacing: "-1px" }}
        >
          Частые вопросы
        </h2>
        <div className="mt-8">
          {items.map(({ question, answer }) => (
            <details key={question} className={`group border-b py-1 ${cls.item}`}>
              <summary
                className={`flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 py-3 font-[family-name:var(--font-inter)] text-[15px] font-medium [&::-webkit-details-marker]:hidden ${cls.question}`}
              >
                {question}
                <span aria-hidden="true" className={`text-xl leading-none transition-transform group-open:rotate-45 ${cls.mark}`}>+</span>
              </summary>
              <p className={`pb-4 pr-8 font-[family-name:var(--font-inter)] text-[15px] leading-relaxed ${cls.answer}`}>{answer}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
